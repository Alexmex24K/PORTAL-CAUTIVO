#!/bin/bash
# =====================================================================
# PORTALWIFI — La red entre el servidor y el WiFi
# =====================================================================
# Revisa (y si se le pide, corrige) las dos fallas de red que tuvo el
# servidor de la empresa al pasar a producción. Ninguna de las dos da un
# error que apunte a la causa.
#
#   portalwifi-red-wifi revisar     solo mira; no cambia nada
#   portalwifi-red-wifi corregir    corrige lo que se pueda sin cortar nada
#
# 1. FALTA LA RUTA DE VUELTA HACIA LOS INVITADOS
#    Los teléfonos están en la red de invitados (10.99.0.0/21), detrás del
#    MikroTik. Sin una ruta que diga "a esa red, por el MikroTik", el
#    servidor le contesta al teléfono por su salida a internet, la respuesta
#    no vuelve nunca, y el teléfono queda "conectado sin internet". Todo lo
#    demás da verde: los paquetes llegan, nginx no registra nada porque no
#    hay conexión que registrar, y el sistema dice que está sano.
#
# 2. LA PLACA DEL MIKROTIK LE ROBA LA SALIDA A INTERNET AL SERVIDOR
#    Si la placa que va al MikroTik toma dirección por DHCP, el MikroTik le
#    da también una ruta por defecto. El servidor pasa a salir a internet
#    por el MikroTik en vez de por la oficina, y cuando eso falla se queda
#    sin internet TODO el servidor, con las demás aplicaciones de la
#    empresa. Pasó dos veces. Además el servidor no debe recibir internet
#    del MikroTik: esa placa es solo para hablar con el MikroTik, el AP y
#    los teléfonos.
#
# QUÉ CAMBIA "corregir", Y QUÉ NO
#   - Agrega la ruta hacia los invitados en el momento y la deja guardada
#     para los próximos arranques. Agregar una ruta no corta nada.
#   - Le quita a la placa del MikroTik la posibilidad de dar la ruta por
#     defecto (en el arranque y en cada renovación de DHCP), y borra la que
#     tenga ahora SOLO si el servidor tiene otra salida a internet. Si la
#     única salida es por el MikroTik, no la toca: dejaría al servidor sin
#     internet. Avisa y hay que resolverlo conectando la otra placa.
#   - No reinicia la red ni ninguna placa. Antes de tocar un archivo de
#     configuración, deja una copia al lado (.antes-portalwifi-FECHA).
#
# Lee la dirección del MikroTik y la red de invitados del .env de PORTALWIFI
# (MIKROTIK_URL y MIKROTIK_RED_INVITADOS). Funciona con wicked (openSUSE
# Leap 15, SLES 15) y con NetworkManager (Leap 16).
#
# Códigos de salida: 0 todo bien, 1 hay algo para corregir, 2 hay algo que
# no se puede corregir solo, 3 no se puede revisar (sin MikroTik configurado
# o el servidor todavía no está en su red).

set -uo pipefail

ENV_PORTALWIFI="${ENV_PORTALWIFI:-/opt/PORTALWIFI/sistema/.env}"
DIR_RED="${DIR_RED:-/etc/sysconfig/network}"
FECHA="$(date +%Y%m%d-%H%M%S)"

if [ -t 1 ]; then
    VERDE=$'\033[32m'; AMARILLO=$'\033[33m'; ROJO=$'\033[31m'; FIN=$'\033[0m'
else
    VERDE=""; AMARILLO=""; ROJO=""; FIN=""
fi
ok()    { echo "${VERDE}  [OK]  $*${FIN}"; }
falta() { echo "${AMARILLO}  [!!]  $*${FIN}"; }
grave() { echo "${ROJO}  [XX]  $*${FIN}"; }
nota()  { echo "        $*"; }

[ "$(id -u)" = "0" ] || { echo "Hay que correrlo como root."; exit 3; }

