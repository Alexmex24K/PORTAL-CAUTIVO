#!/usr/bin/env bash
# Limpiador / desinstalador — Sistema de Registro WiFi (la empresa)
#
# Sirve para dos cosas:
#   - Limpiar una instalación que se cortó por la mitad, para poder volver a
#     correr ./instalar.sh desde cero sin arrastrar restos.
#   - Desinstalar el sistema por completo.
#
# Uso:
#   cd Instalacion
#   chmod +x desinstalar.sh
#   ./desinstalar.sh
#
# ESTE SCRIPT BORRA DATOS. Por eso:
#   - Nunca borra nada sin mostrar antes exactamente qué va a borrar.
#   - Para borrar datos de clientes hay que ESCRIBIR una palabra, no alcanza
#     con apretar Enter: es demasiado fácil confirmar de más por costumbre.
#   - Ofrece hacer una copia de seguridad antes.
#   - Los ZIP de logs archivados (carpeta Logs) NO se tocan salvo que se pida
#     explícitamente aparte: son el registro histórico que se guardó
#     justamente para conservarlo.
#
# A propósito no usa funciones del instalador: tiene que poder correr aunque
# la instalación haya quedado rota o incompleta.

set -uo pipefail   # sin -e: acá muchos comandos fallan de forma esperable
                   # (borrar algo que no existe) y no deben cortar el script

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Igual que el instalador: acepta el proyecto adentro (paquete) o al lado
# (repositorio de desarrollo).
if [ -d "$SCRIPT_DIR/sistema" ]; then
    PROYECTO_DIR="$(cd "$SCRIPT_DIR/sistema" && pwd)"
elif [ -d "$SCRIPT_DIR/../portalwifi" ]; then
    PROYECTO_DIR="$(cd "$SCRIPT_DIR/../portalwifi" && pwd)"
else
    PROYECTO_DIR=""
fi
PROYECTO_COMPOSE="portalwifi"
ANCHO=56

if [ -t 1 ]; then
    VERDE=$'\033[32m'; AMARILLO=$'\033[33m'; ROJO=$'\033[31m'
    GRIS=$'\033[90m'; CIAN=$'\033[36m'; FIN=$'\033[0m'
else
    VERDE=""; AMARILLO=""; ROJO=""; GRIS=""; CIAN=""; FIN=""
fi

# Como root, "sudo" no hace falta (y en una instalación mínima puede ni
# estar): se reemplaza por una función que ejecuta el comando tal cual.
[ "$(id -u)" = "0" ] && sudo() { "$@"; }

linea() { printf '%*s\n' "$ANCHO" '' | tr ' ' "${1:-=}"; }
titulo() { echo ""; linea "="; echo "  $1"; linea "="; echo ""; }
detalle() { echo "${GRIS}    $1${FIN}"; }
ok()      { echo "${VERDE}    $1${FIN}"; }
aviso()   { echo "${AMARILLO}    $1${FIN}"; }

