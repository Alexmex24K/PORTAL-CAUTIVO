#!/bin/bash
# =====================================================================
# PORTALWIFI — Redirección del portal cautivo al puerto de PORTALWIFI
# =====================================================================
# Para cuando el puerto 80 del servidor lo usa OTRO programa (en el servidor
# de la empresa, un Apache con varias aplicaciones de la empresa) y
# PORTALWIFI quedó en otro puerto (8085).
#
# EL PROBLEMA
# UniFi manda a los teléfonos del WiFi a http://IP-DEL-SERVIDOR/guest/...
# sin número de puerto, o sea al 80, y ahí les contesta el otro programa: el
# formulario nunca aparece. A UniFi no se le puede indicar otro puerto.
#
# LA SOLUCIÓN
# Una regla del firewall del sistema que dice: "lo que llegue al puerto 80
# DESDE LA RED DEL WIFI, mandalo al puerto de PORTALWIFI". Todo lo demás —las
# PC de la oficina entrando a las aplicaciones de Apache— no cambia. Apache
# ni se entera: su configuración no se toca.
#
# Requiere que los teléfonos lleguen al servidor con su dirección de la red
# del WiFi, sin que el router la cambie en el camino (sin NAT entre la red
# de invitados y el servidor). Es lo mismo que ya necesitaba la PC de
# Windows, y para lo que se le configuró la ruta de vuelta.
#
# Uso (como root):
#   redireccion-portal.sh aplicar   pone la regla (quita antes la anterior)
#   redireccion-portal.sh quitar    la saca
#   redireccion-portal.sh estado    muestra si está puesta
#
# La red del WiFi y el puerto salen del .env de PORTALWIFI
# (MIKROTIK_RED_INVITADOS y HTTP_PORT), así que si cambian allá, alcanza con
# volver a aplicar.
#
# Las reglas se identifican con el comentario "portalwifi-portal": quitar
# borra solo esas, nunca las de Docker ni otras.

set -uo pipefail

ENV_PORTALWIFI="${ENV_PORTALWIFI:-/opt/PORTALWIFI/sistema/.env}"
ETIQUETA="portalwifi-portal"

leer_env() {
    grep -m1 "^$1=" "$ENV_PORTALWIFI" 2>/dev/null | cut -d= -f2- | tr -d '\r'
}

RED="$(leer_env MIKROTIK_RED_INVITADOS)"
RED="${RED:-10.99.0.0/21}"
PUERTO="$(leer_env HTTP_PORT)"
PUERTO="${PUERTO:-80}"

quitar() {
    # Se borran una por una, releyendo la lista cada vez: al borrar una, las
    # posiciones de las demás cambian.
    local regla
    while regla="$(iptables -t nat -S PREROUTING | grep -m1 -- "--comment $ETIQUETA")" && [ -n "$regla" ]; do
        # "-A PREROUTING ..." -> "-D PREROUTING ..."
        eval "iptables -t nat -D ${regla#-A }" || return 1
    done
}

aplicar() {
    if [ "$PUERTO" = "80" ]; then
        # PORTALWIFI ya tiene el 80: la redirección no hace falta y, si
        # quedara puesta, no molesta, pero se saca para no confundir.
        quitar
        echo "PORTALWIFI usa el puerto 80: no hace falta redirigir."
        return 0
    fi
    quitar || return 1
    # Primera posición de PREROUTING: tiene que decidir antes que cualquier
    # otra regla. La de Docker que ya está ahí sigue funcionando igual para
    # sus propios puertos.
    # Solo lo que va dirigido AL PROPIO SERVIDOR (--dst-type LOCAL): el
    # portal. Si el tráfico de internet de los invitados pasa por este
    # servidor (cuando el MikroTik sale a internet a través de él), sin esta
    # condición se desviaría al formulario TODA página http que abran, incluso
    # la de clientes ya registrados.
    iptables -t nat -I PREROUTING 1 -s "$RED" -p tcp --dport 80 \
        -m addrtype --dst-type LOCAL \
        -m comment --comment "$ETIQUETA" -j REDIRECT --to-ports "$PUERTO" || return 1
    echo "Redirección puesta: $RED -> puerto 80 -> puerto $PUERTO (PORTALWIFI)."
}

estado() {
    local reglas
    reglas="$(iptables -t nat -S PREROUTING | grep -- "--comment $ETIQUETA")"
    if [ -n "$reglas" ]; then
        echo "Redirección PUESTA:"
        echo "$reglas" | sed 's/^/  /'
    else
        echo "Redirección NO puesta."
    fi
}

if [ "$(id -u)" != "0" ]; then
    echo "Hay que correrlo como root."
    exit 1
fi

case "${1:-estado}" in
    aplicar) aplicar ;;
    quitar)  quitar && echo "Redirección quitada." ;;
    estado)  estado ;;
    *) echo "Uso: $0 aplicar|quitar|estado"; exit 1 ;;
esac
