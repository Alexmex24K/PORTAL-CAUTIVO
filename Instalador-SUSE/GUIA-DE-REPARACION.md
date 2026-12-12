# PORTALWIFI — Guía de reparación, paso a paso

Qué hacer cuando algo no anda. Cada caso tiene la misma forma: **cómo se reconoce**, **qué revisar**, **cómo se arregla** y **cómo se comprueba**. Todos salen de fallas que pasaron de verdad en una instalación en producción.

Los comandos se corren **en el servidor** (IP-DEL-SERVIDOR), como `root`, entrando por SSH:

```bash
ssh root@IP-DEL-SERVIDOR
cd /opt/PORTALWIFI/sistema
```

El detalle de cada tema está en el `MANUAL.md` y en `OPERACION-DOCKER.md`. Esta guía dice qué hacer y dónde leer más.

**Para la oficina, sin comandos:** `QUE HACER SI FALLA EL WIFI.txt`, en la misma carpeta. Dice qué puede hacer cualquiera desde el panel y cuándo llamar a Sistemas. Esta guía es la de Sistemas.

Actualizada para la versión **1.30.2** (12-10-2026).

---

## 0. La comprobación de un minuto

**Desde el panel (1.15.0):** las cuatro luces de la barra de arriba dicen qué parte falla, y cada una se toca para ver el detalle.

| Luz en rojo | Qué es | Ir a |
|---|---|---|
| **Portal** | los teléfonos no ven el formulario o no se pueden registrar (o UniFi dejó de mandarlos al servidor) | 2 |
| **APs** (el desplegable dice cuál) | ese AP está caído | 3 |
| **Internet** | se cortó el proveedor: revisar cable y módem del proveedor | 11 |
| **Panel** | esta pantalla perdió la conexión en vivo con el servidor | 1 |

Desde la consola, esto dice dónde está el problema:

```bash
portalwifi estado                     # contenedores, salud del backend, panel y portal
portalwifi-red-wifi revisar           # la red entre el servidor y el WiFi
portalwifi-unifi-reparar              # el controlador UniFi (no cambia lo que está bien)
portalwifi-redireccion-portal estado  # el puerto 80 del WiFi hacia PORTALWIFI
curl -sk https://localhost/api/red; echo   # el semáforo: verde / amarillo / rojo y por qué
```

| Si… | Ir a |
|---|---|
| `portalwifi estado` dice que algo no responde | 1 |
| el semáforo dice `ap_caido` | 3 |
| `portalwifi-red-wifi` marca `[!!]` o `[XX]` | 4 |
| todo da bien pero el portal no aparece | 2 |

---

## 1. El panel o el portal no responden

**Se reconoce:** el panel no abre en `https://IP-DEL-SERVIDOR`, o `portalwifi estado` dice que el sistema no responde.

**Revisar:**
```bash
docker compose ps                         # ¿algún contenedor "Exited" o "Restarting"?
docker compose logs --tail 100 backend    # por qué (usar --tail, nunca --since: miente en este servidor)
systemctl is-active docker
df -h /var /srv                           # ¿disco lleno?
```

**Arreglar:**
- Contenedor caído: `docker compose up -d` (levanta lo que falte; no borra nada).
- Docker detenido: `systemctl enable --now docker` y `docker compose up -d`.
- Disco lleno: liberar espacio y `docker compose up -d`.
- Si empezó justo después de publicar una versión nueva: punto 9.

**Comprobar:** `portalwifi estado` termina en *"El sistema responde bien (backend, panel y portal)"*.

**Nunca** `docker compose down -v`: la `-v` borra la base de datos.

---

## 2. El portal cautivo no aparece en los teléfonos

Es el caso que más tiempo costó. Se revisa **de afuera hacia adentro**, en este orden:

### 2.1 ¿El AP está pasando el tráfico del WiFi?

El 1 de octubre de 2026 el AP se colgó en hora pico: seguía conectado por cable y UniFi lo mostraba en línea, pero ningún teléfono conseguía dirección.

