#!/bin/bash
# =====================================================================
# PORTALWIFI — Copia de las copias de seguridad FUERA del servidor
# =====================================================================
# Las copias de seguridad automáticas (cada 4 horas) quedan en el disco del
# servidor. Si ese disco se daña, se van con él. Este script las lleva a otra
# PC de la red, para que un disco dañado no se lleve todo.
#
# Se instala como /usr/local/sbin/portalwifi-copia-externa y lo corre solo
# portalwifi-copia-externa.timer, cada 2 horas de 07:05 a 23:05.
#
#   portalwifi-copia-externa instalar     deja puesto el reloj del sistema (lo
#                                       corre el instalador)
#   portalwifi-copia-externa configurar   pide usuario y contraseña de la carpeta
#                                       de destino, prueba que se pueda escribir
#                                       y enciende el reloj
#   portalwifi-copia-externa copiar       hace la copia (lo que corre el reloj)
#   portalwifi-copia-externa probar       solo prueba que el destino responde
#   portalwifi-copia-externa estado       cómo salió la última vez
#
# QUÉ QUEDA EN EL DESTINO
#
#   backup-portal-wifi\
#     Diarios\     29-09-2026.json         la última copia de cada día (5 días)
#     Semanales\   Semana-39-2026 (21-09-2026 al 27-09-2026).json
#                                          la última de cada semana cerrada (2)
#     LEEME.txt    qué es cada cosa y cómo se restaura
#     Estado.txt   cómo salió la última copia, con sus 5 comprobaciones
#     Registro.txt una línea por cada vez que corrió
#
# LAS CINCO COMPROBACIONES
#   1. Hay una copia reciente en el servidor (de menos de 26 horas). Si no,
#      las copias automáticas se detuvieron y llevar la vieja no protege nada.
#   2. La copia del servidor se puede restaurar (el mismo verificador que usa
#      el panel al importar).
#   3. La carpeta de destino responde, deja escribir y tiene lugar.
#   4. Cada archivo llegó entero: se relee DESDE la otra PC y su huella
#      (sha256) tiene que ser igual a la del original. Se monta sin caché, así
#      que lo releído viene de la otra PC y no de la memoria de este equipo.
#   5. La copia que quedó en el destino se puede restaurar (el verificador
#      otra vez, sobre el archivo releído desde la otra PC).
#
# Cada archivo se escribe con otro nombre y se renombra recién cuando pasó la
# 4: nunca queda a la vista un archivo a medias con el nombre bueno.
#
# SI FALLA
# Se reintenta 3 veces, un minuto entre cada una. La otra PC puede estar
# apagada de noche, así que un fallo suelto no avisa: la campanita del panel
# avisa recién cuando pasaron 24 horas sin ninguna copia buena.
#
# QUÉ SE BORRA
# Solo en el destino, y solo después de una copia buena: los diarios más allá
# de los 5 más nuevos y los semanales más allá de los 2 más nuevos. Se cuenta
# lo que HAY en el destino, no lo que hay en el servidor: si el servidor se
# rompe y se reinstala vacío, las copias viejas de afuera no se borran por eso.

set -uo pipefail

CONF=/etc/portalwifi/copia-externa.conf
# Valores por defecto; el archivo de configuración los reemplaza.
# Sin destino de fábrica: cada instalación elige la PC y la carpeta
# compartida con "portalwifi-copia-externa configurar".
DESTINO_RECURSO=""
DESTINO_CARPETA="backup-portal-wifi"
DESTINO_VISIBLE="(sin configurar)"
CREDENCIALES=/etc/portalwifi/copia-externa.cred
DIARIOS=5
SEMANALES=2
PROYECTO="${PROYECTO:-/opt/PORTALWIFI/sistema}"
ENV_PORTALWIFI="${ENV_PORTALWIFI:-$PROYECTO/.env}"
# shellcheck disable=SC1090
[ -f "$CONF" ] && . "$CONF"

