# Sistema de Registro WiFi para Portal Cautivo (la empresa)

Sistema que permite a los clientes de WiFi registrarse una sola vez con su cédula y
teléfono desde el portal cautivo (UniFi/MikroTik), navegar 30 minutos ininterrumpidos, y
ser expulsados automáticamente de la red al agotarse ese tiempo, liberando el cupo para
otros clientes. Si el mismo dispositivo vuelve a intentar conectarse el mismo día, no se
le vuelve a pedir cédula/teléfono: solo ve un botón para reconectarse. A partir de la
medianoche (hora del sistema) se le vuelve a pedir a todos, sin importar a qué hora se
registraron el día anterior.

## Cambio de arquitectura (agosto 2026)

Este sistema reemplazó a uno anterior basado en un token rotativo mostrado en cajas POS
(el cliente escribía un código que veía en caja). Ese modelo fue eliminado por completo:
ya no hay `pos-client/`, ni tabla `tokens`, ni instalador para cajas. El cliente ahora se
identifica solo, sin intervención del cajero.

## Qué incluye

- `database/migrations/` — tablas: `users`, `settings`, `audit_log`, `wifi_clients`
  (cédula, nombre, teléfono) y `wifi_sessions` (una fila por conexión: MAC, inicio, fin,
  estado).
- `backend/` — API en Node.js + TypeScript (Express), WebSocket, JWT, Redis, PostgreSQL.
  - `services/clientSessionService.ts` — registro, detección de MAC ya conectado en las
    últimas 24h, apertura y expiración de sesiones de 30 minutos.
  - `services/cedulaLookupService.ts` — consulta opcional/enchufable de nombre completo
    por cédula (ver sección dedicada abajo).
  - `services/unifiService.ts` — autoriza al cliente al registrarse, y lo desautoriza
    (lo expulsa) cuando se agotan los 30 minutos.
  - `services/scheduler.ts` — cada 5 segundos revisa qué sesiones ya vencieron y las
    corta.
- `captive-portal/` — página pública donde el cliente de WiFi se registra. Sirve tres
  pantallas según el estado del dispositivo: formulario completo (primera vez o pasaron
  más de 24h), un único botón "Conectarme" (ya registrado dentro de las 24h), o un
  mensaje de espera (cooldown tras ser expulsado).
- `frontend/` — dashboard de administración (React + Vite + TS): login, clientes
  registrados y su estado de sesión, configuración (duración de sesión, cooldown de
  reconexión, ventana de 24h), logs de auditoría, modo oscuro.
- `nginx/`, `docker-compose.yml` — igual que antes: reverse proxy con TLS, rate
  limiting, certbot para Let's Encrypt.

## Cómo funciona el flujo de conexión

1. El cliente se conecta al WiFi de la tienda; UniFi lo redirige a `/portal/` con su
   MAC (parámetro `id`) y otros datos (`ap`, `ssid`, `url`).
2. El portal llama a `GET /api/portal/check?mac=...`:
   - **Desconocido** (primera vez, o pasaron más de 24h desde su último registro): ve el
     formulario de cédula + teléfono.
   - **Conocido** (se registró hace menos de 24h y no está en cooldown): ve un único
     botón "Conectarme", sin volver a escribir nada.
   - **Cooldown** (fue expulsado hace menos de `RECONNECT_COOLDOWN_SECONDS`, 5s por
     defecto): ve un mensaje de espera con cuenta regresiva.
   - **Activo**: su sesión sigue vigente, no necesita hacer nada.
3. Al enviar el formulario (`POST /api/portal/register`) o tocar "Conectarme"
   (`POST /api/portal/reconnect`), el backend abre una sesión de
   `SESSION_DURATION_SECONDS` (1800 = 30 min por defecto) y autoriza al cliente en UniFi.
4. Cada 5 segundos, `scheduler.ts` revisa si alguna sesión ya venció; si es así, expulsa
   al cliente de UniFi y marca la sesión como finalizada.

## Validación de teléfono

El HTML del portal (`captive-portal/app.js`) nunca deja tocar "Conectarme" si el
teléfono no tiene **exactamente 11 dígitos** (ni más ni menos) — el input solo acepta
dígitos y el botón queda deshabilitado hasta cumplir esa longitud. El backend
(`clientSessionService.normalizarTelefono`) valida lo mismo de forma independiente: si
por algún motivo llega un teléfono con otra longitud, se descarta y el campo queda vacío
en la base — nunca se rechaza el registro completo por esto.

## Consulta de nombre por cédula — IMPORTANTE, leer antes de configurar