- **Revisar:** en el MikroTik (*Log*), ¿aparecen líneas `dhcp-guest assigned …` de teléfonos? Si no aparecen, o aparece `dhcp-guest offering lease … without success`, el AP está colgado.
- **Arreglar:** reiniciar el AP desde el panel (*Configuración → Puntos de acceso*, o *Acciones → Reiniciar todos*), desde UniFi (`https://IP-DEL-SERVIDOR:8443/manage/default/dashboard` → *Devices* → PORTALWIFI → *Restart*) o desenchufarlo 10 segundos. Desde la versión 1.10.0 se reinicia solo todas las noches a la 1:00.
- Detalle: MANUAL punto 9, *El AP deja de pasar el tráfico del WiFi*.

### 2.2 ¿Ese teléfono ya está autorizado?

A un teléfono que ya se registró y tiene sesión **no se le muestra el portal**, y eso es lo correcto. Mirar en el panel, *Dispositivos conectados*: si figura con sesión, no es una falla.

### 2.3 ¿La ruta de vuelta hacia los invitados está?

- **Revisar:** `portalwifi-red-wifi revisar`.
- **Arreglar:** `portalwifi-red-wifi corregir`. Agrega la ruta `10.99.0.0/21` por el MikroTik y la deja guardada; no reinicia nada.
- **Por qué importa:** sin esa ruta el servidor les contesta a los teléfonos por la oficina, la respuesta no vuelve, y el teléfono queda "conectado sin internet". Todo lo demás da verde y nginx no registra nada.

### 2.4 ¿La redirección del puerto 80 está puesta?

- **Revisar:** `portalwifi-redireccion-portal estado` tiene que decir `PUESTA`.
- **Arreglar:** `systemctl restart portalwifi-redireccion-portal`.

### 2.5 ¿El AP tiene dirección en la red de invitados?

- **Revisar:** en el MikroTik, *IP → DHCP Server → Leases*, la MAC del AP tiene que aparecer **también** en `dhcp-guest`. La necesita para interceptar a los teléfonos.
- **Arreglar:** reiniciar el AP. Si sigue sin aparecer, revisar que el puerto del MikroTik al que está conectado lleve la VLAN 20.

### 2.6 ¿El portal de UniFi apunta al servidor?

- **Revisar:** en UniFi, *Settings → Hotspot / Guest Portal*: portal externo (*External portal server*) con la IP **192.168.88.254**, por HTTP (no HTTPS). Desde el 11-10-2026 además está encendido **"Usar nombre de host"** con `wifi.portal`, para que el teléfono no muestre la IP (ver 2.7).
- **Arreglar:** volver a correr el instalador (`bash /opt/PORTALWIFI/instalar.sh`): el paso 12 lo deja bien y lo comprueba, y desde la 1.28.4 respeta el nombre. A mano: `sistema/docs/unifi-setup.md`, sección 3.

### 2.7 ¿El nombre `wifi.portal` responde?

UniFi manda a los teléfonos a `http://wifi.portal/...`. Ese nombre solo existe en el MikroTik (una entrada de DNS que apunta a 192.168.88.254). **Si alguien la borra, el portal no aparece para nadie y nginx no registra nada.**

- **Revisar:** `nslookup wifi.portal 192.168.88.1` tiene que contestar `192.168.88.254`. En el MikroTik: *IP → DNS → Static*.
- **Arreglar:** volver a crear la entrada (`/ip dns static add name=wifi.portal address=192.168.88.254`).
- **Salida rápida mientras tanto:** en UniFi, *Hotspot → Guest Portal*, apagar "Usar nombre de host". Vuelve a la IP al instante (el teléfono muestra la IP en la barra, pero funciona).
- Detalle: MANUAL, *Mostrar un nombre en vez de la IP en el teléfono*.

### 2.8 Solo a algunos teléfonos no les aparece

- **Ya tiene sesión:** ver 2.2.
- **"DNS privado" o "DNS seguro" puesto a mano** (Android: *Ajustes → Red → DNS privado*): el teléfono no detecta el portal, con nombre o con IP. Ponerlo en **Automático** y volver a conectarse.
- **Apagar y prender el WiFi del teléfono**, u "Olvidar red" y conectarse de nuevo, resuelve la mayoría de los casos sueltos.
- **iPhone:** a veces tarda unos 15 segundos en mostrar el formulario; esperar antes de tocar.

