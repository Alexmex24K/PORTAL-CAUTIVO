# Manual para desarrolladores

Para quien vaya a tocar el código de este proyecto (incluyéndome a mí en una
sesión futura que no recuerde el contexto de esta).

## Arquitectura, de un vistazo

```
Cliente WiFi (celular)                              Admin
        │                                              │
        ▼                                              ▼
  captive-portal/                                  frontend/
  (cédula + teléfono / botón reconectar)            (dashboard React)
        │                                              │
        └──────────────────────┬───────────────────────┘
                                ▼
                    NGINX (TLS, rate limiting, único punto de entrada)
                                │
                                ▼
                  backend/ (Node.js + TypeScript)
                   │      │       │
                   ▼      ▼       ▼
              Postgres  Redis   UniFi Controller (Fase 5, opcional)
```

Ya no hay cajas POS en el sistema: el cliente de WiFi se registra solo desde
su celular (`captive-portal/`), sin ninguna pantalla intermedia en las cajas.

- **Ningún frontend habla con Postgres/Redis directo** — todo pasa por la API
  del backend, que es la única pieza con credenciales de base de datos.
- **El backend nunca está expuesto al host** — solo NGINX tiene puertos
  publicados (`docker-compose.yml`, servicio `backend` usa `expose`, no `ports`).
- Los 2 frontends (`frontend/`, `captive-portal/`) son independientes entre sí
  — ninguno depende del código del otro, ambos hablan con la misma API
  REST/WebSocket.

## Estructura de carpetas

```
portalwifi/
├── backend/              Node.js + TypeScript (Express, WebSocket, JWT, Redis, Postgres)
│   └── src/
│       ├── config/       env, logger, redis
│       ├── db/           pool de Postgres, migrate.ts, seed.ts
│       ├── services/     lógica de negocio (clientSessionService, cedulaLookupService,
│       │                 unifiService, statsService, etc.)
│       ├── middleware/   auth (JWT), rateLimiter, errorHandler
│       ├── routes/       un archivo por grupo de endpoints
│       ├── app.ts        wiring de Express (middlewares + rutas)
│       └── server.ts     punto de entrada real (HTTP + WebSocket + scheduler)
├── frontend/             Dashboard de administración (React + Vite + TypeScript)
├── captive-portal/       Página pública donde el cliente se registra (HTML/JS plano)
├── database/migrations/  SQL numerado, se aplica solo al iniciar el backend
├── nginx/                Reverse proxy: nginx.conf, conf.d/, certificados
├── docs/                 Esta documentación
└── docker-compose.yml
```

## Correrlo en tu máquina para desarrollar

Ver `docs/instalacion.md` para producción. Para desarrollo local rápido:

```bash
cp .env.example .env
# Poné cualquier valor en los secrets, no hace falta que sean "reales" en dev

mkdir -p nginx/ssl
openssl req -x509 -newkey rsa:2048 -nodes -keyout nginx/ssl/privkey.pem \
  -out nginx/ssl/fullchain.pem -days 365 -subj "/CN=localhost"

docker compose up -d --build
```

Para tocar el **dashboard** con hot-reload (no queda servido por NGINX en este modo):
```bash
cd frontend
npm install
npm run dev    # Vite en :5173, con proxy hacia NGINX (ver vite.config.ts)
```

`captive-portal/` no tiene build — se edita y se recarga la página, nada más.
NGINX lo sirve directo desde la carpeta montada como volumen
(`docker-compose.yml`), así que los cambios se ven al instante sin
reconstruir nada.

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
  (`/api/portal/check`, `/api/portal/register`, `/api/portal/reconnect`)
  necesita **rate limiting en NGINX Y en Express** (defensa en dos capas) —
  copiá el patrón de esos endpoints si agregás uno nuevo parecido.
