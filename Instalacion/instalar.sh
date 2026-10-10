#!/usr/bin/env bash
# Instalador — Sistema de Registro WiFi (la empresa)
# Pensado para openSUSE Leap. Correr esto DENTRO del servidor Linux donde
# va a vivir el sistema, no desde Windows.
#
# Uso:
#   1. Copiar la carpeta PORTALWIFI completa (Instalacion/ + portalwifi/
#      juntas, mismo nivel) al servidor, por ejemplo con scp o rsync.
#   2. cd Instalacion
#   3. chmod +x instalar.sh
#   4. ./instalar.sh
#
# Es seguro correrlo más de una vez (no repite pasos ya hechos: no reinstala
# Docker si ya está, no pisa un .env o certificado que ya exista).
#
# SOBRE LA SALIDA EN PANTALLA
# Los comandos ruidosos (zypper, npm, docker build, openssl) escriben cientos
# de líneas que no le dicen nada a quien instala, y mezclan avisos normales
# con errores reales. Acá su salida va a un archivo de registro y solo se
# muestra en pantalla si el paso falla. El registro completo queda guardado
# por si hay que revisar algo.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# El proyecto puede estar en dos lugares:
#   sistema/     -> paquete listo para instalar (todo en una sola carpeta,
#                   que es lo que se copia al servidor)
#   ../portalwifi/ -> repositorio de desarrollo
# Se acepta cualquiera de los dos para que el mismo script sirva en ambos.
if [ -d "$SCRIPT_DIR/sistema" ]; then
    PROYECTO_DIR="$(cd "$SCRIPT_DIR/sistema" && pwd)"
elif [ -d "$SCRIPT_DIR/../portalwifi" ]; then
    PROYECTO_DIR="$(cd "$SCRIPT_DIR/../portalwifi" && pwd)"
else
    echo "ERROR: no encontré los archivos del sistema."
    echo "Esperaba 'sistema/' junto a este script, o 'portalwifi/' al lado."
    exit 1
fi
REGISTRO="/tmp/portalwifi-instalacion-$(date +%Y%m%d-%H%M%S).log"

TOTAL_PASOS=10
ANCHO=56

# --------------------------------------------------------------------
# Presentación
# --------------------------------------------------------------------
# Largo VISIBLE de un texto. No se usa ${#cadena} porque cuenta caracteres
# solo si el locale es UTF-8; si no, cuenta bytes y las etiquetas con acentos
# ("Instalación") quedan desalineadas respecto de las que no los tienen.
# Acá se cuentan los bytes y se descuentan los de continuación UTF-8, que no
# ocupan lugar en pantalla. Funciona con cualquier locale, así que NO hace
# falta forzar uno (forzarlo cambiaría el idioma de los mensajes del sistema).
longitud() {
    local bytes cont
    bytes=$(printf '%s' "$1" | LC_ALL=C wc -c)
    cont=$(printf '%s' "$1" | LC_ALL=C tr -dc '\200-\277' | LC_ALL=C wc -c)
    echo $(( bytes - cont ))
}

# Colores solo si la salida es una terminal de verdad: si se redirige a un
# archivo, los códigos de escape lo ensuciarían.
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

# Escribe "  [n/7] Descripción ......... " sin salto, para que el resultado
# quede alineado a la derecha en la misma línea.
paso() {
    local etiqueta="  [$1/$TOTAL_PASOS] $2 "
    local relleno=$(( ANCHO - 12 - $(longitud "$etiqueta") ))
    [ $relleno -lt 3 ] && relleno=3
    printf '%s%s ' "$etiqueta" "$(printf '%*s' "$relleno" '' | tr ' ' '.')"
}

resultado()  { echo "${VERDE}$1${FIN}"; }
resultado_amarillo() { echo "${AMARILLO}$1${FIN}"; }
resultado_rojo()     { echo "${ROJO}$1${FIN}"; }
detalle()    { echo "${GRIS}         $1${FIN}"; }
detalle_amarillo() { echo "${AMARILLO}         $1${FIN}"; }

