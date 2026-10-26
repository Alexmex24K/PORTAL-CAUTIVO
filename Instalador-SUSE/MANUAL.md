# PORTALWIFI — Manual de instalación en openSUSE Leap

**Instalación en un servidor Linux, de dos formas: vacía (empresa nueva) o mudando una instalación existente con sus datos.**

Versión del sistema: 1.34.0. Para una empresa nueva, la guía corta es [CLIENTE-NUEVO.md](../CLIENTE-NUEVO.md); este manual tiene el detalle.

| Sistema | ¿Funciona? |
|---|---|
| **openSUSE Leap 16.0** | Sí. Probado de punta a punta. Sin licencia. |
| **openSUSE Leap 15.6** | Sí. Probado de punta a punta. Sin licencia. |
| SUSE Linux Enterprise Server 15 | Sí, pero el servidor **tiene que estar registrado** (con licencia). |

openSUSE Leap es la versión **libre** de SUSE: no necesita licencia ni registro. Docker, docker compose y Node.js están en sus repositorios normales, y el instalador los baja solo.

---

## 1. Qué hace esta instalación

Hay dos formas de instalar, con el mismo instalador:

| | Instalación vacía | Mudanza con datos |
|---|---|---|
| Para qué | Una empresa nueva | Pasar una instalación existente a otro servidor |
| Paquete | `Crear-paquete-vacio.ps1` | `Crear-paquete.ps1` |
| Base de datos | Arranca sin clientes | Se restaura la del equipo de origen |
| Usuario del panel | Lo pide el instalador | Vienen en los datos |
| Datos personales en el paquete | No | Sí (ver el aviso del punto 3) |

En la **mudanza**, deja el servidor Linux funcionando como está hoy el equipo de origen, no de cero. Se lleva:

| Qué | Dónde estaba |
|---|---|
| Clientes: cédula, nombre, teléfonos | Base de datos |
| Equipos de cada persona (MAC) | Base de datos |
| Historial de conexiones y de navegación | Base de datos |
| Velocidad y tiempo propios por equipo | Base de datos |
| Registro de auditoría | Base de datos |
| Configuración: duración de sesión, velocidades | Base de datos |
| Usuarios y contraseñas del panel | Base de datos |
| Notificaciones y respaldos registrados | Base de datos |
| El video o imagen de publicidad | Volumen de Docker |

**No** se lleva, a propósito:

| Qué | Por qué |
|---|---|
| El archivo `.env` | Tiene las contraseñas de *esa* PC. El servidor genera las suyas. |
| El certificado HTTPS | Está emitido para la IP de *esa* PC. El servidor genera el propio. |
| Los ZIP de registros depurados (`Logs/`) | Son el archivo histórico del local; se quedan donde están. |
| `node_modules` y lo compilado | Se vuelven a generar en el servidor. |

Para los clientes, la mudanza es invisible: se conectan al WiFi y el sistema ya los conoce. No se vuelven a registrar.

### Instalación vacía (empresa nueva)

Se arma el paquete con **`Crear-paquete-vacio.ps1`** en vez de `Crear-paquete.ps1` (punto 3). El instalador, al no encontrar datos, instala de cero: no restaura nada, el sistema crea sus tablas al arrancar, y en el paso 5 pide usuario y contraseña del panel. Todo lo demás de este manual vale igual.

---

## 2. Lo que hace falta antes de empezar

### En el servidor

- **openSUSE Leap 15.6 o 16.0**, arquitectura x86_64. Sirve la instalación de servidor, con o sin escritorio.
- **Salida a internet** durante la instalación: se bajan Docker, Node.js, las imágenes de los contenedores y las librerías del panel. Unos 2 GB en total.
- **Al menos 10 GB libres en `/var`.** Ahí viven las imágenes de Docker.
- **Acceso de administrador**: entrar como `root` (con `su -`), o un usuario con `sudo`.
- **IP fija.** El certificado y el portal cautivo se configuran apuntando a la IP que tenga el servidor en el momento de instalar. Si después cambia, hay que rehacer los dos.

No hace falta instalar nada a mano antes: ni Docker, ni Node, ni el comando `hostname`. El instalador se encarga.

#### Si usás un usuario normal con sudo

En openSUSE, `sudo` viene configurado de fábrica para pedir la contraseña de **root**, no la de tu usuario. Si escribís la tuya, falla tres veces y parece que el instalador está roto. Cuando pida contraseña, poné la de root.

Es más simple correr el instalador directamente como root:

```bash
su -
cd /opt/PORTALWIFI
./instalar.sh
```

Como root, además, no hace falta cerrar sesión a mitad de camino (ver el punto 5).

#### Si en vez de Leap es SUSE Linux Enterprise

El servidor tiene que estar registrado, o `zypper` no tiene de dónde bajar nada:

```bash
sudo SUSEConnect --status-text          # ¿está registrado?
sudo SUSEConnect -r TU_CODIGO           # registrarlo
```

El instalador activa solo los módulos que necesita, pero no puede registrar el servidor por vos.

### En la PC de Windows

- Un pendrive.
- Solo para la **mudanza**: el sistema de origen encendido y Docker Desktop abierto (la copia de la base se saca del sistema andando). Para la instalación vacía no hace falta Docker.

### Decisiones a tomar antes

El instalador va a preguntar. Conviene llegar con esto resuelto:

1. **¿Dónde va a vivir el controlador UniFi?** En este mismo servidor (recomendado) o en otro lado. Si va acá, el punto de acceso queda adoptado por el controlador viejo y hay que migrarlo. Ver el punto 8.
2. **¿Hay un MikroTik?** Es el que aplica de verdad el límite de velocidad. Hacen falta su dirección, usuario y contraseña.
3. **¿Dónde van las copias de seguridad?** Por defecto `/var/lib/portalwifi/respaldos`. Tiene que ser una carpeta **fuera** de la del sistema, para que reinstalar no se las lleve puestas.

---

## 3. Paso A — Armar el paquete (en la PC de Windows)

> **Empresa nueva:** clic derecho sobre **`Crear-paquete-vacio.ps1`** → **Ejecutar con PowerShell**. Deja `Escritorio\PORTALWIFI-paquete-vacio\PORTALWIFI` (unos 2 MB), sin datos de nadie; no hace falta Docker. Lo que sigue de este punto es para la mudanza con datos.

Con el sistema encendido:

1. Abrí la carpeta del instalador, dentro de la carpeta `PORTALWIFI` del proyecto.
2. Clic derecho sobre **`Crear-paquete.ps1`** → **Ejecutar con PowerShell**.

El script:

- comprueba que Docker responda y que la base esté levantada;
- saca una copia completa de la base con `pg_dump`;
- comprueba que la copia haya terminado (busca la marca final que escribe `pg_dump`);
- cuenta las filas de cada tabla **leyendo el archivo de la copia**, no consultando la base;
- saca los archivos de publicidad del volumen de Docker;
- copia el sistema, sin librerías, sin lo compilado, sin `.env` y sin el certificado;
- normaliza los finales de línea de todo lo que va a correr en Linux.

Termina dejando la carpeta en:

```
Escritorio\PORTALWIFI-paquete-con-datos\PORTALWIFI
```

Son unos 8 MB.

> **Por qué cuenta las filas desde el archivo y no desde la base**
> El sistema sigue funcionando mientras se arma el paquete. Un cliente que se registra entre el volcado y el conteo dejaría el manifiesto diciendo 786 donde el archivo trae 785, y el instalador reportaría una restauración fallida que en realidad salió perfecta. Contando desde el archivo, el número siempre corresponde a lo que se va a restaurar.

3. Copiá la carpeta `PORTALWIFI` entera al pendrive.

### ⚠ El paquete tiene datos de clientes reales

Lleva cédulas y teléfonos de cientos de personas. El mismo cuidado que con los ZIP de registros depurados y las copias de seguridad:

- No se sube a ningún lado: ni correo, ni nube, ni repositorio.
- El pendrive no se presta ni se deja sobre un escritorio.
- Cuando el servidor quedó funcionando, **se borra el pendrive**, y en el servidor la copia que quedó: `rm -rf /opt/PORTALWIFI/datos` (una vez comprobado en el panel que están los clientes).

---

## 4. Paso B — Llevarlo al servidor

Con el pendrive enchufado en el servidor:

```bash
su -                                   # o anteponé sudo a cada comando
cp -r /run/media/*/NOMBRE_DEL_PENDRIVE/PORTALWIFI /opt/PORTALWIFI
```

O por red, desde la PC de Windows, si el servidor tiene SSH:

```bash
scp -r PORTALWIFI root@IP_DEL_SERVIDOR:/opt/
```

La carpeta puede ir a cualquier lado; `/opt/PORTALWIFI` es lo que asumen los accesos directos del escritorio.

---

## 5. Paso C — Instalar (en el servidor)

```bash
cd /opt/PORTALWIFI
bash instalar.sh
```