ESTADO_DIR=/var/lib/portalwifi/copia-externa
PUNTO=/run/portalwifi-copia-externa
# Modo prueba: una carpeta local hace de "otra PC". No monta nada, no toca el
# estado real y no manda avisos al panel.
PRUEBA="${PRUEBA_DESTINO_LOCAL:-}"
if [ -n "$PRUEBA" ]; then
    PUNTO="$PRUEBA"; ESTADO_DIR="$PRUEBA/.estado"; DESTINO_VISIBLE="$PRUEBA/$DESTINO_CARPETA (PRUEBA)"
fi
INTENTOS=3
HORAS_MAXIMAS_ORIGEN=26
HORAS_SIN_COPIA_PARA_AVISAR=24

if [ -t 1 ]; then
    VERDE=$'\033[32m'; AMARILLO=$'\033[33m'; ROJO=$'\033[31m'; FIN=$'\033[0m'
else
    VERDE=""; AMARILLO=""; ROJO=""; FIN=""
fi
ok()    { echo "${VERDE}  $*${FIN}"; }
aviso() { echo "${AMARILLO}  $*${FIN}"; }
morir() { echo "${ROJO}  $*${FIN}"; exit 1; }

[ "$(id -u)" = "0" ] || morir "Hay que correrlo como root."

