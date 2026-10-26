# =====================================================================
# PORTALWIFI — configuración del router MikroTik hEX S
# =====================================================================
#
# Deja el router listo para el sistema: red de invitados aislada en su propia
# VLAN, portal cautivo alcanzable, y todo lo demás cerrado.
#
# Dimensionado para 500 invitados conectados a la vez, que es lo que este
# equipo sostiene con holgura. Ver la sección "LÍMITES" al final.
#
#
# ANTES DE APLICARLO
# ------------------
#
#   1. El router tiene que estar con la CONFIGURACIÓN DE FÁBRICA puesta
#      (bridge "bridge", servidor DHCP "defconf", reglas "defconf: ...").
#      Si se reseteó con "No Default Configuration", este script no sirve:
#      da por sentados objetos que no existirían.
#
#   2. Hacer el respaldo:
#          /export file=backup-antes-de-portalwifi
#      Para volver atrás:
#          /import backup-antes-de-portalwifi.rsc
#
#   3. Conectarse por ether3, ether4 o ether5 — NO por ether2, que es el
#      puerto que este script reconfigura para el punto de acceso.
#
#   4. Tener el AP DESCONECTADO de ether2 durante la primera prueba. Si algo
#      queda mal en el filtrado de VLAN se nota limpio, sin un AP en el medio
#      confundiendo el diagnóstico.
#
#
# CÓMO SE APLICA
# --------------
#
#   Winbox -> Files -> arrastrar este archivo -> luego en New Terminal:
#       /import mikrotik-hex-s.rsc
#
#   El /import va mostrando cada comando con su resultado. Si alguno falla se
#   ve, en vez de perderse entre la salida como pasa al pegar a mano.
# =====================================================================


# ---------------------------------------------------------------------
# VALORES A REVISAR — es lo único que cambia entre instalaciones
# ---------------------------------------------------------------------
:local ipServidor       "192.168.88.254"
# CAMBIAR: la MAC de la placa del servidor que va conectada al MikroTik.
:local macServidor      "AA:BB:CC:DD:EE:FF"
# POR QUÉ 10.99 Y NO UN RANGO MÁS "NATURAL"
#
# El rango de invitados no puede chocar con NINGUNA red que la empresa ya use
# o enrute, y eso incluye las rutas que el DHCP de la oficina reparte solo.
#
# Con 10.20.0.0/21 pasó exactamente eso: el DHCP corporativo entregaba una ruta
# para 10.20.0.0/24 apuntando a la red de la oficina. El servidor recibía el
# paquete del invitado y le contestaba POR LA OFICINA, así que la respuesta no
# volvía nunca. El teléfono repetía el SYN sin recibir nada: el portal no abría
# y en el servidor no quedaba registro, porque sin apretón de manos TCP no hay
# petición HTTP que registrar.
#
# Antes de cambiar este valor, comprobá en el servidor que nadie enrute ya ese
# rango:   Get-NetRoute | Where-Object DestinationPrefix -like "10.99.*"
:local redInvitados     "10.99.0.0/21"
:local gatewayInvitados "10.99.0.1"
:local poolInvitados    "10.99.0.100-10.99.7.250"
:local nombrePortal     "wifi.portal"

# La WAN: poner "fija" o "dhcp".
:local modoWan          "fija"
:local ipWan            "192.168.1.19/24"
:local gatewayWan       "192.168.1.1"


# ---------------------------------------------------------------------
# 1. Salida a internet
# ---------------------------------------------------------------------
# allow-remote-requests=yes NO es opcional: sin eso el router no contesta
# consultas DNS, y los invitados lo tienen como su único servidor de nombres.
# Es también lo que hace funcionar el nombre del portal (sección 6).
:if ($modoWan = "fija") do={
    /ip dhcp-client remove [find interface=ether1]
    /ip address add address=$ipWan interface=ether1 comment="WAN fija"
    /ip route add dst-address=0.0.0.0/0 gateway=$gatewayWan comment="WAN: salida a internet"
}
/ip dns set servers=8.8.8.8,1.1.1.1 allow-remote-requests=yes


# ---------------------------------------------------------------------
# 2. Reserva de IP para el servidor
# ---------------------------------------------------------------------
# El sistema entero apunta a esa dirección: el certificado HTTPS, el portal
# externo de UniFi y el .env del backend. No puede cambiar.
#
# La MAC tiene que ser la de la tarjeta conectada a ESTE router. Si el
# servidor tiene varias placas de red, es un error fácil de cometer y difícil
# de ver: la reserva queda apuntando a una tarjeta que nunca va a pedir la
# dirección, y de paso la deja tomada para nadie.
/ip dhcp-server lease add address=$ipServidor mac-address=$macServidor \
    server=defconf comment="Servidor PORTALWIFI"


