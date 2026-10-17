# PORTALWIFI — Operar Docker en el servidor

**Cómo encender, apagar, reiniciar y comprobar que PORTALWIFI funciona, en el servidor SUSE (openSUSE Leap o SLES).**

En Linux Docker no tiene ventana: todo se hace desde la terminal. Esta guía tiene los comandos para el día a día, qué debería responder cada uno cuando todo está bien, y qué hacer cuando no.

> **Al día con la versión 1.30.2.** En la empresa el servidor es el **IP-DEL-SERVIDOR** (SLES 15 SP7). Ahí Apache tiene el puerto 80 para otras aplicaciones de la empresa, así que PORTALWIFI usa el **8085** para HTTP (el portal; el 80 del WiFi se le desvía, punto 4 bis) y el **443** para HTTPS (el panel). El controlador UniFi corre en el mismo servidor (punto 4 ter). Si algo falla, la guía con el paso a paso de cada falla conocida es `GUIA-DE-REPARACION.md`.

---

## 0. Antes de cualquier comando

**Como root**, y **parado en la carpeta del sistema**:

```bash
su -
cd /opt/PORTALWIFI/sistema
```

Los comandos `docker compose` leen el archivo `docker-compose.yml` de la carpeta donde estás. Si los corrés desde otro lado responden `no configuration file provided: not found`, y no es que el sistema esté roto: estás en la carpeta equivocada.

`/opt/PORTALWIFI/sistema` apunta a la versión en uso (`/opt/PORTALWIFI/versiones/<versión>`, punto 8 bis). El `.env` de verdad está en **`/opt/PORTALWIFI/compartido/.env`** (solo root): el `.env` de la carpeta del sistema es un enlace a ese, así que se edita cualquiera de los dos y es el mismo archivo, para todas las versiones.

### Las dos capas

Hay dos cosas distintas que se encienden y se apagan:

| Capa | Qué es | Se maneja con |
|---|---|---|
| **El servicio Docker** | El programa que corre los contenedores. Si está apagado, no anda nada. | `systemctl` |
| **Los contenedores de PORTALWIFI** | Las piezas del sistema, corriendo adentro de Docker. | `docker compose` |

### Las piezas del sistema

| Servicio | Qué hace | Si se cae |
|---|---|---|
| `postgres` | La base de datos: clientes, equipos, historial. | El backend no puede trabajar: nadie se registra. |
| `redis` | Memoria rápida auxiliar. | El backend reporta error de salud. |
| `backend` | La lógica: registra clientes, habla con UniFi y el MikroTik. | Ni el panel ni el portal responden. |
| `nginx` | La puerta de entrada: sirve el panel y el portal, y pasa las consultas al backend. | No se puede entrar a nada desde afuera. |
| `unifi`, `unifi-db` | El controlador UniFi, **solo si se instaló en este servidor** (en la empresa, sí). | Los clientes se registran pero no les llega internet. |

En la terminal los contenedores aparecen con el nombre completo: `portalwifi-backend-1`, `portalwifi-postgres-1`, etc.

---

## 1. Comprobación rápida: ¿funciona todo?

Estos cinco comandos dicen en un minuto si el sistema está bien. Es lo primero que hay que hacer ante cualquier duda, y también después de un corte de luz, de un reinicio o de un cambio. Más corto: `portalwifi estado` hace casi lo mismo de una vez y termina en *"El sistema responde bien (backend, panel y portal)"*.

**Desde el panel (1.15.0)**, sin entrar al servidor: las cuatro luces de la barra de arriba (**Portal · APs · Internet · Panel**) se revisan solas en segundo plano. Verde funciona, naranja aviso, rojo falla; cada una se toca para ver el detalle. Qué hacer con cada luz roja: `GUIA-DE-REPARACION.md`, punto 0.