Se usa `bash instalar.sh` y no `./instalar.sh` porque un pendrive formateado en Windows no guarda el permiso de ejecución. Con escritorio GNOME también sirve el doble clic en **INSTALAR-PORTALWIFI**.

Es seguro correrlo más de una vez: no reinstala lo que ya está, no pisa un `.env` ni un certificado que ya existan, y **no toca la base de datos si ya tiene información adentro** — pregunta antes, y hay que escribir la palabra `BORRAR` para confirmar.

### Los 12 pasos

| # | Paso | Qué hace |
|---|---|---|
| 1 | Comprobaciones previas | Versión del sistema, espacio en disco, y que los datos del paquete estén completos. |
| 2 | Docker | Lo instala desde el repositorio de openSUSE y lo deja arrancando solo. |
| 3 | docker compose | Paquete `docker-compose` del repositorio (ya es la versión 2). |
| 4 | Node.js y npm | `nodejs22`. Hacen falta para compilar el panel. |
| 5 | Configuración | Las preguntas. Escribe el `.env`. |
| 6 | Certificado HTTPS | Autofirmado, con la IP del servidor adentro. |
| 7 | Firewall y servicios | Abre los puertos en firewalld (y los de UniFi si corresponde). Pone la redirección del portal si el 80 está ocupado, **revisa la red hacia el WiFi** (y ofrece corregirla), e instala la copia diaria de registros, el comando de versiones y la copia fuera del servidor. |
| 8 | Compilando el panel | `npm install` + `npm run build`. Tarda un par de minutos. |
| 9 | **Restaurando la base de datos** | Levanta solo Postgres, carga los datos y **comprueba tabla por tabla**. En una instalación vacía solo levanta la base. |
| 10 | Levantando el sistema | Etiqueta las carpetas si hay SELinux, y `docker compose up`. |
| 11 | Publicidad y permisos | Restaura el video y ajusta los dueños de las carpetas montadas. |
| 12 | Portal cautivo en UniFi | Repara la base de UniFi si viene de antes (permisos, admin sin contraseña), deja el controlador listo y el Guest Hotspot apuntando a este servidor. |

La instalación completa tarda entre 10 y 20 minutos, según la conexión. Casi todo es descarga.

Al final, si el sistema quedó en `/opt/PORTALWIFI/sistema` y respondió bien, pregunta si lo deja listo para **versiones con vuelta atrás** (punto 10 bis). Conviene decir que sí: reinicia el panel y el portal unos segundos, y los datos no se tocan.

### Con un usuario normal, la instalación se corta después del paso 2

Solo si **no** sos root. La primera vez que instala Docker, el script agrega tu usuario al grupo `docker` y **se detiene**:

```
HACE FALTA VOLVER A ENTRAR
```

No es un error. Ese cambio de grupo recién aplica en una sesión nueva. Cerrá sesión, volvé a entrar (o corré `newgrp docker`) y volvé a correr el instalador. Retoma donde quedó.

Como root no pasa: root ya puede usar Docker.

### Qué pregunta el paso 5

| Pregunta | Qué responder |
|---|---|
| Controlador UniFi | 1 si va en este servidor; 2 si ya hay uno andando; 3 para decidirlo después. |
| Puertos HTTP y HTTPS | Antes muestra **qué puertos ya usa el servidor**. Si el 80 o el 443 están ocupados, sugiere otro (8085 / 8444). No se le saca el puerto a otro programa. |
| MikroTik | Su dirección, usuario y contraseña. Sin esto el sistema anda, pero nadie queda limitado en velocidad. |
| Zona horaria | `America/Caracas`. Define a qué hora es la medianoche que corta las sesiones. |
| Minutos de navegación, velocidades | El punto de partida. Los valores que vienen en los datos restaurados mandan sobre estos. |
| Carpeta de las copias de seguridad | `/var/lib/portalwifi/respaldos`, o la que elijas. Fuera del sistema. |
| App ID y token de cédulas | Los de `cedula.com.ve`, si los tenés. Sin esto el sistema guarda cédula y teléfono, pero no completa el nombre solo. |

En una **mudanza no pregunta usuario ni contraseña del panel**, porque vienen en los datos (ver el punto 6). En una **instalación vacía** los pide.

**Rehacer la configuración no pierde nada.** Si ya había un `.env`, al rehacerlo se conservan las claves de la base de datos y de las sesiones: Postgres guarda su contraseña la primera vez que arranca, y con una nueva el sistema quedaría afuera de su propia base.

Las contraseñas de la base de datos y de las sesiones **se generan solas**, aleatorias. Nadie tiene que recordarlas.

### Qué muestra el paso 9

Esto es lo que salió en la prueba sobre Leap 16.0, con los datos reales:

```
  [9/12] Restaurando la base de datos ...... en proceso
          Esperando a que la base responda ..
          Cargando los datos...
          Datos cargados.

          Comprobando la restauración:
            audit_log                  3682  OK
            ...
            wifi_client_macs            693  OK
            wifi_client_telefonos       796  OK
            wifi_clients                785  OK
            wifi_sessions              1137  OK
          Todas las tablas coinciden con el paquete.
```

Si alguna tabla no coincide, lo dice en rojo y pregunta si seguir igual. **Lo normal es responder que no** y volver a restaurar: una restauración a medias es peor que ninguna, porque da tranquilidad sin darla.

> **Por qué el orden importa**
> El backend, al arrancar, corre las migraciones y crea las tablas. El archivo que se restaura también las crea. Si el backend arrancara primero, chocarían. Por eso el paso 9 levanta **solo Postgres**, restaura, y recién el paso 10 levanta el resto: entonces el backend ve las 29 migraciones ya anotadas y no aplica ninguna.

---

## 6. Al panel se entra con la contraseña de siempre

> En una **instalación vacía** se entra con el usuario y la contraseña elegidos en el paso 5. Lo de este punto es para la mudanza.

Los usuarios del panel vienen **adentro de los datos**. Se entra con **el mismo usuario y la misma contraseña que se usan hoy** en la PC de Windows.

Por eso el instalador no pregunta usuario ni contraseña del panel. Al terminar el paso 9 muestra qué usuarios encontró y ofrece ponerle una contraseña nueva a uno. Si aceptás:

- borra esa fila de usuarios y guarda el usuario y la contraseña nuevos en el `.env`;
- el sistema lo vuelve a crear al arrancar, con la contraseña nueva;
- **el registro de auditoría no se pierde**: sus entradas siguen ahí, solo quedan sin autor.

> **Por qué no pregunta, aunque sea "por las dudas"**
> El sistema, al arrancar, crea el usuario administrador del `.env` si no existe uno *con ese nombre*. Una versión anterior de este instalador lo preguntaba igual, y en la prueba sobre Leap quedó a la vista el problema: el usuario restaurado se llama `SISTEMAS`, en la pregunta quedó `admin`, y el sistema creó **una segunda cuenta de administrador** llamada `admin` que nadie sabía que existía. Ahora el `.env` se ajusta al usuario restaurado y no se crea nada.

---

## 7. Cuando termina

```
==========================================================
  ESTADO DEL SISTEMA
----------------------------------------------------------
  Instalación .......... completa
  Backend .............. OK
  Clientes ............. 785 en la base
  Respaldos ............ /var/lib/portalwifi/respaldos
----------------------------------------------------------
  Panel ................ https://192.168.1.50/
  Portal ............... https://192.168.1.50/portal/
==========================================================
```

### Comprobación a mano

```bash
cd /opt/PORTALWIFI/sistema

# Todo arriba
docker compose ps

# El backend responde
curl -sk https://localhost/api/health

# Los clientes están
docker compose exec -T postgres psql -U wifi_portal -d wifi_portal \
    -c "SELECT count(*) FROM wifi_clients;"
```

Después, entrá al panel desde otra PC y revisá que **Registro de Usuarios** y **Histórico de Conexiones** muestren la gente de siempre.

El navegador va a avisar que el certificado no es de confianza: es autofirmado. En las PC que usen el panel, instalá `sistema/nginx/ssl/portalwifi-ca.crt` como autoridad de confianza y el aviso desaparece.

### Dónde quedó cada cosa

```
/opt/PORTALWIFI/                                     el paquete
/opt/PORTALWIFI/instalar.sh                          el instalador
/opt/PORTALWIFI/sistema/                             el sistema (con versiones: apunta a versiones/X)
/opt/PORTALWIFI/versiones/                           una carpeta por versión (si se pasó a versiones)
/opt/PORTALWIFI/compartido/                          .env, certificado y Logs (si se pasó a versiones)
/opt/PORTALWIFI/sistema/.env                         configuración y contraseñas
/opt/PORTALWIFI/sistema/nginx/ssl/                   certificado HTTPS
/opt/PORTALWIFI/sistema/Logs/                        registros depurados (ZIP)
/opt/PORTALWIFI/datos/                               copia de los datos (borrarla al terminar)
/var/lib/portalwifi/respaldos/                       copias de seguridad automáticas
/var/lib/portalwifi/registros/                       copia diaria de los registros (guarda 5)
/var/lib/docker/volumes/portalwifi_postgres_data/    la base de datos
/var/lib/docker/volumes/portalwifi_promo_uploads/    la publicidad
/tmp/portalwifi-instalacion-FECHA.log                registro de la instalación
```