# ---------------------------------------------------------------------
# 3. VLANs del bridge
# ---------------------------------------------------------------------
# La tabla se llena ANTES de activar el filtrado. Al revés, el router se queda
# sin saber qué hacer con su propio tráfico y la conexión se corta.
#
# La VLAN 1 va SIN "tagged=bridge". Ponerlo ahí hace que el router trate su
# tráfico nativo de LAN como etiquetado, y los puertos cableados quedan
# intermitentes — una falla que aparece y desaparece, difícil de atribuir.
#
# La VLAN 20 sí lo necesita: tiene una interfaz propia que debe recibir ese
# tráfico.
/interface bridge vlan add bridge=bridge vlan-ids=1 \
    untagged=ether2,ether3,ether4,ether5,sfp1 \
    comment="VLAN 1 gestion/LAN"

/interface bridge vlan add bridge=bridge vlan-ids=20 \
    tagged=bridge,ether2 \
    comment="VLAN 20 invitados"

/interface bridge set bridge vlan-filtering=yes


# ---------------------------------------------------------------------
# 4. Red de invitados
# ---------------------------------------------------------------------
# La interfaz VLAN va sobre el BRIDGE, no sobre ether2.
#
# ether2 sigue siendo puerto del bridge además de llevar la VLAN 20 etiquetada:
# el AP manda su tráfico de gestión SIN etiquetar, y cuando se lo sacó del
# bridge el controlador dejó de verlo por completo.
#
# El arriendo de 30 minutos coincide con la duración de la sesión: una
# dirección que se libera antes es una dirección disponible para el siguiente.
/interface vlan add name=vlan20-guest interface=bridge vlan-id=20

/ip address add address="$gatewayInvitados/21" interface=vlan20-guest

/ip pool add name=pool-guest ranges=$poolInvitados
/ip dhcp-server add address-pool=pool-guest interface=vlan20-guest \
    lease-time=30m name=dhcp-guest disabled=no
/ip dhcp-server network add address=$redInvitados gateway=$gatewayInvitados \
    dns-server=$gatewayInvitados


# ---------------------------------------------------------------------
# 5. Firewall
# ---------------------------------------------------------------------
# 5a. Los invitados no entran a la administración del router.
#
# La regla de fábrica "drop all not coming from LAN" ya bloquea todo lo que
# venga de fuera de la lista LAN, incluida esta VLAN. Eso es lo buscado, pero
# de paso les rompe el DHCP y el DNS, que también van dirigidos al router.
# Por eso una lista aparte con dos excepciones puntuales.
/interface list add name=GUEST
/interface list member add interface=vlan20-guest list=GUEST

/ip firewall filter add chain=input in-interface-list=GUEST protocol=udp dst-port=67 \
    action=accept place-before=[find comment="defconf: drop all not coming from LAN"] \
    comment="invitados: permitir DHCP hacia el router"
/ip firewall filter add chain=input in-interface-list=GUEST protocol=udp dst-port=53 \
    dst-address=$gatewayInvitados action=accept \
    place-before=[find comment="defconf: drop all not coming from LAN"] \
    comment="invitados: permitir DNS (UDP) hacia el router"
/ip firewall filter add chain=input in-interface-list=GUEST protocol=tcp dst-port=53 \
    dst-address=$gatewayInvitados action=accept \
    place-before=[find comment="defconf: drop all not coming from LAN"] \
    comment="invitados: permitir DNS (TCP) hacia el router"

# 5b. A dónde pueden ir los invitados.
#
# EL ORDEN DE ESTAS CUATRO REGLAS ES LO QUE LAS HACE FUNCIONAR. Primero el
# permiso al portal, después los bloqueos. Al revés, el bloqueo de
# 192.168.0.0/16 se lleva puesto al propio portal y los invitados no pueden
# registrarse — sin ningún error visible, porque el paquete se descarta en el
# router y no queda rastro en el servidor.
#
# El place-before apunta siempre a la regla de fasttrack, así que cada una se
# inserta justo antes y quedan en el orden en que se agregan acá.
#
# Puertos: 80 es el portal; 8880 y 8843 los de guest-hotspot del controlador
# UniFi. El 443 (panel de administración) NO: el panel solo desde la red
# cableada.
/ip firewall filter add chain=forward action=accept protocol=tcp \
    src-address=$redInvitados dst-address=$ipServidor dst-port=80,8880,8843 \
    place-before=[find comment="defconf: fasttrack"] \
    comment="invitados: SI llegan al portal cautivo y al controlador UniFi"

