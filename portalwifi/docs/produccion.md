# Guía de producción

> **Estado (versión 1.30.2, octubre 2026):** el sistema **ya está en vivo**
> desde fines de septiembre de 2026, en el servidor IP-DEL-SERVIDOR
> (`/opt/PORTALWIFI/sistema`, `.env` en `/opt/PORTALWIFI/compartido/.env`). La
> referencia actualizada de instalación y operación es
> **`Instalador-SUSE/MANUAL.md`** (y `OPERACION-DOCKER.md` y
> `GUIA-DE-REPARACION.md` en la misma carpeta). Este documento queda como
> checklist para una instalación nueva y como resumen de capacidad y
> seguridad; lo que cambió desde agosto está corregido abajo.

Checklist y consideraciones antes de considerar este sistema "en vivo" con
clientes reales conectándose al WiFi.

## Checklist antes de salir en vivo

- [ ] `POSTGRES_PASSWORD` y `JWT_SECRET` distintos de los valores de ejemplo
  (el instalador los genera solos; ver `docs/instalacion.md`, paso 4).
- [ ] Contraseña del usuario del panel cambiada de la de ejemplo. No hay
  pantalla para esto en el panel; el instalador ofrece ponerle una nueva al
  terminar la restauración (MANUAL, punto 6).