valor_env() { grep -E "^$1=" "$ENV_PORTALWIFI" 2>/dev/null | tail -1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//"; }

# http://192.168.88.1:8728/ → 192.168.88.1
MIKROTIK="$(valor_env MIKROTIK_URL | sed -E 's#^[a-z]+://##; s#[:/].*$##')"
RED="$(valor_env MIKROTIK_RED_INVITADOS)"; RED="${RED:-10.99.0.0/21}"
PRIMERA="$(echo "${RED%/*}" | awk -F. '{print $1"."$2"."$3"."$4+1}')"

# Quién maneja la red. Se puede forzar con GESTOR_RED=wicked|nm.
gestor() {
    if [ -n "${GESTOR_RED:-}" ]; then echo "$GESTOR_RED"; return; fi
    if systemctl is-active -q NetworkManager 2>/dev/null; then echo nm; return; fi
    echo wicked
}
GESTOR="$(gestor)"

campo() { # ruta clave → valor de "clave" en la salida de "ip route get"
    echo "$1" | awk -v k="$2" '{for (i = 1; i < NF; i++) if ($i == k) { print $(i + 1); exit }}'
}

# --- wicked: archivos de /etc/sysconfig/network ---
ifcfg_valor() { grep -E "^$2=" "$DIR_RED/ifcfg-$1" 2>/dev/null | tail -1 | cut -d= -f2- | tr -d "'\""; }
ifcfg_poner() { # placa clave valor
    local f="$DIR_RED/ifcfg-$1"
    [ -f "$f" ] || return 1
    [ -f "$f.antes-portalwifi-$FECHA" ] || cp -p "$f" "$f.antes-portalwifi-$FECHA"
    if grep -qE "^$2=" "$f"; then
        sed -i -E "s|^$2=.*|$2='$3'|" "$f"
    else
        echo "$2='$3'" >> "$f"
    fi
}

# --- NetworkManager: la conexión activa de la placa ---
conexion_nm() { nmcli -g GENERAL.CONNECTION device show "$1" 2>/dev/null | head -1; }

# ---------------------------------------------------------------------
PLACA=""; PROBLEMAS=0; GRAVES=0
RUTA_FALTA=0; RUTA_NO_GUARDADA=0; DEFAULT_AHORA=0; DEFAULT_RIESGO=0; OTRA_SALIDA=0

revisar() {
    echo ""
    echo "  La red entre este servidor y el WiFi"
    echo "  MikroTik: ${MIKROTIK:-?}   Red de invitados: $RED   Red manejada por: $GESTOR"
    echo ""
    if [ -z "$MIKROTIK" ]; then
        nota "No hay MikroTik configurado en $ENV_PORTALWIFI (MIKROTIK_URL): nada que revisar."
        return 3
    fi

    local r via defaults
    r="$(ip -4 route get "$MIKROTIK" 2>/dev/null)"
    PLACA="$(campo "$r" dev)"; via="$(campo "$r" via)"
    if [ -z "$PLACA" ] || [ -n "$via" ]; then
        nota "Este servidor no está conectado directo a la red del MikroTik${via:+ (llega por $via)}."
        nota "Es lo normal antes de conectar los equipos. Volvé a revisar cuando esté conectado."
        return 3
    fi
    ok "La placa $PLACA está en la red del MikroTik ($(campo "$r" src))."

    # --- 1. Ruta de vuelta ---
    r="$(ip -4 route get "$PRIMERA" 2>/dev/null)"
    if [ "$(campo "$r" via)" = "$MIKROTIK" ] && [ "$(campo "$r" dev)" = "$PLACA" ]; then
        if ruta_guardada; then
            ok "Ruta hacia los invitados ($RED) por el MikroTik, guardada para el arranque."
        else
            RUTA_NO_GUARDADA=1; PROBLEMAS=1
            falta "La ruta hacia los invitados está puesta, pero NO guardada: se pierde al reiniciar."
        fi
    else
        RUTA_FALTA=1; PROBLEMAS=1
        falta "FALTA la ruta hacia los invitados ($RED vía $MIKROTIK)."
        nota "Hoy el servidor les contesta por ${r:+$(campo "$r" via) }$(campo "$r" dev): las respuestas no vuelven y el portal no abre."
        ruta_guardada || RUTA_NO_GUARDADA=1
    fi

    # --- 2. Salida a internet ---
    defaults="$(ip -4 route show default 2>/dev/null)"
    echo "$defaults" | grep -qw "dev $PLACA" && DEFAULT_AHORA=1
    echo "$defaults" | grep -v "dev $PLACA" | grep -q . && OTRA_SALIDA=1
    default_permitido && DEFAULT_RIESGO=1

    if [ "$DEFAULT_AHORA" = "1" ] && [ "$OTRA_SALIDA" = "0" ]; then
        GRAVES=1
        grave "El servidor sale a internet SOLO por el MikroTik ($PLACA)."
        nota "No debe: esa placa es solo para el WiFi. Conectá la otra placa a la red de la oficina"
        nota "con su salida a internet, y después corré: portalwifi-red-wifi corregir"
    elif [ "$DEFAULT_AHORA" = "1" ]; then
        PROBLEMAS=1
        falta "La placa del MikroTik ($PLACA) tiene una ruta por defecto: puede robarle la salida a internet al servidor."
    elif [ "$DEFAULT_RIESGO" = "1" ]; then
        PROBLEMAS=1
        falta "La placa del MikroTik ($PLACA) puede tomar una ruta por defecto por DHCP (hoy no la tiene)."
    else
        ok "La placa del MikroTik no da salida a internet; el servidor sale por $(echo "$defaults" | awk '{for (i = 1; i < NF; i++) if ($i == "dev") { print $(i + 1); exit }}')."
    fi

    echo ""
    [ "$GRAVES" = "1" ] && return 2
    [ "$PROBLEMAS" = "1" ] && return 1
    return 0
}

ruta_guardada() {
    if [ "$GESTOR" = "nm" ]; then
        nmcli -g ipv4.routes connection show "$(conexion_nm "$PLACA")" 2>/dev/null | grep -q "${RED%/*}"
    else
        grep -qsE "^[[:space:]]*${RED//./\\.}[[:space:]]+$MIKROTIK" "$DIR_RED/ifroute-$PLACA" "$DIR_RED/routes"
    fi
}

# ¿La configuración de la placa deja que aparezca una ruta por defecto?
default_permitido() {
    if [ "$GESTOR" = "nm" ]; then
        local con; con="$(conexion_nm "$PLACA")"
        [ -n "$con" ] || return 1
        [ "$(nmcli -g ipv4.never-default connection show "$con" 2>/dev/null)" = "yes" ] && return 1
        [ "$(nmcli -g ipv4.method connection show "$con" 2>/dev/null)" = "auto" ] && return 0
        [ -n "$(nmcli -g ipv4.gateway connection show "$con" 2>/dev/null)" ]
        return
    fi
    local proto; proto="$(ifcfg_valor "$PLACA" BOOTPROTO)"
    case "$proto" in
        dhcp*) [ "$(ifcfg_valor "$PLACA" DHCLIENT_SET_DEFAULT_ROUTE)" != "no" ] && return 0 ;;
    esac
    [ -n "$(ifcfg_valor "$PLACA" GATEWAY)" ] && return 0
    grep -qsE "^[[:space:]]*default[[:space:]]" "$DIR_RED/ifroute-$PLACA" && return 0
    grep -qsE "^[[:space:]]*default[[:space:]]+[0-9.]+[[:space:]]+-[[:space:]]+$PLACA([[:space:]]|$)" "$DIR_RED/routes" && return 0
    return 1
}

corregir() {
    revisar; local estado=$?
    [ "$estado" = "3" ] && return 3
    [ "$estado" = "0" ] && { echo "  No hay nada para corregir."; return 0; }
    echo "  Corrigiendo..."

    # --- 1. Ruta de vuelta: en el momento y guardada ---
    if [ "$RUTA_FALTA" = "1" ]; then
        if ip -4 route replace "$RED" via "$MIKROTIK" dev "$PLACA" 2>/dev/null; then
            ok "Ruta hacia los invitados puesta."
        else
            grave "No se pudo poner la ruta: ip route replace $RED via $MIKROTIK dev $PLACA"
        fi
    fi
    if [ "$RUTA_NO_GUARDADA" = "1" ]; then
        if [ "$GESTOR" = "nm" ]; then
            nmcli connection modify "$(conexion_nm "$PLACA")" +ipv4.routes "$RED $MIKROTIK" 2>/dev/null \
                && ok "Ruta guardada en la conexión de $PLACA (NetworkManager)." \
                || grave "No se pudo guardar la ruta en NetworkManager."
        else
            local f="$DIR_RED/ifroute-$PLACA"
            [ -f "$f" ] && cp -p "$f" "$f.antes-portalwifi-$FECHA"
            echo "$RED $MIKROTIK - $PLACA" >> "$f"
            ok "Ruta guardada en $f."
        fi
    fi

    # --- 2. Que la placa del MikroTik no dé salida a internet ---
    if [ "$DEFAULT_RIESGO" = "1" ]; then
        if [ "$GESTOR" = "nm" ]; then
            nmcli connection modify "$(conexion_nm "$PLACA")" ipv4.never-default yes 2>/dev/null \
                && ok "La conexión de $PLACA ya no puede dar ruta por defecto (never-default)." \
                || grave "No se pudo cambiar la conexión de $PLACA en NetworkManager."
        else
            case "$(ifcfg_valor "$PLACA" BOOTPROTO)" in
                dhcp*) ifcfg_poner "$PLACA" DHCLIENT_SET_DEFAULT_ROUTE no \
                    && ok "El DHCP de $PLACA ya no puede dar ruta por defecto ($DIR_RED/ifcfg-$PLACA)." ;;
            esac
            if [ -n "$(ifcfg_valor "$PLACA" GATEWAY)" ]; then
                ifcfg_poner "$PLACA" GATEWAY "" && ok "Se quitó el GATEWAY de $DIR_RED/ifcfg-$PLACA."
            fi
            local f="$DIR_RED/ifroute-$PLACA"
            if grep -qsE "^[[:space:]]*default[[:space:]]" "$f"; then
                cp -p "$f" "$f.antes-portalwifi-$FECHA"
                sed -i -E 's/^([[:space:]]*default[[:space:]].*)$/# \1   (quitada por PORTALWIFI: esta placa no da salida a internet)/' "$f"
                ok "Se quitó la ruta por defecto de $f."
            fi
            f="$DIR_RED/routes"
            if grep -qsE "^[[:space:]]*default[[:space:]]+[0-9.]+[[:space:]]+-[[:space:]]+$PLACA([[:space:]]|$)" "$f"; then
                cp -p "$f" "$f.antes-portalwifi-$FECHA"
                sed -i -E "s/^([[:space:]]*default[[:space:]]+[0-9.]+[[:space:]]+-[[:space:]]+$PLACA([[:space:]].*)?)$/# \1   (quitada por PORTALWIFI)/" "$f"
                ok "Se quitó la ruta por defecto por $PLACA de $f."
            fi
        fi
    fi
    if [ "$DEFAULT_AHORA" = "1" ]; then
        if [ "$OTRA_SALIDA" = "1" ]; then
            ip -4 route del default dev "$PLACA" 2>/dev/null \
                && ok "Se borró la ruta por defecto por $PLACA: el servidor sale por la otra placa." \
                || grave "No se pudo borrar la ruta por defecto por $PLACA."
        else
            grave "No se borra la ruta por defecto por $PLACA: es la ÚNICA salida a internet del servidor."
        fi
    fi

    echo ""
    PROBLEMAS=0; GRAVES=0; RUTA_FALTA=0; RUTA_NO_GUARDADA=0; DEFAULT_AHORA=0; DEFAULT_RIESGO=0; OTRA_SALIDA=0
    echo "  Cómo quedó:"
    revisar
}

case "${1:-revisar}" in
    revisar)  revisar ;;
    corregir) corregir ;;
    *) echo "Uso: portalwifi-red-wifi revisar | corregir"; exit 3 ;;
esac