# Los tres bloqueos cubren TODO el espacio de direcciones privadas. Bloquear
# solo la red local dejaba a los invitados llegando a cualquier otra red de la
# empresa alcanzable por la WAN. El de 10/8 además impide que se vean entre
# ellos, y deja fuera el panel de UniFi (puerto 11443, que no está permitido).
/ip firewall filter add chain=forward action=drop src-address=$redInvitados \
    dst-address=10.0.0.0/8 place-before=[find comment="defconf: fasttrack"] \
    comment="invitados: NO acceden a redes privadas (10/8)"
/ip firewall filter add chain=forward action=drop src-address=$redInvitados \
    dst-address=172.16.0.0/12 place-before=[find comment="defconf: fasttrack"] \
    comment="invitados: NO acceden a redes privadas (172.16/12)"
/ip firewall filter add chain=forward action=drop src-address=$redInvitados \
    dst-address=192.168.0.0/16 place-before=[find comment="defconf: fasttrack"] \
    comment="invitados: NO acceden a redes privadas (192.168/16)"


# ---------------------------------------------------------------------
# 6. Nombre del portal
# ---------------------------------------------------------------------
# Hace que el nombre resuelva a la IP del servidor DENTRO de la red de
# invitados, que usan al router como DNS.
#
# Es lo que permite que UniFi redirija a un NOMBRE en vez de a una IP, para
# que el navegador del portal cautivo muestre "wifi.portal" y no la
# dirección numérica.
#
# Sin esta entrada, activar "usar nombre de host" en UniFi rompe el portal por
# completo y en silencio: el teléfono no resuelve el nombre, no llega a ningún
# lado, y no queda rastro en ningún log.
/ip dns static add name=$nombrePortal address=$ipServidor \
    comment="Portal cautivo PORTALWIFI"


# ---------------------------------------------------------------------
# 7. Ajustes para carga
# ---------------------------------------------------------------------
# El router guarda una entrada por cada conexión que atraviesa NAT, y de
# fábrica mantiene las TCP establecidas UN DÍA ENTERO. Con 500 clientes eso
# llena la tabla de conexiones muertas hasta que empieza a rechazar las
# nuevas: los teléfonos "tienen WiFi" pero las páginas no cargan, que es un
# síntoma que no apunta para nada al router.
/ip firewall connection tracking set tcp-established-timeout=1h udp-timeout=30s

/system identity set name=hEX-S-la empresa


