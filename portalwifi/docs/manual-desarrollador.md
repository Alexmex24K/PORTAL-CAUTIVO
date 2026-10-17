# Manual para desarrolladores

Para quien vaya a tocar el código de este proyecto (incluyéndome a mí en una
sesión futura que no recuerde el contexto de esta).

> **Al día con la versión 1.30.2 (octubre 2026).** Antes de tocar nada, leé
> `CHANGELOG.md` (raíz del repositorio): ahí está qué trajo cada versión y por
> qué. El sistema corre en producción en el servidor IP-DEL-SERVIDOR
> (`/opt/PORTALWIFI/sistema`); cómo se instala y opera está en
> `Instalador-SUSE/MANUAL.md`.

## Arquitectura, de un vistazo

```
Cliente WiFi (celular)                              Admin (PC por cable)
        │                                              │
        ▼                                              ▼
  captive-portal/                                  frontend/
  (cédula + teléfono / botón reconectar)            (panel React)
        │                                              │
        └──────────────────────┬───────────────────────┘
                                ▼
                    NGINX (TLS, rate limiting, único punto de entrada)
                                │
                                ▼
                  backend/ (Node.js + TypeScript)
                   │      │        │                    │
                   ▼      ▼        ▼                    ▼
              Postgres  Redis   UniFi Controller     MikroTik hEX S
                                (Docker, mismo       (API REST: colas de
                                 servidor; autoriza   velocidad, vigilancia
                                 invitados, APs)      del proveedor)
```

Ya no hay cajas POS en el sistema: el cliente de WiFi se registra solo desde
su celular (`captive-portal/`), sin ninguna pantalla intermedia en las cajas.

- **Ningún frontend habla con Postgres/Redis directo** — todo pasa por la API
  del backend, que es la única pieza con credenciales de base de datos.
- **El backend nunca está expuesto al host** — solo NGINX tiene puertos
  publicados (`docker-compose.yml`, servicio `backend` usa `expose`, no `ports`).
  El controlador UniFi (perfil `unifi` de compose) publica los suyos: 8443
  (su panel), 8080 (reporte de los AP), 3478/udp, 10001/udp, 8880 y 8843
  (redirección del portal).
- Los 2 frontends (`frontend/`, `captive-portal/`) son independientes entre sí
  — ninguno depende del código del otro, ambos hablan con la misma API
  REST/WebSocket.
- **El límite de velocidad lo aplica el MikroTik**, no UniFi: el AP acepta el
  límite y no lo cumple (medido el 04-09-2026). Ver
  `backend/src/services/mikrotikService.ts`.
- **Redis** hoy solo cachea los ajustes (`settingsService.ts`) y entra en
  `/api/health`.

## Estructura de carpetas

```
portalwifi/
├── backend/              Node.js + TypeScript (Express, WebSocket, JWT, Redis, Postgres)
│   └── src/
│       ├── config/       env, logger, redis
│       ├── db/           pool de Postgres, migrate.ts, seed.ts
│       ├── services/     lógica de negocio (clientSessionService, cedulaLookupService,
│       │                 unifiService, mikrotikService, mallaService,
│       │                 apReinicioNocturnoService, proveedorService,
│       │                 respaldoAutomaticoService, notificacionesService,
│       │                 estadisticasService, promoService, etc.)
│       ├── middleware/   auth (JWT), rateLimiter, errorHandler
│       ├── routes/       un archivo por grupo de endpoints
│       ├── app.ts        wiring de Express (middlewares + rutas)
│       └── server.ts     punto de entrada real (HTTP + WebSocket + scheduler)
├── frontend/             Panel de administración (React + Vite + TypeScript)
├── captive-portal/       Página pública donde el cliente se registra (HTML/JS plano)
├── database/migrations/  SQL numerado, se aplica solo al iniciar el backend
├── nginx/                Reverse proxy: nginx.conf, conf.d/, certificados
├── unifi/                init-mongo.sh (base del controlador UniFi)
├── scripts/              comandos del servidor: versiones.sh (`portalwifi`),
│                         red-wifi.sh, unifi-reparar.sh, redireccion-portal.sh,
│                         copia-externa.sh, copia-registros.sh,
│                         validar-portal.sh, auditar-pantallas.py
├── docs/                 Esta documentación
└── docker-compose.yml
```

