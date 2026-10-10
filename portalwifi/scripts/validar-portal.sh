#!/bin/sh
# =====================================================================
# PORTALWIFI — validación del portal cautivo en Android, iOS y Windows
# =====================================================================
#
# Comprueba, de punta a punta, todo lo que tiene que estar bien para que a un
# invitado le aparezca el portal y pueda registrarse, sea cual sea su teléfono.
#
# Está pensado para correrse cuantas veces haga falta: después de instalar,
# después de tocar el router o el controlador, o cuando alguien reporta que
# "no le abre el portal". Cada comprobación dice qué se esperaba y qué pasó,
# así que el resultado sirve como diagnóstico y no solo como semáforo.
#
#   ./scripts/validar-portal.sh                 contra localhost
#   ./scripts/validar-portal.sh 192.168.88.254  contra una IP concreta
#
# Salida: 0 si no hay fallos, 1 si hay alguno.
# =====================================================================

SERVIDOR="${1:-localhost}"

# El portal va por HTTP a propósito (ver la sección 2). Los endpoints de
# servicio y el panel van por HTTPS, con certificado autofirmado: de ahí el -k
# de curl más abajo.
BASE="http://$SERVIDOR"
BASE_SEGURA="https://$SERVIDOR"

# Sondas de conectividad reales de cada sistema operativo. Cuando el teléfono
# se conecta a una red WiFi, pide UNA de estas direcciones para decidir si hay
# internet o si hay un portal cautivo de por medio. Son las de verdad, no
# inventadas.
UA_ANDROID="Mozilla/5.0 (Linux; Android 13; TECNO BG7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Mobile Safari/537.36"
UA_IOS_SONDA="CaptiveNetworkSupport-514.160.1.0.1 wispr"
UA_IOS="Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148"
UA_WINDOWS="Microsoft NCSI"
UA_WINDOWS_NAV="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36 Edg/150.0.0.0"

URL_ANDROID="http://connectivitycheck.gstatic.com/generate_204"
URL_IOS="http://captive.apple.com/hotspot-detect.html"
URL_WINDOWS="http://www.msftconnecttest.com/connecttest.txt"

MAC_PRUEBA="02:00:00:be:11:%s"
# MAC del AP con la que se simula la llegada desde UniFi. Por defecto una de
# prueba; para usar la de un AP real: AP_PRUEBA=aa:bb:cc:dd:ee:ff ./validar-portal.sh
AP_PRUEBA="${AP_PRUEBA:-02:00:00:a9:00:01}"

ok=0
fallos=0
avisos=0

verde()    { printf '  \033[0;32mOK\033[0m    %s\n' "$1"; ok=$((ok+1)); }
rojo()     { printf '  \033[0;31mFALLA\033[0m %s\n' "$1"; fallos=$((fallos+1)); }
amarillo() { printf '  \033[0;33mAVISO\033[0m %s\n' "$1"; avisos=$((avisos+1)); }
detalle()  { printf '        \033[0;90m%s\033[0m\n' "$1"; }
titulo()   { printf '\n\033[1m%s\033[0m\n' "$1"; }

# Código HTTP de una petición, sin seguir redirecciones.
codigo() { curl -s -o /dev/null -w '%{http_code}' -A "$2" --max-time 10 "$1" 2>/dev/null; }
# A dónde redirige.
destino() { curl -s -o /dev/null -w '%{redirect_url}' -A "$2" --max-time 10 "$1" 2>/dev/null; }
# Cuerpo de la respuesta.
cuerpo() { curl -s -A "$2" --max-time 10 "$1" 2>/dev/null; }
# Igual, pero por HTTPS aceptando el certificado autofirmado.
cuerpo_seguro() { curl -sk -A "$2" --max-time 10 "$1" 2>/dev/null; }

printf '\n=====================================================================\n'
printf ' PORTALWIFI — validación del portal cautivo\n'
printf ' Servidor: %s\n' "$SERVIDOR"
printf '=====================================================================\n'