# =====================================================================
# VERIFICACIÓN — en este orden, sin saltear
# =====================================================================
#
#  Con el AP TODAVÍA DESCONECTADO de ether2:
#
#   1. /ping 8.8.8.8
#      Dejarlo correr 15-20 segundos, no dos o tres paquetes. Las fallas de
#      VLAN mal armada son intermitentes y con tres pings parecen no existir.
#
#   2. /ip address print
#      Tienen que estar 192.168.88.1 (bridge) y 10.99.0.1 (vlan20-guest).
#
#   3. /interface vlan print
#      vlan20-guest tiene que estar sobre "bridge", NO sobre "ether2".
#
#  Conectar el AP a ether2 y seguir:
#
#   4. /ping 8.8.8.8 otros 20 segundos, ahora con el AP conectado.
#
#   5. /ip firewall filter print where chain=forward
#      El permiso al portal tiene que aparecer ANTES de los tres bloqueos.
#
#   6. /ip dns static print
#      Tiene que estar el nombre del portal apuntando al servidor.
#
#  Desde un teléfono conectado a la red de invitados:
#
#   7. Recibe una IP 10.99.0.1xx o 10.99.1-7.x
#   8. Se le abre el portal solo
#   9. NO puede abrir 192.168.88.1 (el router)
#  10. NO puede abrir ninguna otra red privada de la empresa
#
#  Si algo no cierra:
#      /ip firewall filter print stats where chain=forward
#  Los contadores dicen qué regla está tocando cada paquete. Si el permiso al
#  portal está en cero mientras los bloqueos suben, el orden quedó mal.
#
#
# =====================================================================
# LÍMITES DE ESTE ROUTER
# =====================================================================
#
# El hEX S (RB760iGS) tiene dos núcleos a 880 MHz y 256 MB de RAM. El NAT
# hacia internet es trabajo de CPU: el chip switch acelera el puenteo dentro
# de la VLAN, no el enrutado.
#
#   Cómodo                    300 - 400 dispositivos
#   Al límite, con lentitud   600 - 700
#   Techo por tabla de conexiones  ~800 - 900
#
# Esta configuración está dimensionada para 500. La red /21 da 2046
# direcciones, muy por encima de lo necesario, y a propósito por dos motivos.
#
# Uno: un teléfono que se va sigue ocupando su dirección hasta que vence el
# arriendo, así que hacen falta bastantes más direcciones que usuarios
# simultáneos.
#
# Dos, y más importante: ACHICAR esta red después, en una instalación que ya
# está andando, rompe a todos los dispositivos que tengan una dirección fuera
# del rango nuevo. Y lo hace de una forma que cuesta diagnosticar: sus
# peticiones SÍ llegan al servidor —están en el mismo segmento físico— y
# quedan registradas en los logs, pero las respuestas ya no se pueden enrutar
# de vuelta. Desde el servidor se ve todo funcionando mientras el teléfono no
# recibe nada.
#
# Pasó de verdad, y durante días se interpretó como un problema de iOS: los
# afectados eran simplemente los que conservaban una dirección del rango
# anterior, sin importar el sistema operativo.
#
# Agregar más puntos de acceso mejora la COBERTURA y cuánta gente puede
# asociarse sin pelearse por el aire — que es un problema real y lo resuelven.
# Pero todo el tráfico pasa igual por este router: el techo de arriba no se
# mueve por poner más antenas.
#
# Si en algún momento hacen falta más de 700 dispositivos simultáneos, hay que
# cambiar el router (un RB5009 o un RB3011), no agregar AP.
# =====================================================================

# =====================================================================
# LIMITE DE VELOCIDAD DE LOS INVITADOS
# =====================================================================
#
# NO se configura aca. Lo hace solo el sistema PORTALWIFI, desde el panel.
#
# POR QUE EL ROUTER Y NO EL PUNTO DE ACCESO
# -----------------------------------------
# UniFi tiene su propio limite por grupo de usuario y el sistema lo venia
# usando, pero NO SE CUMPLE. Medido el 04-09-2026 con trafico real de
# clientes: el controlador calcula el grupo correcto y reporta
# "qos_policy_applied: true", y aun asi un invitado con tope de 7 Mbps
# alcanzo 14,10 de bajada y 10,21 de subida. Se probo tambien asignando el
# grupo explicitamente a cada cliente en vez de heredarlo de la red, y
# siguio igual. El AP ya esta en su ultima version de firmware.
#
# Por eso el tope pasa por las colas de este router, que si se cumplen
# porque todo el trafico de invitados atraviesa el equipo.
#
# QUE CREA EL SISTEMA, PARA QUE SE RECONOZCA
# ------------------------------------------
#   /queue type    portalwifi-subida   (pcq por src-address)
#   /queue type    portalwifi-bajada   (pcq por dst-address)
#   /queue simple  "PORTALWIFI invitados"  con comentario  PORTALWIFI:base
#   /queue simple  "PORTALWIFI <mac>"      con comentario  PORTALWIFI:mac=...
#
# Todo lo que lleva el comentario "PORTALWIFI:" lo maneja el backend: lo crea,
# lo cambia y lo borra solo. NO editarlo a mano — se pisa en la proxima
# sincronizacion. Cualquier otra cola que se agregue aca es invisible para
# el sistema y no se toca.
#
# Si el router se resetea y se vuelve a aplicar este script, las colas NO
# quedan: las repone el backend solo, al arrancar o al guardar la velocidad
# en el panel.
#
#
# USUARIO PARA QUE EL SISTEMA ENTRE AL ROUTER
# -------------------------------------------
# El backend le habla al router por su API REST.
#
# En la primera instalación se usa el admin tal cual, y es una decision tomada: la
# administracion del router solo se alcanza desde la LAN (la cadena input
# acepta bridgeLocal y descarta el resto), y en esa LAN hay dos cables, el
# punto de acceso y el servidor. Ni la oficina ni los invitados llegan.
#
# Si alguna vez se suma un equipo a la LAN, o se abre la administracion a otra
# red, eso deja de alcanzar y conviene un usuario propio y limitado:
#
#   /user group add name=portalwifi policy=api,rest-api,read,write,test
#   /user add name=portalwifi group=portalwifi password=<una-buena> #       address=192.168.88.254 comment="PORTALWIFI: colas de velocidad"
#
# El "address" lo deja entrar solo desde el servidor. Despues se ponen esos
# datos en el .env del sistema (MIKROTIK_USERNAME / MIKROTIK_PASSWORD).
#
# Y hay dos cosas que conviene cerrar igual, tengan que ver o no con esto:
#
#   - La API viaja en texto plano por el puerto 80. Para cifrarla hace falta
#     habilitar www-ssl con un certificado en el router, y cambiar
#     MIKROTIK_URL a https. Mientras no se haga, la contraseña del usuario
#     viaja en claro por la red local.

