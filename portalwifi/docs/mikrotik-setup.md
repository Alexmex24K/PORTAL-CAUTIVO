# Configuración de MikroTik (RouterOS)

> **La configuración vigente es `Instalacion/mikrotik-hex-s.rsc`** (va en el paquete de instalación). Este documento explica el diseño; sus ejemplos de red interna (`10.10.0.x`) son de una versión anterior: la red interna real es la del MikroTik (`192.168.88.0/24`, servidor en `192.168.88.254`) y la de invitados `10.99.0.0/21`. Ante cualquier diferencia, manda el `.rsc`.

**Estado: sin probar contra hardware real todavía.** Hay dos equipos en juego:

- **hEX S (RB760iGS)** — el que vas a usar ahora para las pruebas.
- **RB3011UiAS-RM** — el equipo final que va a quedar instalado en producción.

Ambos corren RouterOS y la lógica (VLANs, firewall, NAT) es idéntica — lo
único que cambia entre uno y otro son los **puertos físicos disponibles**
(el hEX S tiene 5 Ethernet + 1 SFP; el RB3011 tiene 10 Ethernet + 1 SFP). Por
eso esta guía tiene una sección de conceptos compartida y después **dos
variantes del script**, una por equipo — probá y validá todo en el hEX S
primero, y cuando pases al RB3011 real usá la Variante B (vas a tener más
puertos libres para repartir).

## Rol del router en esta arquitectura (aplica a los dos equipos)

Con la decisión de arquitectura que tomamos (UniFi maneja el Portal Cautivo vía
"Portal Externo"), el router **no necesita saber nada sobre cédulas, teléfonos
ni el backend** — su trabajo es el de siempre: ser el router/gateway de la
tienda:

- Routing + NAT hacia internet (WAN).
- DHCP para las redes internas.
- Firewall básico.
- Separar la red de invitados con VLAN, entregándosela "en bandeja" al AP de
  UniFi por un puerto trunk.

UniFi (controlador + APs) es quien intercepta al cliente no autenticado y lo
redirige al portal cautivo (`https://tu-dominio-o-ip/portal/`), donde el
cliente se registra con cédula + teléfono. El router solo necesita que esa
VLAN/red pueda:
1. Salir a internet (NAT) — para cuando el cliente ya se registró y tiene
   sesión activa.
2. Llegar al servidor donde corre `portalwifi` (Docker) — para que la
   página del portal cargue y pueda llamar a la API, **incluso antes de que
   el cliente esté registrado**. Si el servidor Docker está en la misma red
   que management/POS, esto ya funciona solo. Si lo separás en otra VLAN, hay
   que permitirlo explícitamente (ver sección de firewall más abajo).

## Supuestos comunes a ambas variantes

- VLAN 20 = red de invitados (WiFi), rango `10.99.0.0/21` (~2000 direcciones —
  ver la sección "Capacidad para 1000+ clientes" más abajo, un `/24` común
  (254 direcciones) no alcanza).
- Red interna (POS/servidor): `10.10.0.0/24` (bridge normal, sin VLAN).
- `ether1` = WAN, por DHCP client (si tu ISP usa PPPoE en vez de entregar IP
  por DHCP, avisame para ajustar esa parte del script).
- `ether2` = trunk hacia el AP de UniFi (lleva la VLAN de invitados taggeada).

Ajustá los rangos IP a lo que realmente tengas. Si el router ya tiene algo
configurado, no pises nada sin revisar primero `/export` de la configuración
actual.

---

## Variante A — hEX S (para las pruebas ahora)

El hEX S (RB760iGS) tiene **5 puertos Gigabit Ethernet** (`ether1`-`ether5`) y
**1 puerto SFP** (`sfp1`). Con solo 3 puertos libres después de WAN y el
trunk de UniFi, `ether3`-`ether5` van a ser el **uplink hacia un switch**
(para las cajas POS, oficina, y el servidor Docker), no cada cosa conectada
directo al router — con tan pocos puertos, un switch downstream no es
opcional para probar con varios dispositivos a la vez.