fila() {
    local izq="  $1 "
    local relleno=$(( 22 - $(longitud "$izq") ))
    [ $relleno -lt 3 ] && relleno=3
    printf '%s%s %s\n' "$izq" "$(printf '%*s' "$relleno" '' | tr ' ' '.')" "$2"
}

# Muestra las últimas líneas del registro y corta la instalación.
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

# Corre un comando silenciándolo hacia el registro; si falla, aborta.
correr() {
    local descripcion="$1"; shift
    if ! "$@" >>"$REGISTRO" 2>&1; then
        resultado_rojo "FALLÓ"
        abortar "$descripcion"
    fi
}

# --------------------------------------------------------------------
# Preguntas al usuario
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

# No muestra lo que se escribe y lo pide dos veces, para no quedar con una
# contraseña mal tipeada que después nadie puede usar para entrar.
preguntar_clave() {
    local etiqueta="$1" primera segunda
    while true; do
        read -r -s -p "  $etiqueta: " primera || true; echo "" >&2
        if [ "${#primera}" -lt 8 ]; then
            echo "    Muy corta: usá al menos 8 caracteres." >&2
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

# Secreto aleatorio para la base de datos y para firmar las sesiones. Nadie
# los escribe ni los tiene que recordar, así que se generan solos.
generar_secreto() {
    local largo="${1:-32}"
    if command -v openssl &> /dev/null; then
        openssl rand -hex "$largo" | cut -c1-"$largo"
    else
        LC_ALL=C tr -dc 'A-Za-z0-9' < /dev/urandom | head -c "$largo"
    fi
}

# --------------------------------------------------------------------
# Distribución
# --------------------------------------------------------------------
# openSUSE Leap trae todo en los repositorios por defecto. SUSE Linux
# Enterprise (SLES) no: los paquetes están repartidos en "módulos" que hay que
# activar con SUSEConnect, y el sistema tiene que estar registrado. Sin eso,
# zypper no encuentra ni docker ni nodejs y la instalación se corta con un
# "package not found" que no explica el motivo real.
DISTRO_ID=""
DISTRO_VERSION=""
if [ -f /etc/os-release ]; then
    DISTRO_ID="$(. /etc/os-release && echo "${ID:-}")"
    DISTRO_VERSION="$(. /etc/os-release && echo "${VERSION_ID:-}")"
fi

es_sles() {
    case "$DISTRO_ID" in
        sles|sled|sle_hpc) return 0 ;;
        *) return 1 ;;
    esac
}

# Activa un módulo de SLES si todavía no lo está. Devuelve 1 si no se pudo
# (lo más común: el servidor no está registrado en SUSE).
activar_modulo_sles() {
    local nombre="$1"
    local producto="$nombre/${DISTRO_VERSION}/$(uname -m)"

    command -v SUSEConnect > /dev/null 2>&1 || return 1

    # Si ya aparece activo, no se toca nada.
    if sudo SUSEConnect --status-text 2>/dev/null | grep -q "$nombre"; then
        return 0
    fi

    sudo SUSEConnect -p "$producto" >>"$REGISTRO" 2>&1
}

esperar_tecla() {
    echo ""
    if [ -t 0 ]; then
        # -n1: una sola tecla, sin necesidad de Enter.
        read -r -n1 -p "  ${CIAN}Presioná cualquier tecla para cerrar...${FIN}" _ || true
        echo ""
    fi
}

echo "Registro de esta instalación: $REGISTRO" > "$REGISTRO"

titulo "PORTALWIFI  -  Instalación del sistema"
echo "  Proyecto: $PROYECTO_DIR"
echo "  Registro: $REGISTRO"
if [ -f /etc/os-release ]; then
    echo "  Sistema:  $(. /etc/os-release && echo "${PRETTY_NAME:-$DISTRO_ID}")"
fi
if es_sles; then
    echo "${GRIS}            SUSE Enterprise: se habilitan los módulos necesarios"
    echo "            (requiere que el servidor esté registrado).${FIN}"
fi
echo ""

