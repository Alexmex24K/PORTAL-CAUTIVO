# Configuración de MikroTik (RouterOS)

> **Lo vigente (versión 1.30.2, octubre 2026).** La configuración real del
> router es el archivo **`Instalacion/mikrotik-hex-s.rsc`**: está aplicada y
> verificada en el **hEX S** de producción desde el 04-09-2026, con los
> cambios a mano del 11-10-2026 ya incorporados (CHANGELOG 1.28.3). Ese
> archivo trae comentado el porqué de cada línea, la verificación paso a paso
> y qué hacer si el router no tiene la configuración de fábrica. Este
> documento lo resume; **ante cualquier diferencia, manda el `.rsc`**.
>
> Las versiones anteriores de esta guía (agosto 2026) usaban la red
> `10.20.0.0/21`, la LAN `10.10.0.0/24`, la VLAN sobre `ether2` y dejaban a
> los invitados llegar al 443. **Nada de eso sirve hoy** y aplicarlo rompe el
> portal: ver por qué en cada sección.

Hay dos equipos en juego:

- **hEX S (RB760iGS)** — el que está **instalado en producción** hoy.
- **RB3011UiAS-RM** (o un RB5009) — el reemplazo si algún día hacen falta
  más de ~700 dispositivos a la vez (ver "Capacidad" al final). No está
  instalado.

Ambos corren RouterOS y la lógica (VLANs, firewall, NAT) es idéntica — lo
único que cambia entre uno y otro son los **puertos físicos disponibles**
(el hEX S tiene 5 Ethernet + 1 SFP; el RB3011 tiene 10 Ethernet + 1 SFP).

## Rol del router en esta arquitectura (aplica a los dos equipos)

Con la decisión de arquitectura que tomamos (UniFi maneja el Portal Cautivo vía
"Portal Externo"), el router **no necesita saber nada sobre cédulas ni
teléfonos**. Su trabajo:

- Routing + NAT hacia internet (WAN, `ether1`).
- DHCP para la LAN del AP y el servidor, y para la red de invitados.
- Firewall: invitados aislados de todas las redes privadas, salvo el portal.
- Separar la red de invitados con VLAN 20, entregándosela al AP de UniFi
  etiquetada por `ether2`.
