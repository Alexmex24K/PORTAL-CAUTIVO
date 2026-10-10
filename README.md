# PORTALWIFI

Sistema de registro de invitados por WiFi, sin marca: listo para instalar en
cualquier empresa. Para ponerle el nombre, el logo, los colores y los datos
legales de cada una, ver **[MARCA.md](MARCA.md)**. Versión actual: **1.27.0**
(ver [CHANGELOG.md](CHANGELOG.md)).

El cliente se conecta a la red, le aparece un portal cautivo en el celular,
escribe su cédula y su teléfono, y sale a navegar. El nombre lo completa solo
el sistema consultando la cédula. Desde el panel de administración se ve quién
está conectado, se controla el ancho de banda y el tiempo de sesión, y queda
el histórico de conexiones.

Las cajas POS no participan: no hay nada que instalar en ellas.

---

## Los dos entornos

Este repositorio sostiene **dos instalaciones distintas del mismo sistema**, y
conviene tener clara la diferencia porque no se administran igual:

| | Producción | Desarrollo y pruebas |
|---|---|---|
| Dónde | Servidor **SUSE Linux Enterprise Server 15 SP7** con GNOME | PC Windows del área de sistemas |
| Cómo se instala | Paquete + `instalar.sh` (10 pasos, automático) | Docker Desktop + los `.exe` de la raíz |
| Controlador UniFi | En el servidor o en un equipo Ubiquiti | UniFi OS Server dentro de WSL2 |
| Para qué | La red real de la tienda | Probar cambios antes de que lleguen a producción |

El de Windows **se mantiene**: es donde se desarrollan y prueban las funciones
nuevas antes de llevarlas al servidor. Nada debería llegar a producción sin
haber pasado por ahí primero.

---

# Parte 1 — Instalar en el servidor (SUSE Linux Enterprise)

## Antes de empezar: registrar el servidor en SUSE

**Hacé esto primero.** A diferencia de openSUSE, en SLES los paquetes están
repartidos en "módulos" que hay que activar, y para descargarlos el servidor
tiene que estar registrado en SUSE. Si no lo está, la instalación se corta a
mitad de camino.

```bash
sudo SUSEConnect --status-text
```

Si no aparece registrado, hace falta el código de suscripción:

```bash
sudo SUSEConnect -r TU_CODIGO_DE_REGISTRO
```

El instalador activa solo los dos módulos que necesita
(`sle-module-containers` para Docker y `sle-module-web-scripting` para
Node.js). Si el servidor no está registrado, se detiene y te muestra los
comandos exactos.

## Paso 1 — Armar el paquete (en la PC Windows)

La carpeta que se lleva al servidor se genera; no se copia el repositorio tal
cual. Clic derecho sobre:

```
Crear paquete de instalacion.ps1   →   "Ejecutar con PowerShell"
```

Deja la carpeta lista en `Escritorio\PORTALWIFI-paquete\PORTALWIFI`, de alrededor
de 1,4 MB.

No copia las librerías de Node ni lo ya compilado (el servidor los rehace), ni
el historial de git. Y deliberadamente **no deja salir** de la PC el `.env` con
las claves locales, el certificado de esta máquina, ni los ZIP de logs con
cédulas y teléfonos de clientes reales. El script verifica que nada de eso se
haya colado antes de darse por terminado.

También normaliza los finales de línea de todo lo que va a ejecutar Linux. Sin
eso, un `.sh` guardado en Windows no arranca en el servidor y el error no
ayuda en nada: dice `no such file or directory` señalando un archivo que
existe.

## Paso 2 — Copiar la carpeta al servidor

Con el pendrive puesto, en una terminal del servidor:

```bash
sudo cp -r /run/media/$USER/*/PORTALWIFI /opt/
sudo chown -R $USER:$USER /opt/PORTALWIFI
chmod +x /opt/PORTALWIFI/*.sh
```

**No lo ejecutes desde el pendrive.** Los pendrives con formato de Windows no
guardan el permiso de ejecución, y además el sistema quedaría dependiendo de
que nadie lo desenchufe.

## Paso 3 — Instalar

Abrí **Archivos**, entrá a `/opt/PORTALWIFI` y:

1. **Clic derecho sobre `INSTALAR-PORTALWIFI` → "Permitir ejecución"**
   (*Allow Launching*). Obligatorio la primera vez: GNOME no ejecuta accesos
   directos venidos de afuera hasta que se los marca como confiables. Si te lo
   salteás, el doble clic solo abre el archivo como texto.
2. **Doble clic en `INSTALAR-PORTALWIFI`.**

O por terminal, si preferís:

```bash
cd /opt/PORTALWIFI
./instalar.sh
```

El instalador va preguntando todo lo que necesita: usuario y contraseña del
panel, datos del controlador UniFi, zona horaria, minutos de sesión y
velocidad por defecto. Lo que aparece entre corchetes es el valor sugerido;
Enter lo acepta. Las contraseñas de la base de datos y de las sesiones se
generan solas y no hay que recordarlas.

No hay que editar ningún archivo ni escribir una línea de código.

### Los 10 pasos