# --------------------------------------------------------------------
# 1. Docker
# --------------------------------------------------------------------
paso 1 "Docker"
if ! command -v docker &> /dev/null; then
    resultado_amarillo "instalando"
    detalle "Puede tardar unos minutos."

    # En SLES hay que habilitar el módulo de contenedores antes; en openSUSE
    # esto no aplica y se saltea solo.
    if es_sles; then
        detalle "SLES detectado: habilitando el módulo de contenedores."
        if ! activar_modulo_sles "sle-module-containers"; then
            detalle_amarillo "No se pudo habilitar el módulo automáticamente."
        fi
    fi

    correr "No se pudieron actualizar los repositorios (¿el servidor está registrado en SUSE?)." \
        sudo zypper --non-interactive refresh

    # Solo 'docker'. Antes se pedía también 'docker-compose', que es la v1 y
    # en SLES no existe: al no encontrarlo, zypper fallaba y no instalaba
    # NADA, ni siquiera docker. La v2 se resuelve en el paso siguiente.
    if ! sudo zypper --non-interactive install -y docker >>"$REGISTRO" 2>&1; then
        resultado_rojo "FALLÓ"
        if es_sles; then
            abortar "No se pudo instalar Docker.
  En SUSE Linux Enterprise el paquete está en el módulo de contenedores,
  y el servidor tiene que estar registrado. Probá a mano:

      sudo SUSEConnect --status-text
      sudo SUSEConnect -p sle-module-containers/${DISTRO_VERSION}/\$(uname -m)
      sudo zypper install docker

  Si dice que no está registrado, hace falta el código de suscripción:
      sudo SUSEConnect -r TU_CODIGO_DE_REGISTRO"
        else
            abortar "No se pudo instalar Docker con zypper."
        fi
    fi

    sudo usermod -aG docker "$USER"

    echo ""
    linea "="
    echo "${AMARILLO}  HACE FALTA VOLVER A ENTRAR${FIN}"
    linea "-"
    echo "  Docker quedó instalado y tu usuario se agregó al grupo"
    echo "  'docker', pero ese cambio recién aplica en una sesión nueva."
    echo ""
    echo "  Cerrá sesión y volvé a entrar (o corré 'newgrp docker'),"
    echo "  y después volvé a correr:  ./instalar.sh"
    linea "="
    exit 0
else
    resultado "ya instalado"
fi

# Se asegura SIEMPRE, no solo en la primera instalación: si el servicio no
# está habilitado para arrancar solo, un corte de luz deja todo caído hasta
# que alguien entre a la consola a levantarlo a mano.
correr "No se pudo habilitar el servicio de Docker." sudo systemctl enable --now docker

paso 2 "Plugin docker compose"
if ! docker compose version &> /dev/null; then
    resultado_amarillo "instalando"
    mkdir -p ~/.docker/cli-plugins
    correr "No se pudo descargar el plugin docker compose." \
        curl -SL https://github.com/docker/compose/releases/latest/download/docker-compose-linux-x86_64 \
        -o ~/.docker/cli-plugins/docker-compose
    chmod +x ~/.docker/cli-plugins/docker-compose
    detalle "Plugin instalado."
else
    resultado "ya disponible"
fi

# --------------------------------------------------------------------
# 3. Node.js — hace falta para compilar el panel (paso 7)
#    Un openSUSE recién instalado no lo trae. Sin esto la instalación
#    fallaba justo al final, después de haber configurado todo lo demás.
#    El nombre del paquete cambia según la versión de Leap, así que se
#    prueban varios y se toma el primero que exista.
# --------------------------------------------------------------------
paso 3 "Node.js y npm"
if command -v npm &> /dev/null && command -v node &> /dev/null; then
    resultado "ya instalado"
    detalle "$(node --version) / npm $(npm --version)"
