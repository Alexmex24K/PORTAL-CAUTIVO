#!/bin/bash
# =====================================================================
# PORTALWIFI — Reparar el acceso al controlador UniFi de este servidor
# =====================================================================
# Arregla las dos fallas que dejó la restauración de la copia del controlador
# de Windows en el servidor de la primera instalación (29-09-2026). Las dos dejan el
# controlador "andando" sin que nadie pueda usarlo:
#
# 1. PERMISOS DE LA BASE DE UNIFI
#    El usuario con que el controlador entra a su base (MongoDB) necesita ser
#    dueño de cuatro bases: unifi, unifi_stat, unifi_audit y unifi_restore.
#    La última es la que usa para RESTAURAR una copia: sin ella, restaurar
#    desde la web se queda para siempre en "restaurando" ("not authorized on
#    unifi_restore"). init-mongo.sh ya los da, pero solo en una base NUEVA:
#    si se reinstala conservando la base de UniFi, no vuelve a correr.
#
# 2. EL ADMINISTRADOR SIN CONTRASEÑA DESPUÉS DE RESTAURAR
#    Una copia hecha en un controlador con cuenta de UniFi (Ubiquiti SSO)
#    trae al administrador sin contraseña local (sin "x_shadow"). Después de
#    restaurarla nadie puede entrar: ni la persona, ni el backend de PORTALWIFI,
#    que usa UNIFI_USERNAME y UNIFI_PASSWORD del .env.
#    Acá se le pone la contraseña del .env, guardada como la guarda UniFi
#    (SHA-512, "openssl passwd -6"). Si el administrador YA tiene contraseña
#    no se toca, salvo con --forzar-clave.
#
# 3. LA DIRECCIÓN A LA QUE SE REPORTAN LOS AP NUEVOS ("inform host")
#    El controlador corre en Docker y, si nadie le dice otra cosa, le indica a
#    cada AP que se reporte a su nombre de adentro del contenedor
#    (a60ca03d815d) o a "unifi", que el AP no puede encontrar. El AP acepta la
#    adopción, nunca vuelve a reportarse, y queda trabado en "Adoptando"
#    ("two-phase-adoption: timed out" en el registro del controlador). Pasó el
#    02-10-2026 al cambiar el U6+ por el U7 Pro: el viejo andaba solo porque
#    traía la dirección de la copia restaurada.
#    Acá se le pone la IP con que este servidor da a la red del WiFi (la que
#    usa para llegar a la red de invitados), y "usarla siempre".
#
# Uso:
#   portalwifi-unifi-reparar [CARPETA_DEL_SISTEMA] [--forzar-clave]
#
#   Correrlo SIEMPRE después de restaurar una copia de UniFi desde la web.
#   El instalador lo corre solo. Se puede correr cuantas veces se quiera:
#   lo que ya está bien no se toca.
#
# Al final comprueba entrando al controlador con el usuario del .env.
# Código de salida 0 si entra, 1 si no.

set -uo pipefail

FORZAR=0
PROYECTO="${PROYECTO:-/opt/PORTALWIFI/sistema}"
for arg in "$@"; do
    case "$arg" in
        --forzar-clave) FORZAR=1 ;;
        *) PROYECTO="$arg" ;;
    esac
done

if [ -t 1 ]; then
    VERDE=$'\033[32m'; AMARILLO=$'\033[33m'; ROJO=$'\033[31m'; FIN=$'\033[0m'
else
    VERDE=""; AMARILLO=""; ROJO=""; FIN=""
fi
ok()    { echo "${VERDE}  $*${FIN}"; }
aviso() { echo "${AMARILLO}  $*${FIN}"; }
morir() { echo "${ROJO}  $*${FIN}"; exit 1; }

cd "$PROYECTO" 2>/dev/null || morir "No existe la carpeta del sistema: $PROYECTO"
[ -f .env ] || morir "No encuentro $PROYECTO/.env"