```bash
cd /opt/PORTALWIFI/sistema

# 1. El servicio Docker está andando y arranca solo con el servidor
systemctl is-active docker ; systemctl is-enabled docker

# 2. Los contenedores están arriba
docker compose ps --format "table {{.Service}}\t{{.Status}}"

# 3. El backend y sus dependencias responden
curl -sk https://localhost/api/health ; echo

# 4. El panel y el portal responden
curl -sk -o /dev/null -w "panel:  %{http_code}\n" https://localhost/
curl -s  -o /dev/null -w "portal: %{http_code}\n" http://localhost:8085/portal/

# 5. Los clientes están en la base
docker compose exec -T postgres psql -U wifi_portal -d wifi_portal -t -A \
    -c "SELECT count(*) FROM wifi_clients;"
```

> **El 8085 es el de la empresa**, porque Apache tiene el 80. `http://localhost/portal/` (sin puerto) le pregunta a Apache, no a PORTALWIFI, y da una respuesta que no dice nada. En otra instalación, los puertos en uso están en el `.env`:
> ```bash
> grep -E "^HTTPS?_PORT=" .env
> ```

### Lo que tiene que responder cuando todo está bien

```
active
enabled

SERVICE    STATUS
backend    Up 3 hours
nginx      Up 3 hours
postgres   Up 3 hours (healthy)
redis      Up 3 hours (healthy)
unifi      Up 3 hours
unifi-db   Up 3 hours

{"status":"ok","checks":{"postgres":true,"redis":true}}

panel:  200
portal: 200

801
```

| Si ves esto | Qué significa | Ir a |
|---|---|---|
| `inactive` en el 1 | Docker está apagado. | Punto 2 |
| `disabled` en el 1 | Docker no arranca solo: después de un corte de luz queda todo caído. | Punto 2 |
| Falta un servicio en el 2, o dice `Exited` | Ese contenedor está detenido. | Punto 3 |
| `Restarting` en el 2 | Ese contenedor arranca y se cae una y otra vez. | Punto 4, ver su registro |
| `"postgres":false` o `"redis":false` en el 3 | El backend anda pero no llega a esa pieza. | Punto 4 |
| `Connection refused` en el 3 o el 4 | nginx no está escuchando. | Punto 3, y el registro de nginx |
| `502` en el 4 | nginx anda pero el backend no le contesta. | Registro del backend |
| El número del 5 es mucho menor que el esperado | **Algo raro con los datos. No toques nada** y revisá los respaldos. | Punto 9 |

### Desde otra PC de la red

La comprobación desde el propio servidor no prueba que se llegue desde afuera. Desde cualquier PC de la oficina, abrí en el navegador:

```
https://IP-DEL-SERVIDOR/
```

Si desde el servidor funciona y desde afuera no, casi siempre es el firewall (punto 8).

> **El panel solo abre por cable** (desde la red de la oficina). Desde el WiFi de invitados no abre, y es a propósito: desde el 11-10-2026 el MikroTik deja a los invitados llegar al servidor solo por los puertos **80, 8880 y 8843** (portal y redirección de UniFi), no por el 443 del panel ni por el 8443 de UniFi (CHANGELOG 1.28.3). Probar el panel desde un teléfono conectado al WiFi no sirve para nada.

---

## 2. El servicio Docker

```bash
systemctl status docker       # cómo está, desde cuándo, y los últimos mensajes
systemctl start docker        # encenderlo
systemctl stop docker         # apagarlo (se apaga TODO PORTALWIFI)
systemctl restart docker      # reiniciarlo (PORTALWIFI se corta unos segundos)
systemctl enable docker       # que arranque solo con el servidor
systemctl is-enabled docker   # ¿arranca solo?  debe decir: enabled
```

El instalador deja Docker con `enable`. Si alguna vez `is-enabled` dice `disabled`, corré `systemctl enable --now docker`: sin eso, cada corte de luz deja el WiFi caído hasta que alguien entre a encenderlo a mano.

### Qué pasa cuando se reinicia el servidor