| | |
|---|---|
| 1 | Instala Docker y lo deja arrancando con el servidor |
| 2 | Instala el plugin `docker compose` si falta |
| 3 | Instala Node.js y npm (hacen falta para compilar el panel) |
| 4 | Pregunta la configuración y escribe el `.env` |
| 5 | Genera el certificado HTTPS |
| 6 | Abre los puertos 80 y 443 en el firewall |
| 7 | Compila el panel de administración |
| 8 | Levanta todos los contenedores |
| 9 | Corrige los permisos de la carpeta `Logs` |
| 10 | **Deja el portal cautivo configurado en el controlador UniFi** |

Es seguro correrlo más de una vez: no repite lo ya hecho y pregunta antes de
rehacer la configuración.

Si un paso falla, se detiene, muestra las últimas líneas del registro y no
deja nada a medias. El registro completo queda en
`/tmp/portalwifi-instalacion-FECHA.log`.

### Sobre el paso 10

Este paso existe porque su ausencia costó una tarde entera de diagnóstico.

Hay dos ajustes del controlador UniFi que rompen el portal cautivo **sin dar
ningún error**: ni en el teléfono, ni en el controlador, ni en los logs del
servidor. El síntoma es que el cliente se conecta al WiFi y no pasa nada.

- **`portal_use_hostname`** — manda a los invitados a un *nombre* en vez de a
  la IP. Ese nombre tiene que resolver por DNS dentro de la red de invitados;
  si no hay una entrada estática en el router que lo resuelva, el teléfono no
  llega a ningún lado y la petición nunca sale del dispositivo.
- **`redirect_https`** — manda a los invitados por HTTPS. Con certificado
  autofirmado, el mini-navegador de portal cautivo de Android y iOS **no
  ofrece** la opción de "continuar igual" que sí da un navegador normal:
  falla y listo.

Los dos vienen activados de fábrica en algunas versiones. El instalador los
apaga y después **relee la configuración del controlador para confirmar** que
quedaron aplicados, en vez de confiar en que la escritura respondió bien.

Si el controlador todavía no existe o no tiene usuario administrador, el paso
avisa y sigue: el sistema queda funcionando y basta volver a correr el
instalador más tarde.

## Paso 4 — Configurar el router

**Este paso va primero, antes que cualquier otro ajuste.** Sin él los
invitados no tienen una red donde conectarse y el portal no le aparece a
nadie.

El instalador no puede hacerlo: el router está en otra red y con otras
credenciales. Pero el paquete trae la configuración lista:

```
mikrotik-hex-s.rsc
```

Antes de aplicarlo, abrilo y revisá el bloque de valores del principio —
están todos juntos arriba de todo:

| Valor | Qué es |
|---|---|
| `ipServidor` | La IP de este servidor. Todo el sistema apunta ahí |
| `macServidor` | La MAC de la tarjeta **conectada al router**. Si el servidor tiene varias placas, es un error fácil de cometer y difícil de ver |
| `modoWan` | `fija` o `dhcp`, según cómo salga a internet el router |
| `redInvitados` | La red de los invitados. `/21` da 2046 direcciones |

Después, en Winbox:

```
Files    → arrastrar mikrotik-hex-s.rsc
Terminal → /import mikrotik-hex-s.rsc
```

**Usá `/import`, no pegues el contenido a mano.** El import muestra cada
comando con su resultado; al pegar, un comando que falla porque el objeto ya
existía se pierde entre la salida y uno se queda creyendo que aplicó todo.

Antes de aplicarlo hacé el respaldo (`/export file=backup-antes-de-portalwifi`),
conectate por `ether3` y no por `ether2`, y dejá el AP desconectado durante la
primera prueba. El archivo trae adentro la lista de verificación completa.

## Paso 5 — Comprobar que el portal funciona

```bash
cd /opt/PORTALWIFI/sistema
./scripts/validar-portal.sh
```

21 comprobaciones automáticas: servicios, recursos de la página, la
redirección de UniFi, y una simulación de cómo llega **cada sistema
operativo** con su sonda de conectividad real — Android
(`connectivitycheck.gstatic.com`), iOS (`captive.apple.com`) y Windows
(`msftconnecttest.com`).

La comprobación que más importa es que el portal se sirva por **HTTP y no por
HTTPS**. El navegador de portal cautivo de Android e iOS no ofrece la opción
de "continuar de todos modos" ante un certificado que no reconoce, como sí
hace un navegador normal: si el portal saliera por HTTPS con el certificado
autofirmado, esos teléfonos fallarían sin dejar rastro en ningún log.

Al final indica qué cosas **no** puede verificar solo y hay que probar con un
teléfono de verdad.

## Después de instalar

Dos cosas que ningún script puede hacer:

1. **Adoptar el punto de acceso UniFi** — si viene de otro controlador, hay
   que migrarlo. Ver `sistema/docs/unifi-setup.md`.
2. **Instalar el certificado en las PC que usen el panel**, para que el
   navegador no muestre la advertencia. El certificado está en
   `sistema/nginx/ssl/portalwifi-ca.crt`.

Al terminar queda un acceso **Panel PORTALWIFI** en el menú de aplicaciones.