Y los comandos y servicios del sistema que deja puestos:

| Comando | Qué hace | Servicio que lo corre |
|---|---|---|
| `portalwifi` | versiones: actualizar, volver atrás, estado | — (a mano) |
| `portalwifi-red-wifi revisar` / `corregir` | la red hacia el WiFi (punto 9) | — (lo corre el instalador) |
| `portalwifi-unifi-reparar` | permisos de la base de UniFi y admin sin contraseña (punto 9) | — (lo corre el instalador) |
| `portalwifi-redireccion-portal` | el puerto 80 del WiFi hacia PORTALWIFI | `portalwifi-redireccion-portal.service`, al arrancar |
| `portalwifi-copia-registros` | copia diaria de los registros | `portalwifi-copia-registros.timer`, 00:20 |
| `portalwifi-copia-externa` | copias fuera del servidor (punto 12.1) | `portalwifi-copia-externa.timer`, cada 2 h (apagado hasta configurarlo) |

---

## 8. Lo que el instalador NO puede hacer

### El controlador UniFi en este servidor

Si elegiste instalarlo acá, el instalador lo deja **listo solo**: espera a que arranque (la primera vez tarda un par de minutos), le crea el administrador con el usuario y la contraseña que indicaste, y comprueba que se pueda entrar. No hace falta pasar por su asistente en el navegador.

Se entra en `https://IP_DEL_SERVIDOR:8443/manage/default/dashboard` (por `/manage` solo, UniFi 10 puede mostrar "UniFi está teniendo problemas con esta dirección"; ver CHANGELOG 1.30.0). Desde el panel: Configuración → Acciones → **Abrir UniFi**.

> **Procesadores viejos: MongoDB 4.4.** El controlador guarda sus datos en MongoDB, y MongoDB 5.0 en adelante exige un procesador con instrucciones **AVX**. Sin ellas se cae al arrancar con "Illegal instruction" y se reinicia en bucle. El instalador lo detecta solo y usa MongoDB 4.4 (`UNIFI_MONGO_VERSION=4.4` en el `.env`). Pasó en una instalación real, con un Intel Core i5 750 de 2009.

### Adoptar el punto de acceso

El AP sigue adoptado por el controlador anterior. Hay que restaurar una copia de seguridad del controlador viejo, o adoptarlo de nuevo. El detalle está en `sistema/docs/unifi-setup.md`.

> **Después de restaurar una copia de UniFi, correr siempre `portalwifi-unifi-reparar`.** La copia puede traer al administrador sin contraseña local, y entonces nadie puede entrar, ni PORTALWIFI. Ver el punto 9, *Después de restaurar una copia de UniFi*.

La restauración se hace desde el navegador, en `https://IP_DEL_SERVIDOR:8443/manage/default/dashboard` → Settings → System → Backups → Restore. Tarda unos minutos y el controlador se reinicia solo. Si se queda para siempre en "restaurando", es el permiso sobre `unifi_restore`: correr `portalwifi-unifi-reparar` y volver a intentar.

### Adoptar un AP nuevo

> **Desde la versión 1.14.0 esto se hace desde el panel:** *Configuración → Puntos de acceso*. El AP nuevo aparece en "Esperando para sumarse"; se le pone nombre y se toca **Sumar**. El panel asegura la dirección de reporte, activa la malla si llega por aire, lo adopta, sigue el firmware y la configuración paso a paso, le pone el nombre y avisa en la campanita (o deja una alerta grave si a los 20 minutos no terminó, con un botón **Reintentar**). El rol sale solo de cómo llega: **por cable = principal**, **por aire = esclavo de malla**. Lo de abajo queda para entender qué pasa por dentro y para el caso raro en que haga falta la consola.
>
> Los equipos de la lista **Equipos ignorados** no se ofrecen ni se dejan adoptar, aunque se llame a la API a mano. La lista arranca vacía; un equipo se agrega con **Ignorar** (sirve para AP de otra red que el controlador ve pero no son del WiFi de invitados).

**El problema que trabó la adopción, y que va a pasar con cualquier AP nuevo:** el controlador corre en Docker y, si nadie le dice otra cosa, le indica al AP que se reporte a su nombre de adentro del contenedor (`a60ca03d815d`) o a `unifi`, que el AP no encuentra. El AP acepta la adopción, nunca vuelve a reportarse, y queda trabado en **"Adoptando"**. En el registro del controlador aparece, una vez por minuto:

```
two-phase-adoption: timed out for device[aa:bb:cc:dd:ee:ff]
```

**Cómo quedó arreglado:** en el controlador, la dirección de reporte de los AP es **192.168.88.254** (*Settings → System → Advanced → Inform Host*: override, `192.168.88.254`). **Desde la versión 1.10.7 la mantiene el backend solo:** al arrancar y cada 30 minutos revisa la dirección de reporte y, si no es la del servidor, la corrige. Toma la IP de la configuración del portal de UniFi (la misma a la que se manda a los invitados), así que no hay que configurarla en otro lugar. Si la corrige, lo deja en los registros del backend (`Dirección de reporte de los AP corregida`) y como aviso en la campanita. Cubre los tres casos en que se pierde: una instalación nueva, una copia de UniFi restaurada, o alguien que la cambia en el controlador. Además la revisan `portalwifi-unifi-reparar` y el instalador, que la corre de nuevo después de crear el administrador de UniFi. Con eso, un AP nuevo se adopta con el botón *Adopt* y nada más.

**Si un AP igual queda trabado en "Adoptando"** (por ejemplo, uno que ya se había intentado adoptar antes):

1. Ver su dirección en el MikroTik (*IP → DHCP Server → Leases*, red `dhcp-lan`) o en UniFi.
2. Entrar por SSH desde el servidor. Un AP sin adoptar usa usuario `ubnt` y contraseña `ubnt`:
   ```bash
   ssh -o HostKeyAlgorithms=+ssh-rsa ubnt@192.168.88.X
   mca-cli-op info                                            # dice a dónde intenta reportarse
   mca-cli-op set-inform http://192.168.88.254:8080/inform    # la dirección buena
   ```
   (En el firmware 7 en adelante el comando es `mca-cli-op`; `info` solo no existe.)
3. En unos segundos el registro del controlador dice `adoption - completed`. Si el AP tiene firmware viejo, **el controlador lo actualiza solo**: son unos 4 minutos con el AP reiniciándose, sin WiFi.
4. Si lo "olvidaron" (*Forget*) a mitad de la adopción, el controlador avisa *"It will require factory reset to be adopted"*: reiniciarlo de fábrica (botón *reset* 10 segundos, o `syswrapper.sh restore-default` por SSH) y volver al paso 1.

**Después de adoptarlo:**

- Ponerle nombre (al principal, **PORTALWIFI**) y quitar del controlador el AP que reemplazó (*Forget*). Un AP viejo que sigue adoptado y desconectado deja el semáforo del panel en rojo ("AP caído") y hace saltar la alerta del reinicio nocturno.
- Comprobar que tenga dirección **en la red de invitados** (lease en `dhcp-guest`): la necesita para interceptar a los teléfonos y mandarlos al portal.
- Comprobar el semáforo del panel en verde y que se registre gente.

### Agregar AP para la malla (mesh)

> **Desde la 1.14.0, por el panel** (*Configuración → Puntos de acceso*), y **solo inalámbrico**:
>
> 1. **Antes del primer esclavo:** en *Salud de la malla*, **Fijar** el canal de 5 GHz del principal. La malla viaja por 5 GHz; en automático el principal puede saltar de canal y los esclavos se caen hasta encontrarlo. Se fija en el canal que ya usa, así nadie nota el cambio (si ese canal es de los compartidos con radares, del 52 al 144, se usa el 36).
> 2. Enchufar el AP nuevo a la corriente (inyector PoE), **sin cable de red**, a no más de una o dos habitaciones de un AP que ya funcione. En 1 a 3 minutos aparece en *Esperando para sumarse* con la leyenda **"Llega por aire → será esclavo"**.
>    **Si dice que ningún AP lo escucha con fuerza suficiente** (UniFi: `E_NoQualifyAdopter`; en el log del controlador, `doesn't meet rssi requirement 4 < 5`): está demasiado lejos. Sumarlo **en la misma sala que el principal** y después llevarlo a su lugar.
> 3. Ponerle nombre (por ejemplo `PORTALWIFI-Pasillo`) y **Sumar**. Tarda entre 3 y 8 minutos, casi siempre por la actualización de firmware; se puede salir de la pantalla. Los demás AP siguen dando WiFi mientras tanto.
> 4. Al terminar aparece en *La malla*, debajo de su principal, con la **señal hacia el principal**: buena (−65 dBm o mejor), regular (hasta −75) o débil. Si es débil, acercarlo o sacar obstáculos (paredes, estanterías metálicas): cada salto por aire divide la velocidad.
> 5. **Ubicar** hace parpadear la luz del AP 3 minutos, para reconocerlo en el local. En el menú **⋯** están *Cambiar el nombre*, *Reiniciar este AP* y *Quitarlo del controlador*. No deja quitar el último AP.
>
> A qué AP se cuelga cada esclavo lo elige UniFi (el de mejor señal), que es lo recomendado con pocos AP. El reinicio nocturno reinicia **primero los esclavos y después los principales**: la orden a un esclavo viaja por su principal.

