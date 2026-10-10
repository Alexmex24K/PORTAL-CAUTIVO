#!/bin/bash
# Crea el usuario que necesita el controlador de UniFi dentro de MongoDB.
#
# Mongo ejecuta este script UNA SOLA VEZ, la primera vez que se crea el
# volumen de datos. Si algún día hay que rehacerlo, primero se borra el
# volumen (docker volume rm portalwifi_unifi_db) y se levanta de nuevo.
#
# Va en .sh y no en .js a propósito: el controlador necesita que la
# contraseña salga del .env, y los scripts .js que ejecuta Mongo no tienen
# acceso a las variables de entorno.
#
# Son cuatro bases: "unifi" guarda la configuración, "unifi_stat" las
# estadísticas, "unifi_audit" el registro de cambios (versiones nuevas del
# controlador) y "unifi_restore" es la base temporal que usa para RESTAURAR
# una copia de seguridad. Sin permiso sobre esta última, restaurar falla con
# "not authorized on unifi_restore" y el panel se queda en "restaurando":
# pasó al pasar la copia del controlador de Windows al servidor Linux.
#
# El usuario se crea en la base "admin", no en cada una. El controlador se
# autentica contra "admin" (MONGO_AUTHSOURCE en el docker-compose); antes el
# usuario se creaba en "unifi" y "unifi_stat", y el controlador nunca llegaba
# a arrancar: "Authentication failed" en bucle. Nunca se había notado porque
# hasta la instalación en el servidor Linux el controlador no corría en
# Docker. Así es como lo documenta linuxserver, que publica la imagen.
set -e

# mongosh es la consola de MongoDB 5.0 en adelante; hasta la 4.4 se llamaba
# "mongo". Con un procesador sin AVX se usa la 4.4 (ver docker-compose.yml).
if command -v mongosh >/dev/null 2>&1; then
    CONSOLA=mongosh
else
    CONSOLA=mongo
fi

"$CONSOLA" <<EOF
db.getSiblingDB("admin").createUser({
  user: "$MONGO_USER",
  pwd: "$MONGO_PASS",
  roles: [
    { db: "unifi",       role: "dbOwner" },
    { db: "unifi_stat",  role: "dbOwner" },
    { db: "unifi_audit", role: "dbOwner" },
    { db: "unifi_restore", role: "dbOwner" }
  ]
})
EOF