else
    resultado_amarillo "instalando"

    # En SLES, Node vive en el módulo "Web and Scripting".
    if es_sles; then
        detalle "SLES detectado: habilitando el módulo web/scripting."
        if ! activar_modulo_sles "sle-module-web-scripting"; then
            detalle_amarillo "No se pudo habilitar el módulo automáticamente."
        fi
        sudo zypper --non-interactive refresh >>"$REGISTRO" 2>&1
    fi

    instalado=0
    for version in 22 20 18; do
        if sudo zypper --non-interactive install -y "nodejs$version" "npm$version" >>"$REGISTRO" 2>&1; then
            instalado=1
            break
        fi
    done
    # Último recurso: los paquetes genéricos, sin número de versión.
    if [ "$instalado" = "0" ]; then
        sudo zypper --non-interactive install -y nodejs npm >>"$REGISTRO" 2>&1 && instalado=1
    fi

    if [ "$instalado" = "0" ] || ! command -v npm &> /dev/null; then
        if es_sles; then
            abortar "No se pudo instalar Node.js/npm (hacen falta para compilar el panel).
  En SUSE Linux Enterprise están en el módulo web/scripting. Probá a mano:

      sudo SUSEConnect -p sle-module-web-scripting/${DISTRO_VERSION}/\$(uname -m)
      sudo zypper install nodejs22 npm22

  Si esa versión no existe, mirá cuáles hay con:
      zypper search nodejs"
        else
            abortar "No se pudo instalar Node.js/npm, y hacen falta para compilar el panel."
        fi
    fi
    detalle "$(node --version) / npm $(npm --version)"
fi

cd "$PROYECTO_DIR"

# --------------------------------------------------------------------
# 4. Variables de entorno
# --------------------------------------------------------------------
paso 4 "Configuración"
if [ -f .env ] && ! preguntar_si_no "Ya hay una configuración guardada. ¿Volver a hacerla?" "n"; then
    resultado "ya existe"
else
    resultado_amarillo "hay que completarla"

    IP_LOCAL="$(hostname -I 2>/dev/null | awk '{print $1}')"

    echo ""
    linea "="
    echo "  CONFIGURACIÓN DEL SISTEMA"
    linea "-"
    echo "  Te voy a ir preguntando lo necesario. Lo que aparece entre"
    echo "  corchetes es el valor sugerido: con Enter lo aceptás."
    echo "  Las contraseñas no se ven mientras las escribís."
    linea "="

    # --- Acceso al panel ---
    echo ""
    echo "${CIAN}  ACCESO AL PANEL DE ADMINISTRACIÓN${FIN}"
    ADMIN_USUARIO="$(preguntar "Usuario del administrador" "admin")"
    ADMIN_CLAVE="$(preguntar_clave "Contraseña del administrador")"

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
            # Corre como un contenedor más, en la misma red interna: el
            # backend lo alcanza por su nombre, sin salir del servidor.
            PERFIL_UNIFI="unifi"
            CLAVE_MONGO="$(generar_secreto 24)"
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

    # --- Operación ---
    echo ""
    echo "${CIAN}  FUNCIONAMIENTO DEL WIFI${FIN}"
    ZONA_HORARIA="$(preguntar "Zona horaria (define a qué hora es medianoche)" "America/Caracas")"
    MINUTOS_SESION="$(preguntar_numero "Minutos de navegación por cliente" "30")"
    VEL_BAJADA="$(preguntar_numero "Velocidad de bajada por cliente en Mbps (0 = sin límite)" "8")"
    VEL_SUBIDA="$(preguntar_numero "Velocidad de subida por cliente en Mbps (0 = sin límite)" "8")"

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
    # (nadie tiene por qué elegirlos ni recordarlos) o valores que se deducen
    # solos del propio servidor.
    CLAVE_BASE="$(generar_secreto 24)"
    SECRETO_JWT="$(generar_secreto 48)"

    echo ""
    linea "-"
    echo "  Resumen:"
    fila "Panel" "usuario '$ADMIN_USUARIO'"
    if [ "$PERFIL_UNIFI" = "unifi" ]; then
        fila "UniFi" "se instala en este servidor"
    else
        fila "UniFi" "${UNIFI_URL:-sin configurar todavía}"
    fi
    fila "Zona horaria" "$ZONA_HORARIA"
    fila "Sesión" "$MINUTOS_SESION min por cliente"
    fila "Velocidad" "$VEL_BAJADA/$VEL_SUBIDA Mbps"
    fila "Nombres" "$([ -n "$CEDULA_ID" ] && echo 'configurado' || echo 'sin configurar')"
    echo "${GRIS}  Las claves de la base de datos y de las sesiones se generaron"
    echo "  solas, aleatorias. No hace falta que las recuerdes.${FIN}"
    linea "-"

    if ! preguntar_si_no "¿Guardo esta configuración?" "s"; then
        abortar "Configuración cancelada. Volvé a correr ./instalar.sh cuando quieras."
    fi

    # Se escribe el archivo completo, sin depender de la plantilla: así no
    # quedan valores de ejemplo colados por descuido.
    cat > .env <<ENVFILE