# ---------------------------------------------------------------------
titulo "1. Servicios"
# ---------------------------------------------------------------------
salud=$(cuerpo_seguro "$BASE_SEGURA/api/health" "validador")
case "$salud" in
    *'"status":"ok"'*) verde "El backend responde y ve a postgres y redis" ;;
    *'"status":"degraded"'*)
        rojo "El backend responde pero hay un servicio caído"
        detalle "$salud" ;;
    *)  rojo "El backend no responde en $BASE/api/health"
        detalle "Sin esto no funciona nada. ¿Están levantados los contenedores?"
        detalle "Respuesta: ${salud:-(vacía)}" ;;
esac

red=$(cuerpo_seguro "$BASE_SEGURA/api/red" "validador")
case "$red" in
    *'"semaforo":"verde"'*)  verde "El punto de acceso está en línea y hay internet" ;;
    *'"reiniciando"'*)       amarillo "El punto de acceso se está reiniciando; esperá un par de minutos" ;;
    *'"sin_datos"'*)         rojo "No se pudo consultar el controlador de UniFi"
                             detalle "Sin controlador, nadie redirige a los invitados al portal." ;;
    *'"ap_caido"'*)          rojo "El controlador dice que el punto de acceso está caído" ;;
    *'"sin_internet"'*)      amarillo "El AP está en línea pero el servidor no tiene salida a internet"
                             detalle "El portal funciona, pero los invitados no van a poder navegar." ;;
    *)                       rojo "No se pudo leer el estado de la red"
                             detalle "Respuesta: ${red:-(vacía)}" ;;
esac


# ---------------------------------------------------------------------
titulo "2. El portal se sirve por HTTP (no por HTTPS)"
# ---------------------------------------------------------------------
# Esto es lo más importante de todo el archivo.
#
# El navegador de portal cautivo de Android y de iOS NO ofrece la opción de
# "continuar de todos modos" ante un certificado que no reconoce, como sí hace
# un navegador normal. Si el portal se sirviera por HTTPS con el certificado
# autofirmado, esos teléfonos fallarían sin explicación: el portal no abre y no
# queda rastro en ningún log.
c=$(codigo "$BASE/portal/" "$UA_ANDROID")
if [ "$c" = "200" ]; then
    verde "El portal responde por HTTP sin redirigir a HTTPS"
elif [ "$c" = "301" ] || [ "$c" = "302" ]; then
    d=$(destino "$BASE/portal/" "$UA_ANDROID")
    case "$d" in
        https:*) rojo "El portal redirige a HTTPS: Android e iOS no van a poder abrirlo"
                 detalle "Redirige a: $d"
                 detalle "El bloque 'location ^~ /portal/' del servidor HTTP de nginx debe servirlo directo." ;;
        *)       amarillo "El portal redirige a $d" ;;
    esac
else
    rojo "El portal no responde por HTTP (HTTP $c)"
fi

for r in style.css app.js assets/logo.svg; do
    c=$(codigo "$BASE/portal/$r" "$UA_ANDROID")
    if [ "$c" = "200" ]; then
        verde "Recurso disponible: $r"
    else
        rojo "Falta un recurso del portal: $r (HTTP $c)"
        detalle "La página va a cargar rota o sin funcionar."
    fi
done


# ---------------------------------------------------------------------
titulo "3. Endpoints que el portal usa, por HTTP"
# ---------------------------------------------------------------------
# Si alguno de estos cayera en la redirección a HTTPS, el teléfono se queda
# esperando contra un certificado que no acepta. Fue exactamente la causa de
# que el portal "tardara mucho en abrir" en una versión anterior.
for ep in "/api/portal/check?mac=02:00:00:be:11:01" "/api/portal/promo"; do
    c=$(codigo "$BASE$ep" "$UA_ANDROID")
    if [ "$c" = "200" ]; then
        verde "Responde por HTTP: $ep"
    else
        rojo "No responde por HTTP: $ep (HTTP $c)"
        detalle "Tiene que tener su propio 'location' en el servidor HTTP de nginx."
    fi
done


