#!/bin/bash
# =====================================================================
# PORTALWIFI — Versiones: actualizar y volver atrás con un comando
# =====================================================================
# Se instala en el servidor como el comando "portalwifi".
#
#   portalwifi versiones                 qué versiones hay y cuál está en uso
#   portalwifi estado                    comprobación rápida del sistema
#   portalwifi actualizar ARCHIVO        instala una versión nueva (un .tar.gz
#                                      armado con "Publicar version.ps1")
#   portalwifi volver-atras              muestra las versiones instaladas, deja
#                                      elegir a cuál volver y pide confirmación
#   portalwifi volver-atras 1.8.0        vuelve a esa versión en particular
#   portalwifi volver-atras --con-datos  vuelve a la inmediatamente anterior y
#                                      además devuelve la base de datos a como
#                                      estaba antes de la actualización
#   portalwifi inicializar NOMBRE        (una sola vez) pasa la instalación
#                                      de siempre a este esquema
#
# CÓMO ESTÁ ARMADO
#
#   /opt/PORTALWIFI/sistema       → apunta a la versión en uso
#   /opt/PORTALWIFI/versiones/X   una carpeta por versión, completa
#   /opt/PORTALWIFI/compartido/   .env, certificado y registros: los mismos
#                               para todas las versiones
#
# Cada versión tiene su propia imagen del backend (portalwifi-backend:X), así
# que volver atrás no recompila nada: cambia el puntero y reinicia el backend
# y nginx. Tarda unos segundos.
#
# LOS DATOS
# La base de datos es UNA, compartida por todas las versiones: volver atrás
# NO borra clientes ni registros. Antes de cada actualización se guarda una
# copia de la base; "--con-datos" la restaura, pero entonces se pierde lo que
# pasó desde la actualización, y por eso pide confirmación escrita.
#
# SI LA ACTUALIZACIÓN FALLA
# Después de cambiar de versión se comprueba el sistema (salud del backend,
# panel y portal) durante hasta dos minutos. Si algo no responde, SOLO SE
# AVISA: no se vuelve atrás por su cuenta. Volver atrás es siempre una
# decisión de quien administra el sistema, con "portalwifi volver-atras".
#
# Si falla ANTES de cambiar (al compilar el panel o el backend, o al copiar
# la base), la versión en uso no se toca: la nueva se descarta y el sistema
# sigue como estaba.

set -uo pipefail

BASE="/opt/PORTALWIFI"
VERSIONES="$BASE/versiones"
COMPARTIDO="$BASE/compartido"
ACTUAL="$BASE/sistema"
HISTORIAL="$VERSIONES/historial.log"
RESPALDOS="/var/lib/portalwifi/respaldos"
CONSERVAR=3        # versiones que se guardan, además de la actual y la anterior

if [ -t 1 ]; then
    VERDE=$'\033[32m'; AMARILLO=$'\033[33m'; ROJO=$'\033[31m'; GRIS=$'\033[90m'; CIAN=$'\033[36m'; FIN=$'\033[0m'
else
    VERDE=""; AMARILLO=""; ROJO=""; GRIS=""; CIAN=""; FIN=""
fi
ok()    { echo "${VERDE}  $*${FIN}"; }
aviso() { echo "${AMARILLO}  $*${FIN}"; }
info()  { echo "${GRIS}  $*${FIN}"; }
morir() { echo "${ROJO}  $*${FIN}"; exit 1; }

[ "$(id -u)" = "0" ] || morir "Hay que correrlo como root."

# Una sola operación a la vez: dos actualizaciones al mismo tiempo dejarían
# el puntero apuntando a cualquier lado.
exec 9>/run/portalwifi-versiones.lock
flock -n 9 || morir "Ya hay otra operación de versiones en curso."

version_actual() {
    [ -L "$ACTUAL" ] && basename "$(readlink "$ACTUAL")"
}

valor_env() {
    grep -m1 "^$1=" "$COMPARTIDO/.env" 2>/dev/null | cut -d= -f2-
}

registrar() {
    # fecha | evento | versión nueva | versión anterior | copia de la base
    printf '%s|%s|%s|%s|%s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$1" "$2" "${3:-}" "${4:-}" >> "$HISTORIAL"
}

# La versión anterior: la que estaba en uso antes de llegar a la actual.
version_anterior() {
    local actual; actual="$(version_actual)"
    awk -F'|' -v a="$actual" '$3 == a && $4 != "" { ant = $4 } END { print ant }' "$HISTORIAL" 2>/dev/null
}

