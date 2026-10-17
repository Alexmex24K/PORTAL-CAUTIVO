# Guía de recuperación

> **En el servidor SUSE, usar primero `GUIA-DE-REPARACION.md`**
> (en `documentacion\` de la carpeta compartida, o en `Instalador-SUSE/` del
> proyecto). Tiene el paso a paso de cada falla que pasó en producción, con
> los comandos que existen ahí (`portalwifi estado`, `portalwifi-red-wifi`,
> `portalwifi-unifi-reparar`, `portalwifi volver-atras`). En el servidor el sistema
> está en `/opt/PORTALWIFI/sistema`, no en `/opt/portalwifi`, y el `.env` en
> `/opt/PORTALWIFI/compartido/.env` (solo root).
>
> Esta guía es la general, anterior al servidor. Donde el servidor hace las
> cosas distinto (versiones, copias, UniFi), cada sección lo dice. Los
> comandos con `cd /opt/portalwifi` valen en el servidor cambiando esa carpeta
> por `/opt/PORTALWIFI/sistema`.
>
> Antes de entrar al servidor, mirar las cuatro luces de la barra del panel
> (**Portal · APs · Internet · Panel**, desde la 1.15.0): dicen qué parte falla.

Qué hacer cuando algo se rompe, de menos grave a más grave.

## 1. Un contenedor se cayó (pero el servidor está bien)

```bash
cd /opt/portalwifi
docker compose ps                    # ver cuál está "Exited" o "Restarting"
docker compose logs --tail 100 <servicio>   # ver por qué (backend, nginx, postgres, redis, unifi)
docker compose up -d <servicio>      # volver a levantarlo
```

Usá `--tail`, no `--since`: en el servidor ya pasó que `--since` no mostró
líneas que sí estaban.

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

**En el servidor SUSE no se usa git** (el repositorio es privado y el
servidor no lo clona). Ahí cada versión está instalada al lado de la otra y
se vuelve en segundos, siempre a mano:

```bash
portalwifi versiones                 # cuáles hay y cuál está en uso
portalwifi volver-atras              # menú: elegís la versión (Enter = la anterior)
portalwifi volver-atras 1.30.0       # directo a una versión
portalwifi volver-atras --con-datos  # a la anterior Y la base a como estaba antes
                                   # de actualizar (se pierde lo de después;
                                   # pide escribir RESTAURAR)
portalwifi actualizar ARCHIVO.tar.gz # instalar una versión a mano
```

Desde la PC de desarrollo, lo mismo con `Versiones PORTALWIFI/Volver atras.ps1`.
Detalle: `Versiones PORTALWIFI/LEEME.txt` y `GUIA-DE-REPARACION.md`, punto 9.

En una instalación sin versiones (la de esta guía general):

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

Hay dos clases de respaldo, y se restauran distinto (detalle en
`docs/respaldo.md`):

**a) Las copias automáticas de cada 4 horas (`.json`)** — clientes (cédula,
nombre, teléfonos), velocidades propias y configuración, **sin historial**.
En el servidor están en `\\IP-DEL-SERVIDOR\htdocs\portalwifi\portal-wifi\respaldos`
(y, cuando esté encendida, en `\\IP\recurso`). Se
restauran desde el panel: **Configuración → Acciones → Respaldo a mano →
Exportar / Importar**, eligiendo el `.json`. Es lo primero a probar: **no
borra nada**, combina lo del archivo con lo que ya hay.

**b) Una copia entera de la base (`.sql`)** — la que el servidor toma antes
de cada versión nueva (`/var/lib/portalwifi/respaldos/antes-de-VERSION-*.sql`)
o una hecha a mano con `pg_dump`. Para volver a la de antes de la última
actualización, lo más simple es `portalwifi volver-atras --con-datos` (sección
3). A mano, lo de abajo.

Esto reemplaza **todos** los datos actuales con los del respaldo — clientes
registrados, sesiones, usuarios, configuración, auditoría, todo. Solo hacelo
si estás seguro.

```bash
cd /opt/portalwifi                    # en el servidor: /opt/PORTALWIFI/sistema

# Verificá que el respaldo no esté vacío/corrupto antes de aplicarlo
head -20 respaldo.sql               # si es un .sql.gz: zcat respaldo.sql.gz | head -20

# Parar el backend para que no escriba mientras restaurás
docker compose stop backend

# Vaciar la base actual y restaurar
docker compose exec -T postgres psql -U wifi_portal -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public;" wifi_portal
docker compose exec -T postgres psql -U wifi_portal wifi_portal < respaldo.sql

# Volver a levantar el backend
docker compose start backend
docker compose logs -f backend
```

Confirmá que funcionó:
```bash
curl -k https://localhost/api/health
curl -k "https://localhost/api/portal/check?mac=AA:BB:CC:DD:EE:FF"
```
En el servidor, `portalwifi estado` hace las dos comprobaciones de una vez.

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
nuevo, nada más grave que eso. (En el servidor, además, `UNIFI_PASSWORD`
tiene que coincidir con la del admin del controlador: si no,
`portalwifi-unifi-reparar --forzar-clave` le pone la del `.env`. El App ID y el
token de la API de cédulas, si se cargaron desde el panel —pestaña *API de
cédulas*, 1.28.0—, están en la base y no dependen del `.env`.)

## 6. Reconstrucción completa en un servidor nuevo (el servidor original se perdió)

> **Para el servidor SUSE de la empresa** el camino es otro y más corto:
> reinstalar con `Instalador-SUSE` (MANUAL.md), importar desde el panel el
> `.json` más nuevo (de `\\IP\recurso` si la
> copia externa estaba encendida; si no, de lo que se haya podido rescatar
> del disco), restaurar una copia de UniFi (`.unf`), si la hay, desde su página
> (`https://IP:8443/manage/default/dashboard` → *Settings → System →
> Backups*) y correr `portalwifi-unifi-reparar`. Los pasos de abajo son los de
> la instalación general.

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
   servidor (`docs/unifi-setup.md`, paso 3) si cambió. Como UniFi manda a los
   invitados a `wifi.portal`, si la IP cambió también hay que cambiar esa
   entrada DNS en el MikroTik (o apagar "Usar nombre de host" en UniFi y
   volver a la IP).

## 7. "Los clientes se registran pero nadie puede conectarse a internet"

Esto casi seguro es un problema de la integración con UniFi/MikroTik, no del
backend en sí — confirmá primero que el registro quedó bien guardado
(aparece en "Clientes registrados" del dashboard), y si es así, el problema
está en la autorización de UniFi/MikroTik, no en este sistema. Revisá:
```bash
docker compose logs --tail 500 backend | grep -i unifi
```
Para mirar el controlador mismo, su página es
`https://IP_DEL_SERVIDOR:8443/manage/default/dashboard` (desde una PC por
cable), o el botón **Abrir UniFi** del panel (Configuración → Acciones). Por
`/manage` solo, UniFi 10 muestra "UniFi está teniendo problemas con esta
dirección" aunque esté bien.
Los mensajes ahí te van a decir si el problema es login del controlador,
autorización rechazada, o que no llega ni la conexión de red (timeout) — cada
uno tiene una causa distinta, documentada en `docs/unifi-setup.md`.