# ---------------------------------------------------------------------
titulo "4. Redirección de UniFi hacia el portal"
# ---------------------------------------------------------------------
# UniFi manda a los invitados a /guest/s/<sitio>/?id=...&ap=...&ssid=...&url=...
# con ese formato fijo. El portal necesita esos parámetros: sin el `id` no sabe
# qué dispositivo autorizar.
Q="ap=$AP_PRUEBA&id=02:00:00:be:11:02&ssid=WiFi-Invitados&url=http://ejemplo.com"
d=$(destino "$BASE/guest/s/default/?$Q" "$UA_ANDROID")
case "$d" in
    *"/portal/"*"id=02:00:00:be:11:02"*)
        verde "/guest/ redirige al portal conservando los parámetros" ;;
    *"/portal/"*)
        rojo "/guest/ redirige al portal pero PIERDE los parámetros"
        detalle "Sin el 'id' el portal no sabe qué dispositivo autorizar."
        detalle "Redirige a: $d" ;;
    "") rojo "/guest/ no redirige a ningún lado" ;;
    *)  rojo "/guest/ redirige a un lugar inesperado: $d" ;;
esac


# ---------------------------------------------------------------------
titulo "5. Cada sistema operativo, con su sonda real"
# ---------------------------------------------------------------------
# Al conectarse a una red, cada sistema pide una dirección conocida para
# decidir si hay internet. El AP la intercepta y responde con el redirect al
# portal. Acá se simula esa petición tal como la hace cada uno.
probar_plataforma() {
    nombre="$1"; ua="$2"; url_sonda="$3"; mac="$4"

    q="ap=$AP_PRUEBA&id=$mac&ssid=WiFi-Invitados&url=$url_sonda"
    d=$(destino "$BASE/guest/s/default/?$q" "$ua")
    case "$d" in
        *"/portal/"*) : ;;
        *) rojo "$nombre: no recibe el redirect al portal"
           detalle "Recibió: ${d:-(nada)}"
           return ;;
    esac

    c=$(curl -sL -o /dev/null -w '%{http_code}' -A "$ua" --max-time 15 "$BASE/guest/s/default/?$q" 2>/dev/null)
    if [ "$c" = "200" ]; then
        verde "$nombre: recibe el redirect y el portal carga"
    else
        rojo "$nombre: el redirect llega pero el portal no carga (HTTP $c)"
    fi
}

probar_plataforma "Android " "$UA_ANDROID"    "$URL_ANDROID" "02:00:00:be:11:03"
probar_plataforma "iOS     " "$UA_IOS_SONDA"  "$URL_IOS"     "02:00:00:be:11:04"
probar_plataforma "iOS (nav)" "$UA_IOS"       "$URL_IOS"     "02:00:00:be:11:05"
probar_plataforma "Windows " "$UA_WINDOWS"    "$URL_WINDOWS" "02:00:00:be:11:06"
probar_plataforma "Windows (nav)" "$UA_WINDOWS_NAV" "$URL_WINDOWS" "02:00:00:be:11:07"


# ---------------------------------------------------------------------
titulo "6. Compatibilidad del código del portal"
# ---------------------------------------------------------------------
# El navegador de portal cautivo es un WebView recortado, más viejo y más
# restringido que el navegador normal del teléfono. Lo que funciona en Chrome
# de escritorio puede no existir ahí.
js=$(cuerpo "$BASE/portal/app.js" "$UA_ANDROID")

if [ -z "$js" ]; then
    rojo "No se pudo descargar app.js para revisarlo"
else
    # Sintaxis moderna: rompe el archivo ENTERO en un WebView viejo, no solo la
    # línea donde aparece. El portal quedaría en blanco.
    sin_comentarios=$(printf '%s' "$js" | sed 's://.*::')
    if printf '%s' "$sin_comentarios" | grep -qE '=>|\bconst \b|\blet \b'; then
        amarillo "El portal usa sintaxis moderna (=>, const, let)"
        detalle "En un WebView viejo un solo error de sintaxis deja la página en blanco."
    else
        verde "El portal está escrito en ES5: máxima compatibilidad"
    fi

    # Estas APIs sí se usan y son razonables, pero conviene tenerlas anotadas.
    for api in fetch URLSearchParams "Object.assign"; do
        if printf '%s' "$js" | grep -q "$api"; then
            detalle "usa $api (disponible desde Android 5 / iOS 10 en adelante)"
        fi
    done

    # El almacenamiento puede estar bloqueado en el WebView de iOS.
    if printf '%s' "$js" | grep -q "sessionStorage"; then
        if printf '%s' "$js" | grep -q "window.name"; then
            verde "Guarda los parámetros con respaldo (sessionStorage + window.name)"
        else
            rojo "Depende solo de sessionStorage, que iOS puede bloquear"
            detalle "Al recargar la página se perdería la MAC del cliente."
        fi
    fi
