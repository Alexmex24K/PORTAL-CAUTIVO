# Guía de producción

Checklist y consideraciones antes de considerar este sistema "en vivo" con
clientes reales conectándose al WiFi.

## Checklist antes de salir en vivo

- [ ] `POSTGRES_PASSWORD`, `JWT_SECRET`, `ADMIN_DEFAULT_PASSWORD` cambiados de
  los valores de ejemplo (ver `docs/instalacion.md`, paso 4).
- [ ] Contraseña del usuario admin cambiada después del primer login (no hay
  pantalla para esto en el dashboard todavía — se hace directo en la base, ver
  `docs/manual-administrador.md`).
- [ ] Certificado autofirmado generado (el servidor es local, sin internet
  público — Let's Encrypt no aplica, ver `docs/instalacion.md` paso 5) y
  confirmado que el flujo del portal cautivo funciona igual con la
  advertencia de certificado que van a ver los celulares de los clientes.
- [ ] `HTTP_PORT=80` y `HTTPS_PORT=443` (no 8080/8443 — esos son solo para no
  chocar con otros servicios en la máquina de desarrollo).
- [ ] `CORS_ORIGIN` puesto al dominio real (no `http://localhost:5173`).
- [ ] `DEFAULT_SESSION_DURATION_SECONDS` y `DEFAULT_RECONNECT_COOLDOWN_SECONDS`
  puestos a valores reales de negocio — se pueden ajustar después sin
  reiniciar, desde el dashboard.
- [ ] `TZ` del backend puesto a la zona horaria real del negocio (por defecto
  `America/Caracas`) — de eso depende que el reset diario de cédula/teléfono
  ocurra a la medianoche local correcta.
- [ ] MikroTik y UniFi configurados y probados con un dispositivo real
  conectándose de punta a punta, incluyendo que se lo expulse solo al
  agotarse sus 30 minutos (`docs/mikrotik-setup.md`, `docs/unifi-setup.md`).
- [ ] Respaldo automático configurado (`docs/respaldo.md`) — **antes** de tener
  datos reales que perder, no después.
- [ ] Al menos una persona del equipo probó de punta a punta: registrarse con
  cédula y teléfono reales desde un celular, confirmar que aparece en
  "Clientes registrados" del dashboard, y que se lo desconecta solo al
  agotarse el tiempo de sesión.
- [ ] Si se va a usar la consulta automática de nombre por cédula
  (cedula.com.ve), confirmar que la cuenta está creada y las credenciales
  cargadas en `.env` — si no, los clientes se registran igual pero sin
  nombre completo (no es un error).
- [ ] Si se espera soportar 1000+ clientes simultáneos: revisar la sección
  "Capacidad para 1000+ clientes simultáneos" más abajo — hay puntos ya
  resueltos y un punto de hardware (cantidad de APs) que depende de una
  decisión de compra, no de este checklist.

## Capacidad para 1000+ clientes simultáneos

Auditado en agosto 2026 a pedido explícito de soportar 1000+ conexiones.
Punto de partida importante: **la navegación real de los clientes no pasa
por este backend ni por NGINX** — solo el registro inicial (`/api/portal/
register` o `/reconnect`) hace una llamada corta. Una vez autorizado, el
tráfico de internet del cliente va router → AP → WAN directo. Eso simplifica
bastante la cuenta: lo que hay que sostener es una ráfaga de registros (ej.
apertura de la tienda), no 1000 conexiones sostenidas.

**Ya ajustado para esto:**
- Pool de conexiones de Postgres subido de 20 a 50 (`backend/src/db/pool.ts`)
  — cada registro es una transacción de pocos milisegundos, pero un pool
  chico encolaba de más ante una ráfaga grande.
- Rate limiting (NGINX + Express) es **por IP**, no un tope global — cada
  cliente tiene su propio cupo de intentos, 1000 clientes distintos no
  compiten entre sí por ese límite.
- Zonas de `limit_req_zone` en NGINX (10m cada una) alcanzan para rastrear
  muchísimas más de 1000 IPs distintas sin problema.
- Subnet de invitados y tabla de conexiones del router dimensionadas para
  1000+ (ver `docs/mikrotik-setup.md`, sección "Capacidad").

**Sin resolver — depende del controlador UniFi, no de este código:**
- Si 1000 celulares intentan registrarse en la misma ventana de segundos
  (apertura de la tienda), el backend le manda esa misma ráfaga de comandos
  `authorize-guest` al controlador UniFi. Cuánto aguanta el controlador esa
  ráfaga es una limitación de Ubiquiti, no nuestra — no hay manera de
  probarlo sin el hardware real. Si en la prueba real esto se ve lento,
  avisame: se puede agregar una cola con reintentos en el backend para
  suavizar la ráfaga en vez de mandar los 1000 comandos de una.

**Sin resolver — depende de cuántos AP UniFi U7 se instalen, no de software:**
Ver `docs/mikrotik-setup.md`, sección "Capacidad para 1000+ clientes" — un
solo AP no alcanza según su propia ficha técnica.

## Seguridad — qué ya está y qué depende de tu red

**Ya implementado:**
- HTTPS con TLS 1.2/1.3, HSTS.
- Rate limiting en dos capas (NGINX + Express) contra fuerza bruta en login y
  en el registro/reconexión de clientes de WiFi.
- JWT para administración, con expiración de 8h por defecto.
- Backend nunca expuesto directo — todo pasa por NGINX.
- Auditoría de toda acción relevante (`audit_log`).
- Un solo cliente por cédula, garantizado por la base de datos (índice único
  en `wifi_clients.cedula`, no solo por lógica de aplicación).

**Depende de tu red (no lo puede garantizar el software):**
- Que la VLAN de invitados esté realmente aislada de la red interna (POS,
  oficina) — eso lo configura el MikroTik (`docs/mikrotik-setup.md`).
- Que la cuenta de administrador de UniFi usada por el backend tenga una
  contraseña fuerte y distinta de la de tu cuenta Ubiquiti/cloud.
- Que nadie deje el dashboard de administración abierto y sin llave en una
  caja/PC compartida — la sesión dura 8h por defecto.

## Monitoreo básico

No hay un sistema de alertas dedicado todavía (quedaría para una fase futura
si lo necesitás). Mientras tanto:

```bash
# Estado de los contenedores
docker compose ps

# Logs en vivo (Ctrl+C para salir, no detiene nada)
docker compose logs -f backend

# Salud del sistema
curl -k https://localhost/api/health
```

Si querés algo simple y automático, un cron que golpee `/api/health` cada
5 minutos y te avise (por correo, Telegram, lo que uses) si deja de responder
`200` es un punto de partida razonable — avisame si querés que lo armemos.

## Actualizar el sistema (nuevo código, nueva versión)

```bash
cd /opt/portalwifi
git pull                              # o copiar los archivos nuevos, según cómo lo desplieguen
docker compose up -d --build          # reconstruye solo lo que cambió
```

Las migraciones de base de datos corren solas al iniciar el backend — no hay
que hacer nada manual ahí, salvo que la migración sea especialmente delicada
(en ese caso, avisame antes de aplicarla en producción).

## Escalar a más de un servidor (si algún día hace falta)

El sistema está pensado para correr en un solo servidor Docker por ahora. El
registro de clientes se apoya en una restricción única de la base de datos
(`wifi_clients.cedula`) para que dos registros simultáneos de la misma
cédula no generen dos clientes duplicados, pero **no hay un candado
distribuido explícito** (como el que sí existía para la rotación de tokens en
el sistema anterior) — si en algún momento necesitás alta disponibilidad con
múltiples instancias del backend, conviene revisar ese punto junto con vos
antes de asumir que funciona solo.
