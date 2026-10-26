#!/usr/bin/env bash
# =====================================================================
# PORTALWIFI — Instalador para openSUSE Leap (15.6 / 16.0) y SUSE Linux
#            Enterprise Server 15
# =====================================================================
# openSUSE Leap es la versión LIBRE de SUSE: no necesita licencia ni
# registro, y todo lo que hace falta (Docker, docker compose, Node.js) está
# en sus repositorios normales. En SUSE Linux Enterprise, en cambio, el
# servidor tiene que estar registrado. El script detecta cuál es y actúa en
# consecuencia.
#
# Instala el sistema Y restaura los datos que venían en el paquete: los
# clientes, sus teléfonos, sus equipos, el historial de conexiones, la
# auditoría, la configuración y la publicidad.
#
# El servidor queda como estaba la PC de donde salió el paquete, no de cero.
#
# Uso:
#   1. Copiar la carpeta PORTALWIFI completa al servidor.
#   2. cd PORTALWIFI
#   3. bash instalar.sh
#      (con "bash" delante: un pendrive formateado en Windows no guarda
#      el permiso de ejecución, y "./instalar.sh" daría "Permiso denegado")
#
# Es seguro correrlo más de una vez: no reinstala lo que ya está, no pisa un
# .env ni un certificado que ya existan, y no toca la base de datos si ya
# tiene información adentro (pregunta antes, y hay que escribir una palabra
# para confirmar).
#
# SOBRE LA SALIDA EN PANTALLA
# Los comandos ruidosos (zypper, npm, docker build, psql) escriben cientos de
# líneas que no le dicen nada a quien instala, y mezclan avisos normales con
# errores reales. Acá su salida va a un archivo de registro y solo se muestra
# si el paso falla. El registro completo queda guardado por si hay que
# revisar algo.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# El proyecto puede estar en dos lugares:
#   sistema/     -> paquete listo para instalar (lo normal)
#   ../portalwifi/ -> repositorio de desarrollo, para probar el script
if [ -d "$SCRIPT_DIR/sistema" ]; then
    PROYECTO_DIR="$(cd "$SCRIPT_DIR/sistema" && pwd)"
elif [ -d "$SCRIPT_DIR/../portalwifi" ]; then
    PROYECTO_DIR="$(cd "$SCRIPT_DIR/../portalwifi" && pwd)"
else
    echo "ERROR: no encontré los archivos del sistema."
    echo "Esperaba 'sistema/' junto a este script, o 'portalwifi/' al lado."
    exit 1
fi

DATOS_DIR="$SCRIPT_DIR/datos"
DUMP="$DATOS_DIR/base-de-datos.sql"
PUBLICIDAD="$DATOS_DIR/publicidad.tar"
MANIFIESTO="$DATOS_DIR/MANIFIESTO.txt"

REGISTRO="/tmp/portalwifi-instalacion-$(date +%Y%m%d-%H%M%S).log"

TOTAL_PASOS=12
ANCHO=58

# Dónde van a vivir las copias de seguridad automáticas. FUERA de la carpeta
# del sistema a propósito: así reinstalar o borrar PORTALWIFI no se lleva
# puestos los respaldos.
RESPALDOS_POR_DEFECTO="/var/lib/portalwifi/respaldos"

# --------------------------------------------------------------------
# Presentación
# --------------------------------------------------------------------
# Largo VISIBLE de un texto. No se usa ${#cadena} porque cuenta caracteres
# solo si el locale es UTF-8; si no, cuenta bytes y las etiquetas con acentos
# ("Configuración") quedan desalineadas respecto de las que no los tienen.
longitud() {
    local bytes cont
    bytes=$(printf '%s' "$1" | LC_ALL=C wc -c)
    cont=$(printf '%s' "$1" | LC_ALL=C tr -dc '\200-\277' | LC_ALL=C wc -c)
    echo $(( bytes - cont ))
}

if [ -t 1 ]; then
    VERDE=$'\033[32m'; AMARILLO=$'\033[33m'; ROJO=$'\033[31m'
    GRIS=$'\033[90m'; CIAN=$'\033[36m'; FIN=$'\033[0m'
else
    VERDE=""; AMARILLO=""; ROJO=""; GRIS=""; CIAN=""; FIN=""
fi

linea() { printf '%*s\n' "$ANCHO" '' | tr ' ' "${1:-=}"; }

titulo() {
    echo ""
    linea "="
    echo "  $1"
    linea "="
    echo ""
}

paso() {
    local etiqueta="  [$1/$TOTAL_PASOS] $2 "
    local relleno=$(( ANCHO - 14 - $(longitud "$etiqueta") ))
    [ $relleno -lt 3 ] && relleno=3
    printf '%s%s ' "$etiqueta" "$(printf '%*s' "$relleno" '' | tr ' ' '.')"
}

resultado()          { echo "${VERDE}$1${FIN}"; }
resultado_amarillo() { echo "${AMARILLO}$1${FIN}"; }
resultado_rojo()     { echo "${ROJO}$1${FIN}"; }
detalle()            { echo "${GRIS}          $1${FIN}"; }
detalle_amarillo()   { echo "${AMARILLO}          $1${FIN}"; }
detalle_verde()      { echo "${VERDE}          $1${FIN}"; }

fila() {
    local izq="  $1 "
    local relleno=$(( 24 - $(longitud "$izq") ))
    [ $relleno -lt 3 ] && relleno=3
    printf '%s%s %s\n' "$izq" "$(printf '%*s' "$relleno" '' | tr ' ' '.')" "$2"
}

abortar() {
    echo ""
    linea "="
    echo "${ROJO}  NO SE PUDO COMPLETAR LA INSTALACIÓN${FIN}"
    linea "-"
    echo "${ROJO}  $1${FIN}"
    echo ""
    echo "${ROJO}  Últimas líneas del registro:${FIN}"
    tail -n 15 "$REGISTRO" 2>/dev/null | sed 's/^/    /'
    echo ""
    echo "  Registro completo: $REGISTRO"
    linea "="
    exit 1
}

# La entrada estándar se cierra (</dev/null) a propósito, acá y en
# correr_con_reintentos. Varios de estos comandos —docker compose exec sobre
# todo— leen la entrada aunque no la necesiten, y la entrada del instalador
# son las respuestas de la persona: se tragaban lo que se hubiera escrito por
# adelantado. En una prueba sobre Leap 16.0, el chown del paso 11 se comió la
# respuesta a una pregunta posterior, que así nunca llegó.
correr() {
    local descripcion="$1"; shift
    if ! "$@" </dev/null >>"$REGISTRO" 2>&1; then
        resultado_rojo "FALLÓ"
        abortar "$descripcion"
    fi
}

# Igual que correr, pero para lo que baja cosas de internet (imágenes de
# Docker, librerías de npm): lo intenta hasta 3 veces antes de rendirse.
#
# Un corte de red de unos segundos es normal, y sin esto tira abajo la
# instalación entera a los 10 minutos de haber empezado. Pasó en la prueba
# sobre Leap 16.0: "TLS handshake timeout" bajando la imagen de Postgres.
correr_con_reintentos() {
    local descripcion="$1"; shift
    local intento
    for intento in 1 2 3; do
        if "$@" </dev/null >>"$REGISTRO" 2>&1; then
            return 0
        fi
        if [ "$intento" -lt 3 ]; then
            echo "--- Intento $intento de 3 falló; se reintenta en 15 s ---" >>"$REGISTRO"
            detalle_amarillo "Falló una descarga (intento $intento de 3). Reintentando en 15 s..."
            sleep 15
        fi
    done
    resultado_rojo "FALLÓ"
    abortar "$descripcion
  Se intentó 3 veces. Suele ser la conexión a internet: revisala y volvé
  a correr el instalador, que retoma donde quedó."
}

# --------------------------------------------------------------------
# Preguntas
# --------------------------------------------------------------------
# Todas devuelven el valor por la salida estándar, así que los textos que ve
# la persona van a la salida de errores: si no, se mezclarían con el valor.
#
# El `|| true` está porque el script corre con `set -e` y `read` devuelve
# error al llegar al final de la entrada; sin eso, la instalación se cortaría
# sola en la primera pregunta.

preguntar() {
    local etiqueta="$1" porDefecto="${2:-}" respuesta
    read -r -p "  $etiqueta [$porDefecto]: " respuesta || true
    echo "${respuesta:-$porDefecto}"
}

preguntar_opcional() {
    local etiqueta="$1" respuesta
    read -r -p "  $etiqueta: " respuesta || true
    echo "$respuesta"
}

preguntar_numero() {
    local etiqueta="$1" porDefecto="$2" respuesta
    while true; do
        read -r -p "  $etiqueta [$porDefecto]: " respuesta || true
        respuesta="${respuesta:-$porDefecto}"
        case "$respuesta" in
            ''|*[!0-9]*) echo "    Tiene que ser un número." >&2 ;;
            *) echo "$respuesta"; return ;;
        esac
    done
}

# El segundo argumento es el largo mínimo (8 si no se indica).
preguntar_clave() {
    local etiqueta="$1" minimo="${2:-8}" primera segunda
    while true; do
        read -r -s -p "  $etiqueta: " primera || true; echo "" >&2
        if [ "${#primera}" -lt "$minimo" ]; then
            echo "    Muy corta: usá al menos $minimo caracteres." >&2
            continue
        fi
        # $ y ` tienen significado especial en el archivo de configuración de
        # Docker y romperían el arranque de forma difícil de diagnosticar.
        case "$primera" in
            *'$'*|*'`'*) echo "    No uses \$ ni \` (rompen la configuración)." >&2; continue ;;
        esac
        read -r -s -p "  Repetila para confirmar: " segunda || true; echo "" >&2
        if [ "$primera" = "$segunda" ]; then
            echo "$primera"
            return
        fi
        echo "    No coinciden, probá de nuevo." >&2
    done
}

preguntar_si_no() {
    local etiqueta="$1" porDefecto="${2:-s}" respuesta
    while true; do
        if [ "$porDefecto" = "s" ]; then
            read -r -p "  $etiqueta [S/n]: " respuesta || true
        else
            read -r -p "  $etiqueta [s/N]: " respuesta || true
        fi
        respuesta="${respuesta:-$porDefecto}"
        case "$respuesta" in
            [sS]|[sS][iI]) return 0 ;;
            [nN]|[nN][oO]) return 1 ;;
            *) echo "    Respondé s o n." >&2 ;;
        esac
    done
}

# Confirmación fuerte: hay que ESCRIBIR la palabra. Apretar Enter por
# costumbre no alcanza cuando lo que sigue borra datos de clientes.
confirmar_escribiendo() {
    local palabra="$1" respuesta
    read -r -p "  Escribí ${palabra} para confirmar: " respuesta || true
    [ "$respuesta" = "$palabra" ]
}

generar_secreto() {
    local largo="${1:-32}"
    if command -v openssl &> /dev/null; then
        openssl rand -hex "$largo" | cut -c1-"$largo"
    else
        LC_ALL=C tr -dc 'A-Za-z0-9' < /dev/urandom | head -c "$largo"
    fi
}

# Cambia el valor de una clave del .env.
#
# No se usa sed a propósito: en su reemplazo, "&" significa "lo que
# encontré" y "|" corta la expresión. Una contraseña con cualquiera de los
# dos (perfectamente válida) quedaba guardada mal o rompía el comando. Acá
# el valor viaja por una variable de entorno y awk lo escribe tal cual.
poner_en_env() {
    local temporal
    temporal="$(mktemp)"
    CLAVE_ENV="$1" VALOR_ENV="$2" awk '
        BEGIN { k = ENVIRON["CLAVE_ENV"]; v = ENVIRON["VALOR_ENV"]; hecho = 0 }
        index($0, k "=") == 1 { print k "=" v; hecho = 1; next }
        { print }
        END { if (!hecho) print k "=" v }
    ' .env > "$temporal" && cat "$temporal" > .env
    rm -f "$temporal"
}

esperar_tecla() {
    echo ""
    if [ -t 0 ]; then
        read -r -n1 -p "  ${CIAN}Presioná cualquier tecla para cerrar...${FIN}" _ || true
        echo ""
    fi
}

# --------------------------------------------------------------------
# sudo
# --------------------------------------------------------------------
# En openSUSE es común trabajar directamente como root (con "su -"), y en
# una instalación mínima sudo puede ni estar. Como root, "sudo" no hace
# falta: se reemplaza por una función que ejecuta el comando tal cual. Así
# el resto del script no tiene que preguntar a cada rato quién lo corre.
ES_ROOT=0
[ "$(id -u)" = "0" ] && ES_ROOT=1
if [ "$ES_ROOT" = "1" ]; then
    sudo() { "$@"; }
elif ! command -v sudo >/dev/null 2>&1; then
    echo "ERROR: no está instalado sudo y no estás como root."
    echo "Entrá como root (su -) y volvé a correr este script."
    exit 1
fi

# --------------------------------------------------------------------
# IP del servidor
# --------------------------------------------------------------------
# Se usa para el certificado HTTPS y para decirle a UniFi a dónde mandar a
# los invitados, así que si sale vacía el daño es silencioso: el certificado
# se genera sin la IP y el portal cautivo queda apuntando a la nada.
#
# "hostname -I" es lo habitual, pero en openSUSE el comando hostname viene
# en un paquete aparte que una instalación mínima NO trae (comprobado en
# Leap 15.6 y 16.0). Se prueba primero la ruta por defecto, que dice qué IP
# usa el servidor para salir, y hostname queda de respaldo.
obtener_ip() {
    local ip=""
    if command -v ip >/dev/null 2>&1; then
        ip="$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for (i=1; i<NF; i++) if ($i == "src") {print $(i+1); exit}}')"
    fi
    if [ -z "$ip" ] && command -v hostname >/dev/null 2>&1; then
        ip="$(hostname -I 2>/dev/null | awk '{print $1}')"
    fi
    # Sin ruta por defecto (servidor sin salida a internet todavía): la
    # primera IP de la red local que tenga la máquina.
    if [ -z "$ip" ] && command -v ip >/dev/null 2>&1; then
        ip="$(ip -4 -o addr show scope global 2>/dev/null | awk '{sub(/\/.*/, "", $4); print $4; exit}')"
    fi
    echo "$ip"
}

# --------------------------------------------------------------------
# Puertos ocupados
# --------------------------------------------------------------------
# Devuelve el nombre del programa que escucha en ese puerto TCP, o nada si
# está libre. "docker-proxy" no cuenta: es el propio PORTALWIFI, en una
# segunda corrida del instalador.
#
# Existe porque el servidor puede tener OTRAS aplicaciones: en el de
# la empresa, un Apache ya ocupaba el puerto 80 con varias aplicaciones de
# la empresa. Sin esto, la instalación llegaba hasta el paso 10 y moría con
# "port is already allocated" después de 15 minutos de descargas.
quien_usa_puerto() {
    command -v ss >/dev/null 2>&1 || return 0
    ss -H -tlnp "sport = :$1" 2>/dev/null \
        | grep -o 'users:(("[^"]*"' | cut -d'"' -f2 | grep -vx 'docker-proxy' | head -1 || true
}

