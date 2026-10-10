# Guía de respaldo

Qué hace falta respaldar para poder reconstruir el sistema completo si el
servidor se pierde, y cómo automatizarlo.

## Qué respaldar (y qué no)

| Qué | ¿Hace falta? | Por qué |
|---|---|---|
| Base de datos PostgreSQL | **Sí, crítico** | Es la única fuente de verdad: clientes registrados (cédula, nombre, teléfono), historial de sesiones, usuarios, configuración, auditoría. |
| Archivo `.env` | **Sí, crítico** | Sin él perdés `JWT_SECRET` (todas las sesiones de admin quedan invalidadas), contraseñas, la config de UniFi, y las credenciales de cedula.com.ve si las cargaste. No está en git por seguridad — el único respaldo es el que hagas vos. |
| `nginx/ssl/` (certificados) | Sí, si usás Let's Encrypt | Reemitir un certificado nuevo es gratis pero toma tiempo; si es autofirmado, se regenera en 10 segundos y no hace falta respaldarlo. |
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

Movete esos dos archivos (`respaldo_*.sql` y `respaldo_config_*.tar.gz`) a un
lugar **fuera del servidor** — un NAS, otro servidor, almacenamiento en la
nube. Un respaldo que vive en el mismo disco que puede fallar no sirve de
mucho.

## Script de respaldo automático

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
algo que ya esté funcionando. Decime qué almacenamiento externo vas a usar y
lo dejamos armado de verdad.)

## Verificar que un respaldo sirve (hacelo al menos una vez)

Un respaldo que nunca probaste restaurar es, en la práctica, no tener
respaldo. Ver `docs/recuperacion.md` para el procedimiento completo — probalo
en un servidor de prueba, no directo en producción.