```routeros
# ---- Identidad ----
/system identity set name="hEX-S-la empresa-PRUEBAS"

# ---- WAN ----
/interface ethernet set [ find default-name=ether1 ] comment="WAN"
/ip dhcp-client add interface=ether1 disabled=no

# ---- Bridge para la red interna (POS, oficina, servidor Docker) ----
/interface bridge add name=bridge-lan
/interface bridge port add bridge=bridge-lan interface=ether3
/interface bridge port add bridge=bridge-lan interface=ether4
/interface bridge port add bridge=bridge-lan interface=ether5
/ip address add address=10.10.0.1/24 interface=bridge-lan
/ip pool add name=pool-lan ranges=10.10.0.100-10.10.0.200
/ip dhcp-server add name=dhcp-lan interface=bridge-lan address-pool=pool-lan disabled=no
/ip dhcp-server network add address=10.10.0.0/24 gateway=10.10.0.1 dns-server=1.1.1.1,8.8.8.8

# ---- VLAN de invitados (WiFi), entregada por trunk al AP de UniFi ----
# /21 en vez de /24: ~2000 direcciones, para tener margen sobre 1000+ clientes
/interface vlan add name=vlan20-guest interface=ether2 vlan-id=20
/ip address add address=10.99.0.1/21 interface=vlan20-guest
/ip pool add name=pool-guest ranges=10.99.0.10-10.99.7.250
/ip dhcp-server add name=dhcp-guest interface=vlan20-guest address-pool=pool-guest lease-time=1h disabled=no
/ip dhcp-server network add address=10.99.0.0/21 gateway=10.99.0.1 dns-server=1.1.1.1,8.8.8.8

# ---- NAT (salida a internet para ambas redes) ----
/ip firewall nat add chain=srcnat out-interface=ether1 action=masquerade

# ---- Firewall básico ----
/ip firewall filter add chain=input connection-state=established,related action=accept
/ip firewall filter add chain=input connection-state=invalid action=drop
/ip firewall filter add chain=input in-interface=ether1 action=drop comment="bloquea acceso a admin desde WAN"

# ---- Invitados: NUNCA administración del router, solo lo mínimo para que la red funcione ----
# Sin esto, los invitados quedarían con Winbox/WebFig/API/SSH del router
# abiertos — solo los usuarios cableados (red interna) deben poder administrar.
/ip firewall filter add chain=input in-interface=vlan20-guest protocol=udp dst-port=67 \
    action=accept comment="invitados: permitir DHCP hacia el router"
/ip firewall filter add chain=input in-interface=vlan20-guest protocol=udp dst-port=53 \
    dst-address=10.99.0.1 action=accept comment="invitados: permitir DNS (UDP) hacia el router"
/ip firewall filter add chain=input in-interface=vlan20-guest protocol=tcp dst-port=53 \
    dst-address=10.99.0.1 action=accept comment="invitados: permitir DNS (TCP) hacia el router"
/ip firewall filter add chain=input in-interface=vlan20-guest action=drop \
    comment="invitados: bloquear todo lo demás hacia el router (Winbox/WebFig/API/SSH)"

/ip firewall filter add chain=forward connection-state=established,related action=accept
/ip firewall filter add chain=forward connection-state=invalid action=drop
/ip firewall filter add chain=forward src-address=10.99.0.0/21 dst-address=10.10.0.0/24 action=drop \
    comment="invitados no acceden a la red interna, salvo excepciones explícitas abajo"
```

**Nota de capacidad**: el hEX S es un equipo chico (CPU/RAM limitados) — sirve
para validar que la lógica de VLAN/firewall funciona, pero **no lo uses para
probar carga real con cientos de clientes simultáneos**. Para eso, la prueba
de verdad es contra el RB3011 (Variante B) — ver la sección "Capacidad para
1000+ clientes" al final de este documento.

---

## Variante B — RB3011UiAS-RM (equipo final de producción)

El RB3011 tiene **10 puertos Gigabit Ethernet** (`ether1`-`ether10`) y 1 SFP —
bastante más margen que el hEX S. Acá sí alcanza para repartir puertos sin
depender tanto de un switch (aunque para 60+ cajas POS igual vas a necesitar
uno; `ether3`-`ether10` es el uplink hacia esa red, no 8 cajas conectadas
directo).