# --------------------------------------------------------------------
# SELinux
# --------------------------------------------------------------------
# openSUSE Leap 16 trae SELinux ACTIVO de fábrica (Leap 15 usaba AppArmor),
# y el Docker de openSUSE viene configurado con "selinux-enabled": true en
# /etc/docker/daemon.json (comprobado en los dos).
#
# Con esa combinación, los contenedores NO pueden leer ni escribir las
# carpetas del servidor que se les montan, salvo que estén etiquetadas para
# contenedores. El síntoma no apunta a la causa: nginx arranca y muere con
# "Permission denied" leyendo su propia configuración, y el backend no puede
# escribir los respaldos ni los logs.
#
# Se lee /sys/fs/selinux/enforce directamente, y no con getenforce, porque
# esa herramienta tampoco viene siempre instalada.
selinux_activo() {
    [ -r /sys/fs/selinux/enforce ] && [ "$(cat /sys/fs/selinux/enforce 2>/dev/null)" = "1" ]
}

# Etiqueta una carpeta para que los contenedores la puedan usar.
#
# semanage deja la regla guardada en la política, y sobrevive a un
# "restorecon" o a un reetiquetado completo del disco. chcon es inmediato
# pero se pierde en ese caso. Se usan los dos cuando se puede.
etiquetar_para_contenedores() {
    local carpeta="$1"
    [ -d "$carpeta" ] || return 0
    if command -v semanage >/dev/null 2>&1; then
        sudo semanage fcontext -a -t container_file_t "${carpeta}(/.*)?" >>"$REGISTRO" 2>&1 \
            || sudo semanage fcontext -m -t container_file_t "${carpeta}(/.*)?" >>"$REGISTRO" 2>&1 || true
        sudo restorecon -R "$carpeta" >>"$REGISTRO" 2>&1 || true
    fi
    sudo chcon -R -t container_file_t "$carpeta" >>"$REGISTRO" 2>&1
}

# --------------------------------------------------------------------
# Distribución
# --------------------------------------------------------------------
# openSUSE Leap trae todo en sus repositorios normales, sin licencia.
#
# SUSE Linux Enterprise Server no: los paquetes están repartidos en
# "módulos" que hay que activar con SUSEConnect, y el servidor tiene que
# estar registrado en SUSE. Sin eso, zypper no encuentra ni docker ni nodejs
# y la instalación se corta con un "package not found" que no explica el
# motivo real.
DISTRO_ID=""; DISTRO_VERSION=""; DISTRO_NOMBRE=""
if [ -f /etc/os-release ]; then
    DISTRO_ID="$(. /etc/os-release && echo "${ID:-}")"
    DISTRO_VERSION="$(. /etc/os-release && echo "${VERSION_ID:-}")"
    DISTRO_NOMBRE="$(. /etc/os-release && echo "${PRETTY_NAME:-$ID}")"
fi
ARQUITECTURA="$(uname -m)"
SLES_SIN_REGISTRO=0

es_sles() {
    case "$DISTRO_ID" in
        sles|sled|sle_hpc|sle-micro) return 0 ;;
        *) return 1 ;;
    esac
}

es_leap() {
    [ "$DISTRO_ID" = "opensuse-leap" ]
}

es_opensuse() {
    case "$DISTRO_ID" in
        opensuse-leap|opensuse-tumbleweed|opensuse-slowroll) return 0 ;;
        *) return 1 ;;
    esac
}

# Se lee el estado del producto SLES en el JSON de SUSEConnect. Antes se
# buscaba la palabra "Registered" en el texto, y "Not Registered" también la
# contiene: un servidor sin registro se daba por registrado (pasó en el
# servidor de la empresa, SLES 15 SP7 sin licencia).
sles_registrado() {
    command -v SUSEConnect > /dev/null 2>&1 || return 1
    sudo SUSEConnect --status 2>/dev/null         | grep -o '"identifier":"SLES[^}]*' | grep -q '"status":"Registered"'
}

# Activa un módulo de SLES si todavía no lo está. Devuelve 1 si no se pudo
# (lo más común: el servidor no está registrado en SUSE).
activar_modulo_sles() {
    local nombre="$1"
    local producto="$nombre/${DISTRO_VERSION}/${ARQUITECTURA}"

    command -v SUSEConnect > /dev/null 2>&1 || return 1
    # Sin registro, SUSEConnect no puede activar nada: ni se intenta. Los
    # paquetes salen de los otros repositorios que tenga el servidor.
    [ "$SLES_SIN_REGISTRO" = "0" ] || return 1

    if sudo SUSEConnect --status-text 2>/dev/null | grep -q "$nombre"; then
        return 0
    fi

    sudo SUSEConnect -p "$producto" >>"$REGISTRO" 2>&1
}

# ====================================================================
# Arranque
# ====================================================================
echo "Registro de esta instalación: $REGISTRO" > "$REGISTRO"
echo "Sistema: $DISTRO_NOMBRE ($DISTRO_ID $DISTRO_VERSION $ARQUITECTURA)" >> "$REGISTRO"

VERSION_PAQUETE="desconocida"
if [ -f "$MANIFIESTO" ]; then
    VERSION_PAQUETE="$(grep -m1 '^version=' "$MANIFIESTO" | cut -d= -f2-)"
fi

titulo "PORTALWIFI  —  Instalación con datos  —  openSUSE / SUSE"
echo "  Versión:  ${VERSION_PAQUETE}"
echo "  Proyecto: $PROYECTO_DIR"
echo "  Datos:    $DATOS_DIR"
echo "  Registro: $REGISTRO"
echo "  Sistema:  ${DISTRO_NOMBRE:-desconocido}"
echo ""

# --------------------------------------------------------------------
# 1. Comprobaciones previas
# --------------------------------------------------------------------
# Todas juntas y al principio a propósito. Antes, un servidor sin registrar
# fallaba recién en el paso 2, y uno sin espacio en disco recién en el 8:
# después de veinte minutos de descargas y de haber escrito configuración a
# medias. Es mucho mejor enterarse ahora.
paso 1 "Comprobaciones previas"
ADVERTENCIAS=0
resultado_amarillo "revisando"

# --- Sistema operativo ---
# Leap 15.6 y 16.0 son las dos versiones que se comprobaron: en las dos están
# docker, docker-compose (v2) y nodejs22 en los repositorios normales, sin
# licencia. Otras versiones de Leap probablemente anden, pero no se probaron.
if es_leap; then
    case "$DISTRO_VERSION" in
        15.6|16.0)
            detalle_verde "openSUSE Leap $DISTRO_VERSION — compatible, no hace falta licencia." ;;
        *)
            detalle_amarillo "openSUSE Leap $DISTRO_VERSION: se probó en 15.6 y 16.0."
            detalle_amarillo "Debería andar, pero los nombres de los paquetes de Node"
            detalle_amarillo "pueden cambiar entre versiones."
            ADVERTENCIAS=$((ADVERTENCIAS + 1)) ;;
    esac
elif es_opensuse; then
    detalle_amarillo "$DISTRO_NOMBRE: es openSUSE pero no Leap. Suele andar,"
    detalle_amarillo "aunque al actualizarse a diario los paquetes cambian seguido."
    ADVERTENCIAS=$((ADVERTENCIAS + 1))
elif es_sles; then
    detalle_verde "SUSE Linux Enterprise $DISTRO_VERSION."
else
    detalle_amarillo "Esto no parece openSUSE ni SUSE ($DISTRO_ID)."
    detalle_amarillo "Sin zypper la instalación va a fallar en el paso 2."
    ADVERTENCIAS=$((ADVERTENCIAS + 1))
fi

# --- Arquitectura ---
# La imagen del controlador UniFi y el plugin de docker compose se bajan
# compilados para x86_64. En ARM harían falta otras.
if [ "$ARQUITECTURA" != "x86_64" ]; then
    detalle_amarillo "Arquitectura $ARQUITECTURA: el plugin de docker compose y la"
    detalle_amarillo "imagen de UniFi están previstos para x86_64."
    ADVERTENCIAS=$((ADVERTENCIAS + 1))
fi

# --- Registro en SUSE ---
# Un SLES sin registro no tiene los repositorios de SUSE, pero puede tener
# otros: en una instalación real había uno de openSUSE Leap 15.6, que
# trae docker-compose y Node.js y es compatible con SLES 15. Con eso alcanza,
# así que solo se advierte si no hay NINGÚN repositorio de internet activo.
if es_sles && ! sles_registrado; then
    SLES_SIN_REGISTRO=1
    REPOS_EXTERNOS="$(zypper --non-interactive lr -E -u 2>/dev/null | grep -cE 'https?://')"
    if [ "${REPOS_EXTERNOS:-0}" -gt 0 ]; then
        detalle "SLES sin registro, pero con $REPOS_EXTERNOS repositorio(s) de internet"
        detalle "activo(s): los paquetes que falten se buscan ahí."
    else
        detalle_amarillo "El servidor NO está registrado en SUSE y no tiene otros"
        detalle_amarillo "repositorios: no se van a poder instalar Docker ni Node.js."
        detalle_amarillo "Registralo (SUSEConnect -r CODIGO) o agregá el de openSUSE Leap:"
        detalle_amarillo "    zypper ar https://download.opensuse.org/distribution/leap/15.6/repo/oss/ openSUSE-Leap-OSS"
        ADVERTENCIAS=$((ADVERTENCIAS + 1))
    fi
fi

# --- sudo ---
# Casi todo lo que sigue lo necesita. Se avisa acá y no cuando hace falta,
# para que nadie se sorprenda a mitad de camino.
#
# En openSUSE sudo viene configurado de fábrica para pedir la contraseña de
# ROOT, no la del usuario. Quien no lo sabe escribe la suya, falla tres
# veces y cree que el instalador está roto.
if [ "$ES_ROOT" = "1" ]; then
    detalle "Corriendo como root."
elif ! sudo -n true 2>/dev/null; then
    if es_opensuse; then
        detalle "Vas a tener que escribir la contraseña de sudo. En openSUSE"
        detalle "suele ser la contraseña de ROOT, no la de tu usuario."
    else
        detalle "Vas a tener que escribir tu contraseña de sudo durante la instalación."
    fi
fi

# --- Herramientas de red ---
# "ss" (qué puertos están ocupados) e "ip" (direcciones y rutas) vienen en el
# paquete iproute2, que una instalación mínima puede no traer: el Leap 15.6 de
# la prueba de la versión 1.9.1 no lo tenía. Sin ss el instalador no ve que otro
# programa tiene el 80 —en una instalación real, Apache— y la instalación
# muere 15 minutos después con "port is already allocated"; peor, al listar los
# puertos en el paso 5 se cortaba en silencio. Sin ip no se puede revisar la red
# hacia el WiFi. Se instala acá, antes de mirar los puertos.
if ! command -v ss >/dev/null 2>&1 || ! command -v ip >/dev/null 2>&1; then
    sudo zypper --non-interactive --gpg-auto-import-keys install -y iproute2 >>"$REGISTRO" 2>&1 || true
    if command -v ss >/dev/null 2>&1 && command -v ip >/dev/null 2>&1; then
        detalle "Instalado iproute2 (ss, ip): no venía en este sistema."
    else
        detalle_amarillo "Falta iproute2 (ss, ip) y no se pudo instalar: no puedo ver qué puertos"
        detalle_amarillo "están ocupados. Instalalo con:  zypper install iproute2"
        ADVERTENCIAS=$((ADVERTENCIAS + 1))
    fi
fi

# --- Puertos ---
OCUPA_80="$(quien_usa_puerto 80)"
OCUPA_443="$(quien_usa_puerto 443)"
[ -n "$OCUPA_80" ]  && detalle_amarillo "El puerto 80 ya lo usa otro programa ($OCUPA_80): se elige otro en el paso 5."
[ -n "$OCUPA_443" ] && detalle_amarillo "El puerto 443 ya lo usa otro programa ($OCUPA_443): se elige otro en el paso 5."

# --- SELinux ---
if selinux_activo; then
    detalle "SELinux activo: se van a etiquetar las carpetas del sistema para"
    detalle "que los contenedores las puedan usar (paso 10)."
fi

# --- Espacio en disco ---
# Las imágenes de Docker, las librerías de Node y la base ocupan. Con menos
# de 10 GB la instalación llega hasta la mitad y muere sin decir por qué.
ESPACIO_MB="$(df -Pm /var 2>/dev/null | awk 'NR==2 {print $4}')"
if [ -n "${ESPACIO_MB:-}" ] && [ "$ESPACIO_MB" -lt 10240 ]; then
    detalle_amarillo "Quedan $(( ESPACIO_MB / 1024 )) GB libres en /var, y hacen falta"
    detalle_amarillo "al menos 10 GB para las imágenes de Docker."
    ADVERTENCIAS=$((ADVERTENCIAS + 1))
fi

# --- Los datos ---
# Si ya no está la carpeta datos/ puede ser a propósito: después de instalar
# conviene borrarla (lleva cédulas y teléfonos). En ese caso se deja volver a
# correr el instalador —para configurar UniFi, por ejemplo— siempre que el
# sistema ya esté instalado; la base que tiene el
# servidor se conserva tal cual.
#
# Sin datos y sin .env es una INSTALACIÓN VACÍA (empresa nueva): el paquete
# se armó con "Crear-paquete-vacio.ps1". No se restaura nada, el sistema
# crea sus tablas al arrancar y se pide el usuario del panel.
SIN_DATOS=0
INSTALACION_VACIA=0
if [ ! -f "$DUMP" ]; then
    SIN_DATOS=1
    if [ -f "$PROYECTO_DIR/.env" ]; then
        detalle "Sin la copia de los datos (ya se borró): se conserva la base"
        detalle "que tiene el servidor, sin restaurar nada."
    else
        INSTALACION_VACIA=1
        detalle "Instalación VACÍA (empresa nueva): la base arranca sin clientes."
    fi
fi
# pg_dump escribe esta línea al final, y solo si terminó. Un archivo cortado
# por la mitad (pendrive retirado a mitad de copia) se ve igual de válido si
# uno solo mira que exista.
if [ "$SIN_DATOS" = "1" ]; then
    :
elif ! tail -n 5 "$DUMP" | grep -q "PostgreSQL database dump complete"; then
    abortar "El archivo de la base de datos está incompleto o se copió mal.
  Le falta la marca final que escribe pg_dump.
  Volvé a copiar la carpeta PORTALWIFI desde el pendrive, entera."