La malla ya está habilitada en el controlador (el ajuste *Wireless Meshing* está encendido; en la base, `setting.connectivity.enabled = true`), y la red **WiFi-Invitados** se emite en **todos** los AP. Un AP que se suma no necesita configuración de red.

1. **Adoptarlo primero con cable**, conectado al MikroTik (o a un switch en la misma red), siguiendo *Adoptar un AP nuevo*. Así recibe la configuración y la actualización de firmware con un enlace estable.
2. Desconectarlo y llevarlo a su lugar, con alimentación propia (inyector PoE). Sin cable de red, se engancha por aire al AP principal: en UniFi aparece con enlace *Wireless* (mesh).
3. **No hace falta adoptarlo en su lugar final**: un AP de fábrica sin cable también aparece para adoptar por aire, pero el cable es más rápido y seguro.
4. Comprobar en UniFi la calidad del enlace mesh (*Uplink*). Cada salto por aire divide la velocidad: conviene que cada AP de la malla vea directamente al principal, o tenga cable si se puede.
5. El reinicio nocturno de la 1:00 (punto 12.2) reinicia **todos** los AP adoptados, también los de la malla, y comprueba que vuelva cada uno.

### Configurar el MikroTik

El archivo `mikrotik-hex-s.rsc` **no se aplica solo**. Hay que cargarlo en el router con Winbox o WebFig. El detalle está en `sistema/docs/mikrotik-setup.md`.

Es lo que hace que el límite de velocidad se cumpla de verdad: UniFi acepta el límite pero no lo aplica.

---

## 9. Cuando algo sale mal

El instalador deja un registro completo en `/tmp/portalwifi-instalacion-FECHA.log`. Cuando un paso falla, muestra las últimas 15 líneas y dice dónde está el archivo entero.

| Síntoma | Qué pasa | Qué hacer |
|---|---|---|
| `No se pudieron actualizar los repositorios` | Sin salida a internet, o repositorios desactivados. | `zypper repos` para ver cuáles hay; `ping 8.8.8.8` para la red. |
| `sudo`: contraseña incorrecta tres veces | En openSUSE pide la de **root**. | Escribir la de root, o correr todo como root (`su -`). |
| `Docker está instalado pero no responde` | Con usuario normal: el cambio de grupo no aplicó. | Cerrar sesión y volver a entrar, o `newgrp docker`. |
| `El archivo de la base de datos está incompleto` | El paquete se copió mal (pendrive retirado a mitad de copia). | Volver a copiar la carpeta `PORTALWIFI` entera. |
| Alguna tabla no coincide en el paso 9 | La carga quedó a medias. | Volver a correr el instalador y responder **sí** a borrar y restaurar. |
| nginx o el backend se caen con `Permission denied` | SELinux (Leap 16) no dejó a los contenedores leer las carpetas. | `zypper install container-selinux` y volver a correr el instalador. |
| La IP del panel sale vacía | El servidor no tiene ninguna red configurada todavía. | Configurar la red con IP fija y volver a correr el instalador. |
| El backend no responde al final | Suele ser la base o un dato del `.env`. | `docker compose logs -f backend` |
| Los clientes se conectan pero no ven el formulario, y nginx no registra nada | Falta la ruta de vuelta hacia la red de invitados. | `portalwifi-red-wifi revisar`; si falta, `portalwifi-red-wifi corregir`. Ver *La red hacia el WiFi*, abajo. |
| El servidor entero se quedó sin internet después de conectarlo al MikroTik | La placa del MikroTik tomó una ruta por defecto por DHCP. | `portalwifi-red-wifi corregir`. Ver *La red hacia el WiFi*, abajo. |
| El portal no aparece, los teléfonos no consiguen ni dirección, y el servidor da todo en verde | El AP se colgó: sigue conectado por cable pero no pasa el tráfico del WiFi. | Reiniciar el AP. Ver *El AP deja de pasar el tráfico del WiFi*, abajo. |
| Los clientes se conectan pero no ven el formulario, y la ruta está bien | El portal cautivo de UniFi no quedó configurado. | Ver `sistema/docs/unifi-setup.md`, sección 3. |
| Restaurar una copia de UniFi se queda en "restaurando" | Al usuario de la base de UniFi le falta el permiso sobre `unifi_restore`. | `portalwifi-unifi-reparar` y volver a restaurar. |
| Un AP nuevo no se puede adoptar: queda en "Adoptando" | El controlador le indica una dirección de reporte que el AP no alcanza. | `portalwifi-unifi-reparar`. Ver punto 8, *Adoptar un AP nuevo*. |
| Después de restaurar UniFi nadie puede entrar al controlador (ni PORTALWIFI) | La copia trajo al admin sin contraseña local. | `portalwifi-unifi-reparar`. Ver *Después de restaurar una copia de UniFi*, abajo. |
| Fallan las copias de seguridad automáticas | Permisos de la carpeta. | `docker compose exec -u 0 backend chown -R appuser:appgroup /app/respaldos` |
| La campanita avisa "no hay copia fuera del servidor" | La otra PC está apagada, cambió su contraseña, o se llenó. | `portalwifi-copia-externa estado` dice cuál comprobación falló. Si cambió la contraseña: `portalwifi-copia-externa configurar`. Ver 12.1. |
| Un contenedor se cae, no arranca, o hay que reiniciarlo | — | Ver `OPERACION-DOCKER.md`. |

### El puerto 80 lo usa otro programa

Si el servidor ya tiene otra aplicación en el puerto 80 (un Apache, por ejemplo), el instalador **no se lo saca**: puede estar en uso. PORTALWIFI queda en otro puerto HTTP, el que elijas en el paso 5 (en una instalación real, el **8085**).

El problema es que UniFi manda a los teléfonos del WiFi a `http://IP/guest/...`, sin número de puerto, o sea al 80. A UniFi no se le puede indicar otro.

**Lo que hace el instalador:** pone una regla en el firewall del sistema que desvía al puerto de PORTALWIFI **solo lo que llega al 80 desde la red del WiFi** (`MIKROTIK_RED_INVITADOS` en el `.env`, 10.99.0.0/21). Las PC de la oficina siguen llegando al otro programa como siempre. **El otro programa no se toca**: ni su configuración ni sus aplicaciones.

La regla la pone el servicio `portalwifi-redireccion-portal`, que la vuelve a poner en cada arranque:

```bash
portalwifi-redireccion-portal estado     # ¿está puesta?
systemctl restart portalwifi-redireccion-portal   # volver a ponerla (lee la red y el puerto del .env)
systemctl disable --now portalwifi-redireccion-portal   # sacarla
```

**La condición:** los teléfonos tienen que llegar al servidor con su dirección de la red del WiFi, sin que el router la cambie en el camino (sin NAT entre la red de invitados y el servidor). Es lo mismo que ya necesitaba la PC de Windows, y para lo que tenía configurada la ruta de vuelta. Se confirma con un teléfono real cuando se conectan los equipos: si el formulario no aparece, lo primero es revisar eso.

> **Con firewalld activo**, un `firewall-cmd --reload` borra esta regla. Después de uno, `systemctl restart portalwifi-redireccion-portal`. En una instalación real firewalld está apagado.

### La red hacia el WiFi

Dos fallas de red que tuvo una instalación real al pasar a producción. Ninguna da un error que apunte a la causa, y por eso el instalador las revisa solo (paso 7):

**1. Falta la ruta de vuelta hacia los invitados.** Los teléfonos están en la red de invitados (`10.99.0.0/21`), detrás del MikroTik. Sin una ruta que diga "a esa red, por el MikroTik", el servidor les contesta por su salida a internet y la respuesta nunca vuelve: el teléfono queda **conectado sin internet** y el portal no aparece. Lo engañoso es que todo lo demás da verde. Los paquetes del teléfono llegan (se ven en el contador de la regla del portal en el MikroTik), pero nginx no registra nada, porque sin respuesta no llega a haber conexión.

**2. La placa del MikroTik le roba la salida a internet al servidor.** Si la placa que va al MikroTik toma dirección por DHCP, el MikroTik le da también una ruta por defecto. El servidor pasa a salir a internet por el MikroTik y no por la oficina, y cuando eso falla se queda **sin internet el servidor entero**, con las demás aplicaciones de la empresa. Pasó dos veces. Además, el servidor no debe recibir internet del MikroTik: esa placa es solo para hablar con el MikroTik, el AP y los teléfonos.