# =====================================================================
# SI EL RESET NO DEJO LA CONFIGURACION DE FABRICA
# =====================================================================
#
# Paso el 04-09-2026. Sintomas al aplicar este script:
#
#     input does not match any value of server     (la reserva del servidor)
#     no such item                                 (todos los place-before)
#
# Los "no such item" son porque las reglas "defconf:" no existen, y sin ellas
# el place-before no tiene a que apuntar. El primero es porque tampoco existe
# el servidor DHCP llamado "defconf".
#
# COMO SE VE EL ROUTER EN ESE ESTADO (comprobado):
#
#   - El bridge se llama "bridgeLocal", no "bridge".
#   - TODOS los puertos estan en el bridge, ether1 INCLUIDO. O sea que la WAN
#     esta puenteada con la LAN y el router se comporta como un switch: la red
#     de la oficina pasa directo a todos los puertos, y la PC recibe una
#     direccion de la oficina en vez de la del router.
#   - CERO reglas de firewall y CERO NAT. Sin NAT los invitados no tienen
#     internet aunque todo lo demas este bien.
#
# QUE HAY QUE AGREGAR, en este orden. Conectarse por Winbox POR MAC (pestaña
# Neighbors), no por IP: el direccionamiento cambia a mitad de camino y una
# sesion por IP se corta.
#
#   # 1. Sacar la WAN del bridge y quitar el DHCP cliente que sobra
#   /ip dhcp-client remove [find interface=bridgeLocal]
#   /interface bridge port remove [find interface=ether1]
#
#   # 2. Direccion y DHCP de la LAN (lo que traia la config de fabrica)
#   /ip address add address=192.168.88.1/24 interface=bridgeLocal comment="LAN PORTALWIFI"
#   /ip pool add name=pool-lan ranges=192.168.88.100-192.168.88.200
#   /ip dhcp-server add address-pool=pool-lan interface=bridgeLocal name=dhcp-lan lease-time=1h disabled=no
#   /ip dhcp-server network add address=192.168.88.0/24 gateway=192.168.88.1 dns-server=192.168.88.1
#   /ip dhcp-server lease add address=192.168.88.254 mac-address=AA:BB:CC:DD:EE:FF server=dhcp-lan comment="Servidor PORTALWIFI"
#
#   # 3. NAT
#   /ip firewall nat add chain=srcnat out-interface=ether1 action=masquerade comment="NAT: salida a internet"
#
#   # 4. Forward. Sin defconf, el orden lo da el orden en que se pegan: el
#   #    permiso al portal va ANTES de los bloqueos de redes privadas.
#   /ip firewall filter add chain=forward action=accept connection-state=established,related comment="aceptar conexiones ya establecidas"
#   /ip firewall filter add chain=forward action=drop connection-state=invalid comment="descartar invalidas"
#   /ip firewall filter add chain=forward action=accept protocol=tcp src-address=10.99.0.0/21 dst-address=192.168.88.254 dst-port=80,8880,8843 comment="invitados: SI llegan al portal y al controlador UniFi"
#   /ip firewall filter add chain=forward action=drop src-address=10.99.0.0/21 dst-address=10.0.0.0/8 comment="invitados: NO acceden a redes privadas (10/8)"
#   /ip firewall filter add chain=forward action=drop src-address=10.99.0.0/21 dst-address=172.16.0.0/12 comment="invitados: NO acceden a redes privadas (172.16/12)"
#   /ip firewall filter add chain=forward action=drop src-address=10.99.0.0/21 dst-address=192.168.0.0/16 comment="invitados: NO acceden a redes privadas (192.168/16)"
#   /ip firewall filter add chain=forward action=drop in-interface=ether1 connection-nat-state=!dstnat comment="bloquear lo que venga de internet"
#
#   # 5. Input
#   /ip firewall filter add chain=input action=accept connection-state=established,related comment="aceptar establecidas"
#   /ip firewall filter add chain=input action=drop connection-state=invalid comment="descartar invalidas"
#   /ip firewall filter add chain=input action=accept protocol=icmp comment="permitir ping"
#   /ip firewall filter add chain=input in-interface-list=GUEST protocol=udp dst-port=67 action=accept comment="invitados: DHCP hacia el router"
#   /ip firewall filter add chain=input in-interface-list=GUEST protocol=udp dst-port=53 dst-address=10.99.0.1 action=accept comment="invitados: DNS UDP"
#   /ip firewall filter add chain=input in-interface-list=GUEST protocol=tcp dst-port=53 dst-address=10.99.0.1 action=accept comment="invitados: DNS TCP"
#   /ip firewall filter add chain=input in-interface=bridgeLocal action=accept comment="administracion solo desde la LAN"
#
#   # 6. EL CIERRE. Deja afuera a quien no este en la LAN, asi que antes hay
#   #    que confirmar que la PC tomo 192.168.88.254 y que se llega a
#   #    192.168.88.1. Recien entonces:
#   /ip firewall filter add chain=input action=drop comment="lo demas al router: descartar"
#
# Verificado funcionando el 04-09-2026: 14 comprobaciones de configuracion en
# verde, orden de firewall correcto en las dos cadenas, PC con 192.168.88.254,
# AP adoptado, portal redirigiendo y colas de velocidad repuestas solas.