Fuera de `portalwifi/`, en la raíz del repositorio: `Instalador-SUSE/` (el
instalador de producción), `Instalacion/` (de esa carpeta solo se usan el
desinstalador y `mikrotik-hex-s.rsc`), `Versiones PORTALWIFI/` (publicar y
volver atrás) y `CHANGELOG.md`.

## Correrlo en tu máquina para desarrollar

Ver `docs/instalacion.md` y `Instalador-SUSE/MANUAL.md` para producción. Para
desarrollo local rápido:

```bash
cp .env.example .env
# Poné cualquier valor en los secrets, no hace falta que sean "reales" en dev.
# Dejá MIKROTIK_URL y UNIFI_CONTROLLER_URL vacíos si no querés tocar equipos reales.

mkdir -p nginx/ssl
openssl req -x509 -newkey rsa:2048 -nodes -keyout nginx/ssl/privkey.pem \
  -out nginx/ssl/fullchain.pem -days 365 -subj "/CN=localhost"

(cd frontend && npm install && npm run build)   # nginx sirve frontend/dist
docker compose up -d --build
```

Para tocar el **panel** con hot-reload (no queda servido por NGINX en este modo):
```bash
cd frontend
npm install
npm run dev    # Vite en :5173, con proxy hacia NGINX (VITE_DEV_PROXY_TARGET, ver vite.config.ts)
```

`captive-portal/` no tiene build — se edita y se recarga la página, nada más.
NGINX lo sirve directo desde la carpeta montada como volumen
(`docker-compose.yml`), así que los cambios se ven al instante sin
reconstruir nada.

Si probás con Playwright o un navegador automatizado, usá **`127.0.0.1`**, no
`localhost`: `localhost` resuelve primero por IPv6 y Docker solo escucha IPv4.

## Backend: convenciones

- **TypeScript estricto** (`tsconfig.json` con `strict: true`). Corré
  `npx tsc -p tsconfig.json --noEmit` antes de reconstruir el contenedor —
  ahorra un ciclo completo de build de Docker si hay un error de tipos.
- **Servicios (`services/`)** contienen la lógica; **rutas (`routes/`)** solo
  parsean/validan el request (con `zod`) y llaman al servicio correspondiente.
- **Nunca reutilices el mismo parámetro `$N` de `pg` en dos contextos de tipo
  distinto dentro de la misma query** — Postgres infiere el tipo por cada uso
  y si no coinciden, tira `"inconsistent types deduced for parameter $N"` en
  runtime (no lo detecta `tsc`). Ya pasó dos veces en este proyecto — si
  necesitás el mismo valor en dos lugares de una query, pasalo dos veces como
  parámetros distintos.
- **Todo endpoint público que reciba datos de un cliente no autenticado**
  (`/api/portal/check`, `/register`, `/reconnect`)
  necesita **rate limiting en NGINX Y en Express** (defensa en dos capas) —
  copiá el patrón de esos endpoints si agregás uno nuevo parecido. Ojo con
  los que el portal consulta muchas veces seguidas (`/paso-libre`): ese va
  sin `validateRateLimiter` a propósito (15 por minuto lo cortaría) y queda
  cubierto por `generalRateLimiter` y por su propio límite en NGINX; ver el
  comentario en `portal.routes.ts`.
- **Un endpoint nuevo del portal tiene que estar también en el bloque HTTP
  (puerto 80) de `nginx/conf.d/wifi-portal.conf`.** Los teléfonos llegan por
  HTTP; lo que no está en ese bloque cae en la redirección 301 a HTTPS y el
  teléfono nunca lo alcanza (pasó con `/api/portal/promo/vista`, 1.11.1).