```bash
portalwifi-red-wifi revisar     # solo mira, no cambia nada
portalwifi-red-wifi corregir    # agrega la ruta y le quita la salida a internet a esa placa
```

Qué hace `corregir`:

- **Agrega la ruta** hacia los invitados en el momento, y la guarda para los próximos arranques (en `/etc/sysconfig/network/ifroute-PLACA` con wicked, o en la conexión de NetworkManager en Leap 16). Agregar una ruta no corta nada.
- **Le quita a la placa del MikroTik la posibilidad de dar ruta por defecto**: `DHCLIENT_SET_DEFAULT_ROUTE='no'` con DHCP, y saca el `GATEWAY` y las líneas `default` si es fija (con NetworkManager, `ipv4.never-default yes`). La ruta por defecto que tenga en ese momento la borra **solo si el servidor tiene otra salida a internet**. Si la única salida es por el MikroTik, no la toca, porque dejaría al servidor sin internet: avisa, y hay que conectar la otra placa a la red de la oficina.
- **No reinicia la red ni ninguna placa.** Antes de cambiar un archivo deja una copia al lado (`.antes-portalwifi-FECHA`).

Lee la dirección del MikroTik y la red de invitados del `.env` (`MIKROTIK_URL`, `MIKROTIK_RED_INVITADOS`). Si el servidor todavía no está conectado al MikroTik, dice que lo revisa después: es lo normal antes de conectar los equipos. **Cuando se conecten, correr `portalwifi-red-wifi revisar`.**

Así quedó una instalación real (ejemplo):

```
eth1  192.168.1.50    oficina; la ruta por defecto va por acá (192.168.1.1)
eth0  192.168.88.254  MikroTik; fija, SIN gateway
      10.99.0.0/21 via 192.168.88.1  (en /etc/sysconfig/network/ifroute-eth0)
```

> **Recomendado:** en el MikroTik, dejar reservada la dirección del servidor (*IP → DHCP Server → Leases → Make Static*), para que no cambie aunque la placa tome dirección por DHCP. En la empresa es la 192.168.88.254.

### El AP deja de pasar el tráfico del WiFi

Pasó el **1 de octubre de 2026, de 17:42 a 18:12**, en hora pico: el portal dejó de aparecer y no se registró nadie durante media hora.

**Qué tenía de engañoso.** Todo lo del servidor daba verde: los contenedores arriba, la redirección puesta, la ruta a los invitados bien, el portal respondiendo, el MikroTik con internet. El AP seguía **conectado por cable** al MikroTik (el puerto ether2 no se cayó ni una vez) y seguía apareciendo como conectado en UniFi. Pero había dejado de pasar el tráfico del WiFi. Los teléfonos se asociaban a la red y no conseguían ni siquiera una dirección, así que nunca llegaban a pedir el portal.

**Cómo se reconoce:**

1. En el registro del MikroTik (*Log*), **dejan de aparecer** las líneas `dhcp-guest assigned … ` de los teléfonos, y aparece `dhcp-guest offering lease … without success`: el MikroTik le ofrece dirección a un teléfono y la respuesta nunca le llega.
2. En el servidor, el contador de la redirección del portal **deja de subir**:
   ```bash
   iptables -t nat -L PREROUTING -v -n -x | grep portalwifi-portal   # mirarlo dos veces, con un minuto de diferencia
   ```
3. En nginx no aparece ningún pedido con `host=192.168.88.254`:
   ```bash
   cd /opt/PORTALWIFI/sistema && docker compose logs --tail 300 nginx | grep -c 'host=192.168.88.254'
   ```

Si pasan las tres cosas con el servidor en verde, el problema es el AP.

**Qué hacer: reiniciar el AP.**

- Desde el panel: *Configuración → Puntos de acceso* (uno solo) o *Configuración → Acciones → Reiniciar todos*.
- Desde UniFi: `https://IP-DEL-SERVIDOR:8443/manage/default/dashboard` (o el botón *Abrir UniFi* del panel) → *Devices* → **PORTALWIFI** → *Restart*. Tarda unos 2 minutos en volver.
- Si UniFi no lo puede reiniciar: desenchufar el cable del AP (o su inyector PoE), esperar 10 segundos y volver a enchufarlo. Así se resolvió el 1 de octubre: el MikroTik registra que el enlace del AP se cortó y volvió a las 18:02 y a las 18:06 (lo que se ve al desenchufarlo y enchufarlo), y a las 18:12 volvieron los registros.

Después de reiniciarlo, el AP puede volver **con otra dirección** de la red del MikroTik (el 1 de octubre pasó de 192.168.88.200 a 192.168.88.199). No afecta en nada: el AP busca al controlador por la dirección del servidor, no al revés.

**Es la única vez que pasó** desde que el sistema está en el servidor. Si se repite, conviene mirar la alimentación del AP (inyector PoE, cable) y su firmware (6.7.54 al 1 de octubre).

**Desde la versión 1.10.0 el AP se reinicia solo todas las noches a la 1:00** (punto 12.2), para que no acumule días encendido.

### Después de restaurar una copia de UniFi

```bash
portalwifi-unifi-reparar                  # revisa y repara; lo que está bien no lo toca
portalwifi-unifi-reparar --forzar-clave   # además le pone al admin la contraseña del .env
```

Repara dos cosas que pasaron al llevar la copia del controlador de Windows al servidor:

1. **El permiso sobre `unifi_restore`.** El controlador entra a su base (MongoDB) con un usuario que tiene que ser dueño de cuatro bases: `unifi`, `unifi_stat`, `unifi_audit` y `unifi_restore`. La última es la que usa para restaurar: sin ella, la restauración se queda para siempre en "restaurando" ("not authorized on unifi_restore"). En una instalación nueva el permiso ya viene; puede faltar si se reinstala conservando la base de UniFi de antes.
2. **El administrador sin contraseña.** Una copia hecha en un controlador con cuenta de Ubiquiti trae al administrador **sin contraseña local**. Después de restaurarla no entra nadie: ni la persona, ni el backend de PORTALWIFI, que usa `UNIFI_USERNAME` y `UNIFI_PASSWORD` del `.env`. Se le pone la contraseña del `.env`. Si el administrador ya tiene contraseña, no se toca, salvo con `--forzar-clave`.

Al final entra al controlador con el usuario del `.env`, como lo hace el backend. Si entra, PORTALWIFI también va a poder.

### SELinux en Leap 16

Leap 16 viene con **SELinux activo** (Leap 15 usaba AppArmor), y el Docker de openSUSE viene configurado para respetarlo. Con esa combinación, los contenedores no pueden usar las carpetas del servidor que se les montan salvo que estén etiquetadas para contenedores. El síntoma no apunta a la causa: nginx arranca y muere con "Permission denied" leyendo su propia configuración.

El instalador lo detecta solo: instala `container-selinux` y etiqueta la carpeta del sistema y la de respaldos antes de levantar los contenedores. **No desactives SELinux** para "arreglarlo": no hace falta.

Si alguna vez movés la carpeta de respaldos a otro disco, etiquetá la nueva:

```bash
sudo chcon -R -t container_file_t /ruta/nueva/de/respaldos
```

### Mostrar un nombre en vez de la IP en el teléfono

Para que la barra del navegador del teléfono muestre un nombre (por ejemplo
**wifi.portal**) y no la IP del servidor, UniFi tiene que redirigir a ese
nombre. Hace falta que las tres piezas estén:

1. En el MikroTik, la entrada DNS `wifi.portal → 192.168.88.254`
   (sección 6 de `mikrotik-hex-s.rsc`). Los invitados usan al router como DNS.
2. En UniFi, *Guest Hotspot*: "Usar nombre de host" encendido, con
   `wifi.portal`.
3. Comprobar desde el servidor: `dig +short @192.168.88.1 wifi.portal`
   tiene que dar `192.168.88.254`.

Si el portal deja de aparecer y se sospecha del nombre, apagar "Usar nombre de
host" en UniFi vuelve a la IP al instante. El instalador respeta el ajuste
como esté (desde la 1.29.4).

**"DNS privado" en los teléfonos:** usar un nombre no agrega riesgo frente a
la IP. En Android, la ventana del portal se salta el DNS privado aunque esté
en modo estricto (código de Android: `CaptivePortalLoginActivity` usa
`getPrivateDnsBypassingCopy()`), así que el nombre se resuelve con el router.
Los teléfonos con DNS cifrado que no ven el portal fallan en la *detección*,
que no depende del nombre, y les pasa igual con la IP; se arregla poniendo el
DNS privado en "Automático". El único caso nuevo es muy raro: alguien abre a
mano un navegador con "DNS seguro" de un proveedor fijo.

### Dos ajustes de UniFi que rompen el portal sin dar ningún error

Vale la pena conocerlos porque no dejan rastro: ni en el teléfono, ni en el controlador, ni en los registros de NGINX, porque la petición nunca llega a salir del teléfono.