# =====================================================================
# ENDURECIMIENTO (auditoria A3 y B13, desde PORTALWIFI 1.35.0)
# =====================================================================
# El firewall de IPv4 ya dejaba afuera a los invitados y a internet. Faltaba:
#   - IPv6: no tenia ningun filtro y el router tenia direcciones IPv6 en la
#     VLAN de invitados y en ether1. Por ahi se llegaba a Winbox, SSH, telnet,
#     FTP y la API sin pasar por ningun firewall. Nada usa IPv6: se apaga.
#   - MAC-Winbox y el descubrimiento de vecinos estaban abiertos en TODAS las
#     interfaces: desde un telefono del WiFi se veia el router en Winbox y se
#     podia entrar por MAC.
#   - Servicios que nadie usa encendidos (telnet, ftp, api, api-ssl,
#     reverse-proxy, bandwidth-server) y la hora sin NTP.
#
# QUE NO SE TOCA
#   - PORTALWIFI habla con el router por la API REST (servicio www, puerto 80)
#     desde el servidor 192.168.88.254: www queda abierto solo para la LAN.
#   - El rescate: Winbox por MAC desde un cable en ether3-5 sigue funcionando
#     (la LAN es la lista ADMIN-LAN).
#   - La contrasena de admin: conviene que sea fuerte (se cambia aparte).
#
# Se aplica con el router ya armado (despues de todo lo de arriba). Supone un
# solo bridge (en este router, bridgeLocal).

/interface list add name=ADMIN-LAN comment="A3: desde donde se administra el router (solo la LAN por cable)"
/interface list member add list=ADMIN-LAN interface=[/interface bridge get [find] name]

/tool mac-server set allowed-interface-list=ADMIN-LAN
/tool mac-server mac-winbox set allowed-interface-list=ADMIN-LAN
/tool mac-server ping set enabled=no
/ip neighbor discovery-settings set discover-interface-list=ADMIN-LAN

/ip service set www available-from=192.168.88.0/24
/ip service set ssh available-from=192.168.88.0/24
/ip service set winbox available-from=192.168.88.0/24
/ip service set telnet,ftp,api,api-ssl,www-ssl disabled=yes
/ip service set reverse-proxy disabled=yes

/ipv6 settings set disable-ipv6=yes
/tool bandwidth-server set enabled=no

# B13: la hora por internet (la zona horaria ya es America/Caracas)
/system ntp client set enabled=yes
/system ntp client servers add address=0.pool.ntp.org
/system ntp client servers add address=1.pool.ntp.org
/system ntp client servers add address=2.pool.ntp.org

# El DDNS de MikroTik (/ip cloud) en RouterOS 7.24 solo admite yes/auto: queda
# en auto. Antes de aplicar esto conviene un respaldo:
#   /system backup save name=antes-a3 dont-encrypt=yes
#   /export file=antes-a3
