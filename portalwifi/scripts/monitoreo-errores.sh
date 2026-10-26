#!/bin/bash
# =====================================================================
# PORTALWIFI — Monitoreo temporal de errores (1.39.0)
# =====================================================================
# Vigila durante unos días los errores que ven los clientes y el panel
# (respuestas 5xx de nginx, conexiones cortadas o rechazadas hacia el
# backend, errores graves del backend) y al terminar se borra solo.
#
# Nació para comprobar el arreglo de la 1.38.0 (502 por conexiones que Node
# cerraba antes que nginx), pero sirve para cualquier período de prueba.
#
# Uso (como root):
#   portalwifi-monitoreo instalar [DIAS]   empieza (7 días si no se indica)
#   portalwifi-monitoreo estado            cómo va
#   portalwifi-monitoreo registrar         lo corre el reloj cada hora
#   portalwifi-monitoreo terminar          cierra antes de tiempo
#
# QUÉ GUARDA: hora, tipo de error, ruta y cantidad. NUNCA IPs, MACs, cédulas
# ni teléfonos: no suma datos personales.
#
# AL TERMINAR:
#   - Sin errores: borra todo, se desinstala y avisa en la campanita
#     ("terminó sin errores").
#   - Con errores: deja un resumen corto en /var/lib/portalwifi/monitoreo/,
#     avisa en la campanita y borra el detalle. Con el resumen se busca la
#     causa.
#
# Los errores de los primeros 60 s después de que arranca el backend o nginx
# no se cuentan: son los de cada instalación o reinicio, y son esperables.
# shortcut: solo se conoce el ÚLTIMO arranque de cada uno; si hubo dos
# reinicios en la misma hora, el primero sí se cuenta.

set -uo pipefail

BASE="/var/lib/portalwifi/monitoreo"
CONF="$BASE/periodo.conf"
REG="$BASE/registro.tsv"
PROYECTO="${PORTALWIFI_PROYECTO:-/opt/PORTALWIFI/sistema}"
UNIDAD="portalwifi-monitoreo"
MARGEN_REINICIO=60

aviso_campanita() {
    # $1 tipo, $2 título, $3 mensaje. Va directo a la base, con comillas de
    # dólar para que ningún texto rompa la consulta.
    (cd "$PROYECTO" && docker compose exec -T postgres sh -c \
        'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -q' >/dev/null 2>&1 <<SQL
UPDATE notificaciones SET vigente = false WHERE tipo = \$t\$$1\$t\$ AND gravedad = 'info';
INSERT INTO notificaciones (tipo, titulo, mensaje, gravedad) VALUES (\$t\$$1\$t\$, \$t\$$2\$t\$, \$t\$$3\$t\$, 'info');
SQL
    ) || echo "No se pudo dejar el aviso en la campanita."
}

# Hora (UTC, AAAA-MM-DDTHH:MM:SS) en que arrancó un servicio, más el margen.
arranque() {
    local id t
    id="$(cd "$PROYECTO" && docker compose ps -q "$1" 2>/dev/null | head -1)"
    [ -n "$id" ] || { echo "0000"; return; }
    t="$(docker inspect -f '{{.State.StartedAt}}' "$id" 2>/dev/null | cut -c1-19)"
    date -u -d "${t/T/ } UTC" +%s 2>/dev/null || echo 0
}

# Lee registros de nginx (con --timestamps) por la entrada y deja una línea
# "hora_utc<TAB>tipo<TAB>ruta" por cada error de la ventana [desde, hasta),
# salvo los del margen después de un arranque.
clasificar_nginx() {
    awk -v d="$1" -v h="$2" -v r1="$3" -v r2="$4" '
    {
        ts = substr($1, 1, 19)
        if (ts < d || ts >= h || (ts >= r1 && ts < r2)) next
        tipo = ""; ruta = ""
        if (match($0, /" [0-9][0-9][0-9] /)) {
            st = substr($0, RSTART + 2, 3)
            if (st >= 500) {
                tipo = "http_" st
                if (match($0, /"(GET|POST|PUT|PATCH|DELETE|HEAD) [^ ?"]+/)) { ruta = substr($0, RSTART + 1, RLENGTH - 1); sub(/^[A-Z]+ /, "", ruta) }
            }
        } else if ($0 ~ /\[error\]/) {
            if ($0 ~ /reset by peer/) tipo = "conexion_cortada"
            else if ($0 ~ /Connection refused/) tipo = "conexion_rechazada"
            else if ($0 ~ /timed out/) tipo = "tiempo_agotado"
            else tipo = "nginx_error"
            if (match($0, /request: "[A-Z]+ [^ ?"]+/)) { ruta = substr($0, RSTART + 10, RLENGTH - 10); sub(/^[A-Z]+ /, "", ruta) }
        }
        if (tipo == "") next
        # Las MAC y números de las rutas no se guardan (no hacen falta y podrían ser datos personales).
        gsub(/[0-9a-fA-F]{2}(%3A|:)[0-9a-fA-F:%A]+/, "MAC", ruta)
        gsub(/\/[0-9a-f-]{20,}/, "/ID", ruta)
        print substr(ts, 1, 13) "\t" tipo "\t" (ruta == "" ? "-" : ruta)
    }'
}