preguntar_si_no() {
    local etiqueta="$1" porDefecto="${2:-n}" respuesta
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

# Confirmación fuerte: hay que escribir una palabra exacta. Se usa solo para
# lo que destruye datos y no tiene vuelta atrás.
confirmar_escribiendo() {
    local palabra="$1" respuesta
    read -r -p "  Escribí ${ROJO}$palabra${FIN} para confirmar (o Enter para cancelar): " respuesta || true
    [ "$respuesta" = "$palabra" ]
}

docker_disponible() {
    docker info > /dev/null 2>&1
}

# --------------------------------------------------------------------
# Diagnóstico: qué hay instalado ahora mismo
# --------------------------------------------------------------------
titulo "PORTALWIFI  -  Limpiador / Desinstalador"

if [ -z "$PROYECTO_DIR" ]; then
    echo "${ROJO}  No encontré la carpeta 'portalwifi' al lado de 'Instalacion'.${FIN}"
    echo "  Corré este script desde la carpeta Instalacion del proyecto."
    exit 1
fi

echo "  Proyecto: $PROYECTO_DIR"
echo ""
echo "  Esto es lo que hay ahora:"
linea "-"

CONTENEDORES=0
VOLUMENES=""
IMAGENES=""
if docker_disponible; then
    CONTENEDORES=$(docker ps -a --filter "label=com.docker.compose.project=$PROYECTO_COMPOSE" -q 2>/dev/null | wc -l)
    VOLUMENES=$(docker volume ls --format '{{.Name}}' 2>/dev/null | grep "^${PROYECTO_COMPOSE}_" || true)
    IMAGENES=$(docker images --format '{{.Repository}}:{{.Tag}}' 2>/dev/null | grep "^${PROYECTO_COMPOSE}" || true)

    printf '  %-28s %s\n' "Contenedores" "$CONTENEDORES"
    printf '  %-28s %s\n' "Volúmenes con datos" "$(echo "$VOLUMENES" | grep -c . || echo 0)"
    printf '  %-28s %s\n' "Imágenes construidas" "$(echo "$IMAGENES" | grep -c . || echo 0)"
else
    aviso "Docker no responde: no puedo ver contenedores ni volúmenes."
    aviso "Podés limpiar igual los archivos, pero para borrar los datos"
    aviso "hay que arrancar Docker primero."
fi

CANT_ZIPS=0
[ -d "$PROYECTO_DIR/Logs" ] && CANT_ZIPS=$(find "$PROYECTO_DIR/Logs" -name "*.zip" 2>/dev/null | wc -l)
printf '  %-28s %s\n' "ZIP de logs archivados" "$CANT_ZIPS"
printf '  %-28s %s\n' "Configuración (.env)" "$([ -f "$PROYECTO_DIR/.env" ] && echo 'sí' || echo 'no')"
printf '  %-28s %s\n' "Certificado HTTPS" "$([ -f "$PROYECTO_DIR/nginx/ssl/fullchain.pem" ] && echo 'sí' || echo 'no')"
linea "-"

# --------------------------------------------------------------------
# Menú
# --------------------------------------------------------------------
echo ""
echo "  ¿Qué querés hacer?"
echo ""
echo "  ${CIAN}1)${FIN} Detener el sistema"
detalle "Apaga los contenedores. No borra nada. Se vuelve a"
detalle "levantar con: docker compose up -d"
echo ""
echo "  ${CIAN}2)${FIN} Limpiar una instalación incompleta"
detalle "Para cuando la instalación se cortó por la mitad y querés"
detalle "volver a empezar. Borra contenedores, imágenes y archivos"
detalle "compilados, pero CONSERVA los datos de clientes y tu"
detalle "configuración."
echo ""
echo "  ${CIAN}3)${FIN} Desinstalar todo"
detalle "Borra el sistema completo, incluidos los datos de los"
detalle "clientes (cédulas, teléfonos, historial). Sin vuelta atrás."
echo ""
echo "  ${CIAN}0)${FIN} Salir sin hacer nada"
echo ""
read -r -p "  Opción [0]: " OPCION || true
OPCION="${OPCION:-0}"

cd "$PROYECTO_DIR" || exit 1

# --------------------------------------------------------------------
case "$OPCION" in

0)
    echo ""
    echo "  No se hizo ningún cambio."
    exit 0
    ;;

# --------------------------------------------------------------------
1)
    titulo "Deteniendo el sistema"
    if ! docker_disponible; then
        echo "${ROJO}  Docker no responde, no hay nada que detener.${FIN}"
        exit 1
    fi
    docker compose down 2>&1 | grep -vE "^time=" | sed 's/^/    /'
    ok "Sistema detenido. Los datos quedaron intactos."
    echo ""
    echo "  Para volver a levantarlo:"
    echo "    cd $PROYECTO_DIR && docker compose up -d"
    ;;

# --------------------------------------------------------------------
2)
    titulo "Limpiar instalación incompleta"
    echo "  SE VA A BORRAR:"
    echo "    - Los contenedores"
    echo "    - La imagen construida del sistema"
    echo "    - Los archivos compilados (node_modules, dist)"
    echo ""
    echo "  ${VERDE}SE CONSERVA:${FIN}"
    echo "    - Los datos de los clientes (base de datos)"
    echo "    - Tu configuración (.env)"
    echo "    - El certificado HTTPS"
    echo "    - Los ZIP de logs archivados"
    echo ""
    if ! preguntar_si_no "¿Seguimos?" "n"; then
        echo "  Cancelado."
        exit 0
    fi

    echo ""
    if docker_disponible; then
        echo "  Deteniendo contenedores..."
        docker compose down 2>&1 | grep -vE "^time=" | sed 's/^/    /'

        echo "  Borrando la imagen construida..."
        if [ -n "$IMAGENES" ]; then
            echo "$IMAGENES" | while read -r img; do
                [ -n "$img" ] && docker rmi "$img" > /dev/null 2>&1 && detalle "borrada: $img"
            done
        else
            detalle "no había ninguna"
        fi
    else
        aviso "Docker no responde: se saltean contenedores e imágenes."
    fi

    echo "  Borrando archivos compilados..."
    for carpeta in frontend/node_modules frontend/dist backend/node_modules backend/dist; do
        if [ -e "$carpeta" ]; then
            rm -rf "$carpeta" && detalle "borrado: $carpeta"
        fi
    done

    echo ""
    ok "Listo. Ya podés volver a correr ./instalar.sh"
    detalle "Va a reutilizar tu configuración y tus datos actuales."
    ;;