- **`portal_use_hostname = true` sin la entrada de DNS** — UniFi manda a los invitados a un *nombre* en vez de a la IP. Ese nombre tiene que resolver por DNS dentro de la red de invitados; si no hay una entrada estática en el router, el teléfono no llega a ningún lado.
- **`redirect_https = true`** — manda a los invitados por HTTPS. Con certificado autofirmado, el mini-navegador de portal cautivo de Android y iOS no ofrece el "continuar igual" que sí da un navegador normal: falla y listo.

El paso 12 deja `redirect_https` en `false`, y `portal_use_hostname` en `false` **salvo que ya esté encendido con un nombre cargado** (desde la 1.29.4 lo respeta). Después **relee la configuración del controlador** para comprobarlo, en vez de confiar en que la respuesta haya sido correcta. Si se enciende el nombre, revisar que la entrada de DNS esté en el MikroTik.

---

## 10. Encender, apagar, reiniciar y comprobar

Todo eso está en su propia guía, **`OPERACION-DOCKER.md`**, en la misma carpeta que este manual. Es la que conviene tener a mano en el día a día.

Lo mínimo, como root:

```bash
cd /opt/PORTALWIFI/sistema

docker compose ps                    # ¿están todos arriba?
curl -sk https://localhost/api/health ; echo    # ¿responde?
docker compose up -d                 # encender lo que falte (ante la duda, este)
docker compose restart               # reiniciar todo
docker compose logs --tail 100 backend          # ver qué pasó
```

Y lo único que **nunca** hay que hacer: `docker compose down -v`. La `-v` borra la base de datos.

---

## 10 bis. Versiones: publicar cambios y volver a la versión anterior

El servidor guarda varias versiones de PORTALWIFI una al lado de la otra. Cada cambio al sistema se guarda en git con un número de versión (1.8.0, 1.8.1…) y se publica desde la PC de desarrollo con **`Versiones PORTALWIFI/Publicar version.ps1`**.

El instalador deja puesto el comando `portalwifi` y, al final, pregunta si pasa el sistema a este esquema. Si se le dijo que no, se hace después con `portalwifi inicializar VERSION` (por ejemplo, `portalwifi inicializar 1.9.1`). Necesita el sistema en `/opt/PORTALWIFI/sistema`.

**Volver atrás es siempre manual.** Si una versión nueva no responde después de instalarla, el publicador **avisa y la deja en uso**: nunca cambia de versión por su cuenta. Quien administra revisa y decide:

```bash
portalwifi estado                    # ¿qué está pasando?
portalwifi volver-atras              # menú: elegís a qué versión volver (segundos)
portalwifi volver-atras 1.8.0        # directo a una versión en particular
portalwifi volver-atras --con-datos  # a la inmediatamente anterior, y la base a
                                   # como estaba antes de la actualización
                                   # (borra lo que pasó desde entonces; pide
                                   # escribir RESTAURAR)
portalwifi versiones                 # cuáles hay y cuál está en uso
```

`portalwifi volver-atras` sin nada muestra las versiones instaladas numeradas, marca la anterior (la que se elige con Enter) y pide confirmación antes de cambiar.

Desde la PC también se puede volver con **`Volver atras.ps1`**.

Volver atrás **no borra clientes**: la base de datos es la misma para todas las versiones. Solo `--con-datos` la restaura, y por eso pide confirmación.

El procedimiento completo —cómo guardar una versión, qué hacer si falla, y las reglas para que volver atrás siempre funcione— está en `Versiones PORTALWIFI/LEEME.txt`.

---

## 11. Desinstalar

Esto es para **sacar** PORTALWIFI del servidor, no para volver a una versión anterior (eso es el punto 10 bis).

```bash
cd /opt/PORTALWIFI
bash desinstalar.sh
```

Sirve para dos cosas: limpiar una instalación que se cortó por la mitad, y desinstalar todo.

Nunca borra nada sin mostrar antes exactamente qué va a borrar, y para borrar datos de clientes hay que **escribir** una palabra: apretar Enter por costumbre no alcanza.

**La PC de Windows no se toca.** Mientras no la apagues, sigue siendo el sistema en producción con todos sus datos. Conviene dejarla andando hasta comprobar que el servidor funciona, y recién ahí apagarla.

> Si las dos quedan encendidas y atendiendo la misma red, los clientes van a quedar registrados en una o en otra según a cuál lleguen. Para la prueba, mantené el AP apuntando a un solo sistema.

---

## 12. Después: las copias de seguridad

El sistema guarda una copia cada 4 horas en la carpeta que elegiste (`/var/lib/portalwifi/respaldos` por defecto), con cinco comprobaciones sobre cada archivo. Las 4 horas se cuentan desde la última copia guardada, no desde que arrancó el sistema: reiniciar o cambiar de versión no hace que se salte ninguna (desde la 1.9.0).

Esas copias **también tienen cédulas y teléfonos**. Valen el mismo cuidado que el paquete de instalación.

### 12.1 Copia fuera del servidor

Si el disco del servidor se daña, las copias se van con él. Por eso el servidor las lleva también a **otra PC de la red**, sin tocar la carpeta de siempre. La carpeta de la otra PC (`\\IP\recurso`) se elige con `portalwifi-copia-externa configurar`.

**Qué queda en la otra PC:**

```
backup-portal-wifi\
  Diarios\     29-09-2026.json          la última copia de cada día: 5 días
  Semanales\   Semana-39-2026 (21-09-2026 al 27-09-2026).json
                                        la última de cada semana cerrada: 2
  LEEME.txt    qué es cada cosa y cómo se restaura
  Estado.txt   cómo salió la última vez, con las 5 comprobaciones
  Registro.txt una línea por cada vez que corrió
```

**Cuándo corre:** sola, cada 2 horas de 07:05 a 23:05 (`portalwifi-copia-externa.timer`). Si el servidor estaba apagado, corre al encender. Copia solo lo que falta o cambió: correr seguido no duplica nada.

**Las cinco comprobaciones:**

1. Hay una copia reciente en el servidor (de menos de 26 horas). Si no, las copias automáticas se detuvieron y llevar la vieja no protege nada.
2. La copia del servidor se puede restaurar. Usa el mismo verificador que el panel al importar.
3. La carpeta de la otra PC responde, deja escribir y tiene lugar.
4. Cada archivo llegó entero: se relee **desde la otra PC** (sin caché) y su huella sha256 tiene que ser igual a la del original.
5. La copia que quedó en la otra PC se puede restaurar (el verificador otra vez, sobre lo releído).

Cada archivo se escribe con otro nombre y se renombra recién al pasar la 4, así nunca queda a la vista un archivo a medias.

**Si falla:** se reintenta 3 veces, un minuto entre cada una. La otra PC puede estar apagada de noche, así que un fallo suelto no avisa. La campanita del panel avisa recién cuando pasaron **24 horas sin ninguna copia buena**.

**Qué se borra:** solo en la otra PC y solo después de una copia buena. Se borran los diarios que pasan de los 5 más nuevos y los semanales que pasan de los 2 más nuevos. Se cuenta lo que hay **en la otra PC**, no en el servidor: si el servidor se rompe y se reinstala vacío, las copias de afuera no se borran por eso.

**Comandos, en el servidor:**

```bash
portalwifi-copia-externa configurar   # carpeta, usuario y contraseña de la otra PC; prueba y enciende el reloj
portalwifi-copia-externa copiar       # hacerla ahora, sin esperar
portalwifi-copia-externa probar       # solo ver que la otra PC responde y deja escribir
portalwifi-copia-externa estado       # cómo salió la última vez y cuándo corre la próxima
```

El instalador la deja instalada pero **apagada**. Se enciende con `configurar`, que pide la carpeta compartida, el usuario y la contraseña (sin mostrarla) y la guarda en `/etc/portalwifi/copia-externa.cred` (solo root puede leerla).

**Cambiar la PC de destino o cuántas se guardan:** editar `/etc/portalwifi/copia-externa.conf` (`DESTINO_RECURSO`, `DESTINO_CARPETA`, `DESTINO_VISIBLE`, `DIARIOS`, `SEMANALES`) y correr `portalwifi-copia-externa probar`.

**Restaurar desde la otra PC:** en el panel, Acciones → Respaldo → Importar, y elegir el `.json` de `Diarios` (o de `Semanales`, para ir más atrás). Si se perdió el servidor entero, primero reinstalar PORTALWIFI con este instalador y después importar.

> La carpeta de la otra PC tiene cédulas y teléfonos. No debería estar abierta a toda la oficina.

### 12.2 Reinicio nocturno del AP

Desde la versión 1.10.0, **todas las noches a la 1:00** el backend reinicia los puntos de acceso adoptados en UniFi, para que arranquen el día frescos. Existe por el incidente del 1 de octubre de 2026 (punto 9, *El AP deja de pasar el tráfico del WiFi*): el AP se colgó en hora pico y solo volvió reiniciándolo.

**Qué hace, paso a paso:**