# Generado por el instalador el $(date '+%d/%m/%Y %H:%M').
# Contiene contraseñas: no lo subas a ningún lado ni lo compartas.

POSTGRES_DB=wifi_portal
POSTGRES_USER=wifi_portal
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

HTTP_PORT=80
HTTPS_PORT=443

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

CEDULA_API_BASE_URL=https://api.cedula.com.ve/api/v1
CEDULA_API_APP_ID=$CEDULA_ID
CEDULA_API_TOKEN=$CEDULA_TOKEN
ENVFILE

    # Contiene contraseñas: que no la pueda leer cualquiera del servidor.
    chmod 600 .env
    detalle "Configuración guardada en $PROYECTO_DIR/.env" "Green"
fi

# --------------------------------------------------------------------
# 5. Certificado HTTPS autofirmado
# --------------------------------------------------------------------
# La IP del servidor se calcula acá y no dentro del if de más abajo, porque
# también la necesita el paso del portal cautivo. Si se calculara solo al
# generar el certificado, en una segunda corrida (con el certificado ya hecho)
# quedaría vacía y el portal se configuraría apuntando a la nada.
IP_SERVIDOR="$(hostname -I 2>/dev/null | awk '{print $1}')"

paso 5 "Certificado HTTPS"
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
# 6. Firewall
# --------------------------------------------------------------------
paso 6 "Firewall (puertos 80/443)"
if command -v firewall-cmd &> /dev/null && sudo firewall-cmd --state &> /dev/null 2>&1; then
    correr "No se pudieron abrir los puertos en firewalld." sudo firewall-cmd --permanent --add-port=80/tcp
    correr "No se pudieron abrir los puertos en firewalld." sudo firewall-cmd --permanent --add-port=443/tcp

    # Con el controlador acá hacen falta también sus puertos. El 8080 es el
    # más importante: es por donde el AP le reporta al controlador, y sin él
    # el AP no se adopta ni aparece como conectado.
    if grep -q "^COMPOSE_PROFILES=unifi" .env 2>/dev/null; then
        for puerto in 8443/tcp 8080/tcp 3478/udp 10001/udp; do
            correr "No se pudo abrir el puerto $puerto." sudo firewall-cmd --permanent --add-port="$puerto"
        done
    fi

    correr "No se pudo recargar firewalld." sudo firewall-cmd --reload
    resultado "abiertos"
else
    resultado_amarillo "firewalld inactivo"
    detalle_amarillo "Abrí los puertos 80 y 443 a mano si tu firewall lo requiere."
fi

# --------------------------------------------------------------------
# 7. Dashboard
# --------------------------------------------------------------------
# El resultado se imprime ANTES de arrancar el trabajo largo: `paso` deja el
# cursor en la misma línea esperando el resultado, así que un `detalle`
# intermedio se pegaría al final de esa línea en vez de ir debajo.
paso 7 "Compilando el panel"
resultado_amarillo "en proceso"
detalle "Puede tardar un par de minutos."
correr "Falló la compilación del panel (frontend)." bash -c "cd frontend && npm install && npm run build"
detalle "Panel compilado."

# --------------------------------------------------------------------
# 8. Contenedores
# --------------------------------------------------------------------
paso 8 "Levantando los contenedores"
resultado_amarillo "en proceso"
detalle "La primera vez descarga las imágenes, puede tardar."
correr "docker compose no pudo levantar los contenedores." docker compose up -d --build
detalle "Contenedores levantados."