1. El servidor arranca y levanta Docker, porque está `enabled`.
2. Docker levanta solos los contenedores de PORTALWIFI, porque están configurados con `restart: unless-stopped`.
3. En uno o dos minutos el sistema responde, sin que nadie haga nada.

> **La trampa de `unless-stopped`**
> Si detuviste los contenedores a mano con `docker compose stop`, Docker entiende que los querés apagados y **después de reiniciar el servidor siguen apagados**. Para que vuelvan a arrancar solos, levantalos una vez con `docker compose up -d`.

---

## 3. Los contenedores de PORTALWIFI

Siempre desde `/opt/PORTALWIFI/sistema`.

| Para | Comando | Detalle |
|---|---|---|
| Ver cómo están | `docker compose ps` | `Up` = andando. `(healthy)` = además pasó su propia prueba de salud. |
| **Encender todo** | `docker compose up -d` | Levanta lo que falte. Si ya estaba todo arriba, no hace nada. Es el comando más seguro: ante la duda, este. |
| Apagar todo | `docker compose stop` | Los detiene sin borrar nada. Ver la trampa del punto 2. |
| Encender de nuevo lo apagado | `docker compose start` | Solo lo que se detuvo con `stop`. |
| **Reiniciar todo** | `docker compose restart` | El WiFi se corta unos segundos. |
| Reiniciar una sola pieza | `docker compose restart backend` | Igual con `nginx`, `postgres`, `redis` o `unifi`. |
| Apagar y quitar los contenedores | `docker compose down` | Borra los contenedores, **no los datos**. Se vuelven a crear con `up -d`. |

### `restart` NO lee los cambios del `.env`

Es el error más común. `docker compose restart` reinicia el contenedor **con la configuración que ya tenía**. Si cambiaste algo en el `.env` (una contraseña, la dirección de UniFi, la del MikroTik), el cambio **no se aplica** con restart. Hay que usar:

```bash
docker compose up -d
```

que detecta qué cambió y recrea solo los contenedores afectados.

### Qué reiniciar según el problema

| Síntoma | Reiniciar |
|---|---|
| El panel responde lento o da errores, pero la base está bien | `docker compose restart backend` |
| Cambiaste el certificado o la configuración de nginx | `docker compose restart nginx` |
| El chequeo de salud dice `"redis":false` | `docker compose restart redis` y después `backend` |
| No sabés qué pasa | `docker compose restart` (todo) |

Reiniciar `postgres` es seguro, pero rara vez hace falta. Si la base tiene un problema de verdad, reiniciarla no lo arregla: primero mirá su registro (punto 4).

---

## 4. Ver los registros

Cada contenedor guarda lo que va haciendo. Es la primera fuente para entender una falla.

```bash
docker compose logs --tail 100 backend      # las últimas 100 líneas del backend
docker compose logs --tail 100 -f backend   # y quedarse mirando en vivo (Ctrl+C para salir)
docker compose logs --tail 50 nginx
docker compose logs --tail 50 postgres
docker compose logs --tail 30               # de todos a la vez
```

> **Usá `--tail`, no `--since`.** En este sistema ya pasó que `docker compose logs --since 10m` no mostró líneas que sí estaban. `--tail` cuenta líneas y no falla.

### Qué dice el backend cuando arranca bien

```
backend-1  | Ejecutando migraciones...
backend-1  | {"level":30,...,"msg":"Migraciones completadas. 0 nueva(s) aplicada(s), 35 en total."}
backend-1  | Verificando datos iniciales (usuario admin y settings)...
backend-1  | {"level":30,...,"msg":"Usuario admin 'SISTEMAS' ya existe, no se recrea."}
backend-1  | Iniciando servidor...
```

Las líneas con llaves `{...}` son normales: el backend escribe así sus mensajes. Lo que importa es el texto después de `"msg":`. En esas líneas, `"level":30` es un aviso normal, `40` es una advertencia y `50` es un **error**. Para ver solo los errores:

```bash
docker compose logs --tail 500 backend | grep '"level":50'
```

Si en vez de eso aparece un error y el contenedor se reinicia en bucle (`Restarting` en `docker compose ps`), la línea que explica el motivo está justo antes de `Iniciando servidor` o en su lugar.

### Los registros no llenan el disco

Cada pieza guarda como mucho 100 MB de registro (5 archivos de 20 MB) y va descartando lo más viejo. Está en el `docker-compose.yml`. No hace falta borrarlos a mano.

---

## 4 bis. La redirección del portal (si PORTALWIFI no tiene el puerto 80)

Cuando el puerto 80 lo usa otro programa, un servicio del sistema desvía a PORTALWIFI solo lo que llega al 80 **desde la red del WiFi**. El resto de la red sigue llegando al otro programa. El detalle está en el MANUAL, punto 9.

```bash
portalwifi-redireccion-portal estado              # ¿está puesta?
systemctl status portalwifi-redireccion-portal    # ¿el servicio arrancó bien?
systemctl restart portalwifi-redireccion-portal   # volver a ponerla
```

Si el formulario del WiFi no aparece en los teléfonos, pero `http://IP:PUERTO/portal/` sí abre desde una PC, lo primero es comprobar que la redirección esté **PUESTA**.

> **El teléfono muestra `wifi.portal`, no la IP** (desde el 11-10-2026, CHANGELOG 1.28.4). UniFi manda a los invitados a ese nombre, que resuelve la entrada DNS estática del MikroTik (`wifi.portal → 192.168.88.254`). Si alguien cambia o borra esa entrada, el portal deja de aparecer sin dejar rastro en nginx. Comprobar: `dig +short @192.168.88.1 wifi.portal` tiene que dar `192.168.88.254`. Para volver a la IP: apagar "Usar nombre de host" en el *Guest Hotspot* de UniFi (MANUAL.md, punto 9, *Mostrar un nombre en vez de la IP en el teléfono*).

---

## 4 ter. El controlador UniFi

En el servidor de la primera instalación el controlador (UniFi Network 10) corre en Docker, en los contenedores `unifi` y `unifi-db`, junto con PORTALWIFI. El backend le habla por adentro de Docker (`https://unifi:8443`).

```bash
docker compose ps unifi unifi-db                 # ¿están arriba?
docker compose logs --tail 100 unifi             # su registro
docker compose restart unifi                     # reiniciarlo (tarda un par de minutos en volver)
```

**Para entrar a su página**, desde una PC **por cable** (desde el WiFi de invitados no se llega al 8443):

```
https://IP-DEL-SERVIDOR:8443/manage/default/dashboard
```

Entrar por esa dirección completa. Por `https://IP-DEL-SERVIDOR:8443/` o por `/manage` solo, UniFi 10 muestra *"UniFi está teniendo problemas con esta dirección"* aunque el controlador esté bien: es una falla de su propia página en instalaciones locales (CHANGELOG 1.29.1). Si pide iniciar sesión y después muestra el error, volver a abrir esa misma dirección.

Más fácil: en el panel, **Configuración → Acciones → Panel de UniFi → Abrir UniFi**. Pide la contraseña del panel y abre esa dirección en otra pestaña; después UniFi pide su propio usuario y contraseña (`UNIFI_USERNAME` / `UNIFI_PASSWORD` del `.env`). El navegador avisa que el certificado no es de confianza: es normal.

Los AP nuevos y la malla se manejan desde el panel, **Configuración → Puntos de acceso** (MANUAL.md, punto 8). Después de restaurar una copia de UniFi, siempre `portalwifi-unifi-reparar` (punto 8).

---

## 5. Entrar a la base de datos

Para consultas puntuales. **Solo lectura**: para cambiar datos está el panel.