### 2.9 La ventana tarda unos 25 segundos en salir (problema conocido, pendiente de mejorar)

**Problema conocido, anotado para mejorar más adelante** (registrado en *GitHub Issues*). No es una caída: el portal funciona, pero se nota. Medido el 17-10-2026 con unos 190 teléfonos: entre que el teléfono se conecta (el router le da IP) y que sale la ventana del portal pasan **unos 25 segundos** (mediana 26; casi ninguno menos de 21). Igual en iPhone y Android, y en los dos AP. Por ahora no se tocó UniFi.

- **Qué es:** el AP recién manda al teléfono al portal cuando el controlador UniFi registra la conexión, y eso pasa unos 25 s después de que el teléfono recibe IP (mediana 25). Lo más probable: el teléfono se vuelve a conectar a los pocos segundos (a la otra antena o de 2,4 a 5 GHz; la red tiene la *transición BSS* encendida y hay dos U7 Pro desde el 05-10). Sin confirmar.
- **Descartado con pruebas en producción:** el servidor (contesta en milisegundos), el nombre `wifi.portal` (8 minutos con la IP: igual), el DNS en la pre-autorización de UniFi (8 minutos: igual) y la comunicación AP↔controlador (cada ~1 s, respuesta en 1 ms).
- **Para mejorarlo (pendiente):** probar apagando la *transición BSS* de la red WiFi-Invitados unos minutos y medir igual. Seguimiento disponible en *GitHub Issues*.
- **Cómo medirlo:** el AP pone la hora de la intercepción en la dirección (`/guest/s/default/?...&id=MAC&t=HORA`). Se cruza con `dhcp-guest assigned ... for MAC` del log del MikroTik (hora local) y con el log de nginx (UTC). Mientras siga en unos 25 s es este problema conocido; si pasa claramente de 30-40 s, es otra cosa: seguir el resto del punto 2.

**Comprobar:** un minuto después, el contador de la redirección sube y aparecen sesiones nuevas:
```bash
iptables -t nat -L PREROUTING -v -n -x | grep portalwifi-portal   # mirarlo dos veces
docker compose logs --tail 300 nginx | grep -c 'host=192.168.88.254'
```

---

## 3. El semáforo dice "AP caído", o UniFi muestra un AP desconectado

**Revisar:** en UniFi, *Devices*. ¿Cuál está desconectado?

- **Es el AP en uso:** ver 2.1 (reiniciarlo). Si no vuelve, revisar el cable y el inyector PoE.
- **Es un AP que ya no se usa** (por ejemplo, el U6+ que reemplazó el U7 Pro el 02-10-2026): quitarlo del controlador (*Forget*). Un AP adoptado y desconectado deja el semáforo en rojo y hace saltar la alerta del reinicio nocturno.
- **Es el U6 LR de la oficina, "esperando adopción":** no se adopta y no cuenta. No es una falla.

**Comprobar:** `curl -sk https://localhost/api/red` dice `"semaforo":"verde"`.

---

## 4. El servidor entero se quedó sin internet después de tocar la red del MikroTik

**Se reconoce:** el servidor no navega, y con él las demás aplicaciones de la empresa. Pasó dos veces: la placa que va al MikroTik tomó una ruta por defecto por DHCP.

**Revisar:** `portalwifi-red-wifi revisar`.

**Arreglar:** `portalwifi-red-wifi corregir`. Le quita a esa placa la salida a internet, sin reiniciar la red. Si dice que la **única** salida a internet es por el MikroTik, no la toca: hay que conectar la otra placa (eth1) a la red de la oficina.

**Comprobar:** `ip -4 route show default` sale por la placa de la oficina (hacia su puerta de enlace), no por la del MikroTik.

El servidor **nunca** debe salir a internet por el MikroTik ni hacer de respaldo de su red.

---

## 5. Un AP nuevo no se puede adoptar (queda en "Adoptando")