# --------------------------------------------------------------------
# 9. Permisos de la carpeta Logs
#
# La carpeta "Logs" se monta desde el servidor (para que el administrador
# pueda abrirla como una carpeta normal), pero Docker la crea con dueño root,
# y el backend corre como un usuario sin privilegios. Sin este paso, en Linux
# la depuración de logs falla con "permiso denegado" a los 2 años, cuando ya
# nadie se acuerda de esto. En Windows no se nota porque Docker Desktop monta
# todo con permisos abiertos, así que es un problema que solo aparece acá.
#
# El chown se hace DESDE ADENTRO del contenedor (donde sí somos root) para no
# tener que adivinar el número de usuario que usa la imagen.
# --------------------------------------------------------------------
paso 9 "Permisos de la carpeta Logs"
mkdir -p Logs
if docker compose exec -T -u 0 backend chown -R appuser:appgroup /app/logs-archivados >>"$REGISTRO" 2>&1; then
    resultado "OK"
else
    resultado_amarillo "no se pudo ajustar"
    detalle_amarillo "La depuración de logs podría fallar al escribir el archivo."
    detalle_amarillo "Revisá los permisos de: $PROYECTO_DIR/Logs"
fi

# --------------------------------------------------------------------
# 10. Portal cautivo en UniFi
#
# Deja el Guest Hotspot del controlador apuntando a este servidor. Sin esto,
# el sistema entero queda instalado y funcionando pero los invitados NUNCA ven
# el formulario: se conectan al WiFi y no pasa nada.
#
# Se hace acá, y no a mano, por lo que costó descubrirlo en el entorno de
# pruebas. Hay dos ajustes del controlador que rompen el portal SIN dar ningún
# error — ni en el teléfono, ni en el controlador, ni en los logs de NGINX,
# porque la petición nunca llega a salir del teléfono:
#
#   portal_use_hostname = true
#       UniFi manda a los invitados a un NOMBRE en vez de a la IP. Ese nombre
#       tiene que resolver por DNS dentro de la red de invitados; si no hay una
#       entrada estática en el router que lo resuelva, el teléfono no llega a
#       ningún lado.
#
#   redirect_https = true
#       Manda a los invitados por HTTPS. Con certificado autofirmado, el
#       mini-navegador de portal cautivo de Android y iOS no ofrece la opción
#       de "continuar igual" que sí da un navegador normal: falla y listo.
#
# Ambos vienen activados de fábrica en algunas versiones del controlador.
# --------------------------------------------------------------------
paso 10 "Portal cautivo en UniFi"

configurar_portal_unifi() {
    local cookies cabeceras ajustes cuerpo credenciales api ruta_login csrf codigo id

    # mktemp crea con permisos 600. Importa: acá pasan la contraseña de UniFi
    # y el objeto de configuración completo, que incluye claves de pasarelas
    # de pago del controlador.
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

    # UniFi OS (UDM, Cloud Key, UniFi OS Server) usa /api/auth/login y manda un
    # token CSRF; el Network Application clásico usa /api/login y no lo pide.
    if [ -n "$UNIFI_PREFIJO" ]; then
        ruta_login="/api/auth/login"
    else
        ruta_login="/api/login"
    fi

    codigo="$(curl -sk "${UNIFI_URL}${ruta_login}" -X POST \
        -H 'Content-Type: application/json' --data-binary "@$credenciales" \
        -c "$cookies" -D "$cabeceras" -o /dev/null -w '%{http_code}' --max-time 20 2>>"$REGISTRO")"
    if [ "$codigo" != "200" ]; then
        echo "Login en UniFi devolvió $codigo" >>"$REGISTRO"
        return 2
    fi

    csrf="$(grep -i '^x-csrf-token:' "$cabeceras" | tr -d '\r' | awk '{print $2}')"
    api="${UNIFI_URL}${UNIFI_PREFIJO}/api/s/${UNIFI_SITIO:-default}"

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
        g.portal_use_hostname = false;  // por IP, no por nombre
        g.redirect_https = false;       // por HTTP, sin certificado de por medio
        fs.writeFileSync(process.argv[2], JSON.stringify(g));
        process.stdout.write(g._id);
    ' "$ajustes" "$cuerpo" "$IP_SERVIDOR" 2>>"$REGISTRO")" || return 4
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
        if (g.portal_use_hostname) mal.push("portal_use_hostname");
        if (g.redirect_https) mal.push("redirect_https");
        if (g.custom_ip !== process.argv[2]) mal.push("custom_ip");
        if (mal.length) { console.error("no quedaron aplicados: " + mal.join(", ")); process.exit(1); }
    ' "$ajustes" "$IP_SERVIDOR" >>"$REGISTRO" 2>&1 || return 7

    return 0
}