- [ ] Certificado autofirmado generado con la IP del servidor (el servidor es
  local, sin internet público — Let's Encrypt no aplica). El portal de los
  teléfonos va por HTTP y no muestra advertencia; en las PC del panel,
  instalar `nginx/ssl/portalwifi-ca.crt` como autoridad de confianza.
- [ ] Puertos: en producción `HTTP_PORT=8085` y `HTTPS_PORT=443`, porque
  Apache ya tiene el 80. El 80 de los invitados llega al 8085 por la
  redirección de iptables (`portalwifi-redireccion-portal estado`). Si el 80
  está libre, `80`/`443` directo.
- [ ] `CORS_ORIGIN` puesto a la dirección real del panel (ej.
  `https://IP-DEL-SERVIDOR`, no `http://localhost:5173`).
- [ ] Duración de sesión y velocidades puestas a valores reales de negocio —
  se ajustan después sin reiniciar, desde el panel (Configuración).
- [ ] `TZ` del backend puesto a la zona horaria real del negocio (por defecto
  `America/Caracas`) — de eso depende que el reset diario de cédula/teléfono
  ocurra a la medianoche local correcta.
- [ ] MikroTik cargado con `Instalacion/mikrotik-hex-s.rsc`
  (`docs/mikrotik-setup.md`) y `MIKROTIK_URL`/usuario/contraseña en el `.env`:
  **el límite de velocidad lo aplica el MikroTik**, no UniFi (UniFi lo acepta
  pero no lo cumple).
- [ ] La ruta de vuelta hacia los invitados en el servidor
  (`portalwifi-red-wifi revisar`): 10.99.0.0/21 por 192.168.88.1. Sin ella el
  portal falla sin dejar rastro en nginx.
- [ ] UniFi (en Docker en el mismo servidor) con el Guest Hotspot apuntando a
  este servidor, AP adoptado (dirección de reporte 192.168.88.254) y probado
  con un dispositivo real de punta a punta, incluyendo que se lo corte solo
  al agotarse su tiempo (`docs/unifi-setup.md`, MANUAL punto 8).
- [ ] Copias de seguridad: las automáticas (cada 4 h) funcionan solas desde
  la 1.7.0; la **copia fuera del servidor** se enciende con
  `portalwifi-copia-externa configurar` (MANUAL, 12.1) — **antes** de tener datos
  reales que perder, no después.
- [ ] Al menos una persona del equipo probó de punta a punta: registrarse con
  cédula y teléfono reales desde un celular, confirmar que aparece en
  "Clientes registrados" del panel, y que se lo desconecta solo al agotarse
  el tiempo de sesión.
- [ ] Si se usa la consulta automática de nombre por cédula (cedula.com.ve):
  credenciales cargadas en el panel (Configuración → API de cédulas, desde la
  1.28.0; mandan sobre las del `.env`) y **Comprobar ahora** en verde. Si no,
  los clientes se registran igual pero sin nombre completo (no es un error).
- [ ] Revisar la sección "Capacidad" más abajo — el techo real lo ponen el
  router y la cantidad de APs, no este software.

## Capacidad para 1000+ clientes simultáneos

Auditado en agosto 2026 a pedido explícito de soportar 1000+ conexiones.
Punto de partida importante: **la navegación real de los clientes no pasa
por este backend ni por NGINX** — solo el registro inicial (`/api/portal/
register` o `/reconnect`) hace una llamada corta. Una vez autorizado, el
tráfico de internet del cliente va AP → MikroTik → WAN directo. Eso simplifica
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
- Red de invitados `/21` (10.99.0.0/21, ~2000 direcciones) y tabla de
  conexiones del router con tiempos acortados (ver `docs/mikrotik-setup.md`).

**El techo real hoy es el router:** el que está instalado es un **hEX S**,
y su configuración está dimensionada para **500** dispositivos a la vez
(cómodo 300-400, al límite 600-700; ver la sección "LÍMITES" de
`Instalacion/mikrotik-hex-s.rsc`). Para más de 700 simultáneos hay que cambiar
el router (RB5009 o RB3011), no agregar APs.

**Sin resolver — depende del controlador UniFi, no de este código:**
- Si cientos de celulares intentan registrarse en la misma ventana de
  segundos (apertura de la tienda), el backend le manda esa misma ráfaga de
  comandos `authorize-guest` al controlador UniFi. Cuánto aguanta el
  controlador esa ráfaga es una limitación de Ubiquiti, no nuestra. Si se ve
  lento, se puede agregar una cola con reintentos en el backend para suavizar
  la ráfaga en vez de mandar todos los comandos de una.

**APs:** desde el 02-10-2026 el principal es un **U7 Pro**, y desde la 1.14.0
se pueden sumar APs a la malla desde el panel (Configuración → Puntos de
acceso). Más APs mejoran cobertura y cuánta gente se asocia, pero no mueven el
techo del router.

## Seguridad — qué ya está y qué depende de tu red

**Ya implementado:**
- HTTPS con TLS 1.2/1.3 en el panel. **HSTS está apagado a propósito**
  (certificado autofirmado: al regenerarlo, HSTS dejó el panel bloqueado sin
  forma de entrar; ver el comentario en `nginx/conf.d/wifi-portal.conf`). El
  portal de invitados va por HTTP (también responde por HTTPS desde la 1.28.2).
- El portal y el servidor solo redirigen a direcciones `http`/`https`
  (1.28.1): un enlace con `javascript:` en el parámetro `url` no ejecuta nada.
- Rate limiting en dos capas (NGINX + Express) contra fuerza bruta en login y
  en el registro/reconexión de clientes de WiFi.
- JWT para administración, con expiración de 8h por defecto.
- Backend nunca expuesto directo — todo pasa por NGINX.
- Auditoría de toda acción relevante (`audit_log`).
- Un solo cliente por cédula, garantizado por la base de datos (índice único
  en `wifi_clients.cedula`, no solo por lógica de aplicación).

**Depende de tu red (no lo puede garantizar el software):**
- Que la red de invitados (VLAN 20, 10.99.0.0/21) esté realmente aislada de
  la red interna — lo hace el MikroTik (`docs/mikrotik-setup.md`). Hoy los
  invitados solo llegan al servidor por **80, 8880 y 8843**: el panel (443) y
  el de UniFi (8443) **solo desde la red cableada** (desde el 11-10-2026,
  CHANGELOG 1.28.3).
- Que la cuenta de administrador de UniFi usada por el backend tenga una
  contraseña fuerte y distinta de la de tu cuenta Ubiquiti/cloud.
- Que nadie deje el panel de administración abierto y sin llave en una
  PC compartida — la sesión dura 8h por defecto.

## Monitoreo básico

Desde la 1.10.0 el panel avisa solo: la **campanita** distingue avisos
normales y **alertas graves** (copia fallida, copia externa fallida, AP que no
volvió del reinicio nocturno, corte del proveedor de internet desde la
1.13.0), y desde la 1.15.0 la barra de arriba tiene **luces** de Portal, APs,
Internet y Panel. Detalle en MANUAL, punto 12.

A mano, en el servidor (como root):

```bash
cd /opt/PORTALWIFI/sistema

# Estado de los contenedores
docker compose ps

# Últimas líneas del backend (preferí --tail a --since)
docker compose logs --tail 200 backend

# Salud del sistema
curl -sk https://localhost/api/health ; echo

# Versión en uso y estado general
portalwifi estado
```

## Actualizar el sistema (nuevo código, nueva versión)

Cada cambio lleva número de versión (`CHANGELOG.md` en la raíz del
repositorio). Se publica desde la PC de desarrollo con
`Versiones PORTALWIFI/Publicar version.ps1 vX.Y.Z`, que en el servidor corre
`portalwifi actualizar` (ver `Versiones PORTALWIFI/LEEME.txt` y MANUAL, punto
10 bis). En el servidor:

```bash
portalwifi versiones                 # cuáles hay y cuál está en uso
portalwifi estado                    # cómo está la versión en uso
portalwifi volver-atras              # menú para volver a una versión anterior
portalwifi volver-atras --con-datos  # a la anterior, y la base a antes de actualizar
```

**Volver atrás es siempre manual**: si una versión nueva no responde, el
publicador avisa y la deja en uso. Las migraciones de base de datos corren
solas al iniciar el backend; una migración que no admita volver atrás sin
`--con-datos` lleva versión MAYOR.

No uses `git pull` + `docker compose up -d --build` directo sobre
`/opt/PORTALWIFI/sistema`: se saltea el esquema de versiones.

## Escalar a más de un servidor (si algún día hace falta)

El sistema está pensado para correr en un solo servidor Docker. El
registro de clientes se apoya en una restricción única de la base de datos
(`wifi_clients.cedula`) para que dos registros simultáneos de la misma
cédula no generen dos clientes duplicados, pero **no hay un candado
distribuido explícito** (como el que sí existía para la rotación de tokens en
el sistema anterior) — si en algún momento necesitás alta disponibilidad con
múltiples instancias del backend, conviene revisar ese punto antes de asumir
que funciona solo. Lo mismo para las tareas programadas (copias, reinicio
nocturno de los AP, vigilancia del proveedor), que hoy corren dentro del único
backend.