fi
[ "$SIN_DATOS" = "0" ] && detalle "Base de datos: $(du -h "$DUMP" | cut -f1)"
# La copia tiene cédulas y teléfonos de todos los clientes, y llega del
# pendrive con permisos abiertos (en una instalación real, cualquier
# usuario la podía leer). Se deja solo para root.
if [ "$SIN_DATOS" = "0" ]; then
    sudo chmod 700 "$DATOS_DIR" 2>/dev/null || true
    sudo chmod 600 "$DATOS_DIR"/* 2>/dev/null || true
fi
if [ "$SIN_DATOS" = "1" ]; then
    :
elif [ -f "$PUBLICIDAD" ]; then
    detalle "Publicidad: $(du -h "$PUBLICIDAD" | cut -f1)"
else
    detalle_amarillo "Sin archivos de publicidad en el paquete (no es un problema)."
fi

if [ "$ADVERTENCIAS" -gt 0 ]; then
    echo ""
    if ! preguntar_si_no "Hay $ADVERTENCIAS advertencia(s). ¿Seguir igual?" "n"; then
        echo "  Instalación cancelada. No se tocó nada."
        exit 0
    fi
else
    detalle_verde "Todo en orden."
fi

# --------------------------------------------------------------------
# Repositorios
# --------------------------------------------------------------------
# Se refrescan una sola vez, la primera vez que hace falta instalar algo.
#
# --gpg-auto-import-keys: en un openSUSE recién instalado, la primera
# actualización pregunta si se confía en la llave de firma de cada
# repositorio. Con --non-interactive esa pregunta se responde sola que NO, y
# zypper falla sin que quede claro por qué. Las llaves son las oficiales de
# openSUSE/SUSE que vienen con el sistema.
REPOS_REFRESCADOS=0
refrescar_repos() {
    [ "$REPOS_REFRESCADOS" = "1" ] && return 0
    local motivo="No se pudieron actualizar los repositorios de zypper (¿hay salida a internet?)."
    es_sles && motivo="No se pudieron actualizar los repositorios (¿el servidor está registrado en SUSE?)."
    correr "$motivo" sudo zypper --non-interactive --gpg-auto-import-keys refresh
    REPOS_REFRESCADOS=1
}

instalar_paquetes() {
    sudo zypper --non-interactive --gpg-auto-import-keys install -y "$@" >>"$REGISTRO" 2>&1
}

USUARIO_ACTUAL="$(id -un)"

# --------------------------------------------------------------------
# 2. Docker
# --------------------------------------------------------------------
paso 2 "Docker"
if ! command -v docker &> /dev/null; then
    resultado_amarillo "instalando"
    detalle "Puede tardar unos minutos."

    # Solo en SLES: ahí Docker vive en un módulo que hay que activar. En
    # openSUSE Leap está en el repositorio principal y esto no aplica.
    if es_sles && [ "$SLES_SIN_REGISTRO" = "0" ]; then
        detalle "Habilitando el módulo de contenedores de SLES."
        if ! activar_modulo_sles "sle-module-containers"; then
            detalle_amarillo "No se pudo habilitar el módulo automáticamente."
        fi
    fi

    refrescar_repos

    # Solo 'docker'. Pedir también 'docker-compose' en la misma línea es un
    # error conocido: si ese paquete no existe con ese nombre, zypper falla y
    # no instala NADA, ni siquiera docker. Compose se resuelve en el paso 3.
    if ! instalar_paquetes docker; then
        resultado_rojo "FALLÓ"
        if es_sles; then
            abortar "No se pudo instalar Docker.
  En SUSE Linux Enterprise el paquete vive en el módulo de contenedores, y
  el servidor tiene que estar registrado. Probá a mano:

      sudo SUSEConnect --status-text
      sudo SUSEConnect -p sle-module-containers/${DISTRO_VERSION}/${ARQUITECTURA}
      sudo zypper install docker"
        else
            abortar "No se pudo instalar Docker con zypper.
  En openSUSE Leap está en el repositorio principal (repo-oss). Revisá que
  los repositorios estén activos y probá a mano:

      sudo zypper repos
      sudo zypper refresh
      sudo zypper install docker"
        fi
    fi

    # Como root no hace falta el grupo ni volver a entrar: root ya puede
    # usar Docker. Cortar la instalación ahí sería una molestia sin motivo.
    if [ "$ES_ROOT" = "0" ]; then
        sudo usermod -aG docker "$USUARIO_ACTUAL"
        sudo systemctl enable --now docker >>"$REGISTRO" 2>&1 || true

        echo ""
        linea "="
        echo "${AMARILLO}  HACE FALTA VOLVER A ENTRAR${FIN}"
        linea "-"
        echo "  Docker quedó instalado y tu usuario se agregó al grupo"
        echo "  'docker', pero ese cambio recién aplica en una sesión nueva."
        echo ""
        echo "  Cerrá sesión y volvé a entrar (o corré 'newgrp docker'),"
        echo "  y después volvé a correr:  bash instalar.sh"
        echo ""
        echo "${GRIS}  No se perdió nada: el instalador retoma donde quedó.${FIN}"
        linea "="
        exit 0
    fi
    detalle "Docker instalado."
else
    resultado "ya instalado"
fi

# Se asegura SIEMPRE, no solo en la primera instalación: si el servicio no
# está habilitado para arrancar solo, un corte de luz deja todo caído hasta
# que alguien entre a la consola a levantarlo a mano.
correr "No se pudo habilitar el servicio de Docker." sudo systemctl enable --now docker

# Con SELinux activo, las etiquetas para contenedores (container_file_t) las
# define el paquete container-selinux. Sin él, etiquetar las carpetas en el
# paso 10 falla con "invalid context" y los contenedores no pueden leerlas.
if selinux_activo && ! rpm -q container-selinux >/dev/null 2>&1; then
    detalle "SELinux activo: instalando la política para contenedores."
    refrescar_repos
    instalar_paquetes container-selinux \
        || detalle_amarillo "No se pudo instalar container-selinux (ver paso 10)."
fi

# Comprobación real de que se puede usar Docker. `groups` no alcanza:
# muestra los grupos de la sesión, que pueden estar desactualizados. Se dan
# unos segundos porque el servicio recién arrancado tarda en abrir su socket.
DOCKER_OK=0
for _ in $(seq 1 10); do
    if docker info >/dev/null 2>&1; then DOCKER_OK=1; break; fi
    sleep 1
done
if [ "$DOCKER_OK" = "0" ]; then
    abortar "Docker está instalado pero no responde, o tu usuario no lo puede usar.
  Si recién lo instalaste: cerrá sesión y volvé a entrar (o 'newgrp docker').
  Si no, mirá el estado del servicio:  sudo systemctl status docker"
fi

# --------------------------------------------------------------------
# 3. docker compose (v2)
# --------------------------------------------------------------------
paso 3 "docker compose"
if docker compose version &> /dev/null; then
    resultado "ya disponible"
    detalle "$(docker compose version | head -1)"
else
    resultado_amarillo "instalando"

    # Primero por zypper. Tanto en openSUSE Leap (15.6 trae la 2.22, 16.0 la
    # 2.33) como en SLES 15 SP6 en adelante, el paquete 'docker-compose' YA
    # es la v2 y se registra como plugin: queda disponible como
    # "docker compose". Viene firmado por SUSE, que es preferible a bajar un
    # binario suelto de internet.
    instalado=0
    refrescar_repos
    if instalar_paquetes docker-compose; then
        docker compose version >/dev/null 2>&1 && instalado=1
    fi

    # Si no, el plugin oficial. Necesita salida a internet.
    if [ "$instalado" = "0" ]; then
        detalle "No estaba en los repositorios; bajando el plugin oficial."
        mkdir -p ~/.docker/cli-plugins
        correr "No se pudo descargar el plugin docker compose (¿el servidor tiene salida a internet?)." \
            curl -SL "https://github.com/docker/compose/releases/latest/download/docker-compose-linux-${ARQUITECTURA}" \
            -o ~/.docker/cli-plugins/docker-compose
        chmod +x ~/.docker/cli-plugins/docker-compose
    fi

    docker compose version &> /dev/null || abortar "docker compose sigue sin funcionar."
    detalle "$(docker compose version | head -1)"
fi

# --------------------------------------------------------------------
# 4. Node.js y npm
# --------------------------------------------------------------------
# Hacen falta para compilar el panel (paso 8) y para configurar el portal
# cautivo en UniFi (paso 12). En openSUSE Leap están en el repositorio
# principal; en SLES, en el módulo "Web and Scripting".
paso 4 "Node.js y npm"
if command -v npm &> /dev/null && command -v node &> /dev/null; then
    resultado "ya instalado"
    detalle "$(node --version) / npm $(npm --version)"
else
    resultado_amarillo "instalando"

    if es_sles && [ "$SLES_SIN_REGISTRO" = "0" ]; then
        detalle "Habilitando el módulo web/scripting de SLES."
        if ! activar_modulo_sles "sle-module-web-scripting"; then
            detalle_amarillo "No se pudo habilitar el módulo automáticamente."
        fi
        REPOS_REFRESCADOS=0
    fi
    refrescar_repos

    # El nombre del paquete lleva el número de versión y cambia entre
    # versiones del sistema: Leap 15.6 trae 20 y 22; Leap 16.0 trae 22 y 24.
    # La 22 va primero porque es la que se probó compilando el panel; después
    # las demás. Vite 5 pide 18 o más.
    instalado=0
    for version in 22 24 20 18; do
        if instalar_paquetes "nodejs$version" "npm$version"; then
            instalado=1
            break
        fi
    done
    if [ "$instalado" = "0" ]; then
        instalar_paquetes nodejs npm && instalado=1
    fi

    if [ "$instalado" = "0" ] || ! command -v npm &> /dev/null; then
        if es_sles; then
            abortar "No se pudo instalar Node.js/npm, y hacen falta para compilar el panel.
  En SUSE Linux Enterprise están en el módulo web/scripting. Probá a mano:

      sudo SUSEConnect -p sle-module-web-scripting/${DISTRO_VERSION}/${ARQUITECTURA}
      sudo zypper install nodejs22 npm22"
        else
            abortar "No se pudo instalar Node.js/npm, y hacen falta para compilar el panel.
  Probá a mano:

      sudo zypper install nodejs22 npm22

  Si esa versión no existe, mirá cuáles hay con:
      zypper search nodejs"
        fi
    fi
    detalle "$(node --version) / npm $(npm --version)"
fi

cd "$PROYECTO_DIR"

# --------------------------------------------------------------------
# 5. Configuración
# --------------------------------------------------------------------
paso 5 "Configuración"
# Claves de una configuración anterior, si la hay. Se leen ANTES de preguntar
# nada, porque si se rehace la configuración hay que conservarlas (ver más
# abajo, donde se generan).
env_anterior() { [ -f .env ] && grep -m1 "^$1=" .env | cut -d= -f2- || true; }
ANTERIOR_PG_DB="$(env_anterior POSTGRES_DB)"
ANTERIOR_PG_USER="$(env_anterior POSTGRES_USER)"
ANTERIOR_PG_CLAVE="$(env_anterior POSTGRES_PASSWORD)"
ANTERIOR_JWT="$(env_anterior JWT_SECRET)"
ANTERIOR_MONGO="$(env_anterior UNIFI_DB_PASSWORD)"

if [ -f .env ] && ! preguntar_si_no "Ya hay una configuración guardada. ¿Volver a hacerla?" "n"; then
    resultado "ya existe"
    # Se leen los valores que hacen falta más adelante (los pasos del portal y
    # de los respaldos los usan) sin volver a preguntar nada.
    #
    # Se leen clave por clave y NO con `source .env`. El archivo no es un
    # script de shell: es una lista de valores sin comillas, y una contraseña
    # con un espacio adentro ("mi clave") haría que bash intentara ejecutar un
    # comando llamado "clave" y cortara la instalación con un error que no
    # tiene nada que ver con lo que pasó.
    leer_env() {
        local valor
        valor="$(grep -m1 "^$1=" .env 2>/dev/null | cut -d= -f2-)"
        echo "${valor:-${2:-}}"
    }
    UNIFI_URL="$(leer_env UNIFI_CONTROLLER_URL)"
    UNIFI_PREFIJO="$(leer_env UNIFI_API_PREFIX)"
    UNIFI_USUARIO="$(leer_env UNIFI_USERNAME)"
    UNIFI_CLAVE="$(leer_env UNIFI_PASSWORD)"
    UNIFI_SITIO="$(leer_env UNIFI_SITE_NAME default)"
    PERFIL_UNIFI="$(leer_env COMPOSE_PROFILES)"
    DIR_RESPALDOS="$(leer_env RESPALDOS_DIR "$RESPALDOS_POR_DEFECTO")"
    PUERTO_HTTP="$(leer_env HTTP_PORT 80)"
    PUERTO_HTTPS="$(leer_env HTTPS_PORT 443)"
else
    resultado_amarillo "hay que completarla"

    IP_LOCAL="$(obtener_ip)"

    echo ""
    linea "="
    echo "  CONFIGURACIÓN DEL SISTEMA"
    linea "-"
    echo "  Te voy a ir preguntando lo necesario. Lo que aparece entre"
    echo "  corchetes es el valor sugerido: con Enter lo aceptás."
    echo "  Las contraseñas no se ven mientras las escribís."
    linea "="

    # --- Acceso al panel ---
    # OJO: acá se define el usuario administrador que se crea SI NO EXISTE.
    # Como este instalador restaura una base que ya trae usuarios, lo normal
    # es que estos valores no se usen: se entra con el usuario de siempre.
    # El paso 9 lo explica y ofrece cambiar la contraseña.
    echo ""
    echo "${CIAN}  ACCESO AL PANEL DE ADMINISTRACIÓN${FIN}"
    # Si los datos traen usuarios, NO se pregunta nada: el panel se sigue
    # entrando con los de siempre. Antes se preguntaba igual "por las dudas",
    # y era peor que inútil: el sistema, al arrancar, crea ese usuario si no
    # existe uno con ESE nombre. Con "admin" como respuesta y "SISTEMAS" como
    # usuario restaurado, quedaba una SEGUNDA cuenta de administrador
    # llamada "admin", que nadie sabía que existía (comprobado en la prueba
    # sobre Leap 16.0).
    USUARIOS_EN_PAQUETE="$(grep -m1 '^filas.users=' "$MANIFIESTO" 2>/dev/null | cut -d= -f2 | tr -d '\r')"
    if [ "${USUARIOS_EN_PAQUETE:-0}" -gt 0 ] 2>/dev/null; then
        echo "${GRIS}  Los datos traen ${USUARIOS_EN_PAQUETE} usuario(s) del panel. Se entra con los"
        echo "  de siempre, con la misma contraseña: no hay nada que configurar.${FIN}"
        # Valores de relleno: se reemplazan en el paso 9 por el usuario
        # restaurado, para que el sistema lo encuentre y no cree otro.
        ADMIN_USUARIO="admin"
        ADMIN_CLAVE="$(generar_secreto 32)"
    else
        if [ "$INSTALACION_VACIA" = "1" ]; then
            echo "${GRIS}  Instalación vacía: se crea el usuario del panel.${FIN}"
        else
            echo "${GRIS}  Los datos no traen usuarios: se crea uno nuevo.${FIN}"
        fi
        ADMIN_USUARIO="$(preguntar "Usuario del administrador" "admin")"
        ADMIN_CLAVE="$(preguntar_clave "Contraseña del administrador")"
    fi

    # --- UniFi ---
    # El controlador es lo que realmente le da internet a cada cliente: el
    # portal registra los datos, pero es UniFi quien autoriza el acceso.
    echo ""
    echo "${CIAN}  CONTROLADOR UNIFI${FIN}"
    echo "  1) Instalarlo acá mismo, en este servidor (recomendado)"
    echo "  2) Ya tengo uno andando en otro lado"
    echo "  3) Todavía no lo tengo, lo configuro después"
    OPCION_UNIFI="$(preguntar_numero "Elegí una opción" "1")"

    PERFIL_UNIFI=""; CLAVE_MONGO=""
    case "$OPCION_UNIFI" in
        1)
            PERFIL_UNIFI="unifi"
            # Si el controlador ya se había instalado, su base (MongoDB) quedó
            # creada con la clave anterior: una nueva la dejaría afuera.
            CLAVE_MONGO="${ANTERIOR_MONGO:-$(generar_secreto 24)}"
            UNIFI_URL="https://unifi:8443"
            UNIFI_PREFIJO=""   # Network Application clásico, sin UniFi OS
            UNIFI_SITIO="default"
            echo ""
            echo "${GRIS}  El controlador se va a instalar junto al resto del sistema."
            echo "  Su panel va a quedar en https://<IP-del-servidor>:8443"
            echo "  Ahí vas a crear el usuario administrador la primera vez.${FIN}"
            UNIFI_USUARIO="$(preguntar "Usuario que vas a crear en UniFi" "admin")"
            UNIFI_CLAVE="$(preguntar_clave "Contraseña que le vas a poner")"
            ;;
        2)
            UNIFI_URL="$(preguntar "Dirección del controlador (ej: https://192.168.88.254:11443)")"
            if preguntar_si_no "¿Es un UniFi OS (Server, UDM o Cloud Key Gen2+)?" "s"; then
                UNIFI_PREFIJO="/proxy/network"
            else
                UNIFI_PREFIJO=""
            fi
            UNIFI_USUARIO="$(preguntar "Usuario de UniFi" "admin")"
            UNIFI_CLAVE="$(preguntar_clave "Contraseña de UniFi")"
            UNIFI_SITIO="$(preguntar "Nombre del sitio en UniFi" "default")"
            ;;
        *)
            UNIFI_URL=""; UNIFI_PREFIJO=""; UNIFI_USUARIO=""; UNIFI_CLAVE=""; UNIFI_SITIO="default"
            ;;
    esac

    # --- MikroTik ---
    # Quien realmente aplica el límite de velocidad es el router, no el AP:
    # UniFi acepta el límite pero no lo cumple. Sin esto el sistema funciona,
    # pero todos navegan a la velocidad que dé la línea.
    echo ""
    echo "${CIAN}  ROUTER MIKROTIK (opcional pero recomendado)${FIN}"
    echo "${GRIS}  Es el que aplica de verdad el límite de velocidad por cliente."
    echo "  Sin esto el sistema anda igual, pero nadie queda limitado.${FIN}"
    if preguntar_si_no "¿Hay un MikroTik para controlar la velocidad?" "s"; then
        MIKROTIK_DIR="$(preguntar "Dirección del router (API REST)" "https://192.168.88.1")"
        MIKROTIK_USER="$(preguntar "Usuario del router" "admin")"
        # Mínimo 1 y no 8: la del router la eligió otro, en otro momento, y el
        # instalador no la puede cambiar. La de un MikroTik real tiene
        # 5 caracteres, y exigiendo 8 el instalador quedaba pidiéndola para
        # siempre.
        MIKROTIK_PASS="$(preguntar_clave "Contraseña del router" 1)"
        MIKROTIK_RED="$(preguntar "Red de los invitados" "10.99.0.0/21")"
    else
        MIKROTIK_DIR=""; MIKROTIK_USER=""; MIKROTIK_PASS=""; MIKROTIK_RED="10.99.0.0/21"
    fi

    # --- Operación ---
    echo ""
    echo "${CIAN}  FUNCIONAMIENTO DEL WIFI${FIN}"
    echo "${GRIS}  Estos valores son el punto de partida. Los que ya estén"
    echo "  guardados en los datos que se van a restaurar mandan sobre"
    echo "  estos, y se siguen cambiando desde el panel.${FIN}"
    ZONA_HORARIA="$(preguntar "Zona horaria (define a qué hora es medianoche)" "America/Caracas")"
    MINUTOS_SESION="$(preguntar_numero "Minutos de navegación por cliente" "30")"
    VEL_BAJADA="$(preguntar_numero "Velocidad de bajada por cliente en Mbps (0 = sin límite)" "8")"
    VEL_SUBIDA="$(preguntar_numero "Velocidad de subida por cliente en Mbps (0 = sin límite)" "8")"

    # --- Copias de seguridad ---
    # Va fuera de la carpeta del sistema a propósito: así una reinstalación o
    # un borrado de PORTALWIFI no se lleva puestos los respaldos.
    echo ""
    echo "${CIAN}  COPIAS DE SEGURIDAD AUTOMÁTICAS${FIN}"
    echo "${GRIS}  El sistema guarda una copia cada 4 horas. Tiene que ser una"
    echo "  carpeta FUERA del sistema, para que reinstalar no la borre.${FIN}"
    DIR_RESPALDOS="$(preguntar "Carpeta de las copias" "$RESPALDOS_POR_DEFECTO")"

    # --- Puertos ---
    # Se pregunta SIEMPRE, mostrando antes qué puertos ya están en uso en este
    # servidor. Así se puede elegir con la información a la vista, y no solo
    # cuando el de siempre está ocupado. Nunca se le saca el puerto a otro
    # programa: puede ser una aplicación en uso (en el servidor de
    # la empresa, un Apache con varias aplicaciones de la empresa en el 80).
    PUERTO_HTTP=80
    PUERTO_HTTPS=443
    elegir_puerto() {
        local etiqueta="$1" sugerido="$2" puerto otro
        while true; do
            puerto="$(preguntar_numero "$etiqueta" "$sugerido")"
            otro="$(quien_usa_puerto "$puerto")"
            if [ -z "$otro" ]; then echo "$puerto"; return; fi
            echo "    Ese también está ocupado ($otro). Probá otro." >&2
        done
    }
    echo ""
    echo "${CIAN}  PUERTOS${FIN}"
    echo "${GRIS}  Puertos que ya usa este servidor (no se pueden elegir):${FIN}"
    # Todos los que escuchan por TCP, con el programa. Los de PORTALWIFI mismo
    # (docker-proxy, en una segunda corrida) no se cuentan como ocupados.
    # El "|| true" es a propósito: con set -e y pipefail, si ss no está o no
    # devuelve nada, la instalación entera se cortaba acá sin ningún mensaje.
    { ss -H -tlnp 2>/dev/null \
        | awk '{n = split($4, a, ":"); puerto = a[n]; prog = $0; sub(/.*users:\(\("/, "", prog); sub(/".*/, "", prog); print puerto, prog}' \
        | grep -v ' docker-proxy$' | sort -n -u \
        | awk '{printf "      %-7s %s\n", $1, $2}' >&2; } || true
    echo "${GRIS}  HTTP es por donde entran los teléfonos al portal cautivo; HTTPS,"
    echo "  el panel de administración. UniFi manda a los invitados al 80: con"
    echo "  otro puerto, el portal cautivo necesita un paso más (MANUAL.md, punto 9).${FIN}"
    SUGERIDO_HTTP=80;   [ -n "$OCUPA_80" ]  && SUGERIDO_HTTP=8085
    SUGERIDO_HTTPS=443; [ -n "$OCUPA_443" ] && SUGERIDO_HTTPS=8444
    PUERTO_HTTP="$(elegir_puerto "Puerto HTTP para PORTALWIFI" "$SUGERIDO_HTTP")"
    PUERTO_HTTPS="$(elegir_puerto "Puerto HTTPS para PORTALWIFI" "$SUGERIDO_HTTPS")"

    # Con el controlador UniFi en este servidor, sus puertos también tienen
    # que estar libres. No se pueden cambiar: el AP los busca en esos números.
    if [ "$PERFIL_UNIFI" = "unifi" ]; then
        for pu in 8443 8080 8880 8843; do
            otro="$(quien_usa_puerto "$pu")"
            if [ -n "$otro" ]; then
                detalle_amarillo "El puerto $pu lo usa '$otro' y el controlador UniFi lo necesita."
            fi
        done
    fi

    # --- API de cédulas (opcional) ---
    echo ""
    echo "${CIAN}  CONSULTA DE NOMBRES POR CÉDULA (opcional)${FIN}"
    echo "${GRIS}  Sirve para completar el nombre del cliente automáticamente."
    echo "  Sin esto el sistema funciona igual, solo guarda cédula y teléfono.${FIN}"
    CEDULA_ID="$(preguntar_opcional "App ID de cedula.com.ve (Enter para omitir)")"
    if [ -n "$CEDULA_ID" ]; then
        CEDULA_TOKEN="$(preguntar_opcional "Token de cedula.com.ve")"
    else
        CEDULA_TOKEN=""
    fi

    # Estas no se preguntan: son secretos que conviene que sean aleatorios
    # (nadie tiene por qué elegirlos ni recordarlos).
    #
    # En una instalación nueva, la contraseña de la base es NUEVA, distinta de
    # la de la PC de origen. Se puede porque la copia se hizo con --no-owner:
    # adentro del archivo no hay ninguna referencia a quién era el dueño.
    #
    # Pero si se está REHACIENDO la configuración, se conservan las de antes.
    # Postgres guarda la contraseña adentro de su volumen la primera vez que
    # arranca, y no la vuelve a leer del .env: con una nueva, el backend queda
    # afuera de su propia base ("password authentication failed") y el
    # sistema deja de andar, aunque los datos sigan ahí. Lo mismo el secreto de
    # las sesiones: uno nuevo cierra la sesión de todos los que usan el panel.
    PG_DB_NUEVA="${ANTERIOR_PG_DB:-wifi_portal}"
    PG_USER_NUEVO="${ANTERIOR_PG_USER:-wifi_portal}"
    CLAVE_BASE="${ANTERIOR_PG_CLAVE:-$(generar_secreto 24)}"
    SECRETO_JWT="${ANTERIOR_JWT:-$(generar_secreto 48)}"
    if [ -n "$ANTERIOR_PG_CLAVE" ]; then
        detalle "Se conservan las claves de la base y de las sesiones de la configuración anterior."
    fi

    echo ""
    linea "-"
    echo "  Resumen:"
    if [ "${USUARIOS_EN_PAQUETE:-0}" -gt 0 ] 2>/dev/null; then
        fila "Panel" "los usuarios de siempre"
    else
        fila "Panel" "usuario '$ADMIN_USUARIO' (nuevo)"
    fi
    if [ "$PERFIL_UNIFI" = "unifi" ]; then
        fila "UniFi" "se instala en este servidor"
    else
        fila "UniFi" "${UNIFI_URL:-sin configurar todavía}"
    fi
    fila "MikroTik" "${MIKROTIK_DIR:-sin configurar}"
    fila "Zona horaria" "$ZONA_HORARIA"
    fila "Sesión" "$MINUTOS_SESION min por cliente"
    fila "Velocidad" "$VEL_BAJADA/$VEL_SUBIDA Mbps"
    fila "Respaldos" "$DIR_RESPALDOS"
    fila "Puertos" "HTTP $PUERTO_HTTP / HTTPS $PUERTO_HTTPS"
    fila "Nombres" "$([ -n "$CEDULA_ID" ] && echo 'configurado' || echo 'sin configurar')"
    if [ -n "$ANTERIOR_PG_CLAVE" ]; then
        echo "${GRIS}  Las claves de la base de datos y de las sesiones son las de antes.${FIN}"
    else
        echo "${GRIS}  Las claves de la base de datos y de las sesiones se generaron"
        echo "  solas, aleatorias. No hace falta que las recuerdes.${FIN}"
    fi
    linea "-"

    if ! preguntar_si_no "¿Guardo esta configuración?" "s"; then
        abortar "Configuración cancelada. Volvé a correr bash instalar.sh cuando quieras."
    fi

    # Se escribe el archivo completo, sin depender de la plantilla: así no
    # quedan valores de ejemplo colados por descuido.
    cat > .env <<ENVFILE
