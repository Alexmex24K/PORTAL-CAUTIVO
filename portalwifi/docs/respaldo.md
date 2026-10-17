# Guía de respaldo

Qué hace falta respaldar para poder reconstruir el sistema completo si el
servidor se pierde, y cómo automatizarlo.

> **En el servidor SUSE (IP-DEL-SERVIDOR) las copias ya son automáticas** y no
> hace falta armar el script ni el cron de más abajo. Lo que hace el sistema
> solo está en la sección *Lo que el sistema ya hace solo*; el detalle, en
> `MANUAL.md` puntos 12 y 12.1, y qué hacer si fallan en
> `GUIA-DE-REPARACION.md` puntos 7 y 8. El resto de esta guía es la general,
> anterior al servidor.

## Lo que el sistema ya hace solo (versión 1.30.2)

- **Cada 4 horas, una copia automática** (`.json`) con la configuración y los
  clientes: cédula, nombre, teléfonos y velocidades propias. **No lleva el
  historial** (sesiones, auditoría, bloqueos, notificaciones, publicidad).
  Cada archivo pasa 5 comprobaciones antes de darse por bueno. Las 4 horas se
  cuentan desde la última copia guardada, así que reiniciar o cambiar de
  versión no hace que se salte ninguna (desde la 1.9.0). Se guardan las 6 del
  día en curso y la última de cada día anterior, hasta 14 días. Se enciende
  y apaga en el panel, Configuración.
  - En el servidor: `/srv/www/htdocs/portalwifi/respaldos`, que en la
    red es `\\IP-DEL-SERVIDOR\htdocs\portalwifi\portal-wifi\respaldos`.
  - Si fallan 3 veces seguidas se detienen y la campanita del panel deja una
    **alerta grave** hasta que una copia vuelva a salir bien.
- **Copia fuera del servidor** (`portalwifi-copia-externa`): lleva esas copias
  a `\\IP\recurso`, cada 2 horas de 07:05 a
  23:05, y guarda 5 diarias y 2 semanales. **Está instalada pero APAGADA**
  hasta que alguien corra en el servidor `portalwifi-copia-externa configurar`
  y escriba la contraseña del usuario `sistemas` de esa PC. Mientras siga
  apagada, todas las copias viven en el mismo disco del servidor.
- **Antes de cada versión nueva**, una copia entera de la base (`.sql`) en
  `/var/lib/portalwifi/respaldos/antes-de-VERSION-*.sql` (solo root). Es la
  que usa `portalwifi volver-atras --con-datos`.
- **A mano, desde el panel:** **Configuración → Acciones → Respaldo a mano →
  Exportar / Importar**. Exportar baja el mismo `.json`; Importar restaura
  uno (no borra nada: combina lo del archivo con lo que ya hay).

Todos estos archivos **tienen cédulas y teléfonos**: no se mandan por
correo ni se suben a ningún lado.

## Qué respaldar (y qué no)

| Qué | ¿Hace falta? | Por qué |
|---|---|---|
| Base de datos PostgreSQL | **Sí, crítico** | Es la única fuente de verdad: clientes registrados (cédula, nombre, teléfono), historial de sesiones, usuarios, configuración, auditoría. Las copias `.json` automáticas cubren clientes y configuración; el historial solo queda en una copia entera (`pg_dump`). |
| Archivo `.env` | **Sí, crítico** | Sin él perdés `JWT_SECRET` (todas las sesiones de admin quedan invalidadas), contraseñas, la config de UniFi, y las credenciales de cedula.com.ve si las cargaste ahí. No está en git por seguridad, y **ninguna copia automática lo lleva** — el único respaldo es el que hagas vos. En el servidor está en `/opt/PORTALWIFI/compartido/.env` (solo root). Desde la 1.28.0 el App ID y el token de la API de cédulas también se pueden cargar desde el panel (pestaña *API de cédulas*): quedan en la base y mandan sobre los del `.env`, pero tampoco van en las copias `.json`. |
| `nginx/ssl/` (certificados) | Sí, si usás Let's Encrypt | Reemitir un certificado nuevo es gratis pero toma tiempo; si es autofirmado, se regenera en 10 segundos y no hace falta respaldarlo. En el servidor está en `/opt/PORTALWIFI/compartido/ssl`. |
| Configuración del controlador UniFi (red, SSID, Guest Hotspot, AP adoptados) | Sí, si el controlador está en el mismo servidor | Las copias de PORTALWIFI no la llevan. Se baja desde la página de UniFi (`https://IP:8443/manage/default/dashboard` → *Settings → System → Backups*), desde una PC por cable. Después de restaurarla, siempre `portalwifi-unifi-reparar`. |
| Código fuente (`backend/`, `frontend/`, `captive-portal/`, `nginx/conf.d/`, etc.) | Sí, pero por Git | Si ya lo tenés en un repositorio, el repositorio ES el respaldo. Si no, agregalo a lo que respaldás por fuera. |
| Redis (`redis_data`) | **No** | Solo cachea configuración (con expiración de 30s). Se reconstruye solo en segundos al reiniciar — no hay nada ahí que valga la pena guardar. |
| Volumen `postgres_data` en crudo (copiar la carpeta del volumen directo) | No recomendado | Funciona, pero un `pg_dump` es portable entre versiones y mucho más seguro para restaurar — usá eso en vez de copiar archivos binarios de Postgres.