if [ -z "$UNIFI_URL" ] || [ -z "$UNIFI_USUARIO" ] || [ -z "$UNIFI_CLAVE" ]; then
    resultado_amarillo "sin controlador"
    detalle "Todavía no hay controlador configurado."
    detalle "Cuando lo tengas, volvé a correr este instalador y lo deja listo."
elif [ "$PERFIL_UNIFI" = "unifi" ]; then
    resultado_amarillo "pendiente"
    detalle "El controlador recién se instala en este servidor y todavía no"
    detalle "tiene usuario administrador. Terminá su asistente en"
    detalle "https://${IP_SERVIDOR:-IP_DEL_SERVIDOR}:8443 y volvé a correr este"
    detalle "instalador: entonces sí puede configurar el portal solo."
elif ! command -v node >/dev/null 2>&1; then
    resultado_amarillo "sin node"
    detalle_amarillo "Hace falta Node.js para este paso. Configuralo a mano:"
    detalle_amarillo "docs/unifi-setup.md, sección 3."
else
    if configurar_portal_unifi; then
        resultado "OK"
        detalle "Invitados redirigidos a: http://${IP_SERVIDOR}/guest/..."
        detalle "Portal externo activado, por IP y por HTTP."
    else
        resultado_amarillo "no se pudo"
        detalle_amarillo "El sistema queda funcionando, pero los invitados NO van a ver"
        detalle_amarillo "el formulario hasta que esto se configure."
        detalle_amarillo "Hacelo a mano siguiendo docs/unifi-setup.md, sección 3."
        detalle_amarillo "Detalle del fallo en: $REGISTRO"
    fi
fi

# --------------------------------------------------------------------
# Verificación
# --------------------------------------------------------------------
echo ""
printf '  Esperando a que el sistema responda '
listo=0
for _ in $(seq 1 30); do
    if curl -sk https://localhost/api/health 2>/dev/null | grep -q '"status":"ok"'; then
        listo=1
        break
    fi
    printf '.'
    sleep 2
done
echo ""

IP="$(hostname -I 2>/dev/null | awk '{print $1}')"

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
linea "-"
fila "Dashboard" "https://${IP:-IP_DEL_SERVIDOR}/"
fila "Portal" "https://${IP:-IP_DEL_SERVIDOR}/portal/"
if grep -q "^COMPOSE_PROFILES=unifi" .env 2>/dev/null; then
    fila "UniFi" "https://${IP:-IP_DEL_SERVIDOR}:8443/"
fi
linea "="

# Con el controlador recién instalado hay dos cosas que no puede hacer un
# script: crear el usuario administrador de UniFi (lo pide su propio asistente
# la primera vez) y decidir qué hacer con el AP, que sigue adoptado por el
# controlador anterior.
if grep -q "^COMPOSE_PROFILES=unifi" .env 2>/dev/null; then
    echo ""
    echo "${AMARILLO}  FALTA CONFIGURAR UNIFI (no se puede automatizar)${FIN}"
    echo "  1. Entrá a https://${IP:-IP_DEL_SERVIDOR}:8443/ y completá su"
    echo "     asistente inicial, creando el usuario y la contraseña que"
    echo "     acabás de indicar acá."
    echo "  2. El punto de acceso sigue adoptado por el controlador viejo."
    echo "     Restaurá una copia de seguridad del anterior, o adoptalo de"
    echo "     nuevo. Ver docs/unifi-setup.md."
    echo "  3. Tarda unos minutos en levantar la primera vez."