# Generado por el instalador PORTALWIFI (openSUSE / SUSE) el $(date '+%d/%m/%Y %H:%M').
# Contiene contraseñas: no lo subas a ningún lado ni lo compartas.

POSTGRES_DB=$PG_DB_NUEVA
POSTGRES_USER=$PG_USER_NUEVO
POSTGRES_PASSWORD=$CLAVE_BASE

JWT_SECRET=$SECRETO_JWT
JWT_EXPIRES_IN=8h

TZ=$ZONA_HORARIA
LOGS_RUTA_VISIBLE=$PROYECTO_DIR/Logs

DEFAULT_SESSION_DURATION_SECONDS=$(( MINUTOS_SESION * 60 ))
DEFAULT_RECONNECT_COOLDOWN_SECONDS=5
DEFAULT_DOWN_MBPS=$VEL_BAJADA
DEFAULT_UP_MBPS=$VEL_SUBIDA

CORS_ORIGIN=https://${IP_LOCAL:-localhost}

ADMIN_DEFAULT_USERNAME=$ADMIN_USUARIO
ADMIN_DEFAULT_PASSWORD=$ADMIN_CLAVE

HTTP_PORT=$PUERTO_HTTP
HTTPS_PORT=$PUERTO_HTTPS

UNIFI_CONTROLLER_URL=$UNIFI_URL
UNIFI_API_PREFIX=$UNIFI_PREFIJO
UNIFI_USERNAME=$UNIFI_USUARIO
UNIFI_PASSWORD=$UNIFI_CLAVE
UNIFI_SITE_NAME=$UNIFI_SITIO
UNIFI_ALLOW_SELF_SIGNED=true

# Con "unifi" acá, el controlador arranca junto al resto del sistema.
# Vacío = el controlador vive en otro lado y estos servicios ni se descargan.
COMPOSE_PROFILES=$PERFIL_UNIFI
UNIFI_DB_PASSWORD=$CLAVE_MONGO
# MongoDB 5.0+ necesita un procesador con AVX; sin eso se usa la 4.4.
UNIFI_MONGO_VERSION=$(grep -qw avx /proc/cpuinfo 2>/dev/null && echo 7.0 || echo 4.4)

MIKROTIK_URL=$MIKROTIK_DIR
MIKROTIK_USERNAME=$MIKROTIK_USER
MIKROTIK_PASSWORD=$MIKROTIK_PASS
MIKROTIK_RED_INVITADOS=$MIKROTIK_RED

CEDULA_API_BASE_URL=https://api.cedula.com.ve/api/v1
CEDULA_API_APP_ID=$CEDULA_ID
CEDULA_API_TOKEN=$CEDULA_TOKEN

# Dónde caen las copias de seguridad automáticas. En Linux tiene que ser una
# ruta absoluta: el valor de fábrica del docker-compose es una ruta de
# Windows (C:/WIFIrespaldo) y acá Docker no la puede montar.
RESPALDOS_DIR=$DIR_RESPALDOS
RESPALDOS_RUTA_VISIBLE=$DIR_RESPALDOS
ENVFILE

    # Contiene contraseñas: que no la pueda leer cualquiera del servidor.
    chmod 600 .env
    detalle_verde "Configuración guardada en $PROYECTO_DIR/.env"
fi

# La carpeta de los respaldos tiene que existir ANTES de levantar los
# contenedores: Docker la crearía sola, pero con dueño root, y el backend
# corre sin privilegios y no podría escribir adentro.
DIR_RESPALDOS="${DIR_RESPALDOS:-$RESPALDOS_POR_DEFECTO}"
if [ ! -d "$DIR_RESPALDOS" ]; then
    sudo mkdir -p "$DIR_RESPALDOS" >>"$REGISTRO" 2>&1 || true
fi

# --------------------------------------------------------------------
# 6. Certificado HTTPS
# --------------------------------------------------------------------
# La IP se calcula acá afuera y no adentro del if, porque también la necesita
# el paso del portal cautivo. Calculada solo al generar el certificado, en
# una segunda corrida (con el certificado ya hecho) quedaría vacía y el
# portal se configuraría apuntando a la nada.
IP_SERVIDOR="$(obtener_ip)"

