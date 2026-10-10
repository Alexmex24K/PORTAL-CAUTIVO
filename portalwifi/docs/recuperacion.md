# Guía de recuperación

> **En el servidor SUSE (192.168.1.204), usar primero `GUIA-DE-REPARACION.md`**
> (en `documentacion\` de la carpeta compartida, o en `Instalador-SUSE/` del
> proyecto). Tiene el paso a paso de cada falla que pasó en producción, con
> los comandos que existen ahí (`portalwifi estado`, `portalwifi-red-wifi`,
> `portalwifi-unifi-reparar`, `portalwifi volver-atras`). En el servidor el sistema
> está en `/opt/PORTALWIFI/sistema`, no en `/opt/portalwifi`.
>
> Esta guía es la general, anterior al servidor.

Qué hacer cuando algo se rompe, de menos grave a más grave.

## 1. Un contenedor se cayó (pero el servidor está bien)

```bash
cd /opt/portalwifi
docker compose ps                    # ver cuál está "Exited" o "Restarting"
docker compose logs <servicio>       # ver por qué (backend, nginx, postgres, redis)
docker compose up -d <servicio>      # volver a levantarlo
```

Todos los servicios tienen `restart: unless-stopped`, así que si el problema
fue algo transitorio (el servidor se reinició, por ejemplo), deberían
levantarse solos sin que hagas nada.

## 2. El backend arranca y se cae en loop

Generalmente es un problema de conexión a Postgres o Redis. Revisá:
```bash
docker compose logs backend --tail 50
docker compose ps postgres redis     # ¿están "healthy"?
```

Si Postgres no está "healthy", mirá sus propios logs (`docker compose logs postgres`)
— lo más común es un problema de permisos en el volumen o que `POSTGRES_PASSWORD`
en `.env` no coincide con la contraseña real ya guardada en el volumen (ver
sección 5 más abajo, es el mismo problema).

## 3. Necesito revertir a una versión anterior del código

```bash
cd /opt/portalwifi
git log --oneline                   # encontrar el commit al que volver
git checkout <commit-o-tag>
docker compose up -d --build
```

Si las migraciones de la versión nueva ya corrieron y son "hacia adelante"
(agregaron columnas, no las borraron), volver el código atrás normalmente no
rompe nada — las columnas nuevas quedan ahí sin usarse. Si en algún punto
hacemos una migración que sí borra o transforma datos, te aviso explícitamente
que ese commit no es fácil de revertir.

## 4. Restaurar la base de datos desde un respaldo

Esto reemplaza **todos** los datos actuales con los del respaldo — clientes
registrados, sesiones, usuarios, configuración, auditoría, todo. Solo hacelo
si estás seguro.

```bash
cd /opt/portalwifi

# Verificá que el respaldo no esté vacío/corrupto antes de aplicarlo
zcat db_20260101_030000.sql.gz | head -20

# Parar el backend para que no escriba mientras restaurás
docker compose stop backend

# Vaciar la base actual y restaurar
docker compose exec -T postgres psql -U wifi_portal -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public;" wifi_portal
zcat db_20260101_030000.sql.gz | docker compose exec -T postgres psql -U wifi_portal wifi_portal

# Volver a levantar el backend
docker compose start backend
docker compose logs -f backend
```

Confirmá que funcionó:
```bash
curl -k https://localhost/api/health
curl -k "https://localhost/api/portal/check?mac=AA:BB:CC:DD:EE:FF"
```

## 5. Perdí el `.env` / la contraseña de Postgres no coincide

Si todavía tenés el contenedor de Postgres corriendo con su volumen intacto,
**la contraseña real ya está guardada dentro de ese volumen** — cambiarla en
`.env` no la cambia ahí. Para sincronizarlas:

```bash
# Opción A: cambiar la contraseña real de Postgres para que coincida con tu .env nuevo
docker compose exec postgres psql -U wifi_portal -c "ALTER USER wifi_portal WITH PASSWORD 'la_password_que_pusiste_en_env';"

# Opción B: si no te importan los datos actuales, empezar de cero
docker compose down -v      # ¡ESTO BORRA los volúmenes (postgres_data, redis_data)!
docker compose up -d --build
```

`docker compose down -v` es destructivo — solo usalo si estás recuperando
desde un respaldo externo de todas formas, o si genuinamente no importa
perder lo que hay.

Si perdiste el `.env` y no tenés respaldo de él (ver `docs/respaldo.md`):
generá uno nuevo desde `.env.example`, poné contraseñas nuevas, y aplicá la
Opción A para que Postgres las acepte. El único dato que se pierde de verdad
es el `JWT_SECRET` viejo — todos los admins van a tener que loguearse de
nuevo, nada más grave que eso.

## 6. Reconstrucción completa en un servidor nuevo (el servidor original se perdió)

1. Seguí `docs/instalacion.md` de punta a punta en el servidor nuevo (Docker,
   copiar el proyecto, `.env` desde tu respaldo — no desde `.env.example`).
2. Restaurá los certificados: descomprimí tu `config_*.tar.gz` respaldado
   sobre `nginx/ssl/` antes de levantar NGINX (o generá uno autofirmado nuevo
   si usabas ese método).
3. Levantá solo `postgres` y `redis` primero:
   ```bash
   docker compose up -d postgres redis
   ```
4. Restaurá la base de datos (sección 4 de esta guía) **antes** de levantar el
   backend, para que no genere un usuario admin nuevo que después haya que
   descartar.
5. Levantá todo:
   ```bash
   docker compose up -d --build
   ```
6. Volvé a apuntar el Guest Portal externo de UniFi a la nueva IP/dominio del
   servidor (`docs/unifi-setup.md`, paso 3) si cambió.

## 7. "Los clientes se registran pero nadie puede conectarse a internet"

Esto casi seguro es un problema de la integración con UniFi/MikroTik, no del
backend en sí — confirmá primero que el registro quedó bien guardado
(aparece en "Clientes registrados" del dashboard), y si es así, el problema
está en la autorización de UniFi/MikroTik, no en este sistema. Revisá:
```bash
docker compose logs backend | grep -i unifi
```
Los mensajes ahí te van a decir si el problema es login del controlador,
autorización rechazada, o que no llega ni la conexión de red (timeout) — cada
uno tiene una causa distinta, documentada en `docs/unifi-setup.md`.