- **El teléfono se valida en dos lugares**: en el HTML (`captive-portal/app.js`,
  no deja tocar el botón si no son exactamente 11 dígitos) y de nuevo en el
  backend (`clientSessionService.normalizarTelefono`, lo descarta a `null` si
  no cumple) — nunca confiar solo en la validación del cliente.

## Base de datos

`database/migrations/`: `users`, `settings`, `audit_log`, `wifi_clients`
(cédula, nombre completo, teléfono) y `wifi_sessions` (una fila por conexión:
MAC, inicio, fin, estado). Las migraciones `007_drop_token_system.sql` en
adelante documentan el paso del viejo sistema de token rotativo (tablas
`tokens`, `sessions` viejas, `devices`) al actual. El runner de migraciones
(`backend/src/db/migrate.ts`) lee los `.sql` en orden numérico y los aplica
una sola vez, trackeando cuáles ya corrieron en una tabla
`schema_migrations`. Para agregar una migración nueva: creá
`010_lo_que_sea.sql` en `database/migrations/`, y se aplica solo la próxima
vez que arranque el backend.

## WebSocket

Un solo canal (`/ws`), usado únicamente por el **dashboard de administración**
para recibir `SESSION_STATS` (conteo de sesiones activas) en vivo cada vez que
alguien se registra, se reconecta, o se le acaba el tiempo. Ya no hay cajas
POS que identificar por acá.

## Cómo agregar un endpoint nuevo

1. Servicio en `services/` con la lógica.
2. Ruta en `routes/`, validando el body/query con `zod`.
3. Montarla en `app.ts`.
4. Si acepta datos desde clientes no autenticados (como el portal cautivo),
   agregarle rate limiting en `middleware/rateLimiter.ts` y en
   `nginx/conf.d/wifi-portal.conf` (bloque `location =`).
5. `npx tsc --noEmit` antes de reconstruir.

## Integración con UniFi (Fase 5)

`backend/src/services/unifiService.ts` implementa el flujo documentado por
Ubiquiti para el UniFi Network Controller/Application: login, y los comandos
`authorize-guest`/`unauthorize-guest` del endpoint `/cmd/stamgr` para
autorizar (`autorizarClienteUnifi`) y expulsar (`desautorizarClienteUnifi`)
clientes. Ninguna de las dos está probada contra un controlador ni un AP U7
real (ver `docs/unifi-setup.md`, última sección, para el detalle exacto de
qué falta verificar). Si algo no funciona apenas haya hardware real, los
logs del backend (`docker compose logs backend | grep -i unifi`) van a
mostrar la respuesta cruda del controlador — con eso se ajusta rápido.

## Consulta de nombre por cédula

`backend/src/services/cedulaLookupService.ts` — enchufable y opcional, igual
que UniFi: sin `CEDULA_API_APP_ID`/`CEDULA_API_TOKEN` configurados, el
registro guarda cédula + teléfono sin nombre. **Tampoco está probado contra la
API real** (no hay cuenta creada) — los nombres de campo de la respuesta JSON
son una suposición basada en documentación pública, ajustarlos la primera vez
que se pruebe con credenciales reales. Ver la sección dedicada en el
`README.md` principal para el detalle de por qué no es un servicio gratuito.

## Testing

No hay una suite de tests automatizados todavía (ni se pidió explícitamente
en el alcance original). La verificación se hizo en vivo: compilando,
levantando los contenedores, y probando cada flujo con `curl`/Playwright
contra el sistema real corriendo. Si el proyecto crece o cambia de manos,
valdría la pena agregar tests — especialmente para `clientSessionService.ts`
(la detección de MAC ya registrado y la expiración de sesiones es la parte
más delicada de todo el sistema).

## Dónde está documentado cada supuesto/decisión de diseño

El README principal (`README.md`) tiene una sección "Decisiones de
arquitectura" con las cosas no obvias que se decidieron a propósito (por qué
no hay CSRF, por qué la detección de "ya conectado" es por MAC y no por
teléfono, etc.) — leela antes de "corregir" algo que en realidad es
intencional.