**Primero, desde el panel (1.14.0):** *Configuración → Puntos de acceso*. Si el alta falló, la tarjeta *En marcha* lo dice en rojo y hay un botón **Reintentar**. Si el AP había quedado adoptado a medias, Reintentar lo quita del controlador para empezar de cero: esperar 1 o 2 minutos a que vuelva a *Esperando para sumarse* y tocar **Sumar**. Si no vuelve a aparecer, reset de fábrica (botón 10 segundos). Lo de abajo es para cuando el panel no alcanza.

- **Un esclavo (por aire) no aparece nunca en "Esperando":** está lejos. Acercarlo a un AP que funcione, a una o dos habitaciones, y revisar en *Salud de la malla* que la malla inalámbrica esté activada.
- **El U6 LR de la oficina no aparece:** está en *Equipos ignorados* a propósito.

**Se reconoce:** en UniFi el AP queda en *Adoptando* para siempre, y en el registro del controlador aparece una vez por minuto:
```bash
docker compose exec -T unifi grep -i "two-phase-adoption" /config/logs/server.log | tail -3
```

**Por qué:** el controlador corre en Docker y le indicaba al AP que se reportara a una dirección de adentro del contenedor, que el AP no alcanza. Pasó con el U7 Pro el 02-10-2026.

**Desde la versión 1.10.7 esto se corrige solo:** el backend revisa cada 30 minutos la dirección de reporte de los AP y la fija en la del servidor (192.168.88.254). También lo hacen `portalwifi-unifi-reparar` y el instalador.

**Si igual pasa:**
1. `portalwifi-unifi-reparar`: tiene que decir *"Los AP nuevos se reportan a 192.168.88.254"*.
2. Si el AP sigue trabado, indicarle la dirección por SSH. Un AP sin adoptar usa usuario `ubnt` y contraseña `ubnt`:
   ```bash
   ssh -o HostKeyAlgorithms=+ssh-rsa ubnt@192.168.88.X       # la IP, del MikroTik (dhcp-lan)
   mca-cli-op info                                          # "Status:" dice a dónde intenta reportarse
   mca-cli-op set-inform http://192.168.88.254:8080/inform
   ```
3. Si lo "olvidaron" a mitad de la adopción y el controlador pide *factory reset*: botón *reset* 10 segundos (o `syswrapper.sh restore-default` por SSH) y volver al paso 2.

**Comprobar:** el registro del controlador dice `adoption - completed`. El controlador le actualiza el firmware solo (unos 4 minutos sin WiFi) y después queda *Online*. Ponerle nombre y, si reemplaza a otro, quitar el viejo (punto 3).

**AP para la malla:** adoptarlos primero con cable, después llevarlos a su lugar con su inyector PoE. MANUAL punto 8, *Agregar AP para la malla*.

---

## 6. Después de restaurar una copia de UniFi no entra nadie, o la restauración se queda en "restaurando"

**Arreglar:** `portalwifi-unifi-reparar`. Agrega el permiso que le falta a la base de UniFi (`unifi_restore`), le pone al administrador la contraseña del `.env` si la copia lo trajo sin contraseña, y fija la dirección de reporte de los AP. Lo que ya está bien no lo toca.

- Si el administrador tiene **otra** contraseña y querés que use la del `.env`: `portalwifi-unifi-reparar --forzar-clave`.
- Si la restauración se quedaba en "restaurando": repararlo y volver a restaurar.

**Comprobar:** termina con *"Se entra al controlador con 'admin'"*.

**Correrlo siempre después de restaurar una copia de UniFi.**

---

## 7. La campanita del panel tiene una alerta grave (número en rojo)

Las alertas graves no se quitan por verlas. Se quitan solas cuando el sistema comprueba que se solucionó, o con *Marcar como solucionada*.