```routeros
# ---- Identidad ----
/system identity set name="RB3011-la empresa"

# ---- WAN ----
/interface ethernet set [ find default-name=ether1 ] comment="WAN"
/ip dhcp-client add interface=ether1 disabled=no

# ---- Bridge para la red interna (POS, oficina, servidor Docker) ----
/interface bridge add name=bridge-lan
/interface bridge port add bridge=bridge-lan interface=ether3
/interface bridge port add bridge=bridge-lan interface=ether4
/interface bridge port add bridge=bridge-lan interface=ether5
/interface bridge port add bridge=bridge-lan interface=ether6
/interface bridge port add bridge=bridge-lan interface=ether7
/interface bridge port add bridge=bridge-lan interface=ether8
/interface bridge port add bridge=bridge-lan interface=ether9
/interface bridge port add bridge=bridge-lan interface=ether10
/ip address add address=10.10.0.1/24 interface=bridge-lan
/ip pool add name=pool-lan ranges=10.10.0.100-10.10.0.200
/ip dhcp-server add name=dhcp-lan interface=bridge-lan address-pool=pool-lan disabled=no
/ip dhcp-server network add address=10.10.0.0/24 gateway=10.10.0.1 dns-server=1.1.1.1,8.8.8.8

# ---- VLAN de invitados (WiFi), entregada por trunk al AP de UniFi ----
# /21 en vez de /24: ~2000 direcciones, para tener margen sobre 1000+ clientes
/interface vlan add name=vlan20-guest interface=ether2 vlan-id=20
/ip address add address=10.99.0.1/21 interface=vlan20-guest
/ip pool add name=pool-guest ranges=10.99.0.10-10.99.7.250
/ip dhcp-server add name=dhcp-guest interface=vlan20-guest address-pool=pool-guest lease-time=1h disabled=no
/ip dhcp-server network add address=10.99.0.0/21 gateway=10.99.0.1 dns-server=1.1.1.1,8.8.8.8

# ---- NAT (salida a internet para ambas redes) ----
/ip firewall nat add chain=srcnat out-interface=ether1 action=masquerade

# ---- Firewall básico ----
/ip firewall filter add chain=input connection-state=established,related action=accept
/ip firewall filter add chain=input connection-state=invalid action=drop
/ip firewall filter add chain=input in-interface=ether1 action=drop comment="bloquea acceso a admin desde WAN"

# ---- Invitados: NUNCA administración del router, solo lo mínimo para que la red funcione ----
# Sin esto, los invitados quedarían con Winbox/WebFig/API/SSH del router
# abiertos — solo los usuarios cableados (red interna) deben poder administrar.
/ip firewall filter add chain=input in-interface=vlan20-guest protocol=udp dst-port=67 \
    action=accept comment="invitados: permitir DHCP hacia el router"
/ip firewall filter add chain=input in-interface=vlan20-guest protocol=udp dst-port=53 \
    dst-address=10.99.0.1 action=accept comment="invitados: permitir DNS (UDP) hacia el router"
/ip firewall filter add chain=input in-interface=vlan20-guest protocol=tcp dst-port=53 \
    dst-address=10.99.0.1 action=accept comment="invitados: permitir DNS (TCP) hacia el router"
/ip firewall filter add chain=input in-interface=vlan20-guest action=drop \
    comment="invitados: bloquear todo lo demás hacia el router (Winbox/WebFig/API/SSH)"

/ip firewall filter add chain=forward connection-state=established,related action=accept
/ip firewall filter add chain=forward connection-state=invalid action=drop
/ip firewall filter add chain=forward src-address=10.99.0.0/21 dst-address=10.10.0.0/24 action=drop \
    comment="invitados no acceden a la red interna, salvo excepciones explícitas abajo"

# ---- Capacidad: subí el límite de la tabla de conexiones rastreadas ----
# Por defecto RouterOS lo autoajusta según la RAM del equipo. Con 1000+
# clientes navegando (cada uno con decenas de conexiones simultáneas —
# pestañas, apps, anuncios, etc.), conviene fijarlo explícito y generoso
# (necesita auto-max-entries=no para que el valor manual no se pise solo):
/ip firewall connection tracking set auto-max-entries=no max-entries=524288
```
Confirmá el valor real aplicado con `/ip firewall connection tracking print`
una vez tengas el RB3011 conectado — el máximo absoluto de RouterOS es
1048576 (2^20), y el límite práctico depende de la RAM del equipo.

> Cuando migres de las pruebas (hEX S) al equipo final (RB3011), no es un
> simple "copiar y pegar" de la config: revisá cableado físico real (qué
> queda en qué puerto), y si el hEX S quedó con datos de prueba en el switch
> de invitados (leases DHCP, etc.) no hace falta migrar nada de eso — el
> RB3011 arranca de cero con el script de la Variante B.

---

## Si el servidor Docker queda en la red interna (10.10.0.0/24)

Aplica igual para las dos variantes. Los invitados (10.99.0.0/21) necesitan
llegar SOLO al servidor, SOLO por los puertos que usa el portal (443 para
HTTPS+WebSocket; 80 solo para el redirect inicial). Agregá esta regla
**antes** de la regla de bloqueo general de arriba (el orden importa en
RouterOS — se evalúa de arriba hacia abajo):