fi

if [ "$listo" != "1" ]; then
    echo ""
    echo "${AMARILLO}  Los contenedores están arriba pero el backend no respondió.${FIN}"
    echo "${AMARILLO}  Para revisar:  docker compose logs -f backend nginx${FIN}"
fi

# --------------------------------------------------------------------
# Accesos directos del escritorio (GNOME)
#
# Se generan acá y no se dejan escritos de antemano porque recién en este
# punto se conoce la IP real del servidor. Van al menú de aplicaciones y,
# si existe la carpeta Escritorio, también ahí.
# --------------------------------------------------------------------
if [ -n "${IP:-}" ]; then
    DIR_APPS="$HOME/.local/share/applications"
    mkdir -p "$DIR_APPS"

    cat > "$DIR_APPS/portalwifi-panel.desktop" <<ACCESO
[Desktop Entry]
Version=1.0
Type=Application
Name=Panel PORTALWIFI
Comment=Administración del WiFi de invitados
Terminal=false
Exec=xdg-open https://$IP/
Icon=network-wireless
Categories=Network;
ACCESO
    chmod +x "$DIR_APPS/portalwifi-panel.desktop"

    # La carpeta del escritorio cambia de nombre según el idioma del sistema.
    ESCRITORIO="$(xdg-user-dir DESKTOP 2>/dev/null || echo "$HOME/Escritorio")"
    if [ -d "$ESCRITORIO" ]; then
        cp "$DIR_APPS/portalwifi-panel.desktop" "$ESCRITORIO/" 2>/dev/null
        chmod +x "$ESCRITORIO/portalwifi-panel.desktop" 2>/dev/null
        # GNOME solo ejecuta accesos directos marcados como confiables.
        gio set "$ESCRITORIO/portalwifi-panel.desktop" metadata::trusted true 2>/dev/null || true
    fi

    # Que el menú lo tome sin tener que cerrar sesión.
    update-desktop-database "$DIR_APPS" 2>/dev/null || true

    echo ""
    echo "  Se creó el acceso ${VERDE}Panel PORTALWIFI${FIN} en el menú de aplicaciones."
fi

# El router es la otra mitad del sistema y no se puede configurar desde acá:
# está en otra red y con otras credenciales. Pero sin él los invitados no
# tienen una red donde conectarse, así que va antes que todo lo demás.
echo ""
echo "${AMARILLO}  FALTA CONFIGURAR EL ROUTER${FIN}"
echo "  Sin esto los invitados no tienen red y el portal no le aparece a nadie."
echo ""
echo "  El archivo ${VERDE}mikrotik-hex-s.rsc${FIN} (junto a este instalador) deja el"
echo "  MikroTik hEX S listo. Antes de aplicarlo, abrilo y revisá los valores"
echo "  del principio: la IP de este servidor tiene que decir ${VERDE}${IP:-IP_DEL_SERVIDOR}${FIN}"
echo "  y la MAC, la de la tarjeta de red conectada al router."
echo ""
echo "  Para aplicarlo: Winbox -> Files -> arrastrar el archivo, y después"
echo "  en New Terminal:  /import mikrotik-hex-s.rsc"
echo ""
echo "  Adentro está el detalle de qué hace cada parte y cómo verificarlo."

echo ""
echo "  Próximos pasos:"
echo "    - Configurar el router con mikrotik-hex-s.rsc (ver arriba)"
echo "    - Cambiar la contraseña de admin (docs/manual-administrador.md)"
echo "    - Terminar de conectar UniFi (docs/unifi-setup.md)"
echo "    - Configurar respaldos automáticos (docs/respaldo.md)"
echo "    - Comprobar el portal:  ./sistema/scripts/validar-portal.sh"
echo ""
echo "${GRIS}  Registro completo de la instalación: $REGISTRO${FIN}"

esperar_tecla