## Capacidad

El sistema está dimensionado para **500 dispositivos conectados a la vez**,
que es lo que sostiene el MikroTik hEX S con holgura.

| | |
|---|---|
| Cómodo | 300 – 400 dispositivos |
| Al límite, con lentitud | 600 – 700 |
| Techo por tabla de conexiones | ~800 – 900 |

Agregar más puntos de acceso mejora la **cobertura** y cuánta gente puede
asociarse sin pelearse por el aire — que es un problema real y lo resuelven.
Pero todo el tráfico pasa igual por el mismo router: ese techo no se mueve por
poner más antenas.

Para más de 700 simultáneos hay que cambiar el router (un RB5009 o un
RB3011), no agregar AP.

## Desinstalar o limpiar

Doble clic en `DESINSTALAR-PORTALWIFI`, o `./desinstalar.sh`. Ofrece tres
niveles:

1. **Detener el sistema** — apaga los contenedores, no borra nada.
2. **Limpiar una instalación incompleta** — para volver a empezar cuando algo
   se cortó por la mitad. Conserva los datos de los clientes.
3. **Desinstalar todo** — incluidos los datos personales.

La opción 3 muestra antes qué se va a borrar, ofrece hacer una copia de
seguridad, y exige escribir `BORRAR TODO`. Los ZIP de logs archivados se
preguntan aparte, con su propia confirmación.

---

# Parte 2 — El entorno de Windows (desarrollo y pruebas)

Este entorno se mantiene. Es donde se prueba todo antes de tocar producción.

## Qué corre dónde

| Pieza | Dónde |
|---|---|
| Backend, base de datos, Redis, NGINX | Docker Desktop |
| Panel de administración | `https://localhost` |
| Portal cautivo | `http://192.168.88.254/portal/` |
| Controlador UniFi | UniFi OS Server, en WSL2, `https://192.168.88.254:11443` |
| Router | MikroTik hEX S — invitados en la VLAN 20 (`10.99.0.0/21`) |

## Los tres ejecutables de la raíz

**`Iniciar PORTALWIFI.exe`** — arranca todo. Requiere administrador. Hace las
cosas en el orden correcto, que no es obvio: corrige la ruta local, libera el
pipe de Docker antes de que el Podman de UniFi se lo quede, levanta los
contenedores, arranca UniFi OS Server y verifica la conexión de verdad (no
solo que el proceso exista).

**`Panel PORTALWIFI.exe`** — abre el panel, solo si el sistema está sano.

**`Instalar certificado PORTALWIFI.exe`** — una vez por PC. Instala el
certificado como de confianza y saca la advertencia del navegador.

> Hay que volver a correrlo **cada vez que se regenera el certificado**.
> Compara por huella, no por nombre: instala el nuevo, verifica que quedó
> realmente en el almacén, y recién entonces quita el viejo.

## Trampas conocidas de este entorno

**ProtonVPN y la ruta local.** Si `192.168.88.0/24` aparece en la tabla de
rutas con `NextHop = 192.168.88.1` en vez de `0.0.0.0`, o directamente falta,
esta PC manda las respuestas al router en vez de al AP. El router las descarta
como inválidas y el síntoma es que el AP no se adopta y el portal no carga,
aunque el ping funcione. Esa subred **nunca** debe estar en el túnel dividido
de ProtonVPN. El lanzador lo detecta y lo corrige.

**El portal va por HTTP a propósito.** No es un descuido: con certificado
autofirmado, el navegador de portal cautivo de los teléfonos no deja
continuar. El panel de administración sí va por HTTPS.

**HSTS está apagado, también a propósito.** Con certificado autofirmado no
protege de nada, pero convierte cualquier problema del certificado en un
bloqueo total sin botón para continuar. Si algún día esto sale a un dominio
público con Let's Encrypt, hay que volver a activarlo (la línea está
comentada en `nginx/conf.d/wifi-portal.conf`).

## Trabajar en el código

```bash
cd portalwifi

# Panel (React + Vite)
cd frontend && npm install && npm run build

# Backend: corre dentro de Docker, hay que reconstruir la imagen
docker compose build backend
docker compose up -d --force-recreate backend
```

`frontend/dist` y `captive-portal/` se sirven montados desde el disco: alcanza
con recompilar. El backend vive dentro de la imagen, así que **todo cambio en
`backend/src` necesita `docker compose build backend`**. El lanzador hace
`docker compose up -d` sin `--build`, o sea que no reconstruye solo.

---

## Documentación

En `portalwifi/docs/`:

| Archivo | Para qué |
|---|---|
| `instalacion.md` | Instalación paso a paso, a mano |
| `unifi-setup.md` | SSID, VLAN y el Guest Portal externo |
| `mikrotik-setup.md` | VLAN de invitados y firewall del router |
| `manual-administrador.md` | Uso diario del panel |
| `manual-desarrollador.md` | Arquitectura y desarrollo |
| `produccion.md` | Puesta en producción |
| `respaldo.md` / `recuperacion.md` | Copias de seguridad y recuperación |

Y en `Instalacion/LEEME.txt`, el detalle del instalador y del desinstalador.