valor() { grep -E "^$1=" .env | tail -1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//"; }

grep -q "^COMPOSE_PROFILES=.*unifi" .env \
    || { echo "  El controlador UniFi no corre en este servidor (COMPOSE_PROFILES): nada que reparar."; exit 0; }

CLAVE_DB="$(valor UNIFI_DB_PASSWORD)"
USUARIO="$(valor UNIFI_USERNAME)"
CLAVE="$(valor UNIFI_PASSWORD)"
[ -n "$CLAVE_DB" ] || morir "Falta UNIFI_DB_PASSWORD en el .env."
[ -n "$USUARIO" ] && [ -n "$CLAVE" ] || morir "Faltan UNIFI_USERNAME o UNIFI_PASSWORD en el .env."

# Texto entre comillas para JavaScript: escapa \ y ".
js() { printf '"%s"' "$(printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g')"; }

# La consola de Mongo dentro del contenedor: mongosh desde la 5.0, mongo
# hasta la 4.4 (la que se usa sin AVX). El programa entra por la entrada
# estándar. PRUEBA_CONTENEDOR permite probarlo contra un Mongo cualquiera.
mongo_js() {
    local cmd=(docker compose exec -T unifi-db)
    [ -n "${PRUEBA_CONTENEDOR:-}" ] && cmd=(docker exec -i "$PRUEBA_CONTENEDOR")
    "${cmd[@]}" sh -c 'if command -v mongosh >/dev/null 2>&1; then c=mongosh; else c=mongo; fi
        exec "$c" --quiet -u root -p "$1" --authenticationDatabase admin' sh "$CLAVE_DB"
}

# --- La base tiene que estar aceptando conexiones ---
for i in $(seq 1 30); do
    echo 'print("LISTA")' | mongo_js 2>/dev/null | grep -q LISTA && break
    [ "$i" = "30" ] && morir "La base de UniFi no responde. Revisá: docker compose ps unifi-db"
    sleep 2
done

# --- 1. Permisos del usuario del controlador ---
r="$(mongo_js 2>&1 <<JS
var a = db.getSiblingDB("admin");
var roles = ["unifi", "unifi_stat", "unifi_audit", "unifi_restore"].map(function (d) { return { role: "dbOwner", db: d }; });
var u = a.getUser("unifi");
if (!u) {
    a.createUser({ user: "unifi", pwd: $(js "$CLAVE_DB"), roles: roles });
    print("CREADO");
} else {
    var faltan = roles.filter(function (r) {
        return !u.roles.some(function (x) { return x.db === r.db && x.role === r.role; });
    });
    if (faltan.length) {
        a.grantRolesToUser("unifi", faltan);
        print("AGREGADOS " + faltan.map(function (r) { return r.db; }).join(", "));
    } else {
        print("OK");
    }
}
JS
)"
case "$r" in
    *CREADO*)    ok "Usuario de la base de UniFi creado, con permiso sobre las 4 bases." ;;
    *AGREGADOS*) ok "Permisos agregados al usuario de la base: ${r##*AGREGADOS }." ;;
    *OK*)        ok "Permisos de la base de UniFi: bien (unifi, unifi_stat, unifi_audit, unifi_restore)." ;;
    *)           morir "No se pudieron revisar los permisos de la base: $r" ;;
esac

# --- 2. Contraseña del administrador ---
HUELLA="$(printf '%s' "$CLAVE" | openssl passwd -6 -stdin 2>/dev/null)"
[ -n "$HUELLA" ] || morir "No se pudo calcular la contraseña (falta openssl)."
r="$(mongo_js 2>&1 <<JS
var d = db.getSiblingDB("unifi");
var adm = d.admin.findOne({ name: $(js "$USUARIO") });
if (!adm) {
    print("NOEXISTE " + d.admin.find({}, { name: 1 }).toArray().map(function (a) { return a.name; }).join(", "));
} else if (!adm.x_shadow || $FORZAR === 1) {
    d.admin.updateOne({ _id: adm._id }, { \$set: { x_shadow: $(js "$HUELLA") } });
    print(adm.x_shadow ? "CAMBIADA" : "PUESTA");
} else {
    print("TIENE");
}
JS
)"
case "$r" in
    *PUESTA*)   ok "El administrador '$USUARIO' no tenía contraseña local (copia restaurada): se le puso la del .env." ;;
    *CAMBIADA*) ok "Contraseña del administrador '$USUARIO' cambiada a la del .env (--forzar-clave)." ;;
    *TIENE*)    ok "El administrador '$USUARIO' tiene contraseña local." ;;
    *NOEXISTE*) aviso "No hay ningún administrador '$USUARIO' en UniFi. Los que hay: ${r##*NOEXISTE }."
                aviso "Poné uno de esos en UNIFI_USERNAME del .env, o creá '$USUARIO' en UniFi." ;;
    *)          morir "No se pudo revisar el administrador: $r" ;;
esac

[ -n "${PRUEBA_CONTENEDOR:-}" ] && exit 0