- DNS para los invitados, incluido el nombre del portal (**wifi.portal**).
- **Aplicar el límite de velocidad de los invitados.** UniFi acepta el límite
  pero no lo cumple (medido el 04-09-2026); las colas del router sí. Las crea
  y mantiene el backend solo, por la API REST del router (ver "Límite de
  velocidad" más abajo).

UniFi (controlador en Docker en el servidor + APs) es quien intercepta al
cliente no autenticado y lo redirige al portal cautivo. Desde el 11-10-2026
lo manda a `http://wifi.portal/guest/...` (antes, a la IP
192.168.88.254). El router necesita que la red de invitados pueda:
1. Salir a internet (NAT) — para cuando el cliente ya se registró y tiene
   sesión activa.
2. Llegar al servidor (192.168.88.254) **solo por los puertos 80, 8880 y
   8843** — para que el portal cargue **incluso antes de que el cliente esté
   registrado**.

## Cómo está armada la red (producción)

| Qué | Valor |
|---|---|
| Router | hEX S, `192.168.88.1` en el bridge `bridge` (LAN, VLAN 1) |
| WAN | `ether1`, IP fija `192.168.1.19/24`, gateway `192.168.1.203` (la oficina) |
| AP de UniFi | `ether2`: VLAN 1 sin etiquetar (gestión del AP) + VLAN 20 etiquetada (invitados) |
| Servidor PORTALWIFI | `192.168.88.254` (reserva DHCP por MAC de la placa que va al router) |
| Red de invitados | VLAN 20, `10.99.0.0/21`, gateway `10.99.0.1`, pool `10.99.0.100-10.99.7.250`, arriendo 30 min, DNS = el router |
| Nombre del portal | DNS estático `wifi.portal → 192.168.88.254` |

Puntos que no son obvios (el detalle, en el `.rsc`):

- **Por qué 10.99 y no 10.20.** El DHCP de la oficina reparte una ruta para
  `10.20.0.0/24`: con ese rango el servidor contestaba a los invitados por la
  oficina y el portal no abría, sin dejar rastro. Antes de cambiar el rango,
  comprobar que nadie lo enrute ya. Y **no achicarlo** en una instalación
  andando: los teléfonos con dirección del rango viejo quedan sin respuesta.
- **La interfaz `vlan20-guest` va sobre el `bridge`, no sobre `ether2`**, y
  `ether2` sigue siendo puerto del bridge: el AP manda su gestión sin
  etiquetar y, sacándolo del bridge, el controlador deja de verlo.
- La tabla de VLANs se llena **antes** de activar `vlan-filtering`, y la VLAN 1
  va **sin** `tagged=bridge`.
- El servidor necesita una **ruta de vuelta** hacia `10.99.0.0/21` por
  `192.168.88.1`, y su placa hacia el router **sin gateway** (no debe salir a
  internet por el MikroTik). Lo revisa y corrige `portalwifi-red-wifi`
  (`Instalador-SUSE/MANUAL.md`, punto 9).

## Cómo se aplica

1. El router con la **configuración de fábrica** (bridge `bridge`, DHCP
   `defconf`, reglas `defconf: ...`). Si se reseteó sin configuración, el
   `.rsc` trae al final la sección "SI EL RESET NO DEJÓ LA CONFIGURACIÓN DE
   FÁBRICA" con los comandos a mano.
2. Respaldo: `/export file=backup-antes-de-portalwifi`.
3. Revisar los valores del principio del `.rsc` (IP y MAC del servidor, WAN).
4. Conectarse por `ether3`-`ether5` (no por `ether2`), con el AP
   desconectado para la primera prueba.
5. Winbox → Files → arrastrar `mikrotik-hex-s.rsc` → New Terminal:
   `/import mikrotik-hex-s.rsc`.

---

## Variante A — hEX S (instalado)

Es exactamente `Instalacion/mikrotik-hex-s.rsc`. No se copia acá para que no
haya dos versiones que puedan diferir.

El hEX S (RB760iGS) tiene **5 puertos Gigabit Ethernet** (`ether1`-`ether5`) y
**1 puerto SFP** (`sfp1`): `ether1` WAN, `ether2` AP, y en la LAN hoy hay dos
cables, el AP y el servidor.

---

## Variante B — RB3011UiAS-RM (si hace falta cambiar el router)

No hay script propio. Si se cambia el router, **partir del `.rsc` del hEX S**
y ajustar solo lo físico: los puertos que van en la VLAN 1
(`untagged=ether2,...,ether10,sfp1`), el nombre del equipo, y revisar los
límites de la tabla de conexiones según la RAM del equipo nuevo. La red de
invitados, la IP del servidor, el firewall, el DNS del portal y las colas de
velocidad quedan iguales.

> Cuando se migre, no es un simple "copiar y pegar": revisá el cableado
> físico real (qué queda en qué puerto). Las colas de velocidad no hace falta
> migrarlas: las repone el backend solo al arrancar o al guardar la
> velocidad en el panel.

---

## Qué pueden alcanzar los invitados en el servidor

Una sola regla de permiso, **antes** de los bloqueos (el orden importa en
RouterOS — se evalúa de arriba hacia abajo; al revés, el bloqueo de
192.168.0.0/16 se lleva puesto al portal sin ningún error visible):

```routeros
/ip firewall filter add chain=forward action=accept protocol=tcp \
    src-address=10.99.0.0/21 dst-address=192.168.88.254 dst-port=80,8880,8843 \
    place-before=[find comment="defconf: fasttrack"] \
    comment="invitados: SI llegan al portal cautivo y al controlador UniFi"
```

- **80**: el portal. En el servidor Apache tiene el 80, y la regla de iptables
  `portalwifi-redireccion-portal` desvía al 8085 de PORTALWIFI **solo** lo que
  llega al 80 desde 10.99.0.0/21. Para eso los teléfonos tienen que llegar
  con su dirección de invitados: **sin NAT** entre la red de invitados y el
  servidor.
- **8880 / 8843**: la redirección del portal del controlador UniFi (el AP
  manda primero al teléfono ahí, y el controlador lo reenvía a PORTALWIFI).
- **443 NO** (desde el 11-10-2026): el panel de administración solo se usa
  desde la red cableada. Tampoco 8443 (panel de UniFi).

Después vienen los tres bloqueos que cubren todo el espacio privado
(`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`): los invitados no llegan a
ninguna red de la empresa ni se ven entre ellos.

## Los invitados no pueden llegar a la administración (router ni UniFi) — solo los cableados

Requisito explícito: **solo los usuarios cableados pueden administrar el
MikroTik, el controlador UniFi o el panel de PORTALWIFI — los invitados de WiFi
no.** Queda así por dos motivos:

1. **Administración del propio router (Winbox/WebFig/API/SSH)**: la cadena
   `input` solo deja pasar DHCP y DNS desde la lista `GUEST` (la VLAN de
   invitados) hacia el router; lo demás lo descarta la regla de fábrica "drop
   all not coming from LAN".
2. **Panel de PORTALWIFI (443) y de UniFi (8443)**: la regla de arriba solo abre
   80, 8880 y 8843 hacia la IP **específica** del servidor; los bloqueos de
   redes privadas descartan todo lo demás.

3. **Endurecimiento (auditoría A3).** Además del firewall de
   IPv4:
   - **IPv6 apagado** (`/ipv6 settings set disable-ipv6=yes`). No tenía
     filtro, y el router tenía direcciones IPv6 en la VLAN de invitados y en
     `ether1`: por ahí se llegaba a la administración sin pasar por el
     firewall. Nada del sistema usa IPv6.
   - **MAC-Winbox, MAC-Telnet y el descubrimiento de vecinos** solo en la
     lista `ADMIN-LAN` (el bridge de la LAN). Desde el WiFi ya no se ve el
     router en Winbox ni se entra por MAC.
   - **Servicios:** `www` (la API REST que usa PORTALWIFI), `ssh` y `winbox`
     solo desde `192.168.88.0/24`. Apagados: telnet, ftp, api, api-ssl,
     www-ssl, reverse-proxy y bandwidth-server.
   - **NTP** encendido con `pool.ntp.org` (auditoría B13).
   - La contraseña de `admin`: conviene que sea fuerte.

   Los comandos están al final de `Instalacion/mikrotik-hex-s.rsc`.

**Cómo se entra al router desde ahora:** por cable en ether3, ether4 o
ether5, con Winbox (por IP `192.168.88.1` o por MAC, pestaña *Neighbors*), o
desde el servidor. Desde el WiFi de invitados, desde `ether1` o desde la red
de la oficina, no.

**Para volver atrás:** antes de aplicar, guardar un respaldo en el router
(`/system backup save name=antes-a3 dont-encrypt=yes`); se restaura en *Files →
Restore*, desde una PC por cable.

**Para confirmarlo en la práctica**, desde un teléfono en la red de invitados:
`https://192.168.88.1`, `https://192.168.88.254` y
`https://192.168.88.254:8443` tienen que fallar. Desde una PC cableada, las
tres funcionan (UniFi, por `/manage/default/dashboard`).

## Nombre del portal (wifi.portal)

Los invitados usan al router como DNS (`allow-remote-requests=yes`), y el
router tiene la entrada estática `wifi.portal → 192.168.88.254`. Con eso,
UniFi ("Usar nombre de host" en el Guest Hotspot) redirige al nombre y la
barra del teléfono no muestra la IP. **Sin la entrada DNS, encender ese ajuste
en UniFi rompe el portal en silencio.** Comprobar desde el servidor:

```bash
dig +short @192.168.88.1 wifi.portal     # tiene que dar 192.168.88.254
```

Detalle y cómo volver atrás: `Instalador-SUSE/MANUAL.md`, punto 9, *Mostrar un
nombre en vez de la IP en el teléfono*.

## Límite de velocidad

No se configura a mano en el router: lo hace el backend de PORTALWIFI por la
API REST (`MIKROTIK_URL=http://192.168.88.1`, usuario y contraseña en el
`.env`), con la velocidad que se elige en el panel. Crea:

```
/queue type    portalwifi-subida / portalwifi-bajada   (pcq)
/queue simple  "PORTALWIFI invitados"   comentario PORTALWIFI:base
/queue simple  "PORTALWIFI <mac>"       comentario PORTALWIFI:mac=...
```

Todo lo que lleva el comentario `PORTALWIFI:` lo maneja el backend: **no
editarlo a mano**, se pisa en la próxima sincronización. Si el router se
resetea, las colas las repone el backend solo. El backend también usa la API
para vigilar los cortes del proveedor en `ether1` (1.13.0).

## Verificación una vez tengas el equipo conectado

La lista completa, en orden, está al final del `.rsc`. Lo esencial:

```routeros
/ip address print                              # 192.168.88.1 (bridge) y 10.99.0.1 (vlan20-guest)
/interface vlan print                          # vlan20-guest sobre "bridge", NO sobre "ether2"
/ip firewall filter print where chain=forward  # el permiso al portal ANTES de los tres bloqueos
/ip dns static print                           # wifi.portal -> 192.168.88.254
/ip dhcp-server lease print                    # leases de dhcp-guest (teléfonos) y del servidor
/ip firewall filter print stats where chain=forward   # qué regla toca cada paquete
```

Si el permiso al portal está en cero mientras los bloqueos suben, el orden
quedó mal. Si en el *Log* dejan de aparecer las líneas `dhcp-guest assigned`
con el servidor en verde, el AP dejó de pasar el tráfico del WiFi (MANUAL,
punto 9).

Desde un teléfono conectado a la red de invitados: recibe una IP `10.99.x.x`,
se le abre el portal solo, y no puede abrir el router ni el panel. Desde el
servidor: `portalwifi-red-wifi revisar` y `scripts/validar-portal.sh`.

## Capacidad

| Capa | Estado | Detalle |
|---|---|---|
| DHCP de invitados | ✅ | `/21` (2046 direcciones) a propósito: un teléfono que se va sigue ocupando su dirección hasta que vence el arriendo (30 min). |
| Tabla de conexiones (hEX S) | ✅ | `tcp-established-timeout=1h`, `udp-timeout=30s`: de fábrica las TCP establecidas duran un día y la tabla se llena de conexiones muertas. |
| **Router hEX S** | ⚠ **Es el techo** | Dos núcleos a 880 MHz, 256 MB. Cómodo 300-400 dispositivos, al límite 600-700, techo ~800-900. Configuración dimensionada para 500. Para más de 700 hay que cambiar el router (RB5009 o RB3011); agregar APs no mueve este techo. |
| Pool de Postgres / rate limiting del backend | ✅ | Ver `docs/produccion.md`, sección "Capacidad" — el tráfico de navegación de los clientes **no pasa por el backend**, solo el registro inicial. |
| AP(s) WiFi | En curso | Principal: U7 Pro (desde el 02-10-2026). Desde la 1.14.0 se suman APs a la malla desde el panel (Configuración → Puntos de acceso). Más APs = más cobertura y más gente asociada, no más capacidad del router. |