# --------------------------------------------------------------------
3)
    titulo "Desinstalar todo"

    echo "${ROJO}  ATENCIÓN: esto borra datos personales de tus clientes.${FIN}"
    echo ""
    echo "  SE VA A BORRAR:"
    echo "    - Todos los contenedores y sus imágenes"
    echo "    - ${ROJO}La base de datos completa${FIN}: cédulas, teléfonos,"
    echo "      historial de conexiones y registro de actividad"
    echo "    - La publicidad cargada"
    echo "    - El certificado HTTPS y la configuración (.env)"
    echo "    - Los archivos compilados"
    if [ -n "${VOLUMENES:-}" ] && echo "$VOLUMENES" | grep -q "unifi"; then
        echo "    - ${ROJO}El controlador de UniFi y su configuración${FIN}"
        echo "      (si el AP está adoptado por él, va a quedar huérfano)"
    fi
    echo ""
    if [ "$CANT_ZIPS" -gt 0 ]; then
        echo "  ${VERDE}NO se borra${FIN} (salvo que lo pidas aparte más abajo):"
        echo "    - $CANT_ZIPS archivo(s) ZIP de logs en la carpeta Logs"
    fi
    echo ""
    echo "  ${AMARILLO}Esto no se puede deshacer.${FIN}"
    echo ""

    # --- Copia de seguridad antes de destruir ---
    if docker_disponible && [ "$CONTENEDORES" -gt 0 ]; then
        if preguntar_si_no "¿Hago una copia de seguridad antes de borrar?" "s"; then
            RESPALDO="$HOME/portalwifi-respaldo-$(date +%Y%m%d-%H%M%S)"
            mkdir -p "$RESPALDO"
            echo ""
            echo "  Guardando en $RESPALDO ..."

            # La base tiene que estar levantada para poder volcarla.
            docker compose up -d postgres > /dev/null 2>&1
            sleep 6
            if docker compose exec -T postgres pg_dump -U wifi_portal wifi_portal > "$RESPALDO/base-de-datos.sql" 2>/dev/null; then
                ok "base de datos ($(du -h "$RESPALDO/base-de-datos.sql" | cut -f1))"
            else
                rm -f "$RESPALDO/base-de-datos.sql"
                aviso "no se pudo volcar la base de datos"
            fi

            [ -f .env ] && cp .env "$RESPALDO/configuracion.env" && ok "configuración"
            if [ "$CANT_ZIPS" -gt 0 ]; then
                cp -r Logs "$RESPALDO/Logs" 2>/dev/null && ok "logs archivados"
            fi

            echo ""
            echo "  ${VERDE}Copia guardada en:${FIN} $RESPALDO"
            echo ""
            if ! preguntar_si_no "¿Sigo con el borrado?" "n"; then
                echo "  Cancelado. La copia quedó guardada igual."
                exit 0
            fi
        fi
    fi

    echo ""
    if ! confirmar_escribiendo "BORRAR TODO"; then
        echo ""
        echo "  Cancelado. No se borró nada."
        exit 0
    fi

    echo ""
    if docker_disponible; then
        echo "  Borrando contenedores y datos..."
        # --volumes es lo que borra la base de datos; --rmi local borra la
        # imagen que se construyó acá (no las oficiales de Postgres/Redis,
        # que pueden estar en uso por otra cosa en el servidor).
        docker compose --profile unifi down --volumes --rmi local 2>&1 | grep -vE "^time=" | sed 's/^/    /'

        # Por si quedó algún volumen suelto de una instalación anterior.
        SOBRANTES=$(docker volume ls --format '{{.Name}}' 2>/dev/null | grep "^${PROYECTO_COMPOSE}_" || true)
        if [ -n "$SOBRANTES" ]; then
            echo "$SOBRANTES" | while read -r vol; do
                [ -n "$vol" ] && docker volume rm "$vol" > /dev/null 2>&1 && detalle "volumen borrado: $vol"
            done
        fi
    else
        aviso "Docker no responde: los contenedores y datos NO se borraron."
        aviso "Arrancá Docker y volvé a correr este script."
    fi

    echo "  Borrando archivos..."
    for objetivo in frontend/node_modules frontend/dist backend/node_modules backend/dist \
                    nginx/ssl/fullchain.pem nginx/ssl/privkey.pem nginx/ssl/portalwifi-ca.crt \
                    nginx/ssl/openssl-portalwifi.cnf .env; do
        if [ -e "$objetivo" ]; then
            rm -rf "$objetivo" && detalle "borrado: $objetivo"
        fi
    done

    # Los servicios y relojes del sistema que dejó el instalador. Sin PORTALWIFI
    # solo fallarían: la redirección del portal mandaría el puerto 80 del WiFi
    # a un puerto vacío, y las copias correrían contra contenedores que ya no
    # existen. Las copias que ya se hicieron (registros, respaldos, la copia
    # fuera del servidor) NO se borran.
    echo "  Quitando los servicios del sistema..."
    for unidad in portalwifi-redireccion-portal.service portalwifi-copia-registros.timer \
                  portalwifi-copia-externa.timer; do
        if [ -f "/etc/systemd/system/$unidad" ]; then
            sudo systemctl disable --now "$unidad" >/dev/null 2>&1 || true
            detalle "detenido: $unidad"
        fi
    done
    for archivo in /etc/systemd/system/portalwifi-redireccion-portal.service \
                   /etc/systemd/system/portalwifi-copia-registros.service /etc/systemd/system/portalwifi-copia-registros.timer \
                   /etc/systemd/system/portalwifi-copia-externa.service /etc/systemd/system/portalwifi-copia-externa.timer \
                   /usr/local/sbin/portalwifi-redireccion-portal /usr/local/sbin/portalwifi-copia-registros \
                   /usr/local/sbin/portalwifi-copia-externa /usr/local/sbin/portalwifi-unifi-reparar \
                   /usr/local/sbin/portalwifi-red-wifi /etc/portalwifi/copia-externa.cred; do
        [ -e "$archivo" ] && sudo rm -f "$archivo" && detalle "borrado: $archivo"
    done
    sudo systemctl daemon-reload >/dev/null 2>&1 || true

    # Los logs archivados van aparte: son el registro histórico y borrarlos
    # suele ser justo lo que NO se quiere, aunque se desinstale el sistema.
    if [ "$CANT_ZIPS" -gt 0 ]; then
        echo ""
        echo "  Quedan $CANT_ZIPS ZIP de logs archivados en:"
        echo "    $PROYECTO_DIR/Logs"
        echo "${GRIS}    Son el registro histórico de actividad. Normalmente conviene"
        echo "    conservarlos aunque se desinstale el sistema.${FIN}"
        echo ""
        if preguntar_si_no "¿Borrarlos también?" "n"; then
            if confirmar_escribiendo "BORRAR LOGS"; then
                chmod -R u+w Logs 2>/dev/null
                rm -rf Logs && detalle "carpeta Logs borrada"
            else
                echo "  No se borraron."
            fi
        fi
    fi

    echo ""
    linea "="
    ok "Sistema desinstalado."
    linea "-"
    echo "  Lo que NO tocó este script, por si lo usa algo más en el servidor:"
    echo "    - Docker y su servicio"
    echo "    - Node.js y npm"
    echo "    - Las reglas del firewall (puertos 80/443)"
    echo "    - El código fuente del proyecto"
    echo "    - La ruta hacia la red de invitados (no molesta a nadie)"
    echo "    - El comando 'portalwifi' y las versiones guardadas en /opt/PORTALWIFI/versiones"
    echo ""
    echo "  Para quitar también las reglas del firewall:"
    echo "    sudo firewall-cmd --permanent --remove-port=80/tcp"
    echo "    sudo firewall-cmd --permanent --remove-port=443/tcp"
    echo "    sudo firewall-cmd --reload"
    linea "="
    ;;

*)
    echo ""
    echo "  Opción no válida. No se hizo ningún cambio."
    exit 1
    ;;
esac

echo ""