clasificar_backend() {
    awk -v d="$1" -v h="$2" -v r1="$3" -v r2="$4" '
    {
        ts = substr($1, 1, 19)
        if (ts < d || ts >= h || (ts >= r1 && ts < r2)) next
        if ($0 !~ /"level":(50|60)/) next
        msg = "-"
        if (match($0, /"msg":"[^"]{0,60}/)) msg = substr($0, RSTART + 7, RLENGTH - 7)
        if (match($0, /"path":"[^"?]+/)) msg = msg " " substr($0, RSTART + 8, RLENGTH - 8)
        gsub(/\t/, " ", msg)
        print substr(ts, 1, 13) "\tbackend_error\t" msg
    }'
}

iso() { date -u -d "@$1" +%FT%T; }

registrar() {
    [ -f "$CONF" ] || { echo "El monitoreo no está activo."; return 0; }
    # shellcheck disable=SC1090
    . "$CONF"
    local ahora desde hasta n_arr g_arr
    ahora="$(date -u +%s)"
    desde="$(iso "$ULTIMA")"; hasta="$(iso "$ahora")"
    n_arr="$(arranque nginx)"; g_arr="$(arranque backend)"
    # Una sola ventana de exclusión: la del último arranque de los dos.
    local r1 r2 a
    a=$(( n_arr > g_arr ? n_arr : g_arr ))
    r1="$(iso "$a")"; r2="$(iso $(( a + MARGEN_REINICIO )))"
    local nid bid
    nid="$(cd "$PROYECTO" && docker compose ps -q nginx | head -1)"
    bid="$(cd "$PROYECTO" && docker compose ps -q backend | head -1)"
    {
        [ -n "$nid" ] && docker logs --timestamps --since "${desde}Z" "$nid" 2>&1 | clasificar_nginx "$desde" "$hasta" "$r1" "$r2"
        [ -n "$bid" ] && docker logs --timestamps --since "${desde}Z" "$bid" 2>&1 | clasificar_backend "$desde" "$hasta" "$r1" "$r2"
    } | sort | uniq -c | sed -E 's/^ *([0-9]+) (.*)$/\2\t\1/' >> "$REG"
    sed -i "s/^ULTIMA=.*/ULTIMA=$ahora/" "$CONF"
    if [ "$ahora" -ge "$FIN" ]; then terminar; fi
}

resumen() {
    # Totales por tipo, por día (hora local) y las rutas más afectadas.
    echo "# Monitoreo de errores — resumen"
    echo
    echo "- Período: $(date -d "@$INICIO" '+%d-%m-%Y %H:%M') a $(date '+%d-%m-%Y %H:%M') (hora local)"
    echo "- Versión en uso: $(basename "$(readlink -f "$PROYECTO")")"
    echo "- Total de errores: $(awk -F'\t' '{s+=$4} END {print s+0}' "$REG")"
    echo
    echo "## Por tipo"
    awk -F'\t' '{t[$2]+=$4} END {for (k in t) printf "- %s: %d\n", k, t[k]}' "$REG" | sort
    echo
    echo "## Por día"
    while IFS=$'\t' read -r hora tipo ruta n; do
        printf '%s\t%s\n' "$(date -d "${hora/T/ }:00 UTC" +%d-%m-%Y)" "$n"
    done < "$REG" | awk -F'\t' '{d[$1]+=$2} END {for (k in d) printf "- %s: %d\n", k, d[k]}' | sort
    echo
    echo "## Rutas más afectadas"
    awk -F'\t' '{r[$2" "$3]+=$4} END {for (k in r) printf "%d\t%s\n", r[k], k}' "$REG" | sort -rn | head -15 | awk -F'\t' '{printf "- %s veces: %s\n", $1, $2}'
    echo
    echo "## Detalle por hora (hora local)"
    while IFS=$'\t' read -r hora tipo ruta n; do
        printf -- '- %s  %s  %s  x%s\n' "$(date -d "${hora/T/ }:00 UTC" '+%d-%m %H:00')" "$tipo" "$ruta" "$n"
    done < "$REG"
}