# La IP a la que UniFi manda a los teléfonos NO es necesariamente la de la
# salida a internet. En una instalación real hay dos placas: la salida a
# internet va por la red de la oficina (por ejemplo 192.168.1.50) y los teléfonos llegan
# por la red del MikroTik (192.168.88.254), que además solo les deja pasar a
# esa. Se usa la IP con la que el servidor le habla a la red del WiFi; si
# todavía no hay ruta hacia esa red, la general.
RED_WIFI_CONF="$(grep -m1 '^MIKROTIK_RED_INVITADOS=' .env 2>/dev/null | cut -d= -f2-)"
RED_WIFI_CONF="${RED_WIFI_CONF:-10.99.0.0/21}"
PRIMERA_IP_WIFI="$(echo "${RED_WIFI_CONF%/*}" | awk -F. '{print $1"."$2"."$3"."$4+1}')"
IP_PORTAL="$(ip -4 route get "$PRIMERA_IP_WIFI" 2>/dev/null | grep -o 'src [0-9.]*' | cut -d' ' -f2)"
IP_PORTAL="${IP_PORTAL:-$IP_SERVIDOR}"
[ -n "$IP_SERVIDOR" ] || detalle_amarillo "No pude averiguar la IP del servidor: el certificado y el portal quedan sin ella."

paso 6 "Certificado HTTPS"
if [ ! -f nginx/ssl/fullchain.pem ]; then
    resultado_amarillo "generando"
    mkdir -p nginx/ssl

    # El certificado necesita subjectAltName con la IP y los nombres reales
    # del servidor. Sin SAN, los navegadores lo rechazan SIEMPRE (ignoran el
    # CN desde hace años) y el panel muestra "La conexión no es privada".
    cat > nginx/ssl/openssl-portalwifi.cnf <<EOF
[req]
distinguished_name = dn
x509_extensions = v3_req
prompt = no

[dn]
CN = PortalWifi Panel
O = PortalWifi

[v3_req]
basicConstraints = critical, CA:TRUE
keyUsage = critical, digitalSignature, keyEncipherment, keyCertSign
extendedKeyUsage = serverAuth
subjectAltName = @alt

[alt]
DNS.1 = localhost
DNS.2 = wifi.portal.local
DNS.3 = wifi.portal
IP.1  = 127.0.0.1
$( [ -n "$IP_SERVIDOR" ] && echo "IP.2  = $IP_SERVIDOR" )
EOF

    correr "No se pudo generar el certificado HTTPS." \
        openssl req -x509 -newkey rsa:2048 -nodes \
        -keyout nginx/ssl/privkey.pem -out nginx/ssl/fullchain.pem \
        -days 3650 -config nginx/ssl/openssl-portalwifi.cnf -extensions v3_req

    # Copia en .crt para instalarla como confiable en las PC que usen el
    # panel y así evitar la advertencia del navegador.
    cp nginx/ssl/fullchain.pem nginx/ssl/portalwifi-ca.crt
    detalle "Válido para: localhost, 127.0.0.1${IP_SERVIDOR:+, $IP_SERVIDOR}"
else
    resultado "ya existe"
fi

# --------------------------------------------------------------------
# 7. Firewall
# --------------------------------------------------------------------
paso 7 "Firewall (puertos ${PUERTO_HTTP}/${PUERTO_HTTPS})"
if command -v firewall-cmd &> /dev/null && sudo firewall-cmd --state &> /dev/null 2>&1; then
    correr "No se pudieron abrir los puertos en firewalld." sudo firewall-cmd --permanent --add-port="${PUERTO_HTTP}/tcp"
    correr "No se pudieron abrir los puertos en firewalld." sudo firewall-cmd --permanent --add-port="${PUERTO_HTTPS}/tcp"

    # Con el controlador acá hacen falta también sus puertos. El 8080 es el
    # más importante: es por donde el AP le reporta al controlador, y sin él
    # el AP no se adopta ni aparece como conectado.
    if grep -q "^COMPOSE_PROFILES=unifi" .env 2>/dev/null; then
        # 8880 y 8843: el AP manda a los teléfonos primero ahí, al controlador,
        # antes del formulario de PORTALWIFI (ver docker-compose.yml).
        for puerto in 8443/tcp 8080/tcp 8880/tcp 8843/tcp 3478/udp 10001/udp; do
            correr "No se pudo abrir el puerto $puerto." sudo firewall-cmd --permanent --add-port="$puerto"
        done
    fi

    correr "No se pudo recargar firewalld." sudo firewall-cmd --reload
    resultado "abiertos"
else
    resultado_amarillo "firewalld inactivo"
    detalle_amarillo "Abrí los puertos ${PUERTO_HTTP} y ${PUERTO_HTTPS} a mano si tu firewall lo requiere."
fi

# --- Redirección del portal cautivo ---
# Si el puerto 80 lo tiene otro programa, PORTALWIFI queda en otro puerto,
# pero UniFi igual manda a los teléfonos del WiFi al 80. Una regla del
# firewall del sistema desvía al puerto de PORTALWIFI SOLO lo que llega al 80
# desde la red del WiFi; las PC de la oficina siguen llegando al otro
# programa, que no se toca. El detalle está en scripts/redireccion-portal.sh.
#
# La regla la pone un servicio del sistema, que la vuelve a poner en cada
# arranque (las reglas de iptables se pierden al reiniciar). Arranca después
# de Docker, que al iniciar arma sus propias reglas.
#
# Desde la 1.36.0 el mismo servicio cierra el panel (443) para la red del
# WiFi (auditoría C1): por eso se instala SIEMPRE, también cuando PORTALWIFI
# tiene el puerto 80 y no hace falta redirigir.
REDIRECCION_PORTAL=0
SCRIPT_REDIRECCION="$PROYECTO_DIR/scripts/redireccion-portal.sh"
if [ -f "$SCRIPT_REDIRECCION" ]; then
    sudo install -m 755 "$SCRIPT_REDIRECCION" /usr/local/sbin/portalwifi-redireccion-portal >>"$REGISTRO" 2>&1
    sudo tee /etc/systemd/system/portalwifi-redireccion-portal.service >/dev/null <<UNIDAD
[Unit]
Description=PORTALWIFI - portal en el puerto 80 y panel cerrado para el WiFi
After=docker.service network-online.target
Wants=network-online.target

[Service]
Type=oneshot
RemainAfterExit=yes
Environment=ENV_PORTALWIFI=$PROYECTO_DIR/.env
ExecStart=/usr/local/sbin/portalwifi-redireccion-portal aplicar
ExecStop=/usr/local/sbin/portalwifi-redireccion-portal quitar

[Install]
WantedBy=multi-user.target
UNIDAD
    sudo systemctl daemon-reload >>"$REGISTRO" 2>&1
    # restart y no solo start: si ya estaba, vuelve a leer la red y el puerto
    # del .env, por si cambiaron.
    sudo systemctl enable portalwifi-redireccion-portal.service >>"$REGISTRO" 2>&1
    sudo systemctl restart portalwifi-redireccion-portal.service >>"$REGISTRO" 2>&1
    # La salida se guarda antes de buscar en ella. Con "estado | grep -q" y
    # pipefail activo, grep corta la lectura apenas encuentra la palabra, el
    # script que escribe recibe SIGPIPE, y la línea entera cuenta como fallida
    # aunque la regla esté puesta (pasó en una instalación real).
    ESTADO_REDIRECCION="$(sudo /usr/local/sbin/portalwifi-redireccion-portal estado 2>/dev/null || true)"
    if [[ "$ESTADO_REDIRECCION" == *"Panel CERRADO"* ]]; then
        detalle_verde "Panel cerrado para el WiFi de invitados (segunda capa, además del router)."
    else
        detalle_amarillo "No se pudo cerrar el panel para el WiFi. Revisá: portalwifi-redireccion-portal estado"
    fi
    if [ "$PUERTO_HTTP" = "80" ]; then
        :
    elif [[ "$ESTADO_REDIRECCION" == *"Redirección PUESTA"* ]]; then
        REDIRECCION_PORTAL=1
        RED_WIFI="$(grep -m1 '^MIKROTIK_RED_INVITADOS=' .env | cut -d= -f2-)"
        detalle_verde "Portal cautivo: lo que llega al 80 desde ${RED_WIFI:-10.99.0.0/21} va a PORTALWIFI (${PUERTO_HTTP})."
        detalle "El programa que tiene el 80 no se tocó: el resto de la red le sigue llegando."
        if command -v firewall-cmd &> /dev/null && sudo firewall-cmd --state &> /dev/null; then
            detalle_amarillo "Con firewalld activo, un 'firewall-cmd --reload' borra esta regla:"
            detalle_amarillo "después de uno, corré  systemctl restart portalwifi-redireccion-portal"
        fi
    else
        detalle_amarillo "No se pudo poner la redirección del portal. Ver MANUAL.md, punto 9."
    fi
fi

# --- La red entre el servidor y el WiFi ---
# Las dos fallas de red que tuvo una instalación real al pasar a
# producción, y que no dan ningún error que apunte a la causa:
#   - sin una ruta hacia la red de invitados por el MikroTik, el servidor les
#     contesta a los teléfonos por la oficina, la respuesta no vuelve y el
#     teléfono queda "conectado sin internet";
#   - si la placa del MikroTik toma dirección por DHCP, el MikroTik le da una
#     ruta por defecto y el servidor ENTERO puede quedarse sin internet (pasó
#     dos veces). Además el servidor no debe recibir internet del MikroTik.
# La revisión no cambia nada; corregir agrega la ruta y le quita la salida a
# internet a esa placa, sin reiniciar la red. El detalle está en
# scripts/red-wifi.sh.
SCRIPT_RED="$PROYECTO_DIR/scripts/red-wifi.sh"
if [ -f "$SCRIPT_RED" ]; then
    sudo install -m 755 "$SCRIPT_RED" /usr/local/sbin/portalwifi-red-wifi >>"$REGISTRO" 2>&1
    ESTADO_RED=0
    SALIDA_RED="$(sudo env ENV_PORTALWIFI="$PROYECTO_DIR/.env" /usr/local/sbin/portalwifi-red-wifi revisar 2>&1)" \
        || ESTADO_RED=$?
    echo "$SALIDA_RED" >>"$REGISTRO"
    case "$ESTADO_RED" in
        0)
            detalle_verde "Red hacia el WiFi: bien (ruta a los invitados, y la placa del MikroTik sin salida a internet)."
            ;;
        3)
            detalle "Red hacia el WiFi: se revisa cuando el servidor esté conectado al MikroTik."
            detalle "Entonces correr:  portalwifi-red-wifi revisar"
            ;;
        *)
            echo "$SALIDA_RED" | grep -E '\[(!!|XX)\]' | sed 's/^ *//' | while read -r l; do detalle_amarillo "$l"; done
            echo ""
            if preguntar_si_no "¿Lo corrijo? (no reinicia la red ni corta nada)" s; then
                ESTADO_RED=0
                SALIDA_RED="$(sudo env ENV_PORTALWIFI="$PROYECTO_DIR/.env" /usr/local/sbin/portalwifi-red-wifi corregir 2>&1)" \
                    || ESTADO_RED=$?
                echo "$SALIDA_RED" >>"$REGISTRO"
                if [ "$ESTADO_RED" = "0" ]; then
                    detalle_verde "Red hacia el WiFi: corregida."
                else
                    echo "$SALIDA_RED" | sed -n '/Cómo quedó/,$p' | grep -E '\[(!!|XX)\]' | sed 's/^ *//' \
                        | while read -r l; do detalle_amarillo "$l"; done
                    detalle_amarillo "Ver MANUAL.md, punto 9 (La red hacia el WiFi)."
                fi
            else
                detalle_amarillo "Sin corregir. Para hacerlo después:  portalwifi-red-wifi corregir"
            fi
            ;;
    esac
fi

# --- Copia diaria de los registros ---
# Cada noche, a las 00:20, guarda en un .tar.gz los registros del día anterior
# de todos los contenedores, y deja solo los últimos 5. Si ya estaba instalada
# (por ejemplo, apuntando a una carpeta compartida), se respeta como está.
SCRIPT_REGISTROS="$PROYECTO_DIR/scripts/copia-registros.sh"
if [ -f "$SCRIPT_REGISTROS" ]; then
    sudo install -m 755 "$SCRIPT_REGISTROS" /usr/local/sbin/portalwifi-copia-registros >>"$REGISTRO" 2>&1
    if [ ! -f /etc/systemd/system/portalwifi-copia-registros.timer ]; then
        # Al lado de los respaldos y fuera de la carpeta del sistema, por lo
        # mismo que ellos: reinstalar no se los lleva.
        DIR_REGISTROS="$(dirname "${DIR_RESPALDOS:-$RESPALDOS_POR_DEFECTO}")/registros"
        sudo mkdir -p "$DIR_REGISTROS" >>"$REGISTRO" 2>&1
        # Tienen datos de clientes (direcciones de equipos, cédulas).
        sudo chmod 750 "$DIR_REGISTROS" >>"$REGISTRO" 2>&1 || true
        sudo tee /etc/systemd/system/portalwifi-copia-registros.service >/dev/null <<UNIDAD
[Unit]
Description=PORTALWIFI - copia diaria de los registros (guarda las ultimas 5)
After=docker.service

[Service]
Type=oneshot
Environment=PORTALWIFI_PROYECTO=$PROYECTO_DIR
ExecStart=/usr/local/sbin/portalwifi-copia-registros $DIR_REGISTROS
UNIDAD
        sudo tee /etc/systemd/system/portalwifi-copia-registros.timer >/dev/null <<'UNIDAD'
[Unit]
Description=PORTALWIFI - copia diaria de los registros, todos los dias a las 00:20

[Timer]
OnCalendar=*-*-* 00:20:00
# Si el servidor estaba apagado a esa hora, la hace apenas arranca.
Persistent=true

[Install]
WantedBy=timers.target
UNIDAD
        sudo systemctl daemon-reload >>"$REGISTRO" 2>&1
        sudo systemctl enable --now portalwifi-copia-registros.timer >>"$REGISTRO" 2>&1 || true
        detalle "Copia diaria de registros: a las 00:20, en $DIR_REGISTROS (guarda 5)."
    else
        detalle "Copia diaria de registros: ya estaba instalada, se respeta su carpeta."
    fi
fi

# --- Comando de versiones ---
# "portalwifi" publica versiones nuevas y vuelve atrás a una anterior. Se
# instala acá; el sistema se pasa al esquema de versiones al final de todo,
# cuando ya se comprobó que responde (ver "Versiones con vuelta atrás").
if [ -f "$PROYECTO_DIR/scripts/versiones.sh" ]; then
    sudo install -m 755 "$PROYECTO_DIR/scripts/versiones.sh" /usr/local/sbin/portalwifi >>"$REGISTRO" 2>&1
fi

# --- Copia de las copias de seguridad fuera del servidor ---
# Lleva las copias automáticas a otra PC de la red (5 diarias y 2 semanales,
# con 5 comprobaciones), para que un disco dañado no se lleve todo. Queda
# instalada pero apagada hasta que se le da el usuario de la otra PC con
# "portalwifi-copia-externa configurar". El detalle está en
# scripts/copia-externa.sh y en MANUAL.md.
SCRIPT_COPIA_EXTERNA="$PROYECTO_DIR/scripts/copia-externa.sh"
if [ -f "$SCRIPT_COPIA_EXTERNA" ]; then
    sudo install -m 755 "$SCRIPT_COPIA_EXTERNA" /usr/local/sbin/portalwifi-copia-externa >>"$REGISTRO" 2>&1
    # Si /etc/portalwifi/copia-externa.conf ya existe, se respeta como está.
    SALIDA_COPIA_EXTERNA="$(sudo env PROYECTO="$PROYECTO_DIR" ENV_PORTALWIFI="$PROYECTO_DIR/.env" \
        /usr/local/sbin/portalwifi-copia-externa instalar 2>&1 | tail -1)" || true
    detalle "${SALIDA_COPIA_EXTERNA#  }"
fi

# --------------------------------------------------------------------
# 8. Compilar el panel
# --------------------------------------------------------------------
# El resultado se imprime ANTES de arrancar el trabajo largo: `paso` deja el
# cursor en la misma línea esperando el resultado, así que un `detalle`
# intermedio se pegaría al final de esa línea en vez de ir debajo.
paso 8 "Compilando el panel"
resultado_amarillo "en proceso"
detalle "Puede tardar un par de minutos."
correr_con_reintentos "Falló la compilación del panel (frontend)." bash -c "cd frontend && npm install && npm run build"
detalle_verde "Panel compilado."

# --------------------------------------------------------------------
# 9. Base de datos con los datos
# --------------------------------------------------------------------
# Este es el paso propio de este instalador. El orden importa mucho:
#
#   1. Se levanta SOLO Postgres. El backend NO, porque al arrancar corre las
#      migraciones y crea las tablas vacías; el archivo que vamos a restaurar
#      también las crea, y chocarían ("relation already exists").
#   2. Se restaura.
#   3. Recién después se levanta el resto. El backend ve las tablas ya
#      creadas y las 29 migraciones ya anotadas en schema_migrations, así que
#      no aplica ninguna; y el seed ve que el usuario admin ya existe y no lo
#      recrea. Todo encaja solo, sin tocar código.
paso 9 "Restaurando la base de datos"
resultado_amarillo "en proceso"

correr_con_reintentos "No se pudo levantar la base de datos." docker compose up -d postgres

# Se pregunta por TCP (-h 127.0.0.1) y no por el socket, a propósito.
#
# La primera vez que arranca, la imagen de Postgres crea la base con un
# servidor TEMPORAL que escucha solo por socket, lo apaga, y recién después
# arranca el definitivo. Preguntando por el socket, pg_isready le contesta
# "listo" al temporal, y la consulta siguiente cae en el hueco entre los dos:
# "connection to server on socket failed". Pasó en la prueba sobre Leap 15.6,
# y en la de Leap 16.0 no, por pura suerte de tiempos. El temporal nunca
# escucha por TCP, así que por ahí solo contesta el definitivo.
printf '          Esperando a que la base responda '
BASE_LISTA=0
for _ in $(seq 1 60); do
    if docker compose exec -T postgres pg_isready -q -h 127.0.0.1 </dev/null >/dev/null 2>&1; then
        BASE_LISTA=1
        break
    fi
    printf '.'
    sleep 2
done
echo ""
[ "$BASE_LISTA" = "1" ] || abortar "La base de datos no arrancó. Revisá: docker compose logs postgres"

# Se leen del .env, no se asumen: si alguien los cambió, hay que respetarlos.
PG_USUARIO="$(grep -m1 '^POSTGRES_USER=' .env | cut -d= -f2-)"
PG_BASE="$(grep -m1 '^POSTGRES_DB=' .env | cut -d= -f2-)"
PG_USUARIO="${PG_USUARIO:-wifi_portal}"
PG_BASE="${PG_BASE:-wifi_portal}"

# -t -A: sin encabezados ni alineación, para poder comparar el resultado tal cual.
#
# El </dev/null no es decorativo. `docker compose exec` conecta la entrada
# estándar aunque se le pase -T, y esta función se llama DENTRO del bucle que
# va leyendo el manifiesto línea por línea: sin cerrarle la entrada, se come
# el resto del archivo y el bucle termina después de comprobar una sola tabla,
# dando por buena una restauración que nunca se revisó entera.
#
# El "|| true" también importa: con set -e y pipefail, una consulta que
# falla dentro de VAR="$(...)" corta el script EN EL ACTO, sin mostrar
# ningún mensaje (en la prueba sobre Leap 15.6 terminó así, con código 2 y la
# pantalla en blanco). Acá la función nunca corta: devuelve vacío, y quien la
# llama decide qué hacer con eso.
consultar_base() {
    { docker compose exec -T postgres psql -U "$PG_USUARIO" -d "$PG_BASE" -t -A -c "$1" \
        </dev/null 2>>"$REGISTRO" | tr -d '[:space:]'; } || true
}

# ¿Ya hay datos adentro? Puede pasar en una segunda corrida, o si alguien
# levantó el sistema antes de instalar. Nunca se pisa sin preguntar.
HAY_TABLAS="$(consultar_base "SELECT to_regclass('public.wifi_clients') IS NOT NULL;")"
case "$HAY_TABLAS" in
    t|f) ;;
    *) abortar "La base de datos arrancó pero no responde a las consultas.
  Revisá:  cd $PROYECTO_DIR && docker compose logs postgres" ;;
