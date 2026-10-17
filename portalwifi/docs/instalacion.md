# Guía de instalación

> **Lo vigente (versión 1.30.2, octubre 2026).** El servidor de producción
> (IP-DEL-SERVIDOR, SLES 15 SP7 sin registro con repositorios de Leap) se instala
> con el instalador **`Instalador-SUSE/`** y su manual,
> **`Instalador-SUSE/MANUAL.md`**, que es la referencia actualizada: puertos,
> carpetas, UniFi en Docker, red hacia el WiFi, versiones y copias. De la
> carpeta vieja `Instalacion/` solo se siguen usando el desinstalador y la
> configuración del MikroTik (`mikrotik-hex-s.rsc`).
>
> Esta guía queda como explicación de **qué hace la instalación a mano**, para
> entender las piezas o armar un equipo de pruebas. Para el servidor real, usá
> el instalador: hace todo lo de abajo y además lo que acá no está (redirección
> del portal, ruta hacia los invitados, controlador UniFi, versiones con vuelta
> atrás, copias fuera del servidor).

Instalación completa del sistema en un servidor limpio, de cero. Pensada para
**openSUSE Leap / SLES** (lo que se usa realmente en este proyecto), pero
cualquier distribución con Docker funciona igual.

## 1. Requisitos

- openSUSE Leap 15.6 o 16.0 (o SLES 15; sin registro, el instalador usa los
  repositorios de Leap). Ver `cat /etc/os-release`.
- Acceso de administrador. En openSUSE, `sudo` pide la contraseña de **root**,
  no la del usuario; es más simple trabajar como root (`su -`).
- **IP fija** y dos placas de red: una hacia la oficina (salida a internet) y
  otra hacia el MikroTik del WiFi. En producción: `eth1` IP-DEL-SERVIDOR
  (oficina) y `eth0` 192.168.88.254 (MikroTik, **sin gateway**).
- Puertos para NGINX: uno HTTP y uno HTTPS. **No tienen que ser el 80 y el
  443**: en el servidor de producción Apache ya ocupa el 80, así que PORTALWIFI
  usa el **8085** para HTTP y el **443** para HTTPS (ver paso 4).

## 2. Instalar Docker

```bash
sudo zypper refresh
sudo zypper install -y docker docker-compose

# Arrancar Docker ahora y dejarlo habilitado para que arranque solo al reiniciar el servidor
sudo systemctl enable --now docker

# Para no tener que escribir "sudo" antes de cada comando docker (no hace falta como root):
sudo usermod -aG docker $USER
newgrp docker
```

Verificá que quedó bien instalado:
```bash
docker --version
docker compose version
```

En Leap 15.6/16.0 el paquete `docker-compose` ya trae la versión 2
(`docker compose`). Si en otra distribución `docker compose version` da
"comando no encontrado", instalá el plugin manualmente:

```bash
mkdir -p ~/.docker/cli-plugins
curl -SL https://github.com/docker/compose/releases/latest/download/docker-compose-linux-x86_64 \
  -o ~/.docker/cli-plugins/docker-compose
chmod +x ~/.docker/cli-plugins/docker-compose
docker compose version
```

Para compilar el panel hace falta además Node.js (`sudo zypper install -y nodejs22`).

**Si el firewall de openSUSE (`firewalld`) está activo**, abrí los puertos de
NGINX y, si el controlador UniFi va en este servidor, los suyos (8443 panel de
UniFi, 8080 reporte de los AP, 3478/udp, 10001/udp, 8880 y 8843 redirección
del portal):

```bash
sudo firewall-cmd --permanent --add-port=8085/tcp     # HTTP de PORTALWIFI (o 80 si está libre)
sudo firewall-cmd --permanent --add-port=443/tcp
for p in 8443/tcp 8080/tcp 3478/udp 10001/udp 8880/tcp 8843/tcp; do
  sudo firewall-cmd --permanent --add-port=$p
done
sudo firewall-cmd --reload
```

En el servidor de la primera instalación firewalld está apagado. Ojo: un
`firewall-cmd --reload` borra la redirección del portal (paso 4); después de
uno, `systemctl restart portalwifi-redireccion-portal`.

**Leap 16 trae SELinux activo:** hace falta `container-selinux` y etiquetar
las carpetas montadas (`chcon -R -t container_file_t ...`), o nginx muere con
"Permission denied". El instalador lo hace solo; ver MANUAL, punto 9.

## 3. Copiar el proyecto al servidor

En producción el paquete va a `/opt/PORTALWIFI` (lo arma `Crear-paquete.ps1`
desde la PC de desarrollo; ver MANUAL, puntos 3 y 4). Con `scp`, por ejemplo:

```bash
scp -r PORTALWIFI root@IP_DEL_SERVIDOR:/opt/
```

Con el sistema pasado a **versiones con vuelta atrás** (lo normal desde la
1.8.0), las carpetas quedan así:

```
/opt/PORTALWIFI/sistema       → apunta a la versión en uso (versiones/X)
/opt/PORTALWIFI/versiones/X   una carpeta por versión
/opt/PORTALWIFI/compartido/   .env, certificado y registros, comunes a todas
```

A partir de ahora, todos los comandos asumen que estás parado en
`/opt/PORTALWIFI/sistema`.

## 4. Configurar las variables de entorno

```bash
cp .env.example .env
nano .env   # o vi, el editor que prefieras
```

(Con versiones, el `.env` real vive en `/opt/PORTALWIFI/compartido/.env`.)

**Como mínimo, cambiá estos valores** (los de `.env.example` son placeholders,
no sirven para producción). El instalador genera solo las contraseñas de la
base y de las sesiones:

| Variable | Qué poner |
|---|---|
| `POSTGRES_PASSWORD` | Una contraseña fuerte y única. **No se cambia después**: Postgres la guarda al arrancar la primera vez |
| `JWT_SECRET` | Una cadena aleatoria de al menos 32 caracteres — generála con `openssl rand -base64 32` |
| `ADMIN_DEFAULT_USERNAME` / `ADMIN_DEFAULT_PASSWORD` | El primer usuario del panel. Si se restauran datos, tiene que coincidir con el usuario restaurado, o se crea una segunda cuenta (MANUAL, punto 6) |
| `HTTP_PORT` / `HTTPS_PORT` | En producción `8085` / `443` (Apache tiene el 80). `80` / `443` si están libres |
| `CORS_ORIGIN` | La dirección del panel, ej. `https://IP-DEL-SERVIDOR` |
| `MIKROTIK_URL`, `MIKROTIK_USERNAME`, `MIKROTIK_PASSWORD` | El router del WiFi (`http://192.168.88.1`). Es el que aplica el límite de velocidad; sin esto nadie queda limitado |
| `MIKROTIK_RED_INVITADOS` | `10.99.0.0/21` |
| `TZ` | `America/Caracas` |
| `RESPALDOS_DIR` | Carpeta de las copias automáticas, **fuera** de la del sistema (`/var/lib/portalwifi/respaldos`) |

**Si el puerto 80 lo tiene otro programa** (Apache en producción), UniFi igual
manda a los teléfonos al 80, sin puerto. El instalador pone el servicio
`portalwifi-redireccion-portal`, una regla de iptables que desvía **solo lo que
llega al 80 desde la red del WiFi** (10.99.0.0/21) al 8085. Apache no se toca.
Ver MANUAL, punto 9, *El puerto 80 lo usa otro programa*.

**UniFi.** Si el controlador va en este mismo servidor (como en producción),
`COMPOSE_PROFILES=unifi` levanta los servicios `unifi` y `unifi-db`, y
`UNIFI_CONTROLLER_URL=https://unifi:8443` (el nombre interno de Docker). Sin
procesador con AVX (el del servidor de la primera instalación), `UNIFI_MONGO_VERSION=4.4`.
El instalador crea el administrador de UniFi y deja el Guest Hotspot
apuntando a este servidor (paso 12); ver `docs/unifi-setup.md` y MANUAL,
punto 8.

**API de cédulas.** `CEDULA_API_APP_ID` / `CEDULA_API_TOKEN` son opcionales:
desde la 1.28.0 se cargan también desde el panel (Configuración → API de
cédulas), y las del panel mandan sobre las del `.env`.

## 5. Certificado HTTPS — autofirmado (servidor 100% local)

El servidor está alojado localmente, sin exposición a internet — así que
**Let's Encrypt no es una opción** (necesita poder validar tu dominio desde
afuera vía HTTP o DNS público). El servicio `certbot` queda en el
`docker-compose.yml` sin usarse. El instalador genera un certificado
autofirmado **con la IP del servidor adentro** y una autoridad propia
(`nginx/ssl/portalwifi-ca.crt`). A mano, lo mínimo es:

```bash
mkdir -p nginx/ssl
openssl req -x509 -newkey rsa:2048 -nodes \
  -keyout nginx/ssl/privkey.pem -out nginx/ssl/fullchain.pem \
  -days 825 -subj "/CN=IP-DEL-SERVIDOR" -addext "subjectAltName=IP:IP-DEL-SERVIDOR,IP:127.0.0.1,DNS:wifi.portal,DNS:localhost"
```