- **Las direcciones que llegan del portal se validan**: solo `http`/`https`
  (`destinoSeguro()` en `captive-portal/app.js`, `soloPaginaWeb` en
  `portal.routes.ts`, desde la 1.28.1).
- **El teléfono se valida en dos lugares**: en el HTML (`captive-portal/app.js`,
  no deja tocar el botón si no son exactamente 11 dígitos) y de nuevo en el
  backend (`clientSessionService.normalizarTelefono`, lo descarta a `null` si
  no cumple) — nunca confiar solo en la validación del cliente.

## Base de datos

`database/migrations/`: entre otras, `users`, `settings`, `audit_log`,
`wifi_clients` (cédula, nombre completo), `wifi_client_telefonos`,
`wifi_client_macs` (los últimos 4 equipos de cada persona: la cédula es la
identidad, la MAC solo recuerda el equipo), `wifi_sessions` (una fila por
conexión), `notificaciones`, `cortes_proveedor`, `muestras_red` y
`promo_vistas`. La migración `007_drop_token_system.sql` documenta el paso del
viejo sistema de token rotativo al actual. El runner de migraciones
(`backend/src/db/migrate.ts`) lee los `.sql` en orden numérico y los aplica
una sola vez, trackeando cuáles ya corrieron en una tabla
`schema_migrations`. Hay de la `001` a la `035`; para agregar una nueva, creá
`036_lo_que_sea.sql` en `database/migrations/`, y se aplica sola la próxima
vez que arranque el backend. Una migración que no se pueda deshacer volviendo
de versión (sin `portalwifi volver-atras --con-datos`) lleva versión MAYOR.

## WebSocket

Un solo canal (`/ws`), usado únicamente por el **panel de administración**
para recibir `SESSION_STATS` (conteo de sesiones activas) en vivo cada vez que
alguien se registra, se reconecta, o se le acaba el tiempo. El resto del
panel (luces de la barra, campanita) consulta por HTTP (`/api/status`,
`/api/notifications`).

## Cómo agregar un endpoint nuevo

1. Servicio en `services/` con la lógica.
2. Ruta en `routes/`, validando el body/query con `zod`.
3. Montarla en `app.ts`.
4. Si acepta datos desde clientes no autenticados (como el portal cautivo),
   agregarle rate limiting en `middleware/rateLimiter.ts` y en
   `nginx/conf.d/wifi-portal.conf` (bloque `location =`), **en el bloque HTTP
   y en el HTTPS**.
5. `npx tsc --noEmit` antes de reconstruir.
6. Subir el número de versión y anotarlo en `CHANGELOG.md` (ver más abajo).

## Integración con UniFi

`backend/src/services/unifiService.ts` implementa el flujo del UniFi Network
Application: login, y los comandos `authorize-guest`/`unauthorize-guest` del
endpoint `/cmd/stamgr` para autorizar (`autorizarClienteUnifi`) y expulsar
(`desautorizarClienteUnifi`) clientes. **Está en producción y probado** con el
controlador en Docker en el mismo servidor (`UNIFI_CONTROLLER_URL=https://unifi:8443`)
y un AP U7 Pro.

Cosas que conviene saber antes de tocarlo:

- **"Autorizado" en UniFi no quiere decir que el AP ya deje pasar.** El portal
  consulta `/api/portal/paso-libre` hasta que el AP lo confirma, en vez de
  esperar un tiempo fijo (1.1.0; ningún reloj fijo funcionó).
- `direccionDeReporteService.ts` mantiene la dirección de reporte de los AP
  en 192.168.88.254 (1.10.7); sin eso un AP nuevo queda en "Adoptando".
- `mallaService.ts` (rutas `/api/aps`) suma APs desde el panel (1.14.0);
  `apReinicioNocturnoService.ts` los reinicia a la 1:00 (1.10.0).