1. A la 1:00 manda la orden de reiniciar a cada AP adoptado (los que esperan adopción, como el U6 LR de la oficina, no se tocan).
2. Espera a que cada uno vuelva **en línea y con un tiempo encendido menor al que pasó desde la orden**. Eso prueba que se reinició de verdad: el controlador acepta la orden aunque el AP no la cumpla. Un U6+ tarda unos 2 min 15 s. Espera hasta 15 minutos.
3. Anota el resultado en los registros, en la auditoría y en la campanita del panel.

Si a la 1:00 el backend estaba apagado (un reinicio del servidor, una versión nueva), lo hace al volver, siempre que no haya pasado más de una hora. Más tarde no lo hace, para que no caiga con el local abierto, y vuelve a intentar la noche siguiente. Nunca lo hace dos veces la misma noche.

**Mientras dura (unos 2 minutos) no hay WiFi.** Los que estén conectados a esa hora se desconectan. Si alguno tenía sesión sin límite, puede cerrársele, porque el sistema da por ido a un equipo que falta más de 3 minutos.

**Qué queda en la campanita:**

| Resultado | Aviso | Se quita |
|---|---|---|
| El AP se reinició y volvió | normal: *Reinicio nocturno del AP: hecho* (con cuánto tardó) | al verlo |
| Aceptó la orden pero no se reinició | normal: *…no se reinició* (sigue funcionando) | al verlo |
| No volvió en 15 minutos | **grave**: *El AP no volvió después del reinicio nocturno* | sola, cuando el AP vuelve (se mira cada minuto), o al marcarla como solucionada |
| El controlador no aceptó la orden | **grave**: *No se pudo hacer el reinicio nocturno del AP* | sola, la próxima vez que un reinicio salga bien, o al marcarla |

**Qué queda en los registros del backend:**

```
Reinicio nocturno de los AP programado …                       (al arrancar el backend)
Reinicio nocturno de los AP: mandando la orden                  aps: ["PORTALWIFI (aa:bb:cc:dd:ee:ff)"]
Reinicio nocturno de los AP: orden enviada, esperando a que vuelvan
Reinicio nocturno: el AP volvió en línea                        ap, volvioEn: "2 min 20 s", uptimeSegundos
Reinicio nocturno de los AP: terminado bien
— o, si algo salió mal —
Reinicio nocturno: estos AP NO volvieron en línea               (error)
Reinicio nocturno de los AP: el controlador no aceptó la orden  (error)
Reinicio nocturno: el AP aceptó la orden pero no se reinició    (advertencia)
El AP volvió en línea: se cerró la alerta del reinicio nocturno
```

Para verlos:

```bash
cd /opt/PORTALWIFI/sistema
docker compose logs --tail 3000 backend | grep -i "reinicio nocturno\|volvió en línea"
```

En la **copia diaria de registros** (00:20, punto 7) quedan en el archivo del día: el reinicio de la madrugada del 2 de octubre está en `registros-2026-10-02.tar.gz`, que se arma el 3 a las 00:20. En la **auditoría** (página *Logs* del panel) queda la acción `ap_reinicio_nocturno`, con los AP reiniciados.

**Apagarlo o cambiar la hora:**

- Apagar o encender: panel → *Configuración* → **Reinicio nocturno del AP**.
- Cambiar la hora (por ejemplo, a las 3:30). No tiene botón en el panel a propósito, porque casi nunca hace falta. Se cambia en la base:
  ```bash
  cd /opt/PORTALWIFI/sistema
  docker compose exec -T postgres psql -U wifi_portal -d wifi_portal -c \
    "INSERT INTO settings (key, value, updated_at) VALUES ('reinicio_ap_hora', '03:30', now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();"
  ```
  El backend lo toma solo en menos de un minuto (los ajustes se guardan en memoria 30 segundos). No hace falta reiniciar nada.

### 12.3 La campanita: avisos y alertas graves

Desde la versión 1.10.0 la campanita del panel distingue dos clases de aviso:

- **Normales** (número en azul): *pasó esto* (copia generada, logs archivados, reinicio nocturno hecho, el AP volvió). **Se quitan al verlos**: al abrir la campanita se marcan como vistos, se pueden leer mientras está abierta y desaparecen al cerrarla.
- **Graves** (número en rojo, recuadro rojo, siempre arriba): *esto no anda*. **No se quitan por verlas.** Se quitan solas cuando el sistema comprueba que se solucionó, o con **Marcar como solucionada**. Queda en la auditoría (`alerta_marcada_solucionada`) y en los registros del backend quién la marcó.

| Alerta grave | Se quita sola cuando… |
|---|---|
| La copia de seguridad se detuvo tras 3 intentos (`respaldo_fallido`) | vuelve a salir bien una copia |
| Hace más de 24 h que no hay copia fuera del servidor (`copia_externa_fallida`) | una copia externa vuelve a salir bien |
| El AP no volvió después del reinicio nocturno (`ap_no_volvio`) | todos los AP vuelven a estar en línea |
| No se pudo hacer el reinicio nocturno (`ap_reinicio_fallido`) | un reinicio nocturno sale bien |

Si una grave se marca como solucionada y el problema sigue, el sistema vuelve a avisar la próxima vez que lo detecta. Una grave que se repite (por ejemplo, el mismo problema varias noches seguidas) no se duplica: queda la primera, que dice desde cuándo viene pasando.

Todo queda guardado en la tabla `notificaciones`, también lo ya visto y lo resuelto (`vista_at`, `resuelta_at`, `resuelta_como`, `resuelta_por`), para poder reconstruir después qué pasó.

El detalle está en `sistema/docs/respaldo.md`, y cómo restaurar en `sistema/docs/recuperacion.md`.

---

### 12.4 "El portal y la publicidad cargan lento" o "no hay internet"

Antes de tocar el servidor, conviene descartar en este orden. El 05-10-2026
el servidor respondía en milisegundos y el problema estaba afuera.

1. **¿Se cayó el proveedor?** Desde la 1.13.0 el sistema lo vigila solo: si
   hay un corte en curso, la campanita tiene una alerta grave "Sin internet
   del proveedor", y Estadísticas → Publicidad y sistema → "Cortes del
   proveedor de internet" lista los anteriores con hora y duración. Para ver
   el detalle a mano, en el MikroTik, mirar `ether1` (la que va al
   proveedor): `/interface print stats` (contador *link-downs*) y
   `/log print where message~"ether1"`. Si dice *link down*, NADIE en el WiFi
   tiene internet mientras dura, y no hay nada que arreglar en PORTALWIFI:
   revisar el cable y el módem/ONT del proveedor, y si se repite, llamar al
   proveedor con las horas del log. El 05-10 hubo dos caídas de ~4,7 minutos
   (11:28 y 13:19) y 61 caídas de enlace en 6 días.
2. **¿El WiFi está saturado?** En UniFi, el AP → radio de 2,4 GHz: uso del
   canal e interferencia. El 05-10: canal 6 al 92 % de uso, con 79 % de
   interferencia. Probar un canal fijo (1 u 11) en vez de automático, y
   empujar los equipos a 5 GHz.
3. **¿La señal llega?** Si muchos invitados están peor que −75 dBm, la
   publicidad y el portal tardan aunque todo lo demás esté bien. Se arregla
   con más APs (la malla prevista), no desde el servidor.
4. **Recién entonces, el servidor:** `portalwifi estado`, y
   `curl -s -o /dev/null -w "%{time_total}
" http://127.0.0.1:8085/portal/`
   en el servidor (tiene que dar menos de 0,05 s).

La publicidad en video, desde la 1.12.2, se precarga mientras la persona llena
el formulario, se sirve por tramos y el sistema le pone el índice al principio
solo. Igual conviene subir videos cortos y livianos: menos de 2 MB para unos
15 segundos alcanza en la pantalla de un teléfono.

**Desde la 1.16.0 el sistema comprime solo lo que se sube** (`optimizarPromoService.ts`, ffmpeg dentro del contenedor del backend):

| Se sube | Queda |
|---|---|
| Video (MP4, MOV, WebM) | MP4 H.264, CRF 28, lado corto de 720 como máximo (respeta lo vertical), sin audio, con el índice al principio |
| GIF | **No se aceptan** desde la 1.16.2 (decisión del usuario). Para una animación, subir un video MP4 corto |
| JPG | 1080 px de ancho como máximo, calidad ~85 |
| PNG sin transparencia | JPG, 1080 px, calidad ~85 |
| PNG con transparencia | PNG de 1080 px (un JPG le pondría fondo negro) |
| WebP | WebP de 1080 px, calidad 85 |

- Lo subido se publica **en el acto**; la versión liviana lo reemplaza cuando termina (unos segundos para una imagen, medio minuto o un minuto para un video, con prioridad baja para no quitarle CPU al portal). En Publicidad se ve "Optimizando…" y después el peso antes y después.
- Si el resultado no pesa menos, se deja lo subido. Si ffmpeg falla, también, y queda un aviso en la campanita.
- Lo subido se guarda en el volumen de la publicidad, en `uploads/promo/originales/`. **Usar la original** en el panel vuelve a él. Se borra al subir otra publicidad o al quitarla.
- El video del 05-10-2026 dio exactamente lo mismo que la compresión a mano: 4 MB → 1,46 MB.