esac
RESTAURAR=1

if [ "$INSTALACION_VACIA" = "1" ]; then
    RESTAURAR=0
    if [ "$HAY_TABLAS" = "t" ]; then
        detalle "La base ya tiene tablas (una corrida anterior): se conserva."
    else
        detalle "Base nueva: el sistema crea sus tablas al arrancar."
    fi
elif [ "$SIN_DATOS" = "1" ]; then
    RESTAURAR=0
    if [ "$HAY_TABLAS" != "t" ]; then
        abortar "La base de datos está vacía y el paquete ya no trae los datos.
  No hay nada que restaurar. Volvé a copiar la carpeta PORTALWIFI completa
  desde el pendrive (o armá el paquete de nuevo) y reintentá."
    fi
    detalle "Se conserva la base del servidor ($(consultar_base "SELECT count(*) FROM wifi_clients;") clientes)."
elif [ "$HAY_TABLAS" = "t" ]; then
    CLIENTES_AHORA="$(consultar_base "SELECT count(*) FROM wifi_clients;")"
    echo ""
    linea "-"
    echo "${AMARILLO}  LA BASE DE DATOS YA TIENE INFORMACIÓN${FIN}"
    echo "  Hay ${CLIENTES_AHORA:-?} cliente(s) registrado(s) en este servidor."
    echo ""
    echo "  Restaurar significa BORRAR todo eso y dejar en su lugar los datos"
    echo "  que vinieron en el paquete. No se puede deshacer."
    echo ""
    echo "${GRIS}  Si esta es la segunda vez que corrés el instalador y la primera"
    echo "  ya restauró bien, respondé que NO: los datos ya están.${FIN}"
    linea "-"
    if preguntar_si_no "¿Borrar lo que hay y restaurar el paquete?" "n"; then
        if confirmar_escribiendo "BORRAR"; then
            detalle "Vaciando la base..."
            # DROP SCHEMA se lleva las tablas, los índices, las secuencias y
            # las restricciones de una sola vez. Borrar tabla por tabla deja
            # secuencias y tipos sueltos que después hacen fallar la
            # restauración por un motivo que no se entiende.
            correr "No se pudo vaciar la base de datos." \
                docker compose exec -T postgres psql -U "$PG_USUARIO" -d "$PG_BASE" \
                -v ON_ERROR_STOP=1 -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public;"
        else
            detalle_amarillo "No escribiste BORRAR: no se tocó la base."
            RESTAURAR=0
        fi
    else
        RESTAURAR=0
        detalle "Se deja la base como está."
    fi
fi

if [ "$RESTAURAR" = "1" ]; then
    detalle "Cargando los datos..."
    # El archivo se copia ADENTRO del contenedor y se carga desde ahí, en vez
    # de mandarlo por la entrada estándar. Con `psql < archivo`, un error a
    # mitad de camino deja la base a medio llenar y psql igual termina con
    # éxito; así, -v ON_ERROR_STOP=1 corta en el primer problema y el
    # instalador se entera.
    correr "No se pudo copiar el archivo de datos al contenedor." \
        docker compose cp "$DUMP" postgres:/tmp/portalwifi-datos.sql

    if ! docker compose exec -T postgres psql -U "$PG_USUARIO" -d "$PG_BASE" \
            -v ON_ERROR_STOP=1 -q -f /tmp/portalwifi-datos.sql </dev/null >>"$REGISTRO" 2>&1; then
        docker compose exec -T postgres rm -f /tmp/portalwifi-datos.sql </dev/null >/dev/null 2>&1 || true
        abortar "Falló la carga de los datos. La base quedó a medio llenar.
  Volvé a correr bash instalar.sh y respondé que SÍ a borrar y restaurar."
    fi
    docker compose exec -T postgres rm -f /tmp/portalwifi-datos.sql </dev/null >/dev/null 2>&1 || true
    detalle_verde "Datos cargados."
fi

# --- Comprobación ---
# No alcanza con que psql haya terminado sin error: se cuentan las filas y se
# comparan contra lo que anotó el empaquetador. Un respaldo que no se
# comprueba da tranquilidad sin darla.
#
# Solo si se ACABA de restaurar. Si se eligió conservar la base, compararla
# con el paquete no tiene sentido: el sistema siguió funcionando desde que se
# armó, y cada inicio de sesión, cada respaldo y cada cliente nuevo cambian
# los números. Antes se comparaba igual y daba siempre una falsa alarma (en la
# prueba: audit_log 3683 contra 3682, por un solo inicio de sesión), que
# además hacía una pregunta de más y corría todas las respuestas siguientes.
FALLOS=0
if [ "$INSTALACION_VACIA" = "1" ]; then
    detalle "Instalación vacía: no hay datos que comprobar."
elif [ "$RESTAURAR" = "0" ]; then
    detalle "Se conservó la base: no se compara con el paquete, porque el"
    detalle "sistema siguió funcionando y sus números ya son otros."
elif [ -f "$MANIFIESTO" ]; then
    echo ""
    detalle "Comprobando la restauración:"
    while IFS='=' read -r clave esperado; do
        case "$clave" in
            filas.*) ;;
            *) continue ;;
        esac
        tabla="${clave#filas.}"
        # El manifiesto se genera en Windows. Si por lo que sea llegó con
        # finales de línea CR+LF, el valor sería "785\r" y NINGUNA tabla
        # coincidiría: la instalación se daría por fallida estando perfecta.
        esperado="${esperado%$'\r'}"
        real="$(consultar_base "SELECT count(*) FROM $tabla;")"
        real="${real:-0}"
        if [ "$real" = "$esperado" ]; then
            printf '%s            %-24s %6s  %sOK%s\n' "$GRIS" "$tabla" "$real" "$VERDE" "$FIN"
        else
            printf '            %-24s %6s  %sse esperaban %s%s\n' "$tabla" "$real" "$ROJO" "$esperado" "$FIN"
            FALLOS=$((FALLOS + 1))
        fi
    done < "$MANIFIESTO"
else
    detalle_amarillo "Sin manifiesto: no puedo comprobar los conteos."
fi

if [ "$FALLOS" -gt 0 ]; then
    echo ""
    echo "${ROJO}  $FALLOS tabla(s) no coinciden con el paquete.${FIN}"
    if ! preguntar_si_no "¿Seguir igual? (lo normal es NO y volver a restaurar)" "n"; then
        abortar "Restauración incompleta. Volvé a correr bash instalar.sh y restaurá de nuevo."
    fi
elif [ "$RESTAURAR" = "1" ]; then
    detalle_verde "Todas las tablas coinciden con el paquete."
fi

# --- Usuarios del panel ---
# Los usuarios vinieron en los datos. El sistema, al arrancar, crea el
# usuario de ADMIN_DEFAULT_USERNAME si no hay uno con ese nombre; así que
# ese nombre tiene que ser uno de los restaurados, o aparece una cuenta de
# administrador de más. Se ajusta acá, antes de levantar el backend.
#
# consultar_base le borra los espacios a la salida, por eso los nombres se
# separan con comas sin espacio y se muestran después.
USUARIOS_CRUDO="$(consultar_base "SELECT string_agg(username, ',' ORDER BY created_at) FROM users;")"
USUARIOS="${USUARIOS_CRUDO//,/, }"
if [ -n "$USUARIOS_CRUDO" ]; then
    poner_en_env ADMIN_DEFAULT_USERNAME "${USUARIOS_CRUDO%%,*}"

    echo ""
    linea "-"
    echo "${CIAN}  CÓMO SE ENTRA AL PANEL${FIN}"
    echo "  Usuario(s) restaurado(s): ${USUARIOS}"
    echo "  La contraseña es la MISMA que se usaba en el equipo de origen."
    linea "-"
    if preguntar_si_no "¿Querés ponerle una contraseña nueva a un usuario?" "n"; then
        USUARIO_RESET="$(preguntar "¿Cuál usuario?" "${USUARIOS_CRUDO%%,*}")"
        CLAVE_NUEVA="$(preguntar_clave "Contraseña nueva para $USUARIO_RESET")"
        # No se genera el hash acá: bcrypt vive en el backend. Se borra la
        # fila y se deja que el seed la vuelva a crear al arrancar, que es
        # exactamente lo que hace en una instalación nueva.
        #
        # audit_log.actor_id y settings.updated_by son ON DELETE SET NULL, así
        # que el historial NO se pierde: las entradas quedan sin autor.
        # Las comillas simples del nombre se duplican: es como se escapan en
        # SQL, y sin eso un usuario llamado O'Brien rompería la consulta.
        if docker compose exec -T postgres psql -U "$PG_USUARIO" -d "$PG_BASE" \
                -v ON_ERROR_STOP=1 -c "DELETE FROM users WHERE username = '${USUARIO_RESET//\'/\'\'}';" \
                </dev/null >>"$REGISTRO" 2>&1; then
            # El backend lo va a recrear con estos valores al arrancar.
            poner_en_env ADMIN_DEFAULT_USERNAME "$USUARIO_RESET"
            poner_en_env ADMIN_DEFAULT_PASSWORD "$CLAVE_NUEVA"
            detalle_verde "Listo: '$USUARIO_RESET' se recrea con la contraseña nueva al arrancar."
            detalle "Las entradas viejas de auditoría quedan sin autor, pero no se borran."
        else
            detalle_amarillo "No se pudo. Se entra con la contraseña de siempre."
        fi
    fi
fi

# --------------------------------------------------------------------
# 10. Levantar el sistema
# --------------------------------------------------------------------
# Recién acá arranca el backend, con la base ya llena: ve las 29 migraciones
# anotadas y no aplica ninguna, y ve al usuario del panel y no lo recrea.
paso 10 "Levantando el sistema"
resultado_amarillo "en proceso"
detalle "La primera vez descarga y compila las imágenes; puede tardar."
# Con SELinux activo (Leap 16 de fábrica), las carpetas que se montan en los
# contenedores tienen que estar etiquetadas como container_file_t, o nginx no
# puede leer su configuración ni el backend escribir los respaldos. Se hace
# acá, recién ahora, porque el panel compilado (frontend/dist) y el
# certificado recién existen después de los pasos 6 y 8.
#
# Se etiqueta la carpeta del sistema entera y no carpeta por carpeta: así un
# montaje nuevo que se agregue mañana al docker-compose no vuelve a romper.
if selinux_activo; then
    detalle "SELinux activo: etiquetando las carpetas para los contenedores."
    ETIQUETAS_OK=1
    etiquetar_para_contenedores "$PROYECTO_DIR" || ETIQUETAS_OK=0
    etiquetar_para_contenedores "$DIR_RESPALDOS" || ETIQUETAS_OK=0
    if [ "$ETIQUETAS_OK" = "1" ]; then
        detalle_verde "Carpetas etiquetadas."
    else
        detalle_amarillo "No se pudieron etiquetar. Si nginx o el backend fallan con"
        detalle_amarillo "'Permission denied', instalá container-selinux y reintentá:"
        detalle_amarillo "    sudo zypper install container-selinux"
    fi
