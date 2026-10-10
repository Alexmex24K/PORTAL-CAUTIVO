# PORTALWIFI — Guía de reparación, paso a paso

Qué hacer cuando algo no anda. Cada caso tiene la misma forma: **cómo se reconoce**, **qué revisar**, **cómo se arregla** y **cómo se comprueba**. Todos salen de fallas que pasaron de verdad en una instalación en producción.

Los comandos se corren **en el servidor** (IP-DEL-SERVIDOR), como `root`, entrando por SSH:

```bash
ssh root@IP-DEL-SERVIDOR
cd /opt/PORTALWIFI/sistema
```

El detalle de cada tema está en el `MANUAL.md` y en `OPERACION-DOCKER.md`. Esta guía dice qué hacer y dónde leer más.

---

## 0. La comprobación de un minuto

**Desde el panel (1.15.0):** las cuatro luces de la barra de arriba dicen qué parte falla, y cada una se toca para ver el detalle.

| Luz en rojo | Qué es | Ir a |
|---|---|---|
| **Portal** | los teléfonos no ven el formulario o no se pueden registrar (o UniFi dejó de mandarlos al servidor) | 2 |
| **APs** (el desplegable dice cuál) | ese AP está caído | 3 |
| **Internet** | se cortó el proveedor: revisar cable y módem del proveedor (MANUAL 12.4) | — |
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
- **Arreglar:** reiniciar el AP desde UniFi (`https://IP-DEL-SERVIDOR:8443/` → *Devices* → PORTALWIFI → *Restart*) o desenchufarlo 10 segundos. Desde la versión 1.10.0 se reinicia solo todas las noches a la 1:00.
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

- **Revisar:** en UniFi, *Settings → Hotspot / Guest Portal*: portal externo (*External portal server*) con la IP **192.168.88.254**, por IP y no por nombre, y por HTTP (no HTTPS).
- **Arreglar:** volver a correr el instalador (`bash /opt/PORTALWIFI/instalar.sh`): el paso 12 lo deja bien y lo comprueba. A mano: `sistema/docs/unifi-setup.md`, sección 3.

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

## 11. Dónde está cada cosa

| Qué | Dónde |
|---|---|
| El sistema en uso | `/opt/PORTALWIFI/sistema` (apunta a `/opt/PORTALWIFI/versiones/<versión>`) |
| Configuración y contraseñas | `/opt/PORTALWIFI/compartido/.env` (solo root) |
| Copias de seguridad | `/var/lib/portalwifi/respaldos` (o la carpeta elegida al instalar) |
| Copia diaria de registros (5 días) | `/var/lib/portalwifi/registros` (al lado de la de copias) |
| Controlador UniFi | `https://IP-DEL-SERVIDOR:8443/` (usuario y contraseña en el `.env`: `UNIFI_USERNAME`, `UNIFI_PASSWORD`) |
| Panel | `https://IP-DEL-SERVIDOR/`; en las PC de la oficina, `Panel PORTALWIFI (servidor).exe` (se genera con `Panel para las PC de la oficina/compilar.ps1`) |
| MikroTik | `http://192.168.88.1` (usuario y contraseña en el `.env`: `MIKROTIK_*`) |
| AP principal | El que va por cable al MikroTik (se ve en *Configuración → Puntos de acceso*) |
| Historial de versiones | `documentacion/CHANGELOG.md` |

**Comandos del sistema:** `portalwifi` (versiones), `portalwifi-red-wifi`, `portalwifi-unifi-reparar`, `portalwifi-redireccion-portal`, `portalwifi-copia-registros`, `portalwifi-copia-externa`. Todos se pueden correr cuando haga falta: revisan antes de tocar, y lo que está bien no lo cambian.