| Alerta | Qué hacer |
|---|---|
| **El AP no volvió después del reinicio nocturno** | Revisar que el AP esté enchufado y desenchufarlo 10 segundos. Se quita sola cuando vuelve. |
| **No se pudo hacer el reinicio nocturno del AP** | Revisar el controlador UniFi: `docker compose ps unifi` y punto 6. Se quita sola cuando un reinicio sale bien. |
| **El reinicio nocturno no llegó a todos los AP** | Igual que la anterior: algún AP no recibió la orden. Revisar en el panel, *Puntos de acceso*, cuál está desconectado (punto 3). |
| **No se pudo sumar el AP …** | El alta desde *Configuración → Puntos de acceso* falló: tocar **Reintentar** en la tarjeta *En marcha* (punto 5). Se quita sola cuando el AP queda sumado. |
| **Sin internet del proveedor** | Ver punto 11. Se quita sola cuando vuelve internet. |
| **La copia de seguridad se detuvo tras 3 intentos** | Revisar la carpeta de las copias (permisos, espacio) y en el panel *Configuración* → guardar con la copia automática encendida. Se quita sola con la próxima copia buena. |
| **Hace más de 24 horas que no hay copia fuera del servidor** | `portalwifi-copia-externa estado` dice qué comprobación falló. Si la PC de destino está apagada, encenderla; si cambió su contraseña, `portalwifi-copia-externa configurar`. |

Qué pasó anoche con el reinicio del AP:
```bash
docker compose logs --tail 3000 backend | grep -i "reinicio nocturno\|volvió en línea"
```

---

## 8. Las copias de seguridad

- **Dónde están:** las de cada 4 horas en la carpeta elegida al instalar (por defecto `/var/lib/portalwifi/respaldos`); las de fuera del servidor en la carpeta compartida configurada (`portalwifi-copia-externa estado` la muestra).
- **Restaurar clientes y configuración:** panel → *Acciones* → *Respaldo* → *Importar*, y elegir el `.json`.
- **Si se perdió el servidor entero:** reinstalar con el instalador (MANUAL) y después importar el `.json` más nuevo.
- **La copia externa no corre:** `portalwifi-copia-externa estado`; si nunca se configuró, `portalwifi-copia-externa configurar` (pide la carpeta compartida, el usuario y la contraseña de la PC de destino).
- Detalle: MANUAL puntos 12 y 12.1.

---

## 9. Una versión nueva rompió algo

**Volver atrás es siempre manual**, y tarda segundos:

```bash
portalwifi volver-atras        # menú: elegís la versión (Enter = la anterior) y confirmás
portalwifi versiones           # cuáles hay y cuál está en uso
```

Desde la PC de desarrollo: `Versiones PORTALWIFI/Volver atras.ps1`. Los clientes no se borran. `--con-datos` también devuelve la base a como estaba antes de la actualización, pero **se pierde lo que pasó desde entonces**. Detalle: `versiones/LEEME.txt`.

---

## 10. Después de un corte de luz o un reinicio del servidor

Todo arranca solo (Docker, los contenedores, la redirección del portal, las rutas y los relojes de las copias). El portal responde a los 1-2 minutos, y UniFi unos minutos después. Si a los 5 minutos no anda: punto 0.

Si el servidor **no se encendió solo** después del corte, es el BIOS: la opción *Restore on AC Power Loss* (o *After Power Failure*) tiene que estar en *Power On*.

---

## 11. Sin internet del proveedor (luz Internet en rojo)

**Se reconoce:** la luz **Internet** del panel está roja y la campanita dice *Sin internet del proveedor*. Los teléfonos se conectan al WiFi y hasta pueden registrarse, pero no navegan. No es una falla de PORTALWIFI.

**Revisar y arreglar:**
1. El módem o la antena del proveedor: ¿tiene luces normales? Apagarlo 30 segundos y volver a prenderlo.
2. El cable del proveedor al MikroTik (`ether1`).
3. Si sigue, llamar al proveedor de internet.

**Comprobar:** la luz vuelve a verde sola (se revisa cada 15 segundos) y la campanita avisa *Volvió internet del proveedor*. Si la campanita dice *El enlace del proveedor parpadeó*, hubo un corte corto que ya pasó: si se repite seguido, avisar al proveedor. Detalle: MANUAL 12.4.

**Para saber dónde está la falla (1.40.0):** *Monitoreo de red → Tracert*. Si el salto 1 (el equipo del proveedor) está en rojo, el problema está entre el MikroTik y el proveedor (cable, módem o el proveedor). Si el camino se corta más adelante, es del proveedor o de internet. Un salto en naranja en el medio, con los siguientes en verde, **no** es falla.