```bash
# Cuántos clientes hay
docker compose exec -T postgres psql -U wifi_portal -d wifi_portal \
    -c "SELECT count(*) FROM wifi_clients;"

# Sesiones activas en este momento
docker compose exec -T postgres psql -U wifi_portal -d wifi_portal \
    -c "SELECT count(*) FROM wifi_sessions WHERE status = 'active';"

# Usuarios del panel
docker compose exec -T postgres psql -U wifi_portal -d wifi_portal \
    -c "SELECT username, role, is_active FROM users;"

# ¿La base está lista?
docker compose exec -T postgres pg_isready -h 127.0.0.1
```

`pg_isready` va con `-h 127.0.0.1` a propósito: cuando Postgres recién arranca por primera vez, un servidor temporal contesta "listo" por la otra vía y unos segundos después se apaga. Por `127.0.0.1` solo contesta el definitivo.

### Una copia manual antes de tocar algo delicado

```bash
docker compose exec -T postgres pg_dump -U wifi_portal -d wifi_portal \
    > /var/lib/portalwifi/respaldos/manual-$(date +%Y%m%d-%H%M).sql
```

Es una copia **entera** de la base, historial incluido. Las copias automáticas de cada 4 horas son otra cosa: archivos `.json` con la configuración y los clientes (cédula, nombre, teléfonos, velocidades propias), sin el historial, en `/srv/www/htdocs/portalwifi/respaldos` (en la red, `\\IP-DEL-SERVIDOR\htdocs\portalwifi\portal-wifi\respaldos`). Esos se restauran desde el panel: **Configuración → Acciones → Respaldo a mano → Exportar / Importar**. La copia `.sql` se queda en `/var/lib/portalwifi/respaldos`, que solo lee root. **Tiene cédulas y teléfonos**: no sale del servidor.

---

## 6. Cuánto consume

```bash
docker stats --no-stream        # CPU y memoria de cada contenedor, en este momento
docker system df                # cuánto ocupa Docker en disco
df -h /var                      # espacio libre donde vive Docker
```

Valores normales en reposo: el backend por debajo de 150 MB de memoria, Postgres por debajo de 100 MB. Si `/var` queda con menos del 10 % libre, hay que liberar espacio antes de que se llene: con el disco lleno, Postgres se detiene y el sistema entero cae.

---

## 7. Después de hacer un cambio

> **En el servidor de la primera instalación el código no se cambia acá.** Las versiones nuevas se publican desde la PC de desarrollo (punto 8 bis); un cambio hecho a mano en `/opt/PORTALWIFI/sistema` queda solo en la versión en uso y se pierde con la próxima. Lo que sí se toca en el servidor es el `.env` y el certificado, que están en `/opt/PORTALWIFI/compartido/` y valen para todas las versiones.

| Cambiaste | Para que se aplique |
|---|---|
| El `.env` | `docker compose up -d` |
| El código del backend | `docker compose up -d --build backend` |
| El panel (`frontend/`) | `cd frontend && npm install && npm run build`. No hace falta reiniciar nada: nginx toma la carpeta compilada directamente. |
| La configuración de nginx | Primero `docker compose exec nginx nginx -t` (tiene que decir `syntax is ok`), después `docker compose restart nginx`. |
| El certificado | `docker compose restart nginx` |

Después de cualquier cambio, la comprobación rápida del punto 1.

---

## 8. Problemas frecuentes

