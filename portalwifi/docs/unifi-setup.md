# Configuración de UniFi Network (SSID, VLAN, Guest Portal externo)

**Estado: login contra un controlador real ya verificado (agosto 2026); la
configuración de red/SSID/Guest Portal todavía no.** El login, el prefijo de
API, y el endpoint de autenticación están **confirmados en vivo** contra un
**UniFi OS Server** self-hosted (ver sección 0). Los pasos de la interfaz web
(nombres de menú, botones) para VLAN/SSID/Guest Portal siguen basados en
documentación pública de Ubiquiti — todavía no hicimos esa parte en vivo.
Avisame si algún menú se ve distinto — lo ajustamos juntos.

> **En el servidor SUSE el controlador corre en Docker** (UniFi Network
> 10.6.106 en `https://192.168.1.204:8443/`). Para adoptar un AP ahí —el
> principal es un U7 Pro desde el 02-10-2026— la dirección de reporte de los AP
> tiene que ser `192.168.88.254`; si no, el AP queda trabado en "Adoptando".
> Desde la versión 1.10.7 el backend la revisa y la corrige solo cada 30
> minutos. Paso a paso: `MANUAL.md` punto 8 (*Adoptar un AP nuevo*, *Agregar AP
> para la malla*) y `GUIA-DE-REPARACION.md` punto 5.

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
| Network Application clásico (self-hosted, sin UniFi OS) | `8443` | `/api/login` | vacío |
| **UniFi OS Server** (self-hosted vía WSL2 en Windows/Linux — confirmado en pruebas) | `11443` | `/api/auth/login` | `/proxy/network` |
| UniFi OS Console (UDM, UDM Pro, Cloud Key Gen2+) | `443` | `/api/auth/login` | `/proxy/network` |

**El entorno de pruebas usa "UniFi OS Server"** (el producto que instala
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
- Subred: `10.20.0.0/21` (~2000 direcciones — dimensionada para 1000+
  clientes, ver `mikrotik-setup.md`, sección "Capacidad"), gateway `10.20.0.1`
  (el MikroTik — hEX S en pruebas, RB3011 en producción).
- DHCP: dejalo deshabilitado en UniFi si el MikroTik ya reparte DHCP para esa
  VLAN (evitar dos servidores DHCP compitiendo en la misma red).

## 2. Crear el SSID de invitados

**Settings → WiFi → Create New WiFi Network**:
- Nombre (SSID): `la empresa-WiFi` (o el que prefieras — este valor llega
  como parámetro `ssid` a nuestro portal cuando UniFi redirige al cliente).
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
  `portalwifi` (en producción, la IP del servidor Docker en la LAN de la
  tienda). En la API del controlador esto es el campo `custom_ip`.

- **"Use hostname" / "Usar nombre de host"**: **desactivado**.
  (campo `portal_use_hostname` en la API)

  Con esto activado, UniFi manda a los invitados a un NOMBRE en vez de a la
  IP. Ese nombre tiene que resolver por DNS *dentro de la red de invitados*,
  y no alcanza con que exista afuera: el DHCP de la red de invitados entrega
  el router como DNS, y ahí no hay ninguna entrada estática que lo resuelva.
  Si no resuelve, el celular no llega a ningún lado y el portal simplemente
  **no aparece**, sin ningún mensaje de error y sin dejar rastro en los logs
  de NGINX — porque la petición nunca sale del teléfono.

  Esto pasó de verdad en el entorno de pruebas: estaba puesto
  `portal_hostname = wifi.portal`, un nombre que no resolvía en ninguna
  parte. Si querés usar un nombre igual, hay que crear la entrada estática en
  el router (en MikroTik: `/ip dns static add name=... address=...`) **y**
  agregar ese nombre al certificado.

- **"Redirect using HTTPS" / "Secure Portal"**: **desactivado**.
  (campo `redirect_https` en la API)

  El portal se sirve por HTTP a propósito (ver el comentario en
  `nginx/conf.d/wifi-portal.conf`). Con HTTPS, el celular recibe el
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

En el `.env` del servidor Docker:

```bash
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
docker compose up -d --build backend
```

## 5. Probar el flujo completo

1. Conectate al SSID `la empresa-WiFi` desde un celular.
2. Debería redirigirte automáticamente a algo como
   `https://.../portal/?ap=...&id=...&ssid=...&url=...`.
3. Completá cédula y teléfono (11 dígitos) y tocá "Conectarme".
4. Si es correcto, deberías tener internet — confirmalo entrando a cualquier página.
5. Esperá los 30 minutos (o bajá `DEFAULT_SESSION_DURATION_SECONDS` a algo
   corto para la prueba) y confirmá que te desconecta solo.
6. Si algo falla, revisá los logs del backend:
   ```bash
   docker compose logs -f backend | grep -i unifi
   ```
   Los mensajes de error de `unifiService.ts` (login fallido, comando
   `stamgr` fallido, timeout) van a decir exactamente qué está rechazando el
   controlador — con eso ajustamos credenciales/URL/prefijo.

## Qué ya se confirmó en vivo (agosto 2026)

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

## Qué NO pude probar todavía

- El login/prefijo están confirmados (arriba), pero **crear la red/VLAN, el
  SSID y el Guest Portal desde la API** (en vez de la interfaz web) todavía
  no se probó — los nombres de campo exactos de esos endpoints
  (`networkconf`, `wlanconf`, `setting/guest_access`) no están verificados.
- El comando `authorize-guest`/`unauthorize-guest` (`cmd/stamgr`) tampoco se
  probó todavía contra un cliente real — hace falta el AP adoptado y un
  celular conectándose de verdad.
- Si tu versión exacta de UniFi necesita el `X-CSRF-Token` que
  `unifiService.ts` intenta capturar del login para las llamadas de
  autorización — está implementado como "si aparece, lo reenvío", pero no se
  confirmó todavía si `cmd/stamgr` lo exige.
- El nombre exacto de los parámetros de query si tenés **Encrypted URL**
  activado sin darte cuenta (en ese caso, `id`/`ap`/`ssid`/`url` van a venir
  cifrados/ilegibles en vez de en texto plano) — si el portal muestra el
  formulario pero el MAC de prueba `00:00:00:00:00:00` nunca cambia por uno
  real, esa es la causa más probable.