fi

correr_con_reintentos "docker compose no pudo levantar los contenedores." docker compose up -d --build
detalle_verde "Contenedores levantados."

# --------------------------------------------------------------------
# 11. Publicidad y permisos
# --------------------------------------------------------------------
# La publicidad va aparte de la base porque no ESTÁ en la base: la tabla
# "promo" guarda el NOMBRE del archivo, y el archivo vive en un volumen de
# Docker. Con la tabla restaurada y el archivo ausente, la publicidad apunta
# a la nada y el portal muestra un hueco.
#
# Se hace con el sistema ya levantado y no antes: así el volumen existe
# seguro, sin tener que adivinar su nombre ni pedirle a compose que cree el
# contenedor a medias.
paso 11 "Publicidad y permisos"
resultado_amarillo "en proceso"

if [ ! -f "$PUBLICIDAD" ]; then
    detalle "El paquete no traía publicidad. Se puede subir desde el panel."
else
    VOLUMEN_PROMO="$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/app/uploads"}}{{.Name}}{{end}}{{end}}' \
        "$(docker compose ps -q backend | head -1)" 2>>"$REGISTRO")"

    if [ -z "$VOLUMEN_PROMO" ]; then
        detalle_amarillo "No encontré el volumen de la publicidad. Subila desde el panel."
    else
        correr "No se pudieron restaurar los archivos de publicidad." \
            docker run --rm --security-opt label=disable \
            -v "${VOLUMEN_PROMO}:/destino" -v "${DATOS_DIR}:/origen:ro" \
            alpine:3.20 tar -xf /origen/publicidad.tar -C /destino
        detalle_verde "Publicidad restaurada en el volumen $VOLUMEN_PROMO"
    fi
fi

# --- Permisos de las carpetas montadas ---
#
# "Logs", la carpeta de respaldos y el volumen de la publicidad se montan
# desde el servidor, pero Docker los crea con dueño root y el backend corre
# como un usuario sin privilegios. Sin esto, en Linux la depuración de logs y
# las copias automáticas fallan con "permiso denegado" — y fallan a los meses,
# cuando ya nadie se acuerda de esto. En Windows no se nota, porque Docker
# Desktop monta todo con permisos abiertos.
#
# El chown se hace DESDE ADENTRO del contenedor (donde sí somos root) para no
# tener que adivinar el número de usuario que usa la imagen.
mkdir -p Logs
PERMISOS_OK=1
for carpeta in /app/logs-archivados /app/respaldos /app/uploads; do
    docker compose exec -T -u 0 backend chown -R appuser:appgroup "$carpeta" </dev/null >>"$REGISTRO" 2>&1 || PERMISOS_OK=0
done
if [ "$PERMISOS_OK" = "1" ]; then
    detalle_verde "Permisos ajustados."
else
    detalle_amarillo "Alguna carpeta no se pudo ajustar. Si fallan las copias de"
    detalle_amarillo "seguridad o la depuración de logs, revisá los permisos de:"
    detalle_amarillo "$PROYECTO_DIR/Logs  y  $DIR_RESPALDOS"
fi

# --------------------------------------------------------------------
# 12. Portal cautivo en UniFi
#
# Deja el Guest Hotspot del controlador apuntando a este servidor. Sin esto,
# el sistema entero queda instalado y funcionando pero los invitados NUNCA
# ven el formulario: se conectan al WiFi y no pasa nada.
#
# Se hace acá, y no a mano, por lo que costó descubrirlo. Hay dos ajustes del
# controlador que rompen el portal SIN dar ningún error — ni en el teléfono,
# ni en el controlador, ni en los logs de NGINX, porque la petición nunca
# llega a salir del teléfono:
#
#   portal_use_hostname = true
#       UniFi manda a los invitados a un NOMBRE en vez de a la IP. Ese nombre
#       tiene que resolver por DNS dentro de la red de invitados; si no hay
#       una entrada estática en el router, el teléfono no llega a ningún lado.
#
#   redirect_https = true
#       Manda a los invitados por HTTPS. Con certificado autofirmado, el
#       mini-navegador de portal cautivo de Android y iOS no ofrece la opción
#       de "continuar igual" que sí da un navegador normal: falla y listo.
#
# Ambos vienen activados de fábrica en algunas versiones del controlador.
# --------------------------------------------------------------------
paso 12 "Portal cautivo en UniFi"
[ "${PERFIL_UNIFI:-}" = "unifi" ] && resultado_amarillo "preparando"

configurar_portal_unifi() {
    local cookies cabeceras ajustes cuerpo credenciales api ruta_login csrf codigo id

    # mktemp crea con permisos 600. Importa: acá pasan la contraseña de UniFi
    # y el objeto de configuración completo del controlador.
    cookies="$(mktemp)"; cabeceras="$(mktemp)"; ajustes="$(mktemp)"
    cuerpo="$(mktemp)"; credenciales="$(mktemp)"
    trap 'rm -f "$cookies" "$cabeceras" "$ajustes" "$cuerpo" "$credenciales"' RETURN

    # El cuerpo del login se arma con node y no con echo, para que una
    # contraseña con comillas o barras no rompa el JSON.
    node -e '
        const fs = require("fs");
        fs.writeFileSync(process.argv[3], JSON.stringify({
            username: process.argv[1],
            password: process.argv[2],
        }));
    ' "$UNIFI_USUARIO" "$UNIFI_CLAVE" "$credenciales" >>"$REGISTRO" 2>&1 || return 1

    # UniFi OS (UDM, Cloud Key, UniFi OS Server) usa /api/auth/login y manda
    # un token CSRF; el Network Application clásico usa /api/login y no lo pide.
    if [ -n "$UNIFI_PREFIJO" ]; then
        ruta_login="/api/auth/login"
    else
        ruta_login="/api/login"
    fi

    codigo="$(curl -sk "${UNIFI_URL_AQUI}${ruta_login}" -X POST \
        -H 'Content-Type: application/json' --data-binary "@$credenciales" \
        -c "$cookies" -D "$cabeceras" -o /dev/null -w '%{http_code}' --max-time 20 2>>"$REGISTRO")"
    if [ "$codigo" != "200" ]; then
        echo "Login en UniFi devolvió $codigo" >>"$REGISTRO"
        return 2
    fi

    csrf="$(grep -i '^x-csrf-token:' "$cabeceras" | tr -d '\r' | awk '{print $2}')"
    api="${UNIFI_URL_AQUI}${UNIFI_PREFIJO}/api/s/${UNIFI_SITIO:-default}"

    curl -sk "$api/get/setting" -b "$cookies" -o "$ajustes" --max-time 20 >>"$REGISTRO" 2>&1 || return 3

    # Se manda el objeto COMPLETO con los campos cambiados encima: el
    # controlador rechaza las actualizaciones parciales de este endpoint.
    id="$(node -e '
        const fs = require("fs");
        const datos = JSON.parse(fs.readFileSync(process.argv[1], "utf8")).data;
        const g = datos.find((s) => s.key === "guest_access");
        if (!g) process.exit(1);
        g.portal_enabled = true;
        g.auth = "custom";              // portal externo: el nuestro
        g.custom_ip = process.argv[3];  // a dónde mandar a los invitados
        // Por IP, salvo que ya se haya pasado a un NOMBRE (1.29.4): eso
        // solo se enciende con el nombre resolviendo en el router (entrada
        // DNS estática), y apagarlo acá volvería a mostrar la IP en la barra
        // del teléfono. Se respeta como esté.
        if (!(g.portal_use_hostname && g.portal_hostname)) g.portal_use_hostname = false;
        g.redirect_https = false;       // por HTTP, sin certificado de por medio
        fs.writeFileSync(process.argv[2], JSON.stringify(g));
        process.stdout.write(g._id);
    ' "$ajustes" "$cuerpo" "$IP_PORTAL" 2>>"$REGISTRO")" || return 4
    [ -n "$id" ] || return 4

    codigo="$(curl -sk "$api/set/setting/guest_access/$id" -X PUT -b "$cookies" \
        ${csrf:+-H "x-csrf-token: $csrf"} -H 'Content-Type: application/json' \
        --data-binary "@$cuerpo" -o /dev/null -w '%{http_code}' --max-time 20 2>>"$REGISTRO")"
    [ "$codigo" = "200" ] || { echo "PUT del portal devolvió $codigo" >>"$REGISTRO"; return 5; }

    # Comprobación: se relee del controlador en vez de confiar en el 200.
    curl -sk "$api/get/setting" -b "$cookies" -o "$ajustes" --max-time 20 >>"$REGISTRO" 2>&1 || return 6
    node -e '
        const fs = require("fs");
        const g = JSON.parse(fs.readFileSync(process.argv[1], "utf8")).data
            .find((s) => s.key === "guest_access");
        const mal = [];
        if (!g.portal_enabled) mal.push("portal_enabled");
        if (g.auth !== "custom") mal.push("auth");
        if (g.portal_use_hostname && !g.portal_hostname) mal.push("portal_use_hostname sin nombre");
        if (g.redirect_https) mal.push("redirect_https");
        if (g.custom_ip !== process.argv[2]) mal.push("custom_ip");
        if (mal.length) { console.error("no quedaron aplicados: " + mal.join(", ")); process.exit(1); }
    ' "$ajustes" "$IP_PORTAL" >>"$REGISTRO" 2>&1 || return 7

    return 0
}

# Desde dónde se habla con el controlador. El backend usa UNIFI_URL, que con
# el controlador en este servidor es "https://unifi:8443": ese nombre solo
# existe ADENTRO de la red de Docker, y este script corre afuera. Antes se
# usaba igual, y el paso quedaba siempre "pendiente" sin haber podido llegar
# nunca al controlador. Desde el servidor, el controlador está en localhost.
UNIFI_URL_AQUI="${UNIFI_URL:-}"
[ "${PERFIL_UNIFI:-}" = "unifi" ] && UNIFI_URL_AQUI="https://localhost:8443"

# Deja listo el controlador recién instalado: espera a que arranque (la
# primera vez tarda un par de minutos) y, si todavía no tiene administrador,
# lo crea con el usuario y la contraseña del .env. Es lo mismo que hace su
# asistente en el navegador, por la misma API.
#
# Se comprueba al final entrando con ese usuario: si entra, el backend
# también va a poder.
UNIFI_LOCAL_LISTO=0
preparar_unifi_local() {
    local datos intento
    datos="$(mktemp)"
    trap 'rm -f "$datos"' RETURN

    for intento in $(seq 1 36); do
        curl -sk --max-time 8 "$UNIFI_URL_AQUI/status" 2>/dev/null | grep -q '"up":true' && break
        [ "$intento" = "36" ] && return 1
        sleep 10
    done

    # Si se reinstala conservando la base de UniFi, o esa base salió de una
    # copia restaurada, puede faltarle al usuario de Mongo el permiso sobre
    # unifi_restore y al administrador la contraseña local: las dos cosas
    # pasaron en una instalación real. Se reparan antes de intentar
    # entrar (ver scripts/unifi-reparar.sh). En una base nueva no hay nada
    # que reparar y no toca nada.
    if [ -x /usr/local/sbin/portalwifi-unifi-reparar ]; then
        sudo /usr/local/sbin/portalwifi-unifi-reparar "$PROYECTO_DIR" </dev/null >>"$REGISTRO" 2>&1 || true
    fi

    node -e '
        require("fs").writeFileSync(process.argv[3],
            JSON.stringify({ username: process.argv[1], password: process.argv[2] }));
    ' "$UNIFI_USUARIO" "$UNIFI_CLAVE" "$datos" 2>>"$REGISTRO" || return 1
    if [ "$(curl -sk -o /dev/null -w '%{http_code}' --max-time 20 -X POST "$UNIFI_URL_AQUI/api/login" \
            -H 'Content-Type: application/json' --data-binary "@$datos" 2>>"$REGISTRO")" = "200" ]; then
        return 0   # ya tenía administrador
    fi

    node -e '
        require("fs").writeFileSync(process.argv[3], JSON.stringify({
            cmd: "add-default-admin", name: process.argv[1],
            email: "admin@portalwifi.local", x_password: process.argv[2],
        }));
    ' "$UNIFI_USUARIO" "$UNIFI_CLAVE" "$datos" 2>>"$REGISTRO" || return 1
    curl -sk --max-time 20 -X POST "$UNIFI_URL_AQUI/api/cmd/sitemgr" -H 'Content-Type: application/json' \
        --data-binary "@$datos" >>"$REGISTRO" 2>&1 || return 1
    curl -sk --max-time 20 -X POST "$UNIFI_URL_AQUI/api/cmd/system" -H 'Content-Type: application/json' \
        -d '{"cmd":"set-installed"}' >>"$REGISTRO" 2>&1 || return 1

    node -e '
        require("fs").writeFileSync(process.argv[3],
            JSON.stringify({ username: process.argv[1], password: process.argv[2] }));
    ' "$UNIFI_USUARIO" "$UNIFI_CLAVE" "$datos" 2>>"$REGISTRO" || return 1
    [ "$(curl -sk -o /dev/null -w '%{http_code}' --max-time 20 -X POST "$UNIFI_URL_AQUI/api/login" \
        -H 'Content-Type: application/json' --data-binary "@$datos" 2>>"$REGISTRO")" = "200" ]
}

if [ -f "$PROYECTO_DIR/scripts/unifi-reparar.sh" ]; then
    sudo install -m 755 "$PROYECTO_DIR/scripts/unifi-reparar.sh" /usr/local/sbin/portalwifi-unifi-reparar >>"$REGISTRO" 2>&1
fi

if [ "${PERFIL_UNIFI:-}" = "unifi" ] && [ -n "${UNIFI_USUARIO:-}" ] && [ -n "${UNIFI_CLAVE:-}" ] \
        && command -v node >/dev/null 2>&1; then
    detalle "Esperando al controlador UniFi (la primera vez tarda unos minutos)..."
    if preparar_unifi_local; then
        UNIFI_LOCAL_LISTO=1
        detalle_verde "Controlador UniFi listo: se entra con el usuario '$UNIFI_USUARIO'."
        # Otra vez, ahora que ya hay administrador: el paso que fija la
        # dirección a la que se reportan los AP necesita entrar al controlador,
        # y en una instalación nueva la primera pasada (antes de crear el
        # administrador) no pudo. Sin esto, el primer AP que se adopte queda
        # trabado en "Adoptando" (pasó con el U7 Pro el 02-10-2026). El backend
        # igual lo revisa cada 30 minutos.
        if [ -x /usr/local/sbin/portalwifi-unifi-reparar ]; then
            if sudo /usr/local/sbin/portalwifi-unifi-reparar "$PROYECTO_DIR" </dev/null >>"$REGISTRO" 2>&1; then
                detalle "Los AP nuevos se van a reportar a ${IP_PORTAL:-este servidor} (se adoptan sin trabarse)."
            else
                detalle_amarillo "No se pudo fijar la dirección de reporte de los AP: correr portalwifi-unifi-reparar."
            fi
        fi
    else
        detalle_amarillo "El controlador UniFi no quedó listo. Revisá: docker compose logs unifi"
        detalle_amarillo "Si la base de UniFi viene de antes con otra contraseña del admin:"
        detalle_amarillo "  portalwifi-unifi-reparar --forzar-clave   (le pone la del .env)"
    fi