| Síntoma | Causa probable | Qué hacer |
|---|---|---|
| `Cannot connect to the Docker daemon` | El servicio Docker está apagado, o no sos root. | `su -` y `systemctl start docker` |
| `no configuration file provided: not found` | No estás en la carpeta del sistema. | `cd /opt/PORTALWIFI/sistema` |
| Un contenedor en `Restarting` sin parar | Arranca y se cae. | `docker compose logs --tail 50 NOMBRE`: la causa está al final. |
| nginx se cae con `Permission denied` leyendo su configuración | SELinux (Leap 16) no deja a los contenedores leer las carpetas. | `chcon -R -t container_file_t /opt/PORTALWIFI/sistema` y `docker compose up -d` |
| `Bind for 0.0.0.0:80 failed: port is already allocated` | Otro programa usa el puerto 80 o 443. | `ss -tlnp \| grep -E ':(80\|443) '` muestra cuál. Detenelo. |
| Desde el servidor anda, desde otra PC no | El firewall no deja pasar. | En la empresa firewalld está apagado: revisar primero que la PC esté **por cable** en la red de la oficina (desde el WiFi de invitados el panel no abre, a propósito). Con firewalld activo, `firewall-cmd --list-ports` tiene que incluir los puertos de PORTALWIFI (`8085/tcp 443/tcp` en la empresa). Si no: `firewall-cmd --permanent --add-port=8085/tcp --add-port=443/tcp && firewall-cmd --reload`, y después `systemctl restart portalwifi-redireccion-portal` (el reload borra la redirección). |
| `"postgres":false` en el chequeo de salud | La base no está lista, o no arrancó. | `docker compose ps postgres` y `docker compose logs --tail 50 postgres` |
| Postgres no arranca: `No space left on device` | Disco lleno. | `df -h /var`. Liberá espacio y `docker compose up -d`. |
| Todo anda pero los clientes no ven el formulario del WiFi | La redirección del portal no está puesta, o es UniFi. | `portalwifi-redireccion-portal estado`; si está puesta, ver `docs/unifi-setup.md`, sección 3. |
| Después de reiniciar el servidor, PORTALWIFI no arrancó | Docker no está `enabled`, o los contenedores se habían detenido con `stop`. | `systemctl enable --now docker` y `docker compose up -d` |
| El portal no aparece, el servidor da todo verde, y en el log del MikroTik no hay `dhcp-guest assigned` (o hay `offering lease … without success`) | El AP se colgó: conectado por cable, pero sin pasar el tráfico del WiFi (pasó el 01-10-2026, 17:42-18:12). | Reiniciar el AP: en el panel, *Configuración → Puntos de acceso* → menú ⋯ del AP → reiniciar; o en UniFi (punto 4 ter) → *Devices* → PORTALWIFI → *Restart*; o desenchufarlo 10 segundos (MANUAL.md, punto 9). |
| El portal no aparece, todo da verde, y el teléfono intentaba abrir `wifi.portal` | La entrada DNS `wifi.portal` del MikroTik falta o cambió. | `dig +short @192.168.88.1 wifi.portal` tiene que dar `192.168.88.254`. Si no, volver a crearla en el MikroTik, o apagar "Usar nombre de host" en UniFi para volver a la IP (punto 4 bis). |
| UniFi muestra "UniFi está teniendo problemas con esta dirección" | Se entró por `https://…:8443/` o por `/manage`: falla de la página de UniFi 10, no del controlador. | Entrar por `https://IP-DEL-SERVIDOR:8443/manage/default/dashboard`, o con *Abrir UniFi* del panel (punto 4 ter). |
| Teléfonos "conectados sin internet", todo da verde y nginx no registra nada | Falta la ruta de vuelta hacia la red de invitados. | `portalwifi-red-wifi revisar` y, si falta, `portalwifi-red-wifi corregir` (MANUAL.md, punto 9). |
| El servidor entero sin internet después de tocar la red del MikroTik | La placa del MikroTik tomó una ruta por defecto. | `portalwifi-red-wifi corregir`. No reinicia nada. |
| Nadie entra al controlador UniFi (ni PORTALWIFI) después de restaurar una copia | El admin vino sin contraseña local. | `portalwifi-unifi-reparar` |
| Un AP nuevo queda trabado en "Adoptando" (`two-phase-adoption: timed out` en el log de UniFi) | El controlador le da una dirección de reporte de adentro de Docker. | `portalwifi-unifi-reparar` (pone 192.168.88.254); si sigue, `mca-cli-op set-inform http://192.168.88.254:8080/inform` por SSH al AP (MANUAL.md, punto 8). |
| Restaurar una copia de UniFi se queda en "restaurando" | Falta el permiso sobre `unifi_restore`. | `portalwifi-unifi-reparar` y volver a restaurar. |