salud() {
    local https http i
    https="$(valor_env HTTPS_PORT)"; https="${https:-443}"
    http="$(valor_env HTTP_PORT)"; http="${http:-80}"
    for i in $(seq 1 60); do
        if curl -sk --max-time 5 "https://localhost:$https/api/health" 2>/dev/null | grep -q '"status":"ok"' \
            && [ "$(curl -sk -o /dev/null -w '%{http_code}' --max-time 5 "https://localhost:$https/")" = "200" ] \
            && [ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "http://localhost:$http/portal/")" = "200" ]; then
            return 0
        fi
        sleep 2
    done
    return 1
}

# Lo que no es de una versión sino del sistema se enlaza a "compartido".
enlazar_compartido() {
    local dir="$1"
    ln -sfn "$COMPARTIDO/.env" "$dir/.env"
    rm -rf "$dir/nginx/ssl";  ln -sfn "$COMPARTIDO/ssl"  "$dir/nginx/ssl"
    rm -rf "$dir/Logs";       ln -sfn "$COMPARTIDO/Logs" "$dir/Logs"
    # Cada versión usa su propia imagen del backend. Va en un archivo aparte
    # (que docker compose lee solo) para no tocar el docker-compose.yml, que
    # es el mismo que se usa en Windows.
    cat > "$dir/docker-compose.override.yml" <<EOF
# Generado por "portalwifi": la imagen del backend de ESTA versión.
services:
  backend:
    image: portalwifi-backend:$(basename "$dir")
EOF
}

# Cambia el puntero y reinicia lo que usa archivos de la versión.
#
# --force-recreate hace falta: los contenedores montan carpetas de la versión
# (panel, portal, migraciones) y, como la ruta escrita en el docker-compose
# no cambia (/opt/PORTALWIFI/sistema/...), docker compose no se daría cuenta
# solo de que tiene que recrearlos.
cambiar_a() {
    local version="$1"
    ln -sfn "versiones/$version" "$ACTUAL"
    ( cd "$ACTUAL" && docker compose up -d --force-recreate backend nginx >/dev/null 2>&1 && docker compose up -d >/dev/null 2>&1 )
    # Los ayudantes del sistema (redirección del portal, copia de registros)
    # se toman de la versión en uso.
    [ -f "$ACTUAL/scripts/redireccion-portal.sh" ] && install -m 755 "$ACTUAL/scripts/redireccion-portal.sh" /usr/local/sbin/portalwifi-redireccion-portal
    [ -f "$ACTUAL/scripts/copia-registros.sh" ]    && install -m 755 "$ACTUAL/scripts/copia-registros.sh"    /usr/local/sbin/portalwifi-copia-registros
    [ -f "$ACTUAL/scripts/monitoreo-errores.sh" ]  && install -m 755 "$ACTUAL/scripts/monitoreo-errores.sh"  /usr/local/sbin/portalwifi-monitoreo
    systemctl restart portalwifi-redireccion-portal 2>/dev/null || true
}

copia_de_la_base() {
    local destino="$RESPALDOS/antes-de-$1-$(date +%Y%m%d-%H%M%S).sql"
    mkdir -p "$RESPALDOS"; chmod 700 "$RESPALDOS"
    local usuario base
    usuario="$(valor_env POSTGRES_USER)"; base="$(valor_env POSTGRES_DB)"
    ( cd "$ACTUAL" && docker compose exec -T postgres pg_dump -U "${usuario:-wifi_portal}" -d "${base:-wifi_portal}" --no-owner --no-acl </dev/null ) > "$destino" 2>/dev/null
    chmod 600 "$destino"
    tail -n 5 "$destino" | grep -q "PostgreSQL database dump complete" || { rm -f "$destino"; return 1; }
    echo "$destino"
}

podar() {
    local actual anterior n=0 v
    actual="$(version_actual)"; anterior="$(version_anterior)"
    for v in $(ls -1t "$VERSIONES" 2>/dev/null); do
        [ -d "$VERSIONES/$v" ] || continue
        [ "$v" = "$actual" ] || [ "$v" = "$anterior" ] && continue
        n=$((n + 1))
        if [ "$n" -gt "$CONSERVAR" ]; then
            rm -rf "${VERSIONES:?}/$v"
            docker rmi "portalwifi-backend:$v" >/dev/null 2>&1 || true
            info "Versión vieja borrada: $v"
        fi
    done
}

# ---------------------------------------------------------------------
cmd_versiones() {
    local actual anterior v marca
    actual="$(version_actual)"; anterior="$(version_anterior)"
    echo ""
    echo "  Versiones de PORTALWIFI en este servidor:"
    for v in $(ls -1t "$VERSIONES" 2>/dev/null); do
        [ -d "$VERSIONES/$v" ] || continue
        marca="   "
        [ "$v" = "$actual" ] && marca="${VERDE}>> ${FIN}"
        printf '  %s%-28s instalada %s%s\n' "$marca" "$v" "$(date -r "$VERSIONES/$v" '+%d/%m/%Y %H:%M')" \
            "$( [ "$v" = "$actual" ] && echo "   EN USO" )$( [ "$v" = "$anterior" ] && echo "   (anterior)" )"
    done
    echo ""
    echo "  Últimos movimientos:"
    tail -n 5 "$HISTORIAL" 2>/dev/null | awk -F'|' '{ printf "    %s  %-12s %s%s\n", $1, $2, $3, ($4 != "" ? "  (venía de " $4 ")" : "") }'
    echo ""
}

cmd_estado() {
    local actual; actual="$(version_actual)"
    echo "  Versión en uso: ${actual:-(sin esquema de versiones)}"
    ( cd "$ACTUAL" && docker compose ps --format "  {{.Service}}: {{.Status}}" )
    if salud; then ok "El sistema responde bien (backend, panel y portal)."; else aviso "El sistema NO responde bien."; fi
}

cmd_inicializar() {
    local nombre="${1:-}"
    [ -n "$nombre" ] || morir "Uso: portalwifi inicializar NOMBRE"
    [ -L "$ACTUAL" ] && morir "Ya está inicializado (sistema ya es un puntero)."
    [ -d "$ACTUAL" ] || morir "No existe $ACTUAL"
    echo "  Pasando la instalación actual al esquema de versiones como \"$nombre\"..."
    mkdir -p "$VERSIONES" "$COMPARTIDO"
    [ -e "$COMPARTIDO/.env" ] || mv "$ACTUAL/.env" "$COMPARTIDO/.env"
    [ -e "$COMPARTIDO/ssl" ]  || mv "$ACTUAL/nginx/ssl" "$COMPARTIDO/ssl"
    [ -e "$COMPARTIDO/Logs" ] || { [ -d "$ACTUAL/Logs" ] && mv "$ACTUAL/Logs" "$COMPARTIDO/Logs" || mkdir -p "$COMPARTIDO/Logs"; }
    mv "$ACTUAL" "$VERSIONES/$nombre"
    enlazar_compartido "$VERSIONES/$nombre"
    docker tag portalwifi-backend:latest "portalwifi-backend:$nombre" 2>/dev/null \
        || docker tag "$(docker inspect -f '{{.Image}}' portalwifi-backend-1)" "portalwifi-backend:$nombre"
    cambiar_a "$nombre"
    if salud; then
        registrar inicializar "$nombre"
        ok "Listo: la instalación actual ahora es la versión \"$nombre\"."
    else
        aviso "Se inicializó, pero el sistema no responde bien. Revisá: portalwifi estado"
        exit 1
    fi
}

cmd_actualizar() {
    local archivo="${1:-}" tmp version anterior copia
    [ -f "$archivo" ] || morir "Uso: portalwifi actualizar ARCHIVO.tar.gz"
    [ -L "$ACTUAL" ] || morir "Primero: portalwifi inicializar NOMBRE"
    anterior="$(version_actual)"

    tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' RETURN
    tar -xzf "$archivo" -C "$tmp" || morir "El archivo no es un paquete válido."
    [ -f "$tmp/portalwifi/backend/package.json" ] || morir "El paquete no trae portalwifi/backend/package.json."
    version="$(node -e 'console.log(require(process.argv[1]).version)' "$tmp/portalwifi/backend/package.json" 2>/dev/null)"
    [ -n "$version" ] || morir "No pude leer la versión del paquete."
    [ "$version" = "$anterior" ] && morir "La versión $version ya es la que está en uso."
    [ -d "$VERSIONES/$version" ] && morir "Ya existe la versión $version. Para volver a ella: portalwifi volver-atras $version"

    echo ""
    echo "  ${CIAN}Actualizando de $anterior a $version${FIN}"
    info "1/5  Preparando la versión (el sistema sigue funcionando mientras tanto)..."
    mv "$tmp/portalwifi" "$VERSIONES/$version"
    enlazar_compartido "$VERSIONES/$version"
    chmod +x "$VERSIONES/$version"/*.sh "$VERSIONES/$version"/scripts/*.sh 2>/dev/null || true

    info "2/5  Compilando el panel..."
    if ! ( cd "$VERSIONES/$version/frontend" && npm ci --no-audit --no-fund >/tmp/portalwifi-actualizar.log 2>&1 && npm run build >>/tmp/portalwifi-actualizar.log 2>&1 ); then
        rm -rf "${VERSIONES:?}/$version"
        morir "Falló la compilación del panel. No se cambió nada. Detalle: /tmp/portalwifi-actualizar.log"
    fi
    rm -rf "$VERSIONES/$version/frontend/node_modules"

    info "3/5  Compilando el backend..."
    if ! ( cd "$VERSIONES/$version" && docker compose build backend >>/tmp/portalwifi-actualizar.log 2>&1 ); then
        rm -rf "${VERSIONES:?}/$version"
        morir "Falló la compilación del backend. No se cambió nada. Detalle: /tmp/portalwifi-actualizar.log"
    fi

    info "4/5  Copia de la base de datos..."
    copia="$(copia_de_la_base "$version")" || morir "No se pudo copiar la base: no se actualiza. No se cambió nada."
    info "     $copia"

    info "5/5  Cambiando a la versión nueva y comprobando (hasta 2 minutos)..."
    cambiar_a "$version"
    # Se registra siempre, responda o no: así "portalwifi volver-atras" sabe a
    # qué versión volver.
    registrar actualizar "$version" "$anterior" "$copia"
    if salud; then
        podar
        ok "Listo: PORTALWIFI está en la versión $version."
        info "Si algo no anda: portalwifi volver-atras"
    else
        # NO se vuelve atrás solo: esa decisión es de quien administra.
        echo ""
        aviso "ATENCIÓN: la versión $version quedó instalada pero NO responde bien"
        aviso "(el backend, el panel o el portal no contestaron en 2 minutos)."
        aviso "No se volvió atrás automáticamente. Para revisar:"
        aviso "    portalwifi estado"
        aviso "    cd /opt/PORTALWIFI/sistema && docker compose logs --tail 100 backend"
        aviso "Para volver a $anterior:"
        aviso "    portalwifi volver-atras"
        exit 1
    fi
}

# Menú para elegir a qué versión volver. Muestra las instaladas (menos la que
# está en uso), de la más nueva a la más vieja, y marca la anterior, que es
# la que se propone si solo se aprieta Enter.
elegir_version() {
    local actual anterior v i=0 sugerido=1 eleccion
    local -a opciones=()
    actual="$(version_actual)"; anterior="$(version_anterior)"
    for v in $(ls -1t "$VERSIONES" 2>/dev/null); do
        [ -d "$VERSIONES/$v" ] || continue
        [ "$v" = "$actual" ] && continue
        opciones+=("$v")
    done
    [ "${#opciones[@]}" -gt 0 ] || morir "No hay otras versiones instaladas. Ver: portalwifi versiones"

    echo "" >&2
    echo "  Versión en uso: ${VERDE}$actual${FIN}" >&2
    echo "  ¿A cuál querés volver?" >&2
    for v in "${opciones[@]}"; do
        i=$((i + 1))
        [ "$v" = "$anterior" ] && sugerido=$i
        printf '    %d) %-28s instalada %s%s\n' "$i" "$v" "$(date -r "$VERSIONES/$v" '+%d/%m/%Y %H:%M')" \
            "$( [ "$v" = "$anterior" ] && echo "   (la anterior)" )" >&2
    done
    echo "    0) cancelar" >&2
    while true; do
        read -r -p "  Número [$sugerido]: " eleccion || eleccion=0
        eleccion="${eleccion:-$sugerido}"
        case "$eleccion" in
            0) echo "  Cancelado: no se cambió nada." >&2; exit 0 ;;
            ''|*[!0-9]*) echo "    Escribí un número de la lista." >&2 ;;
            *) if [ "$eleccion" -le "${#opciones[@]}" ]; then echo "${opciones[$((eleccion - 1))]}"; return; fi
               echo "    Escribí un número de la lista." >&2 ;;
        esac
    done
}

cmd_volver_atras() {
    local destino="" con_datos=0 actual copia arg eligio=0 r
    for arg in "$@"; do
        case "$arg" in
            --con-datos) con_datos=1 ;;
            *) destino="$arg" ;;
        esac
    done
    actual="$(version_actual)"
    if [ -z "$destino" ]; then
        if [ -t 0 ] && [ "$con_datos" = "0" ]; then
            # El menú corre en un subshell: su "exit" no llega acá. Error →
            # código distinto de 0; cancelar → nada impreso.
            destino="$(elegir_version)" || exit 1
            [ -n "$destino" ] || exit 0
            eligio=1
        else
            # Sin nadie que elija (desde otro script) o con --con-datos,
            # que solo sirve para la anterior: la anterior.
            destino="$(version_anterior)"
        fi
    fi
    [ -n "$destino" ] || morir "No hay una versión anterior registrada. Ver: portalwifi versiones"
    [ -d "$VERSIONES/$destino" ] || morir "No existe la versión $destino. Ver: portalwifi versiones"
    [ "$destino" = "$actual" ] && morir "La versión $destino ya es la que está en uso."

    # La copia de la base que se guarda al actualizar es la de justo antes de
    # instalar la versión EN USO: sirve para volver a la inmediatamente
    # anterior, no a una más vieja (a esa la base nunca la vio así).
    if [ "$con_datos" = "1" ] && [ "$destino" != "$(version_anterior)" ]; then
        morir "--con-datos solo sirve para volver a la versión inmediatamente anterior ($(version_anterior)). Para $destino, volvé sin --con-datos."
    fi

    if [ "$eligio" = "1" ] && [ "$con_datos" = "0" ]; then
        read -r -p "  ¿Volver de $actual a $destino? [s/N]: " r || r=""
        case "$r" in [sS]|[sS][iI]) ;; *) echo "  Cancelado: no se cambió nada."; exit 0 ;; esac
    fi

    if [ "$con_datos" = "1" ]; then
        copia="$(awk -F'|' -v a="$actual" '$2 == "actualizar" && $3 == a { c = $5 } END { print c }' "$HISTORIAL")"
        [ -f "$copia" ] || morir "No encuentro la copia de la base tomada al instalar $actual."
        echo ""
        aviso "La base de datos va a volver a como estaba el $(date -r "$copia" '+%d/%m/%Y a las %H:%M')."
        aviso "SE PIERDE todo lo que pasó desde entonces: clientes nuevos, sesiones, cambios."
        read -r -p "  Escribí RESTAURAR para confirmar: " r || true
        [ "$r" = "RESTAURAR" ] || morir "No se confirmó: no se hizo nada."
    fi

    echo "  Volviendo de $actual a $destino..."
    cambiar_a "$destino"
    if [ "$con_datos" = "1" ]; then
        local usuario base
        usuario="$(valor_env POSTGRES_USER)"; base="$(valor_env POSTGRES_DB)"; usuario="${usuario:-wifi_portal}"; base="${base:-wifi_portal}"
        ( cd "$ACTUAL" && docker compose stop backend >/dev/null 2>&1
          docker compose exec -T postgres psql -U "$usuario" -d "$base" -v ON_ERROR_STOP=1 -q \
              -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public;" </dev/null >/dev/null
          docker compose cp "$copia" postgres:/tmp/restaurar.sql >/dev/null
          docker compose exec -T postgres psql -U "$usuario" -d "$base" -v ON_ERROR_STOP=1 -q -f /tmp/restaurar.sql </dev/null >/dev/null
          docker compose exec -T postgres rm -f /tmp/restaurar.sql </dev/null
          docker compose up -d backend >/dev/null 2>&1 ) || morir "Falló la restauración de la base. Revisá: portalwifi estado"
    fi
    if salud; then
        registrar volver-atras "$destino" "$actual" "$( [ "$con_datos" = "1" ] && echo "$copia" )"
        ok "Listo: PORTALWIFI está en la versión $destino$( [ "$con_datos" = "1" ] && echo ", con la base restaurada" )."
    else
        aviso "Se cambió a $destino, pero el sistema no responde bien. Revisá: portalwifi estado"
        exit 1
    fi
}

case "${1:-versiones}" in
    versiones)    cmd_versiones ;;
    estado)       cmd_estado ;;
    inicializar)  shift; cmd_inicializar "$@" ;;
    actualizar)   shift; cmd_actualizar "$@" ;;
    volver-atras) shift; cmd_volver_atras "$@" ;;
    *) echo "Uso: portalwifi versiones | estado | actualizar ARCHIVO | volver-atras [VERSION] [--con-datos]"; exit 1 ;;
esac