# --- 3. Dirección de reporte de los AP (necesita la sesión de la API) ---
poner_inform_host() {
    local red primera ip cookies datos
    red="$(valor MIKROTIK_RED_INVITADOS)"; red="${red:-10.99.0.0/21}"
    primera="$(echo "${red%/*}" | awk -F. '{print $1"."$2"."$3"."$4+1}')"
    ip="$(ip -4 route get "$primera" 2>/dev/null | grep -o 'src [0-9.]*' | cut -d' ' -f2)"
    if [ -z "$ip" ]; then
        aviso "No pude averiguar la IP de este servidor en la red del WiFi: no se tocó la dirección de reporte de los AP."
        return 0
    fi
    cookies="$(mktemp)"; datos="$(mktemp)"
    local A=https://localhost:8443/api/s/default ya
    curl -sk -c "$cookies" -o /dev/null --max-time 15 -X POST https://localhost:8443/api/login \
        -H 'Content-Type: application/json' --data-binary "@$cuerpo" </dev/null
    curl -sk -b "$cookies" --max-time 15 "$A/get/setting/super_identity" </dev/null > "$datos.id"
    curl -sk -b "$cookies" --max-time 15 "$A/get/setting/super_mgmt" </dev/null > "$datos.mg"
    # Deja en los dos archivos el objeto con los cambios, y dice si ya
    # estaba bien ("si"/"no") seguido de los dos identificadores.
    ya="$(node -e '
            const fs = require("fs");
            const id = JSON.parse(fs.readFileSync(process.argv[1])).data[0];
            const mg = JSON.parse(fs.readFileSync(process.argv[2])).data[0];
            const listo = id.hostname === process.argv[3] && mg.override_inform_host === true;
            id.hostname = process.argv[3];
            mg.override_inform_host = true;
            fs.writeFileSync(process.argv[1], JSON.stringify(id));
            fs.writeFileSync(process.argv[2], JSON.stringify(mg));
            process.stdout.write(listo ? "si " : "no ");
            process.stdout.write(id._id + " " + mg._id);
          ' "$datos.id" "$datos.mg" "$ip" 2>/dev/null)"
    local resultado=1
    case "$ya" in
        si\ *) ok "Los AP nuevos se reportan a $ip (ya estaba así)."; resultado=0 ;;
        no\ *)
            set -- $ya
            if curl -sk -b "$cookies" -o /dev/null -w '%{http_code}' --max-time 15 -X PUT \
                    "$A/set/setting/super_identity/$2" -H 'Content-Type: application/json' \
                    --data-binary "@$datos.id" </dev/null | grep -q 200 \
               && curl -sk -b "$cookies" -o /dev/null -w '%{http_code}' --max-time 15 -X PUT \
                    "$A/set/setting/super_mgmt/$3" -H 'Content-Type: application/json' \
                    --data-binary "@$datos.mg" </dev/null | grep -q 200; then
                ok "Los AP nuevos se van a reportar a $ip (antes el controlador les daba su nombre de adentro de Docker)."
                resultado=0
            else
                aviso "No se pudo cambiar la dirección de reporte de los AP. Ver MANUAL.md, punto 8 (Adoptar un AP nuevo)."
            fi ;;
        *) aviso "No se pudo leer la dirección de reporte de los AP del controlador." ;;
    esac
    rm -f "$cookies" "$datos" "$datos.id" "$datos.mg"
    return $resultado
}

# --- Comprobación: entrar como lo hace el backend ---
cuerpo="$(mktemp)"; trap 'rm -f "$cuerpo"' EXIT
printf '{"username":%s,"password":%s}' "$(js "$USUARIO")" "$(js "$CLAVE")" > "$cuerpo"
codigo=""
for i in $(seq 1 18); do
    codigo="$(curl -sk -o /dev/null -w '%{http_code}' --max-time 10 -X POST https://localhost:8443/api/login \
        -H 'Content-Type: application/json' --data-binary "@$cuerpo" 2>/dev/null)"
    [ "$codigo" = "200" ] && break
    # 000: el controlador todavía no levantó (después de restaurar se reinicia solo).
    [ "$codigo" = "000" ] || [ "$codigo" = "502" ] || break
    sleep 10
done
if [ "$codigo" = "200" ]; then
    ok "Se entra al controlador con '$USUARIO': el backend de PORTALWIFI también va a poder."
    poner_inform_host || exit 1
    exit 0
fi
aviso "No se pudo entrar al controlador con '$USUARIO' (respuesta $codigo)."
case "$r" in
    *TIENE*) aviso "Tiene una contraseña distinta a la del .env. Para ponerle la del .env:"
             aviso "  portalwifi-unifi-reparar --forzar-clave" ;;
    *)       aviso "Revisá: docker compose logs --tail 50 unifi" ;;
esac
exit 1
