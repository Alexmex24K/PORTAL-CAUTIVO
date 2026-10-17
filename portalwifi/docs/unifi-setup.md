# Configuración de UniFi Network (SSID, VLAN, Guest Portal externo)

**Estado (versión 1.30.2, octubre 2026): funcionando en producción desde el
29-09-2026.** El flujo completo —redirección al portal, registro, autorización
y vencimiento de la sesión— corre todos los días contra el controlador del
servidor SUSE. Lo que sigue explica cómo está armado; los nombres de menú de
la interfaz web cambian un poco entre versiones de UniFi.

> **En el servidor SUSE el controlador corre en Docker** (UniFi Network
> 10.6.106, Network Application clásico, en el mismo servidor IP-DEL-SERVIDOR).
> Su página se abre, **desde una PC por cable**, en
> `https://IP-DEL-SERVIDOR:8443/manage/default/dashboard`. Por
> `https://IP-DEL-SERVIDOR:8443/` o por `/manage` solo, UniFi 10 muestra "UniFi
> está teniendo problemas con esta dirección" aunque el controlador esté bien
> (CHANGELOG 1.29.1). También se abre desde el panel: **Configuración →
> Acciones → Panel de UniFi → Abrir UniFi** (pide la contraseña del panel).
>
> Los AP se suman desde el panel, **Configuración → Puntos de acceso** (desde
> la 1.14.0; el principal es un U7 Pro desde el 02-10-2026). La dirección de
> reporte de los AP tiene que ser `192.168.88.254`; si no, el AP queda trabado
> en "Adoptando". Desde la versión 1.10.7 el backend la revisa y la corrige
> solo cada 30 minutos. Paso a paso: `MANUAL.md` punto 8 (*Adoptar un AP
> nuevo*, *Agregar AP para la malla*) y `GUIA-DE-REPARACION.md` punto 5.

## 0. Qué necesitás además del AP U7

El AP U7 **no funciona solo** para esto — necesita estar adoptado por un
**UniFi Network Controller** (autohospedado, una Cloud Key, o una UniFi OS
Console como una UDM/UDM Pro). Ese controlador es contra el que habla
`unifiService.ts` para autorizar/expulsar clientes — no hablamos directo con
el AP.

Hay más de una forma de tener ese controlador, y cada una usa un puerto y un
endpoint de login distintos:

| Tipo de controlador | Puerto | Endpoint de login | `UNIFI_API_PREFIX` |
|---|---|---|---|
| **Network Application clásico** (self-hosted, sin UniFi OS — **el del servidor SUSE**, en Docker) | `8443` | `/api/login` | vacío |
| UniFi OS Server (self-hosted vía WSL2 en Windows/Linux — el del entorno de pruebas de Windows) | `11443` | `/api/auth/login` | `/proxy/network` |
| UniFi OS Console (UDM, UDM Pro, Cloud Key Gen2+) | `443` | `/api/auth/login` | `/proxy/network` |

**En producción (servidor SUSE)** el controlador es el Network Application
clásico en el contenedor `unifi`, y el backend le habla por adentro de Docker:
`UNIFI_CONTROLLER_URL=https://unifi:8443` con `UNIFI_API_PREFIX` vacío. El
instalador (`Instalador-SUSE/instalar.sh`) lo deja así solo.

**El entorno de pruebas de Windows usa "UniFi OS Server"** (el producto que instala
Ubiquiti dentro de WSL2 en Windows) — confirmado por los puertos que abre
(`11443`, `8444`, `8080`, `8880`-`8882`, `9543`, `3478`, `6789`, entre otros)
y porque el login respondió `200` en `https://IP:11443/api/auth/login`. Si en
producción usás una UniFi OS Console real (hardware, no self-hosted), el
puerto cambia a `443` pero el resto (endpoint, prefijo) es igual.

Necesitás una cuenta de administrador **local** del controlador (no
necesariamente la cuenta Ubiquiti/cloud) para `UNIFI_USERNAME` /
`UNIFI_PASSWORD`.

## 1. Crear la VLAN de invitados

**Settings → Networks → Create New Network** (el nombre exacto varía un poco
entre versiones):
- VLAN ID: `20` (mismo valor que usamos del lado del MikroTik en `mikrotik-setup.md`).
- Subred: `10.99.0.0/21` (~2000 direcciones — dimensionada para 1000+
  clientes, ver `mikrotik-setup.md`, sección "Capacidad"), gateway `10.99.0.1`
  (el MikroTik). Antes era `10.20.0.0/21` y se cambió porque el DHCP de la
  oficina entregaba una ruta a `10.20.0.0/24` que chocaba con ella; el porqué
  está en `Instalacion/mikrotik-hex-s.rsc`. El servidor necesita una ruta a
  `10.99.0.0/21` por el MikroTik (`portalwifi-red-wifi revisar`, MANUAL punto 9).
- DHCP: dejalo deshabilitado en UniFi si el MikroTik ya reparte DHCP para esa
  VLAN (evitar dos servidores DHCP compitiendo en la misma red).

