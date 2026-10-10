#!/bin/bash
# =====================================================================
# PORTALWIFI — Copia diaria de los registros
# =====================================================================
# Guarda en un archivo comprimido los registros del DÍA ANTERIOR de todos
# los contenedores de PORTALWIFI (backend, nginx, base de datos, UniFi...) y
# de la redirección del portal, y deja solo las últimas 5 copias.
#
# La corre sola, todos los días a las 00:20, la unidad
# portalwifi-copia-registros.timer. También se puede correr a mano:
#   portalwifi-copia-registros [carpeta-destino]
#
# LOS REGISTROS TIENEN DATOS DE CLIENTES (direcciones de los equipos y, en
# algunos mensajes, cédulas). La carpeta destino se deja legible solo para
# quien corresponde (ver el instalador); este script no la abre de más.
#
# Por qué se filtra por la hora de cada línea en vez de usar
# "docker logs --since": en este sistema ya pasó que --since no mostró
# líneas que sí estaban. Cada línea trae su hora exacta (--timestamps) y se
# queda con las del día, que es un filtro que no falla.

set -uo pipefail

DESTINO="${1:-/srv/www/htdocs/portalwifi/registros}"
PROYECTO="${PORTALWIFI_PROYECTO:-/opt/PORTALWIFI/sistema}"
CONSERVAR=5

DIA="$(date -d yesterday +%F)"
# Docker escribe la hora en UTC: los límites del día local se pasan a UTC.
DESDE="$(date -u -d "$DIA 00:00" +%FT%T)"
HASTA="$(date -u -d "$(date +%F) 00:00" +%FT%T)"

mkdir -p "$DESTINO"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

cd "$PROYECTO" || { echo "No existe $PROYECTO"; exit 1; }

for contenedor in $(docker compose ps -a --format '{{.Name}}' 2>/dev/null); do
    docker logs --timestamps "$contenedor" 2>&1 \
        | awk -v d="$DESDE" -v h="$HASTA" 'substr($1,1,19) >= d && substr($1,1,19) < h' \
        > "$TMP/$contenedor.log"
done
journalctl -u portalwifi-redireccion-portal --no-pager \
    --since "$DIA 00:00" --until "$(date +%F) 00:00" > "$TMP/redireccion-portal.log" 2>/dev/null || true

FINAL="$DESTINO/registros-$DIA.tar.gz"
# Se escribe con otro nombre y se renombra al final: así nunca queda a la
# vista un archivo a medio escribir con el nombre bueno.
tar -czf "$FINAL.tmp" -C "$TMP" . && mv -f "$FINAL.tmp" "$FINAL" || { rm -f "$FINAL.tmp"; echo "No se pudo guardar la copia"; exit 1; }
chmod 640 "$FINAL"

# Solo las últimas 5.
ls -1t "$DESTINO"/registros-*.tar.gz 2>/dev/null | tail -n +$((CONSERVAR + 1)) | xargs -r rm -f

echo "Copia de registros del $DIA guardada en $FINAL ($(du -h "$FINAL" | cut -f1))."