Se investigó una "API gratis" para obtener el nombre completo a partir de la cédula y
**no existe tal cosa como servicio oficial**. Lo único disponible es
[cedula.com.ve](https://cedula.com.ve/web/), un servicio de terceros (no gubernamental)
que **requiere cuenta registrada y aparenta ser de pago** (tiene un panel de "Consultas y
Pagos"). Su API documentada es:

```
GET https://api.cedula.com.ve/api/v1?app_id=TU_APP_ID&token=TU_TOKEN&nacionalidad=V&cedula=9565655
```

Esto se implementó como un servicio **enchufable y opcional**
(`backend/src/services/cedulaLookupService.ts`), con el mismo patrón que ya usa
`unifiService.ts` para UniFi: si `CEDULA_API_APP_ID` / `CEDULA_API_TOKEN` están vacíos en
`.env`, el registro funciona igual (guarda cédula + teléfono), simplemente no completa el
nombre. El día que se cree una cuenta en cedula.com.ve y se carguen esas credenciales,
empieza a funcionar solo, sin tocar código.

**Sin verificar en vivo**: no se probó contra la API real (no había credenciales
disponibles), así que los nombres de los campos de la respuesta JSON
(`primer_nombre`, `primer_apellido`, etc., en `cedulaLookupService.ts`) son una
suposición basada en la documentación pública del servicio, no una prueba real. Ajustar
esos nombres de campo la primera vez que se pruebe con una cuenta real.

Antes de decidir usar este servicio, considerá:
- **Riesgo legal**: es un servicio no oficial que replica datos del CNE venezolano;
  revisar que su uso comercial (asociar cédula + nombre + teléfono de clientes de
  supermercado) cumpla con la normativa de protección de datos aplicable.
- **Riesgo de disponibilidad**: es un servicio de terceros sin SLA conocido — si se cae,
  el registro sigue funcionando, solo sin nombre automático.

## Expulsión del cliente al agotar los 30 minutos — sin verificar contra hardware real

`unifiService.desautorizarClienteUnifi` usa el comando `unauthorize-guest` del endpoint
`/cmd/stamgr`, documentado por Ubiquiti para el UniFi Network Controller/Application.
**Esto no está probado contra un controlador ni un AP U7 real todavía.** Si al conectar
el equipo real esto da error, revisá los logs (`docker compose logs backend | grep -i
unifi`) — el mensaje va a mostrar la respuesta cruda del controlador.

Mientras `UNIFI_CONTROLLER_URL` esté vacío, la sesión igual expira en la base de datos a
los 30 minutos (y el dashboard lo refleja), solo que no hay ningún controlador real del
que expulsar a nadie todavía.

## Cómo levantarlo

Requiere Docker y Docker Compose.

```bash
cd portalwifi
cp .env.example .env
# Editá .env: como mínimo cambiá JWT_SECRET, POSTGRES_PASSWORD y ADMIN_DEFAULT_PASSWORD

# Certificado para HTTPS (ver sección "HTTPS" más abajo para producción con Let's Encrypt)
mkdir -p nginx/ssl
openssl req -x509 -newkey rsa:2048 -nodes \
  -keyout nginx/ssl/privkey.pem -out nginx/ssl/fullchain.pem \
  -days 365 -subj "/CN=localhost"

# Build del dashboard (NGINX sirve frontend/dist como archivos estáticos)
cd frontend && npm install && npm run build && cd ..

docker compose up -d --build
docker compose logs -f backend nginx
```

Al iniciar, el backend automáticamente:
1. Corre las migraciones (`database/migrations/*.sql`).
2. Crea el usuario admin (`ADMIN_DEFAULT_USERNAME` / `ADMIN_DEFAULT_PASSWORD`) y la
   configuración por defecto, si no existen.
3. Empieza a escuchar internamente en el puerto 4000 — solo accesible desde NGINX.

## Acceder al dashboard

Abrí `https://localhost/` (o tu dominio) e iniciá sesión con
`ADMIN_DEFAULT_USERNAME` / `ADMIN_DEFAULT_PASSWORD`. Ahí ves los clientes registrados,
las sesiones activas, y podés ajustar la duración de la sesión, el cooldown de
reconexión y la ventana de 24h.

## Portal cautivo (lo que ve el cliente de WiFi)

`https://localhost/portal/` (o tu dominio). En producción, UniFi redirige acá
automáticamente al conectarse al WiFi — no hace falta que el cliente escriba la URL.

## Probar la API directamente (sin abrir el navegador)

```bash
# Salud del sistema
curl -k https://localhost/api/health

# Estado del dispositivo (lo que consulta el portal cautivo al cargar)
curl -k "https://localhost/api/portal/check?mac=AA:BB:CC:DD:EE:FF"

# Registrarse (primera vez de ese MAC)
curl -k -X POST https://localhost/api/portal/register \
  -H "Content-Type: application/json" \
  -d '{"cedula":"V-9565655","telefono":"04121234567","clientMac":"AA:BB:CC:DD:EE:FF"}'

# Reconectar (MAC ya registrado dentro de las 24h, sin volver a pedir datos)
curl -k -X POST https://localhost/api/portal/reconnect \
  -H "Content-Type: application/json" \
  -d '{"clientMac":"AA:BB:CC:DD:EE:FF"}'

# Login de administrador -> te da el JWT
curl -k -X POST https://localhost/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"username":"admin","password":"TU_ADMIN_DEFAULT_PASSWORD"}'

# Historial de sesiones (requiere JWT)
curl -k https://localhost/api/clients/sessions \
  -H "Authorization: Bearer <token_jwt>"
```

## HTTPS: de autofirmado a Let's Encrypt real

Para producción (dominio real apuntando a tu servidor openSUSE, puerto 80/443 accesibles
desde internet):

```bash
docker compose up -d

docker compose run --rm certbot certonly \
  --webroot --webroot-path /var/www/certbot \
  -d tu-dominio.com \
  --email tu-correo@dominio.com --agree-tos --no-eff-email

docker compose exec nginx nginx -s reload
```

Para la renovación automática (los certificados de Let's Encrypt duran 90 días), agregá
un cron en el host que corra `docker compose run --rm certbot renew` + el reload de
NGINX cada semana — detallado en `docs/produccion.md`.

## Por qué NO implementé CSRF

La autenticación de administración usa JWT en el header `Authorization: Bearer`, no
cookies. CSRF explota que el navegador adjunta automáticamente credenciales ambientales
(cookies) a peticiones cross-site — un header `Authorization` manual no se adjunta solo,
así que este esquema no es vulnerable a CSRF por diseño.

## Variables de entorno importantes (`.env` raíz)

| Variable | Qué controla |
|---|---|
| `DEFAULT_SESSION_DURATION_SECONDS` | Segundos de navegación otorgados al registrarse (1800 = 30 min por defecto; editable en caliente desde el dashboard) |
| `DEFAULT_RECONNECT_COOLDOWN_SECONDS` | Segundos de espera obligatorios tras ser expulsado antes de poder reconectarse (5 por defecto) |
| `DEFAULT_DOWN_MBPS` / `DEFAULT_UP_MBPS` | Velocidad de bajada/subida por defecto para los invitados, en Mbps (20/20 por defecto; 0 = sin límite; editable en caliente desde el dashboard) |
| `JWT_SECRET` | Firma de los tokens de administración — cambiar siempre en producción |
| `ADMIN_DEFAULT_USERNAME` / `ADMIN_DEFAULT_PASSWORD` | Credenciales del primer admin — cambiar la contraseña luego del primer login |
| `HTTP_PORT` / `HTTPS_PORT` | Puertos públicos de NGINX (único punto de entrada; usar 80/443 en producción) |
| `CEDULA_API_APP_ID` / `CEDULA_API_TOKEN` | Credenciales opcionales de cedula.com.ve — ver sección dedicada arriba |

## Decisiones de arquitectura que tomé (revisalas)

- **`GET /api/portal/check`, `POST /api/portal/register` y `POST /api/portal/reconnect`
  son endpoints públicos** (sin JWT): el cliente de WiFi no hace login. La seguridad es
  el rate limit (15 intentos/minuto/IP) + que cada registro queda auditado.
- **Detección de "ya conectado" por MAC, no por teléfono.** UniFi entrega la MAC del
  cliente (parámetro `id`) automáticamente al redirigir al portal, antes de que el cliente escriba nada — es lo
  único que el sistema puede saber sin preguntar. Buscar por teléfono hubiera requerido
  pedirlo primero siempre, agregando un paso extra a cada visita.
- **Una fila por conexión en `wifi_sessions`**, no un único campo "última conexión" en
  `wifi_clients` — así queda historial completo para el dashboard y la auditoría.
- **El teléfono inválido se descarta, nunca bloquea el registro.** Si llega con otra
  longitud que no sean 11 dígitos, se guarda `NULL` en vez de rechazar toda la petición
  — el HTML ya impide llegar a este punto en el uso normal.
- **JWT en `localStorage`, no en cookie httpOnly.** Sistema de uso local (administración
  por LAN/VPN de las tiendas, no expuesto a internet), consistente con "sin CSRF".
- **No implementé un WAF completo (ModSecurity/OWASP CRS).** Solo hardening nativo de
  NGINX (bloqueo de dotfiles, límite de tamaño de body, rate limiting, TLS moderno).

## Qué queda pendiente

- **Verificar contra hardware real (MikroTik + UniFi U7)**: tanto la autorización como la
  desautorización/expulsión de clientes (`desautorizarClienteUnifi`) siguen sin
  probarse contra un controlador real.
- **Cuenta de cedula.com.ve**: mientras no se cree y se carguen `CEDULA_API_APP_ID`/
  `CEDULA_API_TOKEN`, los clientes se registran sin nombre completo. Cuando se pruebe con
  una cuenta real, ajustar los nombres de campo de la respuesta en
  `cedulaLookupService.ts` si no coinciden con lo documentado.
- No hay pantalla en el dashboard para cambiar la contraseña de admin todavía (se hace a
  mano, ver `docs/manual-administrador.md`).
- No hay tests automatizados.
- No hay un sistema de alertas/monitoreo dedicado.

Ninguno de estos bloquea salir en producción — son mejoras razonables para más adelante.