terminar() {
    [ -f "$CONF" ] && . "$CONF"
    local total=0
    [ -s "$REG" ] && total="$(awk -F'\t' '{s+=$4} END {print s+0}' "$REG")"
    if [ "$total" -gt 0 ]; then
        local archivo="$BASE/resumen-$(date +%Y%m%d-%H%M).md"
        resumen > "$archivo"
        chmod 600 "$archivo"
        aviso_campanita "monitoreo_errores" "Monitoreo de errores: hubo $total" \
            "Terminó el monitoreo de errores. Hubo $total en el período. El resumen está en el servidor: $archivo. Pasáselo a Sistemas para buscar la causa."
        echo "Terminó con $total errores. Resumen: $archivo"
    else
        aviso_campanita "monitoreo_sin_errores" "Monitoreo de errores: sin errores" \
            "Terminó el monitoreo de errores y no hubo ninguno en todo el período. Se borró solo."
        echo "Terminó sin errores."
    fi
    rm -f "$REG" "$CONF"
    systemctl disable --now "$UNIDAD.timer" >/dev/null 2>&1 || true
    rm -f "/etc/systemd/system/$UNIDAD.timer" "/etc/systemd/system/$UNIDAD.service"
    systemctl daemon-reload >/dev/null 2>&1 || true
}

instalar() {
    local dias="${1:-7}"
    case "$dias" in ''|*[!0-9]*) echo "Los días tienen que ser un número."; return 1 ;; esac
    mkdir -p "$BASE"; chmod 700 "$BASE"
    local ahora; ahora="$(date -u +%s)"
    printf 'INICIO=%s\nFIN=%s\nULTIMA=%s\n' "$ahora" $(( ahora + dias * 86400 )) "$ahora" > "$CONF"
    : > "$REG"; chmod 600 "$CONF" "$REG"
    cat > "/etc/systemd/system/$UNIDAD.service" <<UNIDAD
[Unit]
Description=PORTALWIFI - monitoreo temporal de errores
After=docker.service

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/portalwifi-monitoreo registrar
UNIDAD
    cat > "/etc/systemd/system/$UNIDAD.timer" <<UNIDAD
[Unit]
Description=PORTALWIFI - monitoreo temporal de errores, cada hora

[Timer]
OnCalendar=hourly
Persistent=true

[Install]
WantedBy=timers.target
UNIDAD
    systemctl daemon-reload && systemctl enable --now "$UNIDAD.timer" >/dev/null 2>&1
    echo "Monitoreo de errores activo por $dias días: hasta el $(date -d "@$(( ahora + dias * 86400 ))" '+%d-%m-%Y %H:%M')."
}

estado() {
    if [ ! -f "$CONF" ]; then echo "El monitoreo no está activo."; ls "$BASE"/resumen-*.md 2>/dev/null; return 0; fi
    . "$CONF"
    echo "Monitoreo activo desde el $(date -d "@$INICIO" '+%d-%m-%Y %H:%M') hasta el $(date -d "@$FIN" '+%d-%m-%Y %H:%M')."
    echo "Última revisión: $(date -d "@$ULTIMA" '+%d-%m-%Y %H:%M')."
    if [ -s "$REG" ]; then
        echo "Errores hasta ahora: $(awk -F'\t' '{s+=$4} END {print s+0}' "$REG")"
        awk -F'\t' '{t[$2]+=$4} END {for (k in t) printf "  %s: %d\n", k, t[k]}' "$REG" | sort
    else
        echo "Errores hasta ahora: 0"
    fi
}

if [ "$(id -u)" != "0" ] && [ "${1:-}" != "probar" ]; then
    echo "Hay que correrlo como root."; exit 1
fi

case "${1:-estado}" in
    instalar)  instalar "${2:-7}" ;;
    registrar) registrar ;;
    estado)    estado ;;
    terminar)  terminar ;;
    probar)    shift; "clasificar_$1" "${@:2}" ;;   # solo para probar el filtro con texto de ejemplo
    *) echo "Uso: $0 instalar [DIAS] | estado | registrar | terminar"; exit 1 ;;
esac