---

## 8 bis. Versiones: actualizar y volver atrás

El servidor guarda varias versiones de PORTALWIFI una al lado de la otra. `/opt/PORTALWIFI/sistema` apunta a la que está en uso, así que todos los comandos de esta guía siguen funcionando igual.

```bash
portalwifi versiones                 # cuáles hay y cuál está en uso
portalwifi estado                    # comprobación rápida
portalwifi volver-atras              # menú: elegís a qué versión volver (segundos)
portalwifi volver-atras 1.30.0       # directo a una versión en particular
portalwifi volver-atras --con-datos  # a la inmediatamente anterior y la base a
                                   # como estaba antes de la actualización
                                   # (se pierde lo que pasó desde entonces;
                                   # pide escribir RESTAURAR)
portalwifi actualizar ARCHIVO.tar.gz # instalar una versión a mano (lo usa el
                                   # publicador; normalmente no hace falta)
```

Qué versión está en uso y cuáles hay guardadas para volver atrás también figura en la tabla *Dónde está cada versión* del `CHANGELOG.md` (en la carpeta compartida, `documentacion\CHANGELOG.md`). El panel muestra la versión en uso al pie del menú lateral (*Sistema PORTALWIFI · v…*).

Las versiones nuevas se publican desde la PC de desarrollo con `Publicar version.ps1` (carpeta `Versiones PORTALWIFI` del proyecto). Compila mientras la versión vieja sigue funcionando, copia la base, cambia y comprueba durante hasta 2 minutos.

**Volver atrás es siempre manual.** Si la versión nueva no responde, el publicador avisa (*"quedó instalada pero NO responde bien"*) y la deja en uso: no cambia de versión por su cuenta. Hay que revisar (`portalwifi estado`, registros del backend) y decidir si volver con `portalwifi volver-atras`. Si falla antes de cambiar (al compilar o al copiar la base), la versión nueva se descarta y no se toca nada.

El procedimiento completo está en `Versiones PORTALWIFI/LEEME.txt`.

| Dónde | Qué hay |
|---|---|
| `/opt/PORTALWIFI/versiones/` | una carpeta por versión, y `historial.log` con cada cambio |
| `/opt/PORTALWIFI/compartido/` | `.env`, certificado y registros: los mismos para todas las versiones |
| `/var/lib/portalwifi/respaldos/antes-de-VERSION-*.sql` | la copia de la base tomada antes de cada actualización |

---

## 8 quater. Reinicio nocturno del AP y alertas

Todas las noches a la 1:00 el **backend** reinicia los AP adoptados y comprueba que vuelvan (MANUAL.md, punto 12.2). No es un servicio aparte: si el backend está arriba, el reinicio se hace.

```bash
cd /opt/PORTALWIFI/sistema
# ¿Qué pasó anoche?
docker compose logs --tail 3000 backend | grep -i "reinicio nocturno\|volvió en línea"
# Alertas graves abiertas ahora mismo
docker compose exec -T postgres psql -U wifi_portal -d wifi_portal -c \
  "SELECT created_at, tipo, titulo FROM notificaciones WHERE vigente AND gravedad = 'grave' ORDER BY created_at;"
# Las últimas alertas y cómo se cerraron (sistema / usuario, y quién)
docker compose exec -T postgres psql -U wifi_portal -d wifi_portal -c \
  "SELECT created_at, tipo, gravedad, resuelta_at, resuelta_como, resuelta_por FROM notificaciones ORDER BY created_at DESC LIMIT 15;"
```

Lo normal en los registros, cada noche:

```
Reinicio nocturno de los AP: mandando la orden
Reinicio nocturno de los AP: orden enviada, esperando a que vuelvan
Reinicio nocturno: el AP volvió en línea        volvioEn: "2 min 20 s"
Reinicio nocturno de los AP: terminado bien
```

Si en vez de eso aparece `estos AP NO volvieron en línea`, el AP no arrancó: revisar que esté enchufado y desenchufarlo 10 segundos. La alerta grave del panel se quita sola cuando vuelve.

Un reinicio del servidor o una versión nueva entre la 1:00 y las 2:00 no hace que se saltee: el backend lo hace al volver. Después de las 2:00 ya no, para no cortar el WiFi con el local abierto.

---

## 8 ter. Copia de las copias fuera del servidor

Las copias automáticas se llevan también a otra PC de la red (la carpeta compartida que se elige con `portalwifi-copia-externa configurar`), cada 2 horas de 07:05 a 23:05. Quedan 5 diarias y 2 semanales, y cada archivo pasa 5 comprobaciones. No es un contenedor: la hace el servidor mismo, con `portalwifi-copia-externa.timer`.

> **Viene instalada pero APAGADA.** No corre hasta que alguien haga `portalwifi-copia-externa configurar` en el servidor (pide la carpeta compartida y la contraseña). Mientras tanto, `estado` dice "Todavía no corrió nunca."

```bash
portalwifi-copia-externa estado              # cómo salió la última vez, y cuándo corre la próxima
portalwifi-copia-externa copiar              # hacerla ahora
portalwifi-copia-externa probar              # ¿la otra PC responde y deja escribir?
portalwifi-copia-externa configurar          # cargar la carpeta y la contraseña (la primera vez,
                                           # o cuando cambió); prueba y enciende el reloj
systemctl list-timers portalwifi-copia-externa.timer
journalctl -u portalwifi-copia-externa --since today    # lo que dijo cada vez que corrió
```

Usa el backend para verificar cada archivo, así que **con PORTALWIFI detenido falla la comprobación 2**. Es a propósito: sin el verificador no hay forma de saber si la copia sirve.

El detalle (qué se borra, cuándo avisa, cómo restaurar) está en `MANUAL.md`, punto 12.1.

---

## 9. Lo que NUNCA hay que hacer

Estos comandos **borran los datos de los clientes** y no tienen vuelta atrás salvo restaurando un respaldo:

| Comando | Por qué no |
|---|---|
| `docker compose down -v` | La `-v` borra los volúmenes: **la base de datos entera**. `down` sin `-v` sí es seguro. |
| `docker volume prune` | Borra los volúmenes que ningún contenedor está usando. Con el sistema apagado, eso **incluye la base**. |
| `docker system prune --volumes` | Lo mismo, junto con todo lo demás. |
| `docker volume rm portalwifi_postgres_data` | Es la base de datos. |
| `rm -rf /var/lib/docker` | Ahí adentro están todos los volúmenes. |

Si un problema parece pedir alguno de estos comandos, **no es la solución**: hacé primero una copia manual (punto 5) y revisá `docs/recuperacion.md`.

Tampoco conviene editar archivos **adentro** de un contenedor (con `docker compose exec ... sh`): los cambios se pierden la próxima vez que el contenedor se recrea. La configuración va en `/opt/PORTALWIFI/compartido/.env`, el código en una versión nueva publicada (punto 8 bis), y después se aplica como dice el punto 7.

---

## 10. Probar que sobrevive a un reinicio

Vale la pena hacerlo una vez, con tiempo y fuera del horario de atención, para no enterarse el día de un corte de luz:

```bash
reboot
```

Cuando el servidor vuelva, esperá dos minutos, entrá como root y hacé la comprobación rápida del punto 1. Tiene que dar todo bien **sin haber encendido nada a mano**. Si hubo que encender algo, está en el punto 2.
