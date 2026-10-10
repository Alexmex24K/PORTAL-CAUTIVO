# Guía de instalación

Instalación completa del sistema en un servidor limpio, de cero. Pensada para
**openSUSE Leap** (lo que se usa realmente en este proyecto), pero cualquier
distribución con Docker funciona igual.

## 1. Requisitos

- openSUSE Leap (versión con soporte vigente — ver `cat /etc/os-release`).
- Acceso `sudo`.
- El servidor en la misma LAN donde van a estar las cajas POS, el WiFi de
  invitados y (más adelante) el MikroTik/UniFi.
- Puertos **80** y **443** libres (los va a usar NGINX).

## 2. Instalar Docker

```bash
sudo zypper refresh
sudo zypper install -y docker docker-compose

# Arrancar Docker ahora y dejarlo habilitado para que arranque solo al reiniciar el servidor
sudo systemctl enable --now docker

# Para no tener que escribir "sudo" antes de cada comando docker:
sudo usermod -aG docker $USER
newgrp docker
```

Verificá que quedó bien instalado:
```bash
docker --version
docker compose version
```

Si `docker compose version` da error de "comando no encontrado" (algunas
versiones de openSUSE Leap todavía no traen el plugin v2 de Compose en el
paquete `docker-compose` — instalan el binario viejo `docker-compose` en vez
del subcomando `docker compose`), instalá el plugin manualmente:

```bash
mkdir -p ~/.docker/cli-plugins
curl -SL https://github.com/docker/compose/releases/latest/download/docker-compose-linux-x86_64 \
  -o ~/.docker/cli-plugins/docker-compose
chmod +x ~/.docker/cli-plugins/docker-compose
docker compose version
```

**Si el firewall de openSUSE (`firewalld`) está activo**, abrí los puertos 80 y 443:

```bash
sudo firewall-cmd --permanent --add-port=80/tcp
sudo firewall-cmd --permanent --add-port=443/tcp
sudo firewall-cmd --reload
```

## 3. Copiar el proyecto al servidor

Desde tu máquina de desarrollo (donde está todo esto ahora), copiá la carpeta
completa `portalwifi/` al servidor. Con `scp`, por ejemplo:

```bash
scp -r portalwifi usuario@IP_DEL_SERVIDOR:/opt/
```

O si lo tenés en un repositorio Git, cloná directo en el servidor:
```bash
git clone <tu-repo> /opt/portalwifi
```

A partir de ahora, todos los comandos asumen que estás parado en
`/opt/portalwifi` (o donde lo hayas copiado).

## 4. Configurar las variables de entorno

```bash
cp .env.example .env
nano .env   # o vi, el editor que prefieras
```

**Como mínimo, cambiá estos valores** (los de `.env.example` son placeholders,
no sirven para producción):

| Variable | Qué poner |
|---|---|
| `POSTGRES_PASSWORD` | Una contraseña fuerte y única |
| `JWT_SECRET` | Una cadena aleatoria de al menos 32 caracteres — generála con `openssl rand -base64 32` |
| `ADMIN_DEFAULT_PASSWORD` | La contraseña real del primer usuario admin del dashboard |
| `HTTP_PORT` / `HTTPS_PORT` | `80` / `443` en producción (no hay conflicto como en la máquina de desarrollo) |
| `CORS_ORIGIN` | El dominio real donde va a vivir esto, ej. `https://wifi.portal.online` |

Las variables `UNIFI_*` se completan más adelante, cuando tengas el
controlador conectado — ver `docs/unifi-setup.md`. Podés instalar y probar
todo el resto del sistema sin tocarlas.

## 5. Certificado HTTPS — autofirmado (tu caso: servidor 100% local)

Confirmado: este servidor va a estar alojado localmente, sin exposición a
internet — así que **Let's Encrypt no es una opción** (necesita poder validar
tu dominio desde afuera vía HTTP o DNS público; sin eso, no emite nada). El
servicio `certbot` queda en el `docker-compose.yml` sin usarse, por si el día
de mañana esto cambia (dominio público + puertos abiertos), pero para tu
instalación real el camino es el certificado autofirmado:

```bash
mkdir -p nginx/ssl
openssl req -x509 -newkey rsa:2048 -nodes \
  -keyout nginx/ssl/privkey.pem -out nginx/ssl/fullchain.pem \
  -days 825 -subj "/CN=wifi.portal.local"
```

**Lo que esto significa en la práctica, para que no te tome por sorpresa:**

- **Dashboard y pantallas de las cajas** (dispositivos que administrás vos):
  la primera vez, el navegador va a marcar el sitio como "no seguro"/"certificado
  no confiable" — es normal con autofirmado, se acepta una vez ("Avanzado" →
  "Continuar de todas formas") y no vuelve a molestar en ese dispositivo.
- **El portal cautivo que ven los clientes** (`/portal/`, en el celular de
  cada cliente que se conecta): **cada celular nuevo va a ver esa misma
  advertencia**, porque cada uno es un dispositivo distinto que nunca aceptó
  el certificado antes. No rompe el flujo — el cliente toca "Continuar" y
  sigue normal — pero sí es un paso extra y puede generar alguna duda ("¿esto
  es seguro?") en clientes menos acostumbrados a tecnología. Si en algún
  momento esto te genera quejas reales, la única forma de sacarlo del todo es
  con un dominio público + Let's Encrypt, lo cual requeriría exponer el
  servidor a internet — una decisión de red distinta a la que tenés hoy, no
  algo que se resuelva solo en el software.

## 6. Levantar todo

```bash
docker compose up -d --build
docker compose logs -f backend nginx
```

Al arrancar, el backend automáticamente:
1. Corre las migraciones de base de datos.
2. Crea el usuario admin y la configuración por defecto.
3. Genera el primer token.

Cortá el `logs -f` con Ctrl+C cuando veas `Backend escuchando en el puerto 4000` sin errores.

## 7. Verificar que todo funciona

```bash
curl -k https://localhost/api/health
# Esperado: {"status":"ok","checks":{"postgres":true,"redis":true}}
```

Desde un navegador (en la misma LAN):
- `https://IP_DEL_SERVIDOR/` → dashboard de administración (login con `ADMIN_DEFAULT_USERNAME`/`ADMIN_DEFAULT_PASSWORD`).
- `https://IP_DEL_SERVIDOR/portal/` → portal cautivo público donde el cliente se registra con cédula + teléfono (esto normalmente lo abre UniFi automáticamente, pero podés probarlo manualmente).

Si algo no responde, `docker compose ps` te muestra qué contenedor está caído,
y `docker compose logs <servicio>` el motivo.

## 8. Siguientes pasos

- **Cambiar la contraseña del admin** apenas entres por primera vez (ver
  `docs/manual-administrador.md`).
- **Conectar MikroTik y UniFi** cuando tengas el equipo — `docs/mikrotik-setup.md` y `docs/unifi-setup.md`.
- **Configurar respaldos automáticos** — `docs/respaldo.md`.
- Revisar `docs/produccion.md` antes de considerar esto "en vivo" con clientes reales.