### 11.1 "El router no permite descargas todavía" al medir velocidad

El test de velocidad lo hace el MikroTik con `fetch`, que en el hEX S viene apagado (device-mode `home`). Se habilita **una sola vez**, con alguien al lado del router y en un horario sin clientes, porque el local se queda 1 o 2 minutos sin internet:

1. En Winbox o por SSH al MikroTik, abrir la **Terminal** y escribir:
   `/system/device-mode/update fetch=yes`
2. Dentro de los **5 minutos** siguientes, **desenchufar el router de la corriente**, esperar 10 segundos y volver a enchufarlo. (Si pasan los 5 minutos, el cambio se descarta y hay que repetir el paso 1.)
3. Cuando vuelva internet, comprobar en la Terminal: `/system/device-mode/print` tiene que decir `fetch: yes`.
4. En el panel, *Monitoreo de red → Medir velocidad*.

---

## 12. No se puede entrar a UniFi, o dice "UniFi está teniendo problemas con esta dirección"

**Se reconoce:** al abrir UniFi en el navegador aparece una pantalla oscura con ese mensaje y un botón *Recargar*, aunque el controlador anda bien.

**Por qué:** UniFi 10 instalado en un servidor propio falla si se entra por `https://IP-DEL-SERVIDOR:8443/manage` (o `/manage/`). Es un problema de la página de UniFi, no del servidor ni del navegador (se encontró el 12-10-2026 en el registro de accesos de UniFi).

**Arreglar:**
- Entrar siempre por **`https://IP-DEL-SERVIDOR:8443/manage/default/dashboard`**.
- O desde el panel: *Configuración → Acciones → Panel de UniFi → Abrir UniFi* (pide la clave del panel y abre esa dirección).
- Si pide iniciar sesión y después vuelve a mostrar el error, abrir otra vez esa misma dirección.

**Si UniFi no abre nada (ni la página de inicio de sesión):**
- Hay que estar en una PC **por cable**: desde el WiFi de invitados no se llega al 8443 (a propósito).
- `docker compose ps unifi` tiene que decir *Up*; si se acaba de reiniciar el servidor, UniFi tarda unos minutos en arrancar.
- `curl -sk https://127.0.0.1:8443/status` tiene que decir `"up":true`. Si no: punto 6 (`portalwifi-unifi-reparar`).

---

## 13. El panel no abre desde el WiFi o desde el teléfono

**Es a propósito** (decisión del 11-10-2026): el panel y UniFi solo se abren desde equipos conectados **por cable** a la red de la oficina. El MikroTik deja que los teléfonos del WiFi lleguen al servidor solo por los puertos 80, 8880 y 8843 (el portal), no por el 443 (el panel).

- **Para entrar:** una PC de la oficina con cable, en `https://IP-DEL-SERVIDOR` o con `Panel PORTALWIFI (servidor).exe`.
- **Si tampoco abre por cable:** punto 1.
- No abrir el 443 a la red de invitados para "arreglarlo": dejaría el panel al alcance de cualquiera en el WiFi.

**Tres capas desde la 1.34.0**. Aunque se toque el router, el panel sigue cerrado al WiFi:

1. El MikroTik (lo de arriba).
2. El firewall del servidor: el servicio `portalwifi-redireccion-portal` pone dos reglas `portalwifi-panel` (en `INPUT` y en `DOCKER-USER`) que descartan lo que llega al 443 desde `10.99.0.0/21`. Se ven con `portalwifi-redireccion-portal estado`, que tiene que decir "Panel CERRADO para el WiFi". Un `firewall-cmd --reload` las borra: después de uno, correr `systemctl restart portalwifi-redireccion-portal`.
3. nginx: `deny 10.99.0.0/21` en la parte HTTPS. Si se cambia la red de invitados, hay que cambiarla también ahí (`nginx/conf.d/wifi-portal.conf`).

Conviene además que la contraseña del panel sea fuerte y distinta del usuario.

---

## 14. La API de cédulas no anda (los nombres no se completan)

**Se reconoce:** en *Configuración*, la pestaña **API de cédulas** tiene un aviso **!** y dice *caída*; los clientes nuevos quedan sin nombre, o el portal les pide que escriban su nombre completo.