fi

html=$(cuerpo "$BASE/portal/" "$UA_IOS")
if printf '%s' "$html" | grep -q "<video"; then
    if printf '%s' "$html" | grep -q "playsinline" && printf '%s' "$html" | grep -q "muted"; then
        verde "El video de la promoción tiene 'muted' y 'playsinline' (iOS lo exige)"
    else
        rojo "Al video le faltan 'muted' o 'playsinline': iOS no lo va a reproducir solo"
    fi
fi

if printf '%s' "$html" | grep -q 'name="viewport"'; then
    verde "La página declara viewport (se ve bien en pantalla de teléfono)"
else
    rojo "Falta la etiqueta viewport: la página va a verse diminuta en el teléfono"
fi


# ---------------------------------------------------------------------
titulo "7. Registro completo, como lo haría un teléfono"
# ---------------------------------------------------------------------
# Se usa una cédula de prueba con formato válido pero inexistente. Al final se
# avisa para borrarla.
CEDULA_PRUEBA="V-9099099"
MAC_REG="02:00:00:be:11:09"
reg=$(curl -s -X POST "$BASE/api/portal/register" \
    -H 'Content-Type: application/json' \
    -A "$UA_ANDROID" \
    -d "{\"cedula\":\"$CEDULA_PRUEBA\",\"telefono\":\"04120000099\",\"clientMac\":\"$MAC_REG\",\"apMac\":\"$AP_PRUEBA\",\"ssidName\":\"WiFi-Invitados\"}" \
    --max-time 30 2>/dev/null)

case "$reg" in
    *'"authorized":true'*)
        verde "Un registro completo funciona y UniFi autoriza el acceso"
        amarillo "Quedó un cliente de prueba: $CEDULA_PRUEBA"
        detalle "Borralo desde el panel, o:"
        detalle "docker compose exec -T postgres psql -U wifi_portal -d wifi_portal \\"
        detalle "  -c \"DELETE FROM wifi_clients WHERE cedula='$CEDULA_PRUEBA';\"" ;;
    *'"authorized":false'*'"requiereNombre":true'*)
        verde "El registro pide el nombre (esa cédula ya agotó las consultas)" ;;
    *'"authorized":false'*)
        rojo "El registro se guardó pero UniFi NO autorizó el acceso"
        detalle "El cliente se registraría y se quedaría sin internet."
        detalle "Respuesta: $reg" ;;
    *)  rojo "El registro falló"
        detalle "Respuesta: ${reg:-(vacía)}" ;;
esac


# ---------------------------------------------------------------------
printf '\n=====================================================================\n'
printf ' Resultado: %s correctas, %s avisos, %s fallas\n' "$ok" "$avisos" "$fallos"
printf '=====================================================================\n'

if [ "$fallos" -gt 0 ]; then
    printf '\nHay fallas que impiden que el portal funcione en algún dispositivo.\n\n'
    exit 1
fi

cat <<'FIN'

Todo lo que se puede comprobar desde el servidor está bien.

Lo que NO puede verificar este script, porque depende del teléfono:

  - Que el punto de acceso intercepte de verdad la sonda de conectividad.
    Se prueba conectando un teléfono a la red de invitados.

  - Que el dispositivo no esté YA autorizado en UniFi. Un invitado con
    autorización vigente NO ve el portal, y eso es lo correcto: se le
    muestra recién cuando su sesión vence. Es la confusión más habitual
    al probar ("a mí no me sale el portal").

  - Que la red de invitados llegue al servidor. Comprobalo desde el
    teléfono: tiene que recibir una IP 10.20.0.x y abrir el portal, pero
    NO tiene que poder abrir la administración del router.

FIN
exit 0