## Respaldo manual (para probarlo la primera vez)

```bash
cd /opt/portalwifi

# 1. Dump de la base de datos
docker compose exec -T postgres pg_dump -U wifi_portal wifi_portal > respaldo_$(date +%Y%m%d_%H%M%S).sql

# 2. .env y certificados, en un solo archivo comprimido
tar -czf respaldo_config_$(date +%Y%m%d_%H%M%S).tar.gz .env nginx/ssl/
```

En el servidor SUSE, lo mismo como root (la copia entera se deja en
`/var/lib/portalwifi/respaldos`, que solo lee root, y no en la carpeta
compartida, que la red puede leer):

```bash
cd /opt/PORTALWIFI/sistema
docker compose exec -T postgres pg_dump -U wifi_portal -d wifi_portal \
    > /var/lib/portalwifi/respaldos/manual-$(date +%Y%m%d-%H%M).sql
tar -czf /var/lib/portalwifi/respaldos/config-$(date +%Y%m%d-%H%M).tar.gz \
    -C /opt/PORTALWIFI/compartido .env ssl
```

Movete esos dos archivos (`respaldo_*.sql` y `respaldo_config_*.tar.gz`) a un
lugar **fuera del servidor** — un NAS, otro servidor, almacenamiento en la
nube. Un respaldo que vive en el mismo disco que puede fallar no sirve de
mucho.

## Script de respaldo automático

> **No hace falta en el servidor SUSE**: ahí las copias ya son automáticas
> (arriba). Este script y el cron son para una instalación general que no
> tenga la copia automática encendida, o si alguna vez se quiere además una
> copia entera de la base con historial.

Guardalo como `/opt/portalwifi/scripts/respaldo.sh`:

```bash
#!/bin/bash
set -euo pipefail

PROYECTO="/opt/portalwifi"
DESTINO="/var/respaldos/portalwifi"
FECHA=$(date +%Y%m%d_%H%M%S)
RETENCION_DIAS=30

mkdir -p "$DESTINO"
cd "$PROYECTO"

docker compose exec -T postgres pg_dump -U wifi_portal wifi_portal \
  | gzip > "$DESTINO/db_${FECHA}.sql.gz"

tar -czf "$DESTINO/config_${FECHA}.tar.gz" .env nginx/ssl/

# Borra respaldos locales más viejos que RETENCION_DIAS
# (además de esto, copiá $DESTINO a almacenamiento externo con rsync/rclone/etc.)
find "$DESTINO" -type f -mtime +$RETENCION_DIAS -delete

echo "Respaldo completado: $DESTINO/db_${FECHA}.sql.gz"
```

```bash
chmod +x /opt/portalwifi/scripts/respaldo.sh
```

## Automatizarlo con cron

```bash
crontab -e
```

Agregá (respaldo diario a las 3 AM):
```cron
0 3 * * * /opt/portalwifi/scripts/respaldo.sh >> /var/log/portalwifi-backup.log 2>&1
```

**Importante:** este script deja los respaldos en el mismo servidor
(`/var/respaldos/`). Para que sirva de algo si el servidor se rompe físicamente,
sumale una copia a otro lugar — por ejemplo, agregando al final del script:

```bash
# Ejemplo con rclone hacia algún almacenamiento en la nube ya configurado
rclone copy "$DESTINO" remoto:respaldos-portalwifi/
```

(`rclone` no viene instalado por defecto — es solo un ejemplo de la idea, no
algo que ya esté funcionando. En el servidor SUSE la copia afuera ya está
armada: es `portalwifi-copia-externa`, que solo falta encender con
`portalwifi-copia-externa configurar`.)

## Verificar que un respaldo sirve (hacelo al menos una vez)

Un respaldo que nunca probaste restaurar es, en la práctica, no tener
respaldo. Ver `docs/recuperacion.md` para el procedimiento completo — probalo
en un servidor de prueba, no directo en producción.

Las copias automáticas ya se verifican solas (5 comprobaciones cada una, y la
copia externa las vuelve a verificar del otro lado). Para ver cómo salió la
última copia externa: `portalwifi-copia-externa estado`.