**Mientras tanto el WiFi sigue funcionando:** el registro no se corta. Si la API no encuentra una cédula en 2 intentos, el portal le pide el nombre a la persona (en el panel sale resaltado, como *Escrito por el cliente*).

**Revisar y arreglar** (en *Configuración → API de cédulas*):
1. Tocar **Comprobar ahora**. Si contesta, el aviso se va y se completan solos los nombres pendientes.
2. Si dice que las credenciales no sirven: cargar el **App ID** y el **token** nuevos en la misma pestaña (pide la clave del panel; se prueban antes de guardarse).
3. Si la API está caída del lado del proveedor, no hay nada que hacer en el servidor: se vuelve a probar sola.

---

## 15. El QR del WiFi no conecta

- **Se cambió el nombre de la red** después de imprimirlo: el QR impreso tiene el nombre viejo. Imprimir uno nuevo desde *Configuración → Red WiFi → QR para conectarse → Imprimir*. El QR del panel siempre está al día.
- **El teléfono no lo lee:** usar la cámara normal (iPhone) o la cámara / Google Lens (Android), con buena luz y sin reflejo en el papel.
- **Se conecta pero no sale el registro:** no es el QR; ver punto 2.

---

## 16. Dónde está cada cosa

| Qué | Dónde |
|---|---|
| El sistema en uso | `/opt/PORTALWIFI/sistema` (apunta a `/opt/PORTALWIFI/versiones/<versión>`) |
| Configuración y contraseñas | `/opt/PORTALWIFI/compartido/.env` (solo root) |
| Copias de seguridad | `/var/lib/portalwifi/respaldos` (o la carpeta elegida al instalar) |
| Copia diaria de registros (5 días) | `/var/lib/portalwifi/registros` (al lado de la de copias) |
| Controlador UniFi | `https://IP-DEL-SERVIDOR:8443/manage/default/dashboard` o *Configuración → Acciones → Abrir UniFi* (usuario y contraseña en el `.env`: `UNIFI_USERNAME`, `UNIFI_PASSWORD`). Solo por cable. |
| Panel | `https://IP-DEL-SERVIDOR/`; en las PC de la oficina, `Panel PORTALWIFI (servidor).exe` (se genera con `Panel para las PC de la oficina/compilar.ps1`). Solo por cable. |
| Nombre del portal (si se usa) | `wifi.portal` → 192.168.88.254 (DNS estático del MikroTik) |
| QR del WiFi | Panel → *Configuración → Red WiFi → QR para conectarse* |
| Guía para la oficina | `QUE HACER SI FALLA EL WIFI.txt` |
| MikroTik | `http://192.168.88.1` o Winbox, **solo por cable en ether3-5** o desde el servidor (usuario y contraseña en el `.env`: `MIKROTIK_*`). Con el endurecimiento de `Instalacion/mikrotik-hex-s.rsc` (auditoría A3), el WiFi de invitados no llega. |
| AP principal | El que va por cable al MikroTik (se ve en *Configuración → Puntos de acceso*) |
| Historial de versiones | `documentacion/CHANGELOG.md` |

**Monitoreo temporal de errores** (desde la 1.37.0): `portalwifi-monitoreo instalar 7` vigila durante 7 días los errores que ven los clientes (5xx de nginx, conexiones cortadas o rechazadas, errores graves del backend). Anota solo hora, tipo, ruta y cantidad, sin datos personales, y no cuenta el minuto de cada reinicio. Al terminar se borra solo y avisa en la campanita. Si hubo errores, deja un resumen en `/var/lib/portalwifi/monitoreo/resumen-*.md`. Mientras corre, `portalwifi-monitoreo estado` dice cómo va.

**Comandos del sistema:** `portalwifi` (versiones), `portalwifi-red-wifi`, `portalwifi-monitoreo`, `portalwifi-unifi-reparar`, `portalwifi-redireccion-portal`, `portalwifi-copia-registros`, `portalwifi-copia-externa`. Todos se pueden correr cuando haga falta: revisan antes de tocar, y lo que está bien no lo cambian.