```routeros
# Reemplazá 10.10.0.50 por la IP real del servidor Docker
/ip firewall filter add chain=forward src-address=10.99.0.0/21 dst-address=10.10.0.50 \
    dst-port=80,443 protocol=tcp action=accept place-before=[find comment="invitados no acceden a la red interna, salvo excepciones explícitas abajo"] \
    comment="invitados SI pueden llegar al portal cautivo"
```

## Los invitados no pueden llegar a la administración (router ni UniFi) — solo los cableados

Requisito explícito: **solo los usuarios cableados (red interna) pueden
administrar el MikroTik o el controlador UniFi — los invitados de WiFi no.**
Con las reglas de este documento, ya queda así por dos motivos distintos:

1. **Administración del propio router (Winbox/WebFig/API/SSH)**: el bloque
   de firewall de la sección "Invitados: NUNCA administración del router"
   (arriba, en cada variante) es explícito — solo deja pasar DHCP y DNS
   desde la VLAN de invitados hacia el router, y bloquea todo lo demás.
2. **Panel del controlador UniFi**: si el controlador corre en la red
   interna (ej. en el mismo servidor Docker o en otro equipo de
   `10.10.0.0/24`), la regla de arriba ("invitados SI pueden llegar al
   portal cautivo") solo abre el puerto 80/443 hacia la IP **específica**
   del servidor del portal — nunca abre el resto de la red interna ni otros
   puertos (como el 8443 típico del panel de UniFi). La regla general
   ("invitados no acceden a la red interna") bloquea todo lo demás,
   incluyendo el panel de UniFi esté donde esté.

**Para confirmarlo en la práctica** una vez tengas un dispositivo conectado
a la VLAN de invitados: probá abrir `https://192.168.88.1` (o la IP que
tenga el router) y el panel del controlador UniFi desde ese dispositivo —
las dos cosas deberían fallar. Desde un dispositivo cableado (red interna),
ambas deberían funcionar normalmente.

## Verificación una vez tengas el equipo conectado

```routeros
/interface print                      # confirmar que las interfaces existen (ether1-ether5 en hEX S, ether1-ether10 en RB3011)
/ip address print                      # confirmar las IPs asignadas
/ip dhcp-server lease print            # ver clientes conectados y sus IPs
/ip firewall filter print stats        # ver qué reglas están bloqueando/aceptando tráfico real
/ping 10.10.0.50 src-address=10.99.0.1 # desde el router, probar que la VLAN de invitados llega al servidor
```

Desde un dispositivo conectado a la VLAN de invitados, probá:
```bash
curl -vk https://10.10.0.50/api/health
```
Si eso responde `{"status":"ok",...}`, el camino de red está bien armado — lo
que falte después es la configuración de UniFi (ver `unifi-setup.md`).

## Capacidad para 1000+ clientes simultáneos

Auditoría completa (agosto 2026) de qué aguanta y qué no a esa escala:

| Capa | Estado | Detalle |
|---|---|---|
| DHCP de invitados | ✅ Corregido | Pasó de `/24` (254 direcciones — no alcanzaba) a `/21` (~2000), en ambas variantes de este documento. |
| Tabla de conexiones rastreadas (RB3011) | ✅ Corregido | Fijada explícita en 524288 entradas (ver Variante B) — 1000 clientes navegando en simultáneo generan fácilmente 10.000-50.000 conexiones rastreadas; el valor por defecto autoajustado según RAM debería alcanzar igual, pero fijarlo explícito quita la duda. |
| Pool de Postgres / rate limiting del backend | ✅ Revisado | Ver `docs/produccion.md`, sección "Capacidad" — el tráfico de navegación de los clientes **no pasa por el backend**, solo el registro inicial. |
| **AP(s) WiFi (UniFi U7)** | ❌ **Sin resolver — depende de hardware, no de configuración** | Un solo AP U7 soporta, según ficha técnica de Ubiquiti, entre ~300 (U7 Pro) y ~500 (U7 Pro Max) clientes concurrentes **en el mejor de los casos** — en un local real con paredes/interferencia, bastante menos. Para 1000+ clientes reales y estables **hacés falta varios APs** (probablemente 3 o más, según tamaño y forma del local), no ajustable por software. Esto es una decisión de compra/instalación, no algo que yo pueda resolver en el código. |

**Sin resolver, necesita tu decisión**: ¿cuántos AP U7 vas a instalar, y de qué
modelo exacto (U7 Pro / U7 Pro Max / etc.)? Con esa info puedo calcular si el
número de APs planeados alcanza para 1000+ clientes reales, y ajustar la
segmentación de VLAN/roaming si hace falta más de un AP en el mismo SSID.