fi

if [ "$PUERTO_HTTP" != "80" ] && [ "$REDIRECCION_PORTAL" != "1" ] && [ -n "${UNIFI_URL:-}" ]; then
    # UniFi manda a los invitados a http://IP/... sin puerto: al 80. Con
    # PORTALWIFI en otro puerto, les respondería el otro programa. Configurar
    # el portal así dejaría el WiFi sin formulario, que es peor que no
    # configurarlo.
    [ "${PERFIL_UNIFI:-}" = "unifi" ] || resultado_amarillo "pendiente"
    detalle_amarillo "PORTALWIFI no tiene el puerto 80, y el portal cautivo lo necesita."
    detalle_amarillo "No se configura UniFi hasta resolverlo (ver al final)."
elif [ -z "${UNIFI_URL:-}" ] || [ -z "${UNIFI_USUARIO:-}" ] || [ -z "${UNIFI_CLAVE:-}" ]; then
    resultado_amarillo "sin controlador"
    detalle "Todavía no hay controlador configurado."
    detalle "Cuando lo tengas, volvé a correr este instalador y lo deja listo."
elif [ "${PERFIL_UNIFI:-}" = "unifi" ] && [ "$UNIFI_LOCAL_LISTO" = "0" ]; then
    resultado_amarillo "pendiente"
    detalle "El controlador de este servidor todavía no está listo. Cuando"
    detalle "arranque, volvé a correr este instalador y configura el portal solo."
elif ! command -v node >/dev/null 2>&1; then
    resultado_amarillo "sin node"
    detalle_amarillo "Hace falta Node.js para este paso. Configuralo a mano:"
    detalle_amarillo "docs/unifi-setup.md, sección 3."
else
    if configurar_portal_unifi; then
        # Con el controlador de este servidor el paso ya mostró "preparando"
        # en su línea; otro resultado quedaría suelto en una línea aparte.
        if [ "${PERFIL_UNIFI:-}" = "unifi" ]; then
            detalle_verde "Portal cautivo configurado en UniFi."
        else
            resultado "OK"
        fi
        detalle "Invitados redirigidos a: http://${IP_PORTAL}/guest/..."
        detalle "Portal externo activado, por IP y por HTTP."
    else
        resultado_amarillo "no se pudo"
        detalle_amarillo "El sistema queda funcionando, pero los invitados NO van a ver"
        detalle_amarillo "el formulario hasta que esto se configure."
        detalle_amarillo "Hacelo a mano siguiendo docs/unifi-setup.md, sección 3."
        detalle_amarillo "Detalle del fallo en: $REGISTRO"
    fi
fi

# ====================================================================
# Verificación final
# ====================================================================
echo ""
printf '  Esperando a que el sistema responda '
listo=0
for _ in $(seq 1 45); do
    if curl -sk "https://localhost:${PUERTO_HTTPS}/api/health" 2>/dev/null | grep -q '"status":"ok"'; then
        listo=1
        break
    fi
    printf '.'
    sleep 2
done
echo ""

IP="$(obtener_ip)"
CLIENTES_FINAL="$(consultar_base "SELECT count(*) FROM wifi_clients;" 2>/dev/null || echo '?')"

echo ""
linea "="
echo "  ESTADO DEL SISTEMA"
linea "-"
if [ "$listo" = "1" ]; then
    fila "Instalación" "${VERDE}completa${FIN}"
    fila "Backend" "${VERDE}OK${FIN}"
else
    fila "Instalación" "${AMARILLO}con observaciones${FIN}"
    fila "Backend" "${AMARILLO}todavía no responde${FIN}"
fi
fila "Clientes" "${CLIENTES_FINAL} en la base"
fila "Respaldos" "$DIR_RESPALDOS"
linea "-"
SUFIJO_HTTPS=""; [ "$PUERTO_HTTPS" != "443" ] && SUFIJO_HTTPS=":$PUERTO_HTTPS"
SUFIJO_HTTP="";  [ "$PUERTO_HTTP" != "80" ]   && SUFIJO_HTTP=":$PUERTO_HTTP"
fila "Panel" "https://${IP:-IP_DEL_SERVIDOR}${SUFIJO_HTTPS}/"
fila "Portal" "http://${IP:-IP_DEL_SERVIDOR}${SUFIJO_HTTP}/portal/"
if grep -q "^COMPOSE_PROFILES=unifi" .env 2>/dev/null; then
    fila "UniFi" "https://${IP:-IP_DEL_SERVIDOR}:8443/"
fi
linea "="

if [ -n "${USUARIOS:-}" ]; then
    echo ""
    echo "${CIAN}  Al panel se entra con: ${USUARIOS}${FIN}"
fi

if [ "$PUERTO_HTTP" != "80" ] && [ "$REDIRECCION_PORTAL" = "1" ]; then
    echo ""
    echo "${CIAN}  PORTAL CAUTIVO POR REDIRECCIÓN${FIN}"
    echo "  PORTALWIFI está en el puerto $PUERTO_HTTP. Los teléfonos del WiFi que llegan"
    echo "  al 80 se mandan a PORTALWIFI; el resto de la red sigue llegando al"
    echo "  programa que tiene el 80, que no se tocó."
    echo "  Hace falta que los teléfonos lleguen a este servidor con su dirección"
    echo "  de la red del WiFi, sin NAT en el router. Comprobalo con un teléfono"
    echo "  real cuando conectes los equipos."
elif [ "$PUERTO_HTTP" != "80" ]; then
    echo ""
    echo "${AMARILLO}  EL PORTAL CAUTIVO TODAVÍA NO PUEDE FUNCIONAR${FIN}"
    echo "  PORTALWIFI quedó en el puerto $PUERTO_HTTP porque el 80 lo usa otro"
    echo "  programa. UniFi manda a los invitados al 80, así que antes de"
    echo "  conectar UniFi hay que elegir una de estas:"
    echo "    - que el programa del 80 le pase a PORTALWIFI las direcciones"
    echo "      /guest/ y /portal/ (un proxy: no le quita nada al otro), o"
    echo "    - darle a PORTALWIFI una IP propia en este servidor, o"
    echo "    - mover PORTALWIFI a otro servidor que tenga el 80 libre."
    echo "  Ver MANUAL.md, punto 9."
fi

# Con el controlador en este servidor queda algo que ningún script puede
# decidir: qué hacer con el AP, que sigue adoptado por el controlador anterior.
if grep -q "^COMPOSE_PROFILES=unifi" .env 2>/dev/null; then
    echo ""
    if [ "${UNIFI_LOCAL_LISTO:-0}" = "1" ]; then
        echo "${CIAN}  CONTROLADOR UNIFI LISTO, SIN EQUIPOS TODAVÍA${FIN}"
        echo "  Entrá a https://${IP:-IP_DEL_SERVIDOR}:8443/ con el usuario '$UNIFI_USUARIO'."
    else
        echo "${AMARILLO}  EL CONTROLADOR UNIFI TODAVÍA NO ESTÁ LISTO${FIN}"
        echo "  Cuando arranque, volvé a correr bash instalar.sh."
    fi
    echo "  El punto de acceso sigue adoptado por el controlador viejo: cuando"
    echo "  lo conectes a esta red, restaurá una copia del controlador anterior"
    echo "  o adoptalo de nuevo. Ver docs/unifi-setup.md."
    echo "  ${AMARILLO}Después de restaurar una copia de UniFi, corré SIEMPRE:${FIN}"
    echo "    portalwifi-unifi-reparar"
    echo "  (la copia puede traer al admin sin contraseña local: nadie podría"
    echo "  entrar, ni PORTALWIFI. Ver MANUAL.md, punto 9.)"
fi

if [ "$SIN_DATOS" = "0" ]; then
    echo ""
    echo "${AMARILLO}  LA COPIA DE LOS DATOS TIENE CÉDULAS Y TELÉFONOS${FIN}"
    echo "  Tanto el pendrive como $DATOS_DIR tienen los datos de"
    echo "  todos los clientes. Guardalos donde no los pueda leer cualquiera:"
    echo "  en este servidor la carpeta quedó solo para root."
fi

if [ "$listo" != "1" ]; then
    echo ""
    echo "${AMARILLO}  Los contenedores están arriba pero el backend no respondió.${FIN}"
    echo "${AMARILLO}  Para revisar:  cd $PROYECTO_DIR && docker compose logs -f backend nginx${FIN}"
fi

# --------------------------------------------------------------------
# Accesos directos del escritorio (GNOME)
#
# Van al menú de aplicaciones de TODO el sistema (/usr/share/applications)
# y al escritorio de cada usuario que tenga una sesión gráfica abierta. Antes
# iban solo a la carpeta de quien corría el instalador: corriéndolo como root
# (lo normal, por SSH), quedaban en el escritorio de root y la persona que
# usa el servidor no los veía nunca.
#
# Abren "localhost": se usan desde el propio servidor, y así no dependen de
# qué IP tenga ni de cuál de sus placas de red.
# --------------------------------------------------------------------
# Ejecuta un comando como otro usuario. Como root, "sudo" es solo un atajo
# que ejecuta el comando tal cual (ver arriba), así que "sudo -u" no serviría:
# se usa runuser.
como_usuario() {
    local usuario="$1"; shift
    if [ "$ES_ROOT" = "1" ]; then
        runuser -u "$usuario" -- "$@"
    else
        command sudo -u "$usuario" "$@"
    fi
}

crear_acceso() {
    local archivo="$1" nombre="$2" comentario="$3" direccion="$4" icono="$5"
    sudo tee "/usr/share/applications/$archivo" >/dev/null <<ACCESO
[Desktop Entry]
Version=1.0
Type=Application
Name=$nombre
Comment=$comentario
Exec=xdg-open $direccion
Icon=$icono
Terminal=false
Categories=Network;
ACCESO
    sudo chmod 644 "/usr/share/applications/$archivo"
}

crear_acceso portalwifi-panel.desktop "Panel PORTALWIFI" \
    "Panel de administración del WiFi de la empresa" \
    "https://localhost$( [ "$PUERTO_HTTPS" != "443" ] && echo ":$PUERTO_HTTPS" )/" network-wireless
ACCESOS="portalwifi-panel.desktop"
if grep -q "^COMPOSE_PROFILES=unifi" .env 2>/dev/null; then
    crear_acceso portalwifi-unifi.desktop "Controlador UniFi" \
        "Controlador del AP del WiFi de la empresa" "https://localhost:8443/" network-workgroup
    ACCESOS="$ACCESOS portalwifi-unifi.desktop"
fi
# Si quedó el acceso viejo en la carpeta personal, se saca: tapa al nuevo.
rm -f "$HOME/.local/share/applications/portalwifi-panel.desktop" 2>/dev/null || true

# --------------------------------------------------------------------
# Versiones con vuelta atrás
#
# El comando "portalwifi" guarda cada versión en su propia carpeta
# (/opt/PORTALWIFI/versiones/X) y "sistema" pasa a ser un puntero a la que está
# en uso. Así una versión nueva que sale mal se deshace en segundos con
# "portalwifi volver-atras". La configuración, el certificado y los registros
# pasan a /opt/PORTALWIFI/compartido, comunes a todas las versiones.
#
# Va al FINAL, después de los accesos directos, porque mueve la carpeta en la
# que está parado este instalador. Y solo si el sistema respondió: pasar al
# esquema algo que no anda dejaría dos problemas en vez de uno.
#
# Necesita el sistema en /opt/PORTALWIFI/sistema, que es donde lo buscan los
# comandos. En una segunda corrida "sistema" ya es un puntero y no se toca.
# --------------------------------------------------------------------
if [ -x /usr/local/sbin/portalwifi ]; then
    if [ -L /opt/PORTALWIFI/sistema ]; then
        echo ""
        detalle "Versiones: ya en uso ($(readlink /opt/PORTALWIFI/sistema)). Ver: portalwifi versiones"
    elif [ "$PROYECTO_DIR" = "/opt/PORTALWIFI/sistema" ] && [ "$listo" = "1" ]; then
        VERSION_PAQUETE="$(node -e 'console.log(require(process.argv[1]).version)' "$PROYECTO_DIR/backend/package.json" 2>/dev/null || true)"
        VERSION_PAQUETE="${VERSION_PAQUETE:-inicial}"
        echo ""
        echo "${CIAN}  VERSIONES CON VUELTA ATRÁS${FIN}"
        echo "  Deja el sistema listo para publicar versiones nuevas y, si una sale"
        echo "  mal, volver a la anterior en segundos (portalwifi volver-atras)."
        echo "  Reinicia el panel y el portal unos segundos. Los datos no se tocan."
        if preguntar_si_no "¿Lo dejo listo ahora, como versión $VERSION_PAQUETE?" s; then
            cd /
            if sudo /usr/local/sbin/portalwifi inicializar "$VERSION_PAQUETE" </dev/null >>"$REGISTRO" 2>&1; then
                detalle_verde "Listo: PORTALWIFI $VERSION_PAQUETE. Ver: portalwifi versiones"
            else
                detalle_amarillo "No quedó bien. Revisá:  portalwifi estado   (detalle en $REGISTRO)"
            fi
            cd /opt/PORTALWIFI/sistema 2>/dev/null || true
        else
            detalle "Para hacerlo después:  portalwifi inicializar $VERSION_PAQUETE"
        fi
    elif [ "$PROYECTO_DIR" != "/opt/PORTALWIFI/sistema" ]; then
        echo ""
        detalle "Versiones con vuelta atrás: necesitan el sistema en /opt/PORTALWIFI/sistema"
        detalle "(está en $PROYECTO_DIR). Ver MANUAL.md, punto 10 bis."
    fi
fi

if command -v loginctl >/dev/null 2>&1; then
    for sesion in $(loginctl list-sessions --no-legend 2>/dev/null | awk '{print $1}'); do
        tipo="$(loginctl show-session "$sesion" -p Type --value 2>/dev/null)"
        case "$tipo" in x11|wayland) ;; *) continue ;; esac
        usuario="$(loginctl show-session "$sesion" -p Name --value 2>/dev/null)"
        [ -n "$usuario" ] && [ "$usuario" != "root" ] || continue
        casa="$(getent passwd "$usuario" | cut -d: -f6)"
        bus="unix:path=/run/user/$(id -u "$usuario")/bus"
        for carpeta in "$casa/Escritorio" "$casa/Desktop"; do
            [ -d "$carpeta" ] || continue
            for a in $ACCESOS; do
                sudo install -m 755 -o "$usuario" -g "$(id -gn "$usuario")" \
                    "/usr/share/applications/$a" "$carpeta/$a" 2>/dev/null || continue
                # GNOME 42+ pide marcarlo como de confianza; sin esto aparece
                # como "Archivo de texto no confiable" y no hace nada.
                como_usuario "$usuario" env DBUS_SESSION_BUS_ADDRESS="$bus" \
                    gio set "$carpeta/$a" metadata::trusted true 2>/dev/null || true
            done
        done
    done
fi

echo ""
echo "  Registro de esta instalación: $REGISTRO"
esperar_tecla