- UniFi limita los inicios de sesión por IP: las pruebas que entran y salen
  muchas veces lo agotan.
- Su panel web se abre en `https://<servidor>:8443/manage/default/dashboard`;
  por `/manage` solo, UniFi 10 muestra un error falso (1.29.1). El botón
  "Abrir UniFi" del panel pasa por `POST /api/unifi/abrir-panel`.

Para diagnosticar: `docker compose logs --tail 500 backend | grep -i unifi`
muestra la respuesta cruda del controlador.

## Integración con MikroTik

`mikrotikService.ts` habla con la API REST del router (`MIKROTIK_URL`) y
maneja las colas de velocidad: una cola base PCQ para toda la red de
invitados (10.99.0.0/21) y colas por cliente antes de ella. Todo lo que lleva
el comentario `PORTALWIFI:` en el router lo crea, cambia y borra el backend; no
editarlo a mano. `proveedorService.ts` le pregunta al router cada 30 s si la
salida a internet (`ether1`) está arriba (1.13.0). El servidor **no** sale a
internet por el MikroTik y no debe.

## Consulta de nombre por cédula

`backend/src/services/cedulaLookupService.ts` (y `cedulaBackfillScheduler.ts`)
— enchufable y opcional, igual que UniFi: sin App ID/token, el registro
guarda cédula + teléfono sin nombre. **Está en uso contra la API real**
(cedula.com.ve). Desde la 1.28.0 las credenciales se cargan desde el panel
(Configuración → API de cédulas, rutas `/api/cedula-api`), quedan en la tabla
`settings` y mandan sobre las del `.env`. Cada cédula se consulta como máximo
2 veces; después se le pide el nombre al cliente en el portal. Ver la sección
dedicada en el `README.md` principal para el detalle de por qué no es un
servicio gratuito.

## Testing

No hay una suite de tests automatizados (ni se pidió explícitamente en el
alcance original). La verificación se hace en vivo: compilando, levantando
los contenedores, y probando cada flujo con `curl`/Playwright contra el
sistema real corriendo. Ayudas que ya existen:

- `scripts/validar-portal.sh [IP]` — comprueba de punta a punta lo que tiene
  que estar bien para que a un invitado le aparezca el portal.
- `scripts/auditar-pantallas.py` — revisa el portal en WebKit y Chromium a
  varios tamaños de teléfono (desbordes, botones chicos, zoom de iOS).

Si el proyecto crece o cambia de manos, valdría la pena agregar tests —
especialmente para `clientSessionService.ts` (la detección de MAC ya
registrado y la expiración de sesiones es la parte más delicada de todo el
sistema).

## Versiones

Todo cambio lleva número de versión (`MAYOR.MENOR.PARCHE`): se cambia
`"version"` en `backend/package.json` y `frontend/package.json` (los
`package-lock.json` no se tocan a mano), se agrega la entrada arriba de todo
en `CHANGELOG.md`, rama `version-X.Y.Z` → PR → merge a `main` → tag. Se lleva
al servidor con `Versiones PORTALWIFI/Publicar version.ps1 vX.Y.Z` (que corre
`portalwifi actualizar`); volver atrás es siempre manual
(`portalwifi volver-atras`). El detalle está al principio de `CHANGELOG.md`.

## Dónde está documentado cada supuesto/decisión de diseño

El README principal (`README.md`) tiene una sección "Decisiones de
arquitectura" con las cosas no obvias que se decidieron a propósito (por qué
no hay CSRF, por qué la detección de "ya conectado" es por MAC y no por
teléfono, etc.) — leela antes de "corregir" algo que en realidad es
intencional. Las decisiones posteriores a agosto están en `CHANGELOG.md`, y
muchas, explicadas en comentarios en el propio código (por ejemplo, por qué
HSTS está apagado, en `nginx/conf.d/wifi-portal.conf`).