**Lo que esto significa en la práctica:**

- **Panel de administración** (PC de la oficina, por cable): el navegador va a
  marcar el sitio como "no seguro" la primera vez. Para que no avise más,
  instalá `portalwifi-ca.crt` como autoridad de confianza en esas PC (o aceptá
  la advertencia una vez).
- **El portal cautivo que ven los clientes**: los teléfonos llegan **por
  HTTP** (UniFi tiene `redirect_https` apagado), así que **no ven ninguna
  advertencia de certificado**. No encender `redirect_https` en UniFi: con
  autofirmado, el mini-navegador del portal de Android/iOS no ofrece
  "continuar igual" y el portal falla sin error. Desde la 1.28.2 el portal
  también responde por HTTPS, pero no es por donde entran los teléfonos.
- Desde el 11-10-2026 UniFi manda a los teléfonos a **wifi.portal** en
  vez de a la IP (entrada DNS estática en el MikroTik → 192.168.88.254). Ver
  MANUAL, punto 9, *Mostrar un nombre en vez de la IP en el teléfono*.

## 6. Levantar todo

```bash
(cd frontend && npm install && npm run build)   # el panel se sirve compilado (frontend/dist)
docker compose up -d --build
docker compose logs --tail 100 backend nginx
```

(Si hay datos que restaurar, primero se levanta **solo** `postgres`, se
restaura y recién después el resto; ver MANUAL, punto 5, paso 9.)

Al arrancar, el backend automáticamente:
1. Corre las migraciones de base de datos (`database/migrations/`).
2. Crea el usuario admin del `.env` (si no existe uno con ese nombre) y la
   configuración por defecto.

Revisá que el log diga `Backend escuchando en el puerto 4000` sin errores.

## 7. Verificar que todo funciona

```bash
docker compose ps
curl -sk https://localhost/api/health ; echo
# Esperado: {"status":"ok","checks":{"postgres":true,"redis":true}}
curl -s -o /dev/null -w "%{http_code} %{time_total}\n" http://127.0.0.1:8085/portal/
# Esperado: 200 y menos de 0,05 s
```

Desde un navegador **en una PC cableada de la oficina**:
- `https://IP-DEL-SERVIDOR/` → panel de administración (el usuario del panel;
  si se restauraron datos, el de siempre).
- `http://IP-DEL-SERVIDOR:8085/portal/` → portal cautivo público donde el
  cliente se registra con cédula + teléfono (esto normalmente lo abre UniFi
  automáticamente, pero podés probarlo manualmente).
- `https://IP-DEL-SERVIDOR:8443/manage/default/dashboard` → controlador UniFi.
  Entrar siempre por esa dirección: por `/manage` solo, UniFi 10 muestra "UniFi
  está teniendo problemas con esta dirección" (CHANGELOG 1.29.1). También desde
  el panel: Configuración → Acciones → **Abrir UniFi** (pide la contraseña del
  panel).

Desde el WiFi de invitados el panel **no** se alcanza: el MikroTik solo deja a
los invitados llegar al servidor por 80, 8880 y 8843.

Si algo no responde, `docker compose ps` te muestra qué contenedor está caído,
y `docker compose logs --tail 200 <servicio>` el motivo (preferí `--tail` a
`--since`, que puede no mostrar líneas recientes).

## 8. Siguientes pasos

- **La red hacia el WiFi**: `portalwifi-red-wifi revisar` (ruta 10.99.0.0/21 por
  192.168.88.1 y que la placa del MikroTik no tenga ruta por defecto). Sin la
  ruta, los teléfonos se conectan y el portal nunca aparece, sin rastro en
  nginx. Ver MANUAL, punto 9.
- **Contraseña del admin**: el panel no tiene pantalla para cambiarla; el
  instalador ofrece ponerle una nueva al terminar la restauración (MANUAL,
  punto 6). Ver también `docs/manual-administrador.md`.
- **Conectar MikroTik y UniFi** — `docs/mikrotik-setup.md` (el archivo que se
  carga es `Instalacion/mikrotik-hex-s.rsc`) y `docs/unifi-setup.md`.
- **Respaldos**: automáticos cada 4 h desde la 1.7.0, y copia fuera del
  servidor desde la 1.9.0 (`portalwifi-copia-externa configurar`) —
  `docs/respaldo.md` y MANUAL, punto 12.
- **Versiones**: `portalwifi versiones`, `portalwifi actualizar`,
  `portalwifi volver-atras` (MANUAL, punto 10 bis).
- Revisar `docs/produccion.md` antes de considerar esto "en vivo" con clientes reales.