## 2. Crear el SSID de invitados

**Settings → WiFi → Create New WiFi Network**:
- Nombre (SSID): en producción es `WiFi-Invitados` (o el que prefieras — este
  valor llega como parámetro `ssid` a nuestro portal cuando UniFi redirige al
  cliente). Una vez creada, el nombre se cambia desde el panel,
  **Configuración → Red WiFi**, y ahí mismo está el **QR para conectarse**
  (1.30.0), que toma el nombre guardado en UniFi. Si se cambia el nombre, el
  QR impreso hay que volver a imprimirlo.
- Red/VLAN: la VLAN 20 creada en el paso 1.
- Seguridad: **Open** (sin contraseña de WiFi — el control de acceso lo hace
  el registro con cédula + teléfono en el portal cautivo, no una contraseña).
- **Guest Policies / Guest Network**: activalo — aísla a los clientes entre sí
  y es un requisito para que aparezca la opción de Guest Hotspot más abajo.

## 3. Habilitar el Guest Hotspot con portal externo

**Settings → Guest Control → Guest Portal** (o **Hotspot** según versión):

- Activá el **Guest Portal** para la red/SSID de invitados.
- **Portal Type**: elegí la opción de **portal externo** ("External Portal
  Server" / "Custom Redirect URL", el nombre exacto varía por versión).
- **External Portal URL / Redirect URL**: la IP donde corre NGINX del
  `portalwifi` (en producción, `192.168.88.254`: la placa del servidor que va
  al MikroTik). En la API del controlador esto es el campo `custom_ip`. Los
  invitados solo llegan al servidor por los puertos 80, 8880 y 8843 (regla
  del MikroTik, CHANGELOG 1.28.3): al portal sí, al panel (443) y a UniFi
  (8443) no.

- **"Use hostname" / "Usar nombre de host"**: en producción, **activado**
  con `wifi.portal` desde el 11-10-2026 (CHANGELOG 1.28.4). (Campos
  `portal_use_hostname` y `portal_hostname` en la API.)

  Con esto activado, UniFi manda a los invitados a un NOMBRE en vez de a la
  IP, y la barra del navegador del teléfono muestra `wifi.portal` en vez
  de `192.168.88.254`. Ese nombre tiene que resolver por DNS *dentro de la red
  de invitados*: el DHCP de la red de invitados entrega el router como DNS,
  así que hace falta la entrada estática en el MikroTik
  (`wifi.portal → 192.168.88.254`, sección 6 de
  `Instalacion/mikrotik-hex-s.rsc`). Comprobarlo desde el servidor:
  `dig +short @192.168.88.1 wifi.portal` tiene que dar `192.168.88.254`.

  Si esa entrada falta, el celular no llega a ningún lado y el portal
  simplemente **no aparece**, sin ningún mensaje de error y sin dejar rastro
  en los logs de NGINX — porque la petición nunca sale del teléfono. (Pasó
  así en el entorno de pruebas, con el nombre puesto y sin la entrada DNS.)

  **Para volver a la IP:** apagar "Usar nombre de host" en el Guest Hotspot.
  Hace efecto al instante. El instalador respeta el ajuste como esté (desde
  la 1.28.4 ya no lo fuerza a IP). Detalle: `MANUAL.md`, punto 9, *Mostrar un
  nombre en vez de la IP en el teléfono*.

- **"Redirect using HTTPS" / "Secure Portal"**: **desactivado**.
  (campo `redirect_https` en la API)

  Los teléfonos llegan al portal por HTTP a propósito (ver el comentario en
  `nginx/conf.d/wifi-portal.conf`; nginx también lo sirve por HTTPS desde la
  1.28.2, pero UniFi no debe mandarlos por ahí). Con HTTPS, el celular recibe el
  certificado autofirmado y el mini-navegador del portal cautivo —el de
  Android y el de iOS— **no ofrece la opción de continuar igual** como sí
  hace un navegador normal: falla y ya. El portal queda inutilizable.

  Solo tiene sentido activarlo si algún día hay un dominio público con
  certificado de una autoridad real (Let's Encrypt).
- **Encrypted URL / Secure Parameters**: dejalo **desactivado**. Nuestro
  `captive-portal/app.js` lee los parámetros de la URL (`id`, `ap`, `ssid`,
  `url`) directo del query string — si UniFi los manda cifrados, no los va a
  poder leer. (Si en tu versión no hay forma de desactivarlo, avisame:
  hay que agregar soporte para desencriptarlos, que hoy no está implementado.)
- **Certificado**: si tu controlador usa un certificado autofirmado (lo más
  común en instalaciones on-premise), asegurate de que
  `UNIFI_ALLOW_SELF_SIGNED=true` esté puesto en el `.env` del backend — si
  no, las llamadas de autorización van a fallar por validación de
  certificado.

## 4. Completar las variables de entorno del backend

En el `.env` del servidor Docker (en el servidor SUSE, `/opt/PORTALWIFI/compartido/.env`,
solo root; el instalador ya lo deja completo):

```bash
# Servidor SUSE (controlador en Docker, Network Application clásico):
UNIFI_CONTROLLER_URL=https://unifi:8443        # nombre interno de Docker
UNIFI_API_PREFIX=                              # vacío

# Ejemplo para UniFi OS Server / UniFi OS Console (puerto 11443 en pruebas, 443 en una consola real):
UNIFI_CONTROLLER_URL=https://10.10.0.50:11443  # IP/puerto real del controlador, SIN barra al final
UNIFI_API_PREFIX=/proxy/network                # vacío SOLO para el Network Application clásico (puerto 8443)
UNIFI_USERNAME=admin-local-del-controlador
UNIFI_PASSWORD=la-contraseña-que-pusiste
UNIFI_SITE_NAME=default                        # el nombre corto del "Site" en UniFi, si usás multi-site
UNIFI_ALLOW_SELF_SIGNED=true
```

Después de completarlas:
```bash
docker compose up -d backend    # en el servidor SUSE, desde /opt/PORTALWIFI/sistema
```
(`restart` no lee los cambios del `.env`; `up -d` sí.)

## 5. Probar el flujo completo

1. Conectate al SSID `WiFi-Invitados` desde un celular (o escaneá el QR de
   **Configuración → Red WiFi**).
2. Debería redirigirte automáticamente a algo como
   `http://wifi.portal/guest/s/default/?ap=...&id=...&ssid=...&url=...`,
   que nginx pasa a `/portal/` con los mismos parámetros.
3. Completá cédula y teléfono (11 dígitos) y tocá "Conectarme".
4. Si es correcto, deberías tener internet — confirmalo entrando a cualquier página.
5. Esperá los 30 minutos (o bajá `DEFAULT_SESSION_DURATION_SECONDS` a algo
   corto para la prueba) y confirmá que te desconecta solo.
6. Si algo falla, mirá primero la luz **Portal** de la barra del panel (se
   toca para ver el detalle) y después los logs del backend:
   ```bash
   docker compose logs --tail 300 backend | grep -i unifi
   ```
   (Usá `--tail`, no `--since`: en el servidor `--since` no muestra líneas
   que sí están.) Si el portal no aparece, el orden de revisión está en
   `GUIA-DE-REPARACION.md`, punto 2.
   Los mensajes de error de `unifiService.ts` (login fallido, comando
   `stamgr` fallido, timeout) van a decir exactamente qué está rechazando el
   controlador — con eso ajustamos credenciales/URL/prefijo.

## Qué ya se confirmó en vivo (agosto 2026, entorno de pruebas de Windows)

- Login contra un **UniFi OS Server** self-hosted (Windows + WSL2) — `POST
  https://IP:11443/api/auth/login` con `{"username","password"}` devuelve
  `200` y una cookie de sesión.
- `GET https://IP:11443/proxy/network/api/self/sites` y `.../api/s/default/
  stat/device` funcionan con esa cookie — confirma que `UNIFI_API_PREFIX=
  /proxy/network` es correcto para este tipo de controlador.
- El AP recién conectado **no aparecía** en `stat/device` (`device_count: 0`)
  hasta corregir la VLAN del lado del MikroTik — ver
  `entorno de pruebas/script-hex-s-fix-gestion-ap.rsc`: el puerto trunk
  necesita llevar tráfico *untagged* (gestión del AP) además del *tagged*
  VLAN 20 (invitados), no solo uno de los dos.

## Qué se confirmó después, en producción (septiembre-octubre 2026)

- `authorize-guest` / `unauthorize-guest` (`cmd/stamgr`) contra clientes
  reales, con el Network Application clásico en Docker (`/api/login`, sin
  prefijo): es lo que usa el portal todos los días desde el 29-09-2026.
- El Guest Hotspot (`setting/guest_access`: `custom_ip`, `redirect_https`,
  `portal_use_hostname`, `portal_hostname`) se lee y se escribe por API: lo
  hace el paso 12 del instalador, que además lo relee para comprobarlo, y la
  luz *Portal* del panel lo revisa cada 60 s.
- Adopción de AP y malla por API (`cmd/devmgr`), desde el panel (1.14.0).

## Lo que sigue sin verificar

- Si tu versión exacta de UniFi necesita el `X-CSRF-Token` que
  `unifiService.ts` intenta capturar del login para las llamadas de
  autorización — está implementado como "si aparece, lo reenvío"; con el
  controlador del servidor funciona, pero no se comprobó en una UniFi OS
  Console.
- El nombre exacto de los parámetros de query si tenés **Encrypted URL**
  activado sin darte cuenta (en ese caso, `id`/`ap`/`ssid`/`url` van a venir
  cifrados/ilegibles en vez de en texto plano) — si el portal muestra el
  formulario pero el MAC de prueba `00:00:00:00:00:00` nunca cambia por uno
  real, esa es la causa más probable.