valor_env() { grep -E "^$1=" "$ENV_PORTALWIFI" 2>/dev/null | tail -1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//"; }

ORIGEN="$(valor_env RESPALDOS_DIR)"
ORIGEN="${ORIGEN:-/var/lib/portalwifi/respaldos}"
[ -n "$PRUEBA" ] && ORIGEN="${PRUEBA_ORIGEN:-$ORIGEN}"

# ---------------------------------------------------------------------
# Montar y desmontar la carpeta de la otra PC
# ---------------------------------------------------------------------
montar() {
    [ -n "$PRUEBA" ] && { mkdir -p "$PUNTO"; return 0; }
    [ -n "$DESTINO_RECURSO" ] || { echo "Falta configurar la carpeta de destino: portalwifi-copia-externa configurar"; return 1; }
    [ -f "$CREDENCIALES" ] || { echo "Falta configurar el usuario de la carpeta de destino: portalwifi-copia-externa configurar"; return 1; }
    mountpoint -q "$PUNTO" && umount "$PUNTO" 2>/dev/null
    mkdir -p "$PUNTO"
    # cache=none: al releer para comprobar, los datos vienen de la otra PC y
    # no de la memoria de este equipo, que diría "está bien" aunque no lo esté.
    local err
    err="$(mount -t cifs "$DESTINO_RECURSO" "$PUNTO" \
        -o "credentials=$CREDENCIALES,iocharset=utf8,cache=none,noperm,file_mode=0600,dir_mode=0700" 2>&1)" \
        || { echo "No se pudo conectar con $DESTINO_RECURSO: ${err:-sin detalle}"; return 1; }
}
desmontar() { [ -n "$PRUEBA" ] && return 0; mountpoint -q "$PUNTO" && umount "$PUNTO" 2>/dev/null; return 0; }

# ---------------------------------------------------------------------
# El verificador del sistema, el mismo que usa el panel al importar
# ---------------------------------------------------------------------
# Lee el archivo por la entrada estándar: así sirve igual para un archivo del
# servidor que para uno releído desde la otra PC.
verificar() {
    ( cd "$PROYECTO" && docker compose exec -T backend node -e '
        let d = ""; process.stdin.setEncoding("utf8");
        process.stdin.on("data", c => d += c).on("end", () => {
            try {
                const r = require("/app/dist/services/respaldoService.js").validarRespaldo(JSON.parse(d));
                console.log(r.clientes.length + " clientes"); process.exit(0);
            } catch (e) { console.log(e.message); process.exit(1); }
        });' ) < "$1" 2>/dev/null
}

huella() { sha256sum "$1" | cut -d' ' -f1; }

# 29-09-2026-Diario(2).json → 2026-09-29
dia_de() { local b; b="$(basename "$1")"; echo "${b:6:4}-${b:3:2}-${b:0:2}"; }
ddmmyyyy() { date -d "$1" +%d-%m-%Y; }

# Una línea por archivo del servidor: "dia|segundos|ruta", del más nuevo al
# más viejo. Busca también en subcarpetas, por si en el panel se eligió una.
listar_origen() {
    find "$ORIGEN" -type f -name '[0-3][0-9]-[01][0-9]-20[0-9][0-9]-*.json' -printf '%T@|%p\n' 2>/dev/null \
        | sort -t'|' -k1,1nr \
        | while IFS='|' read -r t ruta; do echo "$(dia_de "$ruta")|${t%.*}|$ruta"; done
}

# ---------------------------------------------------------------------
# Registro de las comprobaciones de esta corrida
# ---------------------------------------------------------------------
COMPROBACIONES=""
anotar() { # numero nombre ok detalle
    COMPROBACIONES+="$1|$2|$3|$4"$'\n'
    if [ "$3" = "si" ]; then ok "[$1] $2: $4"; else aviso "[$1] $2: $4"; fi
}

# ---------------------------------------------------------------------
# Un intento completo
# ---------------------------------------------------------------------
COPIADOS=0
intento() {
    COMPROBACIONES=""; COPIADOS=0
    local lista ultima_ruta ultima_t edad horas r
    lista="$(listar_origen)"

    # --- 1: hay una copia reciente en el servidor ---
    if [ -z "$lista" ]; then
        anotar 1 "Hay una copia reciente en el servidor" no "No hay ninguna copia en $ORIGEN."
        return 1
    fi
    ultima_t="$(echo "$lista" | head -1 | cut -d'|' -f2)"
    ultima_ruta="$(echo "$lista" | head -1 | cut -d'|' -f3)"
    edad=$(( $(date +%s) - ultima_t )); horas=$(( edad / 3600 ))
    if [ "$edad" -gt $(( HORAS_MAXIMAS_ORIGEN * 3600 )) ]; then
        anotar 1 "Hay una copia reciente en el servidor" no \
            "La última es $(basename "$ultima_ruta"), de hace $horas horas: las copias automáticas del servidor parecen detenidas."
        return 1
    fi
    anotar 1 "Hay una copia reciente en el servidor" si "$(basename "$ultima_ruta"), de hace $horas h."

    # --- 2: se puede restaurar ---
    if r="$(verificar "$ultima_ruta")"; then
        anotar 2 "La copia del servidor se puede restaurar" si "$r."
    else
        anotar 2 "La copia del servidor se puede restaurar" no "${r:-No respondió el verificador del sistema (¿está corriendo PORTALWIFI?)}"
        return 1
    fi

    # --- 3: el destino responde, deja escribir y tiene lugar ---
    if ! r="$(montar)"; then
        anotar 3 "La carpeta de destino responde y tiene lugar" no "$r"
        return 1
    fi
    local base="$PUNTO/$DESTINO_CARPETA"
    if ! mkdir -p "$base/Diarios" "$base/Semanales" 2>/dev/null; then
        anotar 3 "La carpeta de destino responde y tiene lugar" no "Se conectó, pero no deja crear carpetas en $DESTINO_VISIBLE."
        return 1
    fi
    local prueba="$base/.prueba-$$"
    if ! { echo prueba > "$prueba" && [ "$(cat "$prueba")" = "prueba" ] && rm -f "$prueba"; } 2>/dev/null; then
        rm -f "$prueba" 2>/dev/null
        anotar 3 "La carpeta de destino responde y tiene lugar" no "Se conectó, pero no deja escribir en $DESTINO_VISIBLE."
        return 1
    fi
    local libre necesario
    libre=$(( $(df -Pk "$base" | awk 'NR==2 {print $4}') * 1024 ))
    necesario=$(( $(stat -c %s "$ultima_ruta") * (DIARIOS + SEMANALES + 2) ))
    if [ "$libre" -lt "$necesario" ]; then
        anotar 3 "La carpeta de destino responde y tiene lugar" no "Quedan $(( libre / 1048576 )) MB libres; hacen falta al menos $(( necesario / 1048576 + 1 )) MB."
        return 1
    fi
    anotar 3 "La carpeta de destino responde y tiene lugar" si "$DESTINO_VISIBLE, $(( libre / 1073741824 )) GB libres."

    # --- Qué tiene que haber en el destino ---
    # Diarios: la más nueva de cada uno de los últimos $DIARIOS días que hay.
    # Semanales: la más nueva de cada una de las últimas $SEMANALES semanas
    # CERRADAS (la semana en curso todavía no tiene su última copia).
    local pendientes="" dia ruta semana_actual sem lunes domingo nombre vistos_dias="" vistos_sem="" n_dias=0 n_sem=0
    semana_actual="$(date +%G-%V)"
    while IFS='|' read -r dia _ ruta; do
        [ -n "$dia" ] || continue
        if [ "$n_dias" -lt "$DIARIOS" ] && [[ " $vistos_dias " != *" $dia "* ]]; then
            vistos_dias+=" $dia"; n_dias=$((n_dias + 1))
            pendientes+="$ruta|Diarios/$(ddmmyyyy "$dia").json"$'\n'
        fi
        sem="$(date -d "$dia" +%G-%V)"
        if [ "$sem" != "$semana_actual" ] && [ "$n_sem" -lt "$SEMANALES" ] && [[ " $vistos_sem " != *" $sem "* ]]; then
            vistos_sem+=" $sem"; n_sem=$((n_sem + 1))
            lunes="$(date -d "$dia -$(( $(date -d "$dia" +%u) - 1 )) days" +%F)"
            domingo="$(date -d "$lunes +6 days" +%F)"
            nombre="Semana-$(date -d "$dia" +%V-%G) ($(ddmmyyyy "$lunes") al $(ddmmyyyy "$domingo")).json"
            pendientes+="$ruta|Semanales/$nombre"$'\n'
        fi
    done <<< "$lista"

    # --- 4 y 5: copiar lo que falte o haya cambiado, releer, verificar ---
    local origen rel destino h_origen h_destino fallos4="" fallos5="" verificados=0
    while IFS='|' read -r origen rel; do
        [ -n "$origen" ] || continue
        destino="$base/$rel"
        h_origen="$(huella "$origen")"
        # Ya está y es igual: no se vuelve a copiar.
        if [ -f "$destino" ] && [ "$(huella "$destino")" = "$h_origen" ]; then continue; fi
        if ! cp "$origen" "$destino.tmp" 2>/dev/null; then
            rm -f "$destino.tmp" 2>/dev/null; fallos4+=" $rel (no se pudo escribir)"; continue
        fi
        h_destino="$(huella "$destino.tmp")"
        if [ "$h_destino" != "$h_origen" ]; then
            rm -f "$destino.tmp"; fallos4+=" $rel (llegó distinto)"; continue
        fi
        if ! r="$(verificar "$destino.tmp")"; then
            rm -f "$destino.tmp"; fallos5+=" $rel ($r)"; continue
        fi
        mv -f "$destino.tmp" "$destino" && COPIADOS=$((COPIADOS + 1)) && verificados=$((verificados + 1))
    done <<< "$pendientes"

    if [ -n "$fallos4" ]; then
        anotar 4 "Cada archivo llegó entero" no "Fallaron:$fallos4."
        return 1
    fi
    anotar 4 "Cada archivo llegó entero" si \
        "$( [ "$COPIADOS" -gt 0 ] && echo "$COPIADOS copiado(s), releídos desde la otra PC con la misma huella" || echo "No había nada nuevo: todo lo que tenía que estar ya estaba igual")."

    # La 5 siempre prueba algo real: si no se copió nada, la diaria más nueva
    # que hay en el destino.
    if [ "$verificados" -eq 0 ] && [ -z "$fallos5" ]; then
        local mas_nueva
        mas_nueva="$(ls -1t "$base"/Diarios/*.json 2>/dev/null | head -1)"
        if [ -z "$mas_nueva" ]; then
            fallos5=" no hay ninguna diaria en el destino"
        elif ! r="$(verificar "$mas_nueva")"; then
            fallos5=" Diarios/$(basename "$mas_nueva") ($r)"
        fi
    fi
    if [ -n "$fallos5" ]; then
        anotar 5 "La copia en el destino se puede restaurar" no "Fallaron:$fallos5."
        return 1
    fi
    anotar 5 "La copia en el destino se puede restaurar" si "Releída desde la otra PC y verificada: se puede importar en el panel."

    podar "$base"
    return 0
}

# Deja los $DIARIOS diarios y los $SEMANALES semanales más nuevos que HAY en
# el destino. Ordena por la fecha del nombre, no por la hora del archivo.
BORRADOS=0
podar() {
    local base="$1" f
    BORRADOS=0
    for f in $(for f in "$base"/Diarios/[0-3][0-9]-[01][0-9]-20[0-9][0-9].json; do
                   [ -f "$f" ] || continue; b="$(basename "$f" .json)"; echo "${b:6:4}${b:3:2}${b:0:2}|$f"
               done | sort -r | tail -n +$((DIARIOS + 1)) | cut -d'|' -f2); do
        rm -f "$f" && BORRADOS=$((BORRADOS + 1))
    done
    local IFS=$'\n'
    for f in $(for f in "$base"/Semanales/Semana-*.json; do
                   [ -f "$f" ] || continue; b="$(basename "$f")"; echo "${b:10:4}${b:7:2}|$f"
               done | sort -r | tail -n +$((SEMANALES + 1)) | cut -d'|' -f2); do
        rm -f "$f" && BORRADOS=$((BORRADOS + 1))
    done
    # Restos de un intento cortado a la mitad.
    rm -f "$base"/Diarios/*.tmp "$base"/Semanales/*.tmp 2>/dev/null
    return 0
}

# ---------------------------------------------------------------------
# Avisos en la campanita del panel
# ---------------------------------------------------------------------
# Mismas reglas que el backend (notificacionesService.ts, desde la 1.10.0):
#   copia_externa          aviso normal: reemplaza al anterior y se quita al verlo.
#   copia_externa_fallida  alerta GRAVE: no se quita al verla; se cierra sola
#                          cuando una copia vuelve a salir bien (queda como
#                          resuelta por el sistema) o cuando alguien la marca
#                          como solucionada en el panel.
notificar() { # tipo titulo mensaje
    [ -n "$PRUEBA" ] && { echo "  (prueba: aviso al panel que se habría mandado: $2)"; return 0; }
    local usuario base sql
    usuario="$(valor_env POSTGRES_USER)"; base="$(valor_env POSTGRES_DB)"
    usuario="${usuario:-wifi_portal}"; base="${base:-wifi_portal}"
    if [ "$1" = "copia_externa_fallida" ]; then
        sql="INSERT INTO notificaciones (tipo, titulo, mensaje, gravedad) VALUES (:'tipo', :'titulo', :'mensaje', 'grave');"
    else
        sql="UPDATE notificaciones SET vigente = false, resuelta_at = now(), resuelta_como = 'sistema' WHERE tipo = 'copia_externa_fallida' AND vigente;
UPDATE notificaciones SET vigente = false WHERE tipo = 'copia_externa' AND vigente;
INSERT INTO notificaciones (tipo, titulo, mensaje, gravedad) VALUES (:'tipo', :'titulo', :'mensaje', 'info');"
    fi
    ( cd "$PROYECTO" && printf '%s\n' "$sql" \
        | docker compose exec -T postgres psql -U "$usuario" -d "$base" -q -v ON_ERROR_STOP=1 \
            -v tipo="$1" -v titulo="$2" -v mensaje="$3" >/dev/null 2>&1 ) || true
}

hay_aviso_de_fallo() {
    local usuario base
    usuario="$(valor_env POSTGRES_USER)"; base="$(valor_env POSTGRES_DB)"
    usuario="${usuario:-wifi_portal}"; base="${base:-wifi_portal}"
    [ "$( cd "$PROYECTO" && docker compose exec -T postgres psql -U "$usuario" -d "$base" -Atc \
        "SELECT count(*) FROM notificaciones WHERE tipo = 'copia_externa_fallida' AND vigente" </dev/null 2>/dev/null )" != "0" ]
}

# ---------------------------------------------------------------------
# Estado.txt y Registro.txt, en el destino y en el servidor
# ---------------------------------------------------------------------
escribir_estado() { # resultado detalle
    local texto ahora
    ahora="$(date '+%d/%m/%Y %H:%M')"
    texto="PORTALWIFI - Copia de seguridad fuera del servidor
=================================================
Última vez que corrió: $ahora
Resultado:             $1
$2

Comprobaciones:
$(echo -n "$COMPROBACIONES" | awk -F'|' '{ printf "  %s. [%s] %s\n     %s\n", $1, ($3 == "si" ? " OK " : "FALLÓ"), $2, $4 }')

Última copia buena:    $( [ -f "$ESTADO_DIR/ultima-buena" ] && date -d "@$(cat "$ESTADO_DIR/ultima-buena")" '+%d/%m/%Y %H:%M' || echo "todavía ninguna")
Se conservan:          $DIARIOS diarios y $SEMANALES semanales
Origen:                $ORIGEN (servidor $(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for (i = 1; i < NF; i++) if ($i == "src") print $(i + 1)}'))
"
    mkdir -p "$ESTADO_DIR"
    printf '%s' "$texto" > "$ESTADO_DIR/Estado.txt"
    echo "$ahora | $1 | $2" >> "$ESTADO_DIR/Registro.txt"
    tail -n 500 "$ESTADO_DIR/Registro.txt" > "$ESTADO_DIR/Registro.txt.n" && mv -f "$ESTADO_DIR/Registro.txt.n" "$ESTADO_DIR/Registro.txt"
    if { [ -n "$PRUEBA" ] || mountpoint -q "$PUNTO"; } && [ -d "$PUNTO/$DESTINO_CARPETA" ]; then
        # Windows lee mejor los .txt con fin de línea CRLF.
        sed 's/$/\r/' "$ESTADO_DIR/Estado.txt" > "$PUNTO/$DESTINO_CARPETA/Estado.txt" 2>/dev/null
        sed 's/$/\r/' "$ESTADO_DIR/Registro.txt" > "$PUNTO/$DESTINO_CARPETA/Registro.txt" 2>/dev/null
    fi
}

escribir_leeme() {
    local base="$PUNTO/$DESTINO_CARPETA"
    local ip
    ip="$(hostname -I 2>/dev/null | awk '{print $1}')"
    sed 's/$/\r/' > "$base/LEEME.txt" 2>/dev/null <<LEEME
=====================================================================
 PORTALWIFI - Copias de seguridad fuera del servidor
=====================================================================

Esta carpeta la llena sola el servidor de PORTALWIFI (${ip:-este servidor}), cada
2 horas de 07:05 a 23:05. Es la copia de las copias: si el disco del
servidor se daña, acá queda con qué restaurar.

NO BORRAR NI MOVER ARCHIVOS A MANO: el servidor ya deja solo lo que hay
que dejar.

LOS ARCHIVOS TIENEN CÉDULAS Y TELÉFONOS DE CLIENTES. Esta carpeta no
debería estar abierta a toda la oficina.


QUÉ HAY
--------

  Diarios\      Una copia por día, la última de ese día. Se conservan
                los $DIARIOS días más recientes.
                Ejemplo: 29-09-2026.json

  Semanales\    Una copia por semana ya cerrada (lunes a domingo), la
                última de esa semana. Se conservan las $SEMANALES más recientes.
                Ejemplo: Semana-39-2026 (21-09-2026 al 27-09-2026).json

  Estado.txt    Cómo salió la última vez, con las 5 comprobaciones.
  Registro.txt  Una línea por cada vez que corrió.


CÓMO SE COMPRUEBA CADA COPIA
------------------------------

  1. Hay una copia reciente en el servidor (menos de 26 horas).
  2. La copia del servidor se puede restaurar.
  3. Esta carpeta responde, deja escribir y tiene lugar.
  4. Cada archivo llegó entero: se relee desde acá y su huella tiene que
     ser igual a la del original.
  5. La copia que quedó acá se puede restaurar.

Si algo falla se reintenta 3 veces. Si pasan 24 horas sin una copia buena,
avisa la campanita del panel de PORTALWIFI.


CÓMO SE RESTAURA
------------------

  1. Entrar al panel de PORTALWIFI (https://${ip:-IP-DEL-SERVIDOR}).
  2. Acciones -> Respaldo -> Importar.
  3. Elegir el .json de Diarios (o de Semanales, si hace falta ir más atrás).

Si el servidor entero se perdió: primero reinstalar PORTALWIFI con
Instalador-SUSE (ver MANUAL.md), y después importar el .json.
LEEME
}

# ---------------------------------------------------------------------
cmd_copiar() {
    exec 9>/run/lock/portalwifi-copia-externa.lock
    flock -n 9 || { echo "Ya hay una copia en curso."; exit 0; }
    trap desmontar EXIT

    local n
    for n in $(seq 1 "$INTENTOS"); do
        echo "Intento $n de $INTENTOS"
        if intento; then
            mkdir -p "$ESTADO_DIR"; date +%s > "$ESTADO_DIR/ultima-buena"
            escribir_leeme
            local detalle="Copiados: $COPIADOS. Borrados por antigüedad: $BORRADOS.$( [ "$n" -gt 1 ] && echo " Salió en el intento $n de $INTENTOS." )"
            escribir_estado "BIEN" "$detalle"
            if [ "$COPIADOS" -gt 0 ] || hay_aviso_de_fallo; then
                notificar copia_externa "Copia fuera del servidor hecha" \
                    "Se llevaron $COPIADOS archivo(s) a $DESTINO_VISIBLE y pasaron las 5 comprobaciones. Quedan $(ls -1 "$PUNTO/$DESTINO_CARPETA"/Diarios/*.json 2>/dev/null | wc -l) diarios y $(ls -1 "$PUNTO/$DESTINO_CARPETA"/Semanales/*.json 2>/dev/null | wc -l) semanales."
            fi
            ok "Listo. $detalle"
            return 0
        fi
        desmontar
        [ "$n" -lt "$INTENTOS" ] && sleep 60
    done

    local fallo
    fallo="$(echo -n "$COMPROBACIONES" | awk -F'|' '$3 == "no" { print $2 ": " $4; exit }')"
    escribir_estado "FALLÓ ($INTENTOS intentos)" "$fallo"

    local ultima=0
    [ -f "$ESTADO_DIR/ultima-buena" ] && ultima="$(cat "$ESTADO_DIR/ultima-buena")"
    if [ $(( $(date +%s) - ultima )) -ge $(( HORAS_SIN_COPIA_PARA_AVISAR * 3600 )) ] && ! hay_aviso_de_fallo; then
        notificar copia_externa_fallida "Hace más de $HORAS_SIN_COPIA_PARA_AVISAR horas que no hay copia fuera del servidor" \
            "No se pudo llevar la copia de seguridad a $DESTINO_VISIBLE. Motivo: $fallo. Si la PC de destino está apagada, encenderla; se reintenta sola cada 2 horas. Detalle en el servidor: portalwifi-copia-externa estado"
    fi
    morir "No se pudo hacer la copia: $fallo"
}

# Escribe el archivo de configuración con los valores actuales.
escribir_conf() {
    mkdir -p "$(dirname "$CONF")"
    cat > "$CONF" <<CONFIG
# PORTALWIFI - adónde van las copias fuera del servidor
DESTINO_RECURSO="$DESTINO_RECURSO"
DESTINO_CARPETA="$DESTINO_CARPETA"
DESTINO_VISIBLE='$DESTINO_VISIBLE'
CREDENCIALES=$CREDENCIALES
DIARIOS=$DIARIOS
SEMANALES=$SEMANALES
PROYECTO=$PROYECTO
ENV_PORTALWIFI=$ENV_PORTALWIFI
CONFIG
}

cmd_configurar() {
    [ -t 0 ] || morir "Hay que correrlo desde una terminal: pide la contraseña."
    local usuario clave dominio carpeta actual=""
    echo ""
    # La carpeta compartida se escribe como en Windows (\\IP\recurso) y se
    # guarda como la entiende mount.cifs (//IP/recurso).
    [ -n "$DESTINO_RECURSO" ] && actual="$(printf '%s' "$DESTINO_RECURSO" | tr '/' '\\')"
    read -r -p "  Carpeta compartida de la otra PC (ej: \\\\192.168.1.20\\respaldos)${actual:+ [$actual]}: " carpeta
    carpeta="${carpeta:-$actual}"
    [ -n "$carpeta" ] || morir "Hace falta la carpeta compartida de destino."
    carpeta="$(printf '%s' "$carpeta" | tr '\\' '/')"
    while [ "${carpeta#/}" != "$carpeta" ]; do carpeta="${carpeta#/}"; done
    DESTINO_RECURSO="//$carpeta"
    DESTINO_VISIBLE="$(printf '%s' "$DESTINO_RECURSO/$DESTINO_CARPETA" | tr '/' '\\')"
    escribir_conf
    echo "  Carpeta de destino: $DESTINO_VISIBLE"
    read -r -p "  Usuario de la PC de destino: " usuario
    [ -n "$usuario" ] || morir "Hace falta el usuario de la PC de destino."
    read -r -s -p "  Contraseña (no se ve al escribir): " clave; echo ""
    read -r -p "  Dominio (Enter si no hay): " dominio
    mkdir -p "$(dirname "$CREDENCIALES")"
    ( umask 077
      { echo "username=$usuario"; echo "password=$clave"; [ -n "$dominio" ] && echo "domain=$dominio"; } > "$CREDENCIALES" )
    chmod 600 "$CREDENCIALES"
    cmd_probar
    systemctl enable --now portalwifi-copia-externa.timer >/dev/null 2>&1 \
        && ok "Encendida: corre sola cada 2 horas de 07:05 a 23:05. La primera, ahora: portalwifi-copia-externa copiar"
}

# Las unidades del sistema. El reloj queda instalado pero APAGADO hasta que
# se configure el usuario: sin él solo fallaría cada 2 horas.
cmd_instalar() {
    cat > /etc/systemd/system/portalwifi-copia-externa.service <<'UNIDAD'
[Unit]
Description=PORTALWIFI - copia las copias de seguridad fuera del servidor
After=docker.service network-online.target
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/portalwifi-copia-externa copiar
UNIDAD
    cat > /etc/systemd/system/portalwifi-copia-externa.timer <<'UNIDAD'
[Unit]
Description=PORTALWIFI - copia fuera del servidor cada 2 horas, de 07:05 a 23:05

[Timer]
OnCalendar=*-*-* 07/2:05:00
Persistent=true

[Install]
WantedBy=timers.target
UNIDAD
    [ -f "$CONF" ] || escribir_conf
    systemctl daemon-reload
    if [ -f "$CREDENCIALES" ] && [ -n "$DESTINO_RECURSO" ]; then
        systemctl enable --now portalwifi-copia-externa.timer >/dev/null 2>&1
        ok "Copia fuera del servidor: encendida ($DESTINO_VISIBLE)."
    else
        aviso "Copia fuera del servidor instalada pero apagada. Para encenderla: portalwifi-copia-externa configurar"
    fi
}

cmd_probar() {
    trap desmontar EXIT
    local r
    r="$(montar)" || morir "$r"
    mkdir -p "$PUNTO/$DESTINO_CARPETA/Diarios" "$PUNTO/$DESTINO_CARPETA/Semanales" 2>/dev/null \
        || morir "Se conectó, pero no deja crear carpetas en $DESTINO_VISIBLE."
    echo prueba > "$PUNTO/$DESTINO_CARPETA/.prueba-$$" 2>/dev/null && rm -f "$PUNTO/$DESTINO_CARPETA/.prueba-$$" \
        || morir "Se conectó, pero no deja escribir en $DESTINO_VISIBLE."
    escribir_leeme
    ok "La carpeta $DESTINO_VISIBLE responde y deja escribir."
}

cmd_estado() {
    [ -f "$ESTADO_DIR/Estado.txt" ] && cat "$ESTADO_DIR/Estado.txt" || echo "Todavía no corrió nunca."
    echo ""
    systemctl list-timers portalwifi-copia-externa.timer --no-pager 2>/dev/null | head -2
}

case "${1:-copiar}" in
    copiar)     cmd_copiar ;;
    configurar) cmd_configurar ;;
    instalar)   cmd_instalar ;;
    probar)     cmd_probar ;;
    estado)     cmd_estado ;;
    *) echo "Uso: portalwifi-copia-externa instalar | configurar | copiar | probar | estado"; exit 1 ;;
esac