A mano, si alguna vez hace falta (es lo mismo que hace el sistema):

    ffmpeg -i original.mp4 -an -c:v libx264 -profile:v main -preset slow \
           -crf 28 -pix_fmt yuv420p -movflags +faststart comprimido.mp4

## 13. Referencias

En la carpeta del paquete, junto a este manual:

| Archivo | Para qué |
|---|---|
| `OPERACION-DOCKER.md` | Encender, apagar, reiniciar, ver registros y comprobar que todo funciona. |
| `LEEME.txt` | El resumen de una página. |

Dentro del paquete, en `sistema/docs/`:

| Archivo | Para qué |
|---|---|
| `manual-administrador.md` | Usar el panel día a día. |
| `unifi-setup.md` | VLAN, SSID y portal cautivo. |
| `mikrotik-setup.md` | Configurar el router. |
| `respaldo.md` | Copias de seguridad. |
| `recuperacion.md` | Cuando algo se rompe. |
| `produccion.md` | Certificado real, dominio, endurecimiento. |

---

## Apéndice — Cómo se probó este instalador

Se corrió **el instalador completo, de principio a fin**, en servidores openSUSE Leap 16.0 y 15.6 recién creados, con el paquete real (785 clientes), respondiendo las preguntas como lo haría una persona. Se comprobó:

- que Docker, docker compose y Node.js se instalan solos desde los repositorios libres de Leap, sin licencia;
- que la IP del servidor sale bien aunque no esté instalado el comando `hostname` (una instalación mínima de Leap no lo trae);
- que las **16 tablas** coinciden exactamente con el paquete;
- que el backend arranca sin reaplicar ninguna de las 29 migraciones;
- que queda **un solo** usuario del panel, el restaurado, sin cuentas de más;
- que el panel y el portal responden, y que un inicio de sesión con contraseña equivocada se rechaza (el backend consulta los usuarios restaurados);
- que el backend puede escribir en la carpeta de respaldos, en la de registros y en la de publicidad;
- que el video de publicidad llega entero y con el dueño correcto;
- que **correr el instalador por segunda vez** respeta la configuración y los datos que ya hay;
- que **cambiar la contraseña del panel** funciona: se entra con la nueva (se probó con una que lleva `&` y `|`) y la vieja se rechaza;
- que el instalador **se puede volver a correr** después de borrar la copia de los datos, y conserva los clientes.

### Lo que salió mal en las pruebas, y ya está corregido

Vale la pena contarlo, porque ninguno daba un error que apuntara a la causa:

| Qué pasó | En qué prueba |
|---|---|
| Se creaba **una segunda cuenta de administrador** (`admin`) además de la restaurada, con la contraseña que se escribía en la configuración. | Leap 16.0 |
| Un corte de internet de unos segundos bajando la imagen de Postgres **tiraba abajo la instalación entera**. Ahora las descargas se reintentan 3 veces. | Leap 16.0 |
| La base se daba por lista cuando todavía estaba el servidor **temporal** de Postgres, y el script **moría en silencio**, sin ningún mensaje. Medido: el temporal contesta a los 9 s, se apaga a los 10 s y el definitivo arranca a los 10,5 s. | Leap 15.6 |
| En una segunda corrida que conserva los datos, **comparaba la base con el paquete** y siempre daba falsa alarma: el sistema ya había registrado un inicio de sesión más. | Leap 15.6 y 16.0 |
| Una contraseña con `&` o `\|` se guardaba mal. | Revisión del código |
| Un comando del paso 11 **se comía las respuestas escritas por adelantado**: la pregunta siguiente nunca recibía la suya. | Leap 16.0 |

Además, sobre la copia de los datos:

- se restaura en un Postgres 16 limpio **sin un solo error**, con `ON_ERROR_STOP=1`;
- el camino de "borrar y volver a restaurar" funciona;
- al borrar un usuario del panel, las entradas de auditoría sobreviven y quedan sin autor.

> **La comprobación que casi no comprobaba nada**
> `docker compose exec` conecta la entrada estándar aunque se le pase `-T`. Como la comprobación del paso 9 consulta la base dentro del bucle que va leyendo el manifiesto, se comía el resto del archivo: medido, el bucle daba **1 vuelta de 5**. Habría mostrado la primera tabla en verde y dado la restauración por buena sin haber mirado las otras quince. Se arregló y se volvió a medir: 5 de 5.

### Lo que salió mal en la primera instalación en producción, y ya está corregido

La instalación de verdad (SLES 15 SP7 sin registrar, 28 y 29 de septiembre de 2026) encontró lo que las pruebas no podían. Todo está corregido en el instalador o en un comando que el instalador deja puesto:

| Qué pasó | Cómo quedó |
|---|---|
| Era **SLES sin registrar**, no Leap, y la comprobación de registro creía que "Not Registered" quería decir registrado. | Detecta SLES sin registro y usa los repositorios de Leap; lee el estado de SUSEConnect en JSON. |
| **Rehacer la configuración cambiaba la contraseña de Postgres** y el backend quedaba afuera de su propia base. | Se conservan las claves al rehacer la configuración. |
| **MongoDB 7 se caía en bucle** (código 132): el procesador (Core i5 750) no tiene AVX. | Sin AVX usa MongoDB 4.4 (`UNIFI_MONGO_VERSION`). |
| El controlador UniFi **nunca entraba a su base**: el usuario se creaba en otra base que no era `admin`. | `init-mongo.sh` lo crea en `admin`. |
| **Apache ocupaba el 80** con otras aplicaciones de la empresa. | Deja elegir el puerto (8085) y redirige solo el 80 del WiFi, sin tocar Apache. |
| El portal apuntaba a la IP de la oficina y no a la de la red del WiFi. | Toma la IP de la placa que da a los invitados. |
| El paso del portal en UniFi quedaba siempre "pendiente": buscaba al controlador con un nombre que solo existe dentro de Docker. | Desde el servidor usa `localhost`. |
| "Redirección no puesta" con la regla puesta (`grep -q` con `pipefail`). | Lee la salida entera antes de buscar en ella. |
| **Restaurar la copia de UniFi se quedaba en "restaurando"**: faltaba el permiso sobre `unifi_restore`. | `init-mongo.sh` lo da en bases nuevas; `portalwifi-unifi-reparar` (paso 12) lo agrega en bases existentes. |
| **Después de restaurar, nadie podía entrar a UniFi**: el admin venía sin contraseña local. | `portalwifi-unifi-reparar` le pone la del `.env` (punto 9). |
| **El DHCP de la placa del MikroTik le robó la salida a internet al servidor entero**, dos veces. | `portalwifi-red-wifi` lo detecta y lo corrige en el paso 7, sin cortar nada (punto 9). |
| **Sin ruta de vuelta hacia los invitados**, el portal fallaba sin dejar rastro. | `portalwifi-red-wifi` la agrega y la deja guardada (punto 9). |
| La copia diaria de registros, las versiones y la copia fuera del servidor se habían armado a mano. | El instalador las deja puestas (paso 7 y final). |
| La copia de cada 4 horas se saltaba copias cada vez que se reiniciaba el backend. | Cuenta desde la última copia guardada (versión 1.9.0). |

Las herramientas nuevas (`portalwifi-red-wifi`, `portalwifi-unifi-reparar`) se probaron así:

- `portalwifi-red-wifi`: en un Leap 15.6 con una placa simulada, en los tres casos (el de la empresa, el de la única salida a internet por el MikroTik, y placa fija con gateway). En el de la única salida no borra la ruta: avisa. En el servidor real, `revisar` da todo bien.
- `portalwifi-unifi-reparar`: contra un MongoDB 4.4 descartable, con un admin sin contraseña y permisos a medias. Agrega los permisos que faltan, pone la contraseña (la huella guardada se comprobó contra la clave, que llevaba comillas y barras), y en la segunda corrida no toca nada. En el servidor real no cambió nada y entró al controlador.
- El instalador completo se volvió a correr de punta a punta en Leap 15.6 con estos cambios (ver abajo).

Lo que **no** se pudo probar, porque hace falta el servidor real:

- el arranque de Docker con **systemd** (en la prueba se arrancó a mano; en el servidor lo hace `systemctl`);
- **SELinux activo** con el etiquetado de carpetas (los servidores de prueba corrían sobre un sistema sin SELinux);
- la apertura de puertos en **firewalld**;
- el usuario normal con `sudo` y el corte para volver a entrar (la prueba corrió como root);
- la configuración del portal cautivo contra un controlador UniFi de verdad;
- `portalwifi-red-wifi` con **NetworkManager** (Leap 16): la prueba fue con wicked, que es lo que usa Leap 15 y SLES 15.

Si alguno de esos falla, el registro de `/tmp/portalwifi-instalacion-FECHA.log` dice exactamente dónde.
