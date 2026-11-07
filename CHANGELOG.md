# PORTALWIFI — Historial de versiones

Cada cambio al sistema lleva número de versión y se anota acá, arriba de todo.

## Cómo se numera

`MAYOR.MENOR.PARCHE`, por ejemplo `1.27.0`:

- **PARCHE** (1.27.0 → 1.27.1): arreglos y ajustes chicos, documentación, scripts.
- **MENOR** (1.27 → 1.28): funciones nuevas, pantallas nuevas, cambios de instalación.
- **MAYOR** (1.x → 2.0): cambios que rompen algo de lo anterior.

## Cómo se guarda una versión

1. Cambiar `"version"` en `portalwifi/backend/package.json` y en
   `portalwifi/frontend/package.json` (los `package-lock.json` NO se tocan a mano).
2. Agregar la entrada en este archivo, arriba de todo.
3. Rama `version-X.Y.Z` → commit `vX.Y.Z: resumen` → PR → merge a `main`.
4. `git tag -a vX.Y.Z -m "PORTALWIFI X.Y.Z"` y `git push origin vX.Y.Z`.

---

## 1.40.1 — 2026-11-06

**El test de velocidad baja la mitad de datos con el mismo resultado** (lo mismo
que la instalación original en su 1.44.1).

- Servidor en Miami (Leaseweb) con 2 conexiones; respaldo Hetzner Virginia y OVH
  Francia. Medido: igual resultado que 4 conexiones a Virginia, con ~200 MB por
  test en vez de 400 y ~20 s. El techo lo pone la herramienta de descarga del
  router, no el servidor.
- Si un servidor entrega menos de la mitad de lo esperado, se descarta y se usa
  el siguiente; si ninguno sirve, el test lo dice en vez de dar un número falso.

## 1.40.0 — 2026-11-06

**El test de velocidad mide como speedtest** (lo mismo que la instalación
original en su 1.44.0).

- 4 descargas simultáneas de 100 MB por HTTP a un servidor cercano (Hetzner,
  Virginia; respaldo OVH Francia). En la calibración contra speedtest.net el
  método anterior (una conexión HTTPS a Francia) daba la cuarta parte.
- Cada test baja ~400 MB y dura ~30 s; el panel lo avisa.
- El análisis sólo compara con pruebas hechas con el mismo método.

## 1.39.0 — 2026-11-05

**El tracert dice de quién es cada salto** (lo mismo que la instalación
original en su 1.43.0).

- Al lado de cada IP, en gris: la empresa dueña y el país (por ejemplo
  "Google LLC · Estados Unidos"); debajo, el nombre inverso si tiene
  (`dns.google`). El número de AS aparece al pasar el mouse. En el teléfono
  el dueño va debajo de la IP.
- Las IP internas (192.168, 10, 172.16-31, 100.64-127…) dicen "Red interna
  del proveedor".
- El análisis nombra a la empresa donde está la falla.
- Lo consulta el servidor por DNS (reverso + Team Cymru, gratis y sin clave),
  con caché de un día y 2,5 s de tope por consulta: sin DNS, el tracert sale
  igual, sin dueños.

## 1.38.1 — 2026-11-05

**El test de velocidad ya no habla de subida** (lo mismo que la instalación
original en su 1.42.2).

- Se quitó la cifra "Subida", el campo `subidaMbps` y la frase del análisis:
  desde el router no hay forma confiable de medirla (la API no envía más de
  ~50 KB, no hay servidores públicos de bandwidth-test y la subida por FTP no
  tiene un destino público serio). El test mide bajada, latencia y pérdida.
- En el teléfono, la última cifra de un bloque impar ocupa el ancho de la fila.

## 1.38.0 — 2026-11-05

**Módulo "Monitoreo de red" y panel más rápido** (lo mismo que la instalación
original en sus 1.40.0 a 1.42.1).

- **Monitoreo de red** (menú Red), mismo diseño que Estadísticas:
  - **Consumo de cada cliente en vivo** (bajada, subida, punto de acceso,
    señal, consumo de la sesión), en un cuadro de 10 filas con scroll propio.
    Sólo se consulta con la pantalla abierta.
  - **Test de velocidad desde el MikroTik** (latencia, pérdida y bajada contra
    los archivos públicos de prueba de proof.ovh.net, descontando el costo
    fijo de cada descarga). La subida no se mide: la API del router no envía
    más de ~50 KB por pedido. **Necesita "fetch" habilitado en el device-mode
    del router** (GUIA, punto 11.1: un comando y desenchufar el router).
  - **Tracert desde el MikroTik** con análisis de dónde está la falla.
  - Análisis en frases cortas, historial de las últimas 30 pruebas y espera
    animada con los pasos reales del test.
  - Rutas en `/api/monitor-red` (`/api/red` es el semáforo del lanzador).
- **Panel más rápido** (medido en la instalación original con 9.000 clientes,
  Firefox sin GPU):
  - Los puntos que latían sin parar (`box-shadow` infinito) gastaban más de dos
    núcleos: ahora laten 3 veces y quedan quietos.
  - Clientes Registrados e Histórico De Conexiones van de a 200 con *Mostrar
    200 más* (antes congelaban el panel: 18,8 s en abrir, 21 s en hacer caso a
    otro clic). Buscar, ordenar y descargar siguen sobre todos.
  - El historial completo se pide sólo en su pantalla y nada con la pestaña
    oculta; su consulta pasó de 300 a 135 ms con el mismo resultado.
  - Migración 039: sin JIT en Postgres.
  - La página no salta en Firefox cuando se reordena la lista de red.
- **Esqueletos de carga**: mientras una sección espera sus datos se ve la
  silueta de lo que viene, en vez de "no hay nada".

## 1.37.0 — 2026-10-26

**Monitoreo temporal de errores** (lo mismo que la instalación original en su
1.39.0).

- **`portalwifi-monitoreo instalar [DIAS]`:** durante el plazo, cada hora anota
  los errores (5xx de nginx, conexiones cortadas o rechazadas, errores graves
  del backend) con hora, tipo, ruta y cantidad.
  - Sin datos personales.
  - No cuenta el minuto siguiente a cada reinicio.
- **Al terminar se borra solo:**
  - **sin errores:** avisa en verde en la campanita;
  - **con errores:** deja un resumen en `/var/lib/portalwifi/monitoreo/` y
    avisa en naranja.
- `portalwifi actualizar` instala el script. Hay colores nuevos para los dos
  avisos y la GUIA explica cómo se usa.

## 1.36.0 — 2026-10-26

Lo mismo que la instalación original en su 1.38.0:

- **Sin 502 al registrarse.** nginx reutiliza las conexiones hacia el backend
  hasta 60 s y Node las cerraba a los 5. Si nginx usaba una justo cuando se
  cerraba, el pedido salía con 502. Ahora el backend las mantiene 65 s
  (`keepAliveTimeout`, y `headersTimeout` en 66 s).
- **Una descarga de publicidad cortada por el teléfono** (`ECONNABORTED`) ya no
  se registra como error.

## 1.35.0 — 2026-10-26

**Endurecimiento del MikroTik (auditoría A3 y B13)**, lo mismo que la
instalación original en su 1.37.0. Los comandos están al final de
`Instalacion/mikrotik-hex-s.rsc`.

- IPv6 apagado: no tenía filtro, y por ahí se llegaba a la administración
  desde la VLAN de invitados.
- MAC-Winbox, MAC-Telnet y el descubrimiento de vecinos solo en la lista
  `ADMIN-LAN` (la LAN por cable).
- `www` (la API REST que usa el sistema), `ssh` y `winbox` solo desde
  `192.168.88.0/24`. Apagados: telnet, ftp, api, api-ssl, reverse-proxy y
  bandwidth-server.
- NTP con `pool.ntp.org`.
- `docs/mikrotik-setup.md` y la GUIA explican cómo se entra al router y cómo
  volver atrás.

## 1.34.0 — 2026-10-25

**El panel queda cerrado para el WiFi de invitados también en el servidor**
(lo mismo que la instalación original en su 1.36.0). Hasta ahora lo cortaba solo
el router.

- **Firewall** (`scripts/redireccion-portal.sh`): reglas `portalwifi-panel` en
  `INPUT` y en `DOCKER-USER` que descartan lo que llega al 443 desde la red de
  invitados. En `DOCKER-USER` van solo para lo que Docker redirige
  (`--ctstate DNAT`), para no cortar otro tráfico HTTPS. Las aplica el
  servicio en cada arranque y en cada actualización.
- **nginx:** `deny 10.99.0.0/21` en la parte HTTPS (el panel).
- **Instalador:** el servicio se instala siempre y comprueba que el panel
  quede cerrado.

## 1.33.0 — 2026-10-25

**Carrusel de publicidad** (lo mismo que la instalación original en su 1.35.0).
Se pueden cargar hasta 10 publicidades y van turnándose con un turno general:
a cada cliente que se registra o se reconecta le toca la siguiente (1, 2, 3, 4,
1…). El turno se gasta cuando la publicidad se muestra, no al abrir el portal.

- Migración `037_carrusel_publicidad.sql`:
  - `promo_archivos`, una fila por publicidad;
  - la publicidad que había pasa a ser la 1;
  - el interruptor general pasa a `settings.promo_activo`;
  - el turno es la secuencia atómica `promo_turno`;
  - `promo_vistas.promo_archivo_id`.
- Portal:
  - precarga la que toca sin gastar turno;
  - `/api/portal/promo/vista` gasta el turno y devuelve la asignada;
  - cada archivo se sirve en `/api/portal/promo/archivo/<id>`.
  - nginx: esa dirección pasó a regla por prefijo.
- Panel → Publicidad:
  - el interruptor general;
  - la lista en orden, con ↑ ↓, pausar, *Usar la original* y *Quitar*;
  - *Agregar otra*.
- La optimización automática funciona por publicidad. Las estadísticas se
  agrupan por publicidad.
- Volver atrás a la 1.32 muestra la única publicidad que había antes.

## 1.32.1 — 2026-10-19

- Se quitó un comentario que había quedado huérfano en `frontend/src/api/types.ts`
  al sacar el "Modo prueba" (1.32.0): describía el ajuste
  `pedir_datos_siempre`, que ya no existe. No cambia nada del funcionamiento.

## 1.32.0 — 2026-10-19

Se quitan dos funciones que eran solo para las pruebas (lo mismo que la
instalación original en su 1.33.0).

- **Fuera "Borrar usuarios registrados (temporal)"** (*Configuración →
  Acciones*): la tarjeta, el diálogo, `api.purgeClients`, la ruta
  `DELETE /api/clients/all` y `borrarTodosLosClientes()`. Para borrar a una
  persona sigue estando *Editar → Borrar cliente*. Las entradas viejas "Borró
  los usuarios registrados" del registro de actividad se siguen leyendo.
- **Fuera el "Modo prueba"** (*Configuración → Invitados*), el ajuste
  `pedir_datos_siempre`: el interruptor, su CSS, el ajuste en `/api/settings`
  y los dos controles del portal (`/check` y `/reconnect`). El que se registró
  en las últimas 24 h entra siempre con "Conectarme".
- Migración `036_sin_modo_prueba.sql`: borra la fila del ajuste. Un respaldo
  viejo que lo traiga se restaura igual (la clave ya no se carga).
- Manual del administrador y "QUE HACER SI FALLA EL WIFI.txt" sin esas dos
  funciones.

## 1.31.0 — 2026-10-19

Los textos que describen cada acción del panel eran largos, redundantes u
obvios al lado del botón. Revisión de **todo el panel** (lo mismo que la
instalación original en su 1.31.0).

- Unos 320 textos revisados: **44 eliminados** (repetían el título o el
  botón, eran obvios o nunca podían aparecer) y **125 acortados** a su dato
  útil. Se dejaron los errores, los límites, los porqués de un botón
  desactivado y los datos en vivo.
- Las advertencias de acciones que cortan el WiFi o no se deshacen se
  acortaron pero se mantienen.
- Textos equivocados corregidos: reiniciar los AP decía "un minuto" en un
  lugar y "2 minutos" en otro (ahora 2 en todos lados); "una imagen cargad**o**
  pero apagad**o**" (concordancia); "Restablecer velocidad" decía que el
  cliente sale de exclusivos aunque tenga tiempo propio; Clientes
  Registrados vacío decía "nadie se conectó con éxito"; "Borrar todo" pedía
  el Excel o PDF en un lugar y un respaldo en otro.
- Solo cambian textos; el comportamiento es el mismo.

## 1.30.2 — 2026-10-17

Lo mismo que la instalación original en sus versiones 1.30.2 a 1.30.5, sin marca.

- **El portal ya no rechaza teléfonos en hora pico por "demasiados
  intentos".** El límite del portal (`check`, `promo`, `register`,
  `reconnect`) era de 15 por minuto **para todo el local**: todos los
  invitados llegan a nginx con la misma dirección (el `REDIRECT` del 80 al
  8085 pasa por docker-proxy). Ahora **120 por minuto, ráfaga de 30**, en nginx
  (`api_validate`) y en el backend (`validateRateLimiter`).
- **Nuevo `PENDIENTES.md`:** problemas conocidos anotados para mejorar más
  adelante (la ventana del portal tarda ~25 s en salir; todos los invitados
  llegan con la misma dirección).
- **Nuevo `Instalador-SUSE/QUE HACER SI FALLA EL WIFI.txt`:** guía para la
  oficina, sin comandos (las luces del panel, qué hacer en cada falla, cuándo
  llamar a Sistemas).
- **Manuales al día:** guía de reparación (nombre del portal y su DNS,
  teléfonos con DNS privado, sin internet del proveedor, error de UniFi, panel
  solo por cable, API de cédulas, QR, la demora de ~25 s), MANUAL (dirección
  correcta de UniFi `/manage/default/dashboard`, paso 12 y nombre de host),
  manual del administrador, operación diaria, UniFi, recuperación, respaldos,
  instalación, producción, desarrollador y MikroTik (se quitaron los scripts
  viejos que abrían el 443 a los invitados; manda `Instalacion/mikrotik-hex-s.rsc`).
  Las direcciones de la primera instalación quedan como `IP-DEL-SERVIDOR`.

## 1.30.1 — 2026-10-12

- **La hoja del QR para imprimir sale con el logo.** La ventana que arma la
  hoja no llegaba a pedir `/logo.svg` y la hoja salía sin logo. Ahora el
  panel lee el logo antes y lo pone dentro de la hoja; además tiene un alto
  fijo, porque un logo SVG sin tamaño propio se achicaba a nada.
- **Capturas nuevas:** `19-qr-del-wifi.png`, `20-hoja-qr-para-imprimir.png`
  y `21-abrir-unifi.png`; `11-configuracion.png` sacada de nuevo (ahora con
  el QR). Datos de demostración. Las dos del QR también están en el README.

## 1.30.0 — 2026-10-12

- **QR para conectarse al WiFi** (Configuración → Red WiFi → "QR para
  conectarse"). Se arma con el nombre de la red **guardado** en UniFi; si se
  cambia el nombre (o se oculta la red), el QR del panel cambia solo. El
  impreso hay que volver a imprimirlo.
  - **Imprimir:** hoja A4 lista para pegar (logo, "WiFi gratis", el QR grande,
    el nombre de la red y los 3 pasos para registrarse).
  - **Descargar imagen:** el QR en PNG de 1024 px.
  - Formato estándar de WiFi (`WIFI:T:nopass;S:<red>;;`, con `H:true` si la
    red está oculta): la red de invitados es abierta y el registro lo sigue
    haciendo el portal. Dependencia nueva del panel: `qrcode` 1.5.4 (se arma
    en el navegador, sin pasar por internet).
- **Botón "Abrir UniFi"** (Configuración → Acciones → "Panel de UniFi"). Pide
  la clave de administrador (por ahora, la misma del panel, comprobada en el
  servidor con el mismo límite de intentos que el login) y abre UniFi en otra
  pestaña. Queda en Logs: "Abrió el panel de UniFi".
  - Abre `https://<dirección del panel>:8443/manage/<sitio>/dashboard`, no
    `/manage`: entrando por `/manage`, UniFi 10 instalado por cuenta propia
    muestra "UniFi está teniendo problemas con esta dirección" (su pantalla de
    error sale sola cuando su informe de errores no está activo, y en una
    instalación local nunca lo está). El manual dice ahora esa dirección.
  - Solo sirve desde un equipo por cable: el WiFi de invitados no llega al
    8443.
- `PasswordConfirmDialog` admite encabezado, texto del campo, botón no rojo y
  verificación propia; las otras ventanas que piden contraseña no cambian.

## 1.29.4 — 2026-10-11

- **El instalador respeta el nombre del portal.** Si en UniFi se encendió
  "Usar nombre de host" (con un nombre cargado, por ejemplo `wifi.portal`),
  volver a correr el instalador ya no lo apaga; antes lo forzaba siempre a la
  IP, y la barra del teléfono volvía a mostrarla.
- **Manual:** sección nueva "Mostrar un nombre en vez de la IP en el
  teléfono": las tres piezas (DNS en el MikroTik, ajuste en UniFi, cómo
  comprobarlo), cómo volver atrás, y qué pasa con el "DNS privado" de los
  teléfonos (no agrega riesgo frente a la IP).

## 1.29.3 — 2026-10-11

- **El portal vuelve a servirse también por HTTPS.** La protección principal
  de la 1.29.2 sigue: el parámetro `url` solo acepta direcciones http/https,
  en el portal y en el servidor.

## 1.29.2 — 2026-10-11

Seguridad: el enlace del portal podía ejecutar código.

- **El portal solo redirige a páginas web normales.** El parámetro `url` (la
  página que el teléfono quería abrir) se usaba sin revisar: con
  `url=javascript:...` el navegador ejecutaba código. Ahora solo se aceptan
  `http://` y `https://` (`destinoSeguro()` en el portal, `soloPaginaWeb` en
  el servidor); cualquier otra cosa se ignora y el cliente va a la página por
  defecto, sin cortar el registro.
- **El portal ya no se sirve por HTTPS**, solo por HTTP: por HTTPS compartía el
  sitio con el panel. `/portal/` y `/guest/` por HTTPS responden 404.
- Recomendado junto con esto: en el router, que la red de invitados solo llegue
  al servidor por 80, 8880 y 8843 (no al 443 del panel). Ver
  `Instalacion/mikrotik-hex-s.rsc`.

## 1.29.1 — 2026-10-11

- Puntos de acceso: los indicadores de estado vuelven a verde (AP en línea,
  señal buena, salud de la malla, alta lista y pasos hechos), que con la
  paleta azul habían quedado del color de la marca. "Principal" y "por cable"
  siguen en azul: son rol, no estado.
- Capturas sacadas de nuevo en resolución completa (en la 1.29.0 se habían
  sacado más chicas por falta de memoria en la PC).

## 1.29.0 — 2026-10-11

Paleta propia para la versión sin marca: **azul y celeste sobre blanco**, para
que se distinga de la instalación original (verde y rojo).

- Color principal azul `#1d4ed8` (botones, menú activo, sello, enlaces) y
  secundario celeste `#0ea5e9` (título del portal, círculos, paso del mouse).
  Logo genérico en azul.
- **Los estados no cambian:** las luces de la barra, "Bien", "Conectado",
  "Funcionando" y "En línea" siguen en verde; "Grave" y "Caída" en rojo; los
  errores y el "Usuario bloqueado" del portal también en rojo.
- En el tema oscuro, lo activo/seleccionado pasa a azul claro `#60a5fa`.
- El nombre escrito por el cliente pasa de azul a **violeta**, para no
  confundirse con la marca.
- Capturas de `capturas/` sacadas de nuevo con la paleta, y una más:
  `18-api-de-cedulas.png`. MARCA.md explica qué variable es cada color.

## 1.28.0 — 2026-10-11

La API de cédulas se maneja desde el panel, y el nombre que escribe el cliente
queda identificado.

- **Pestaña "API de cédulas"** en Configuración (con aviso "!" cuando está
  caída):
  - **Estado:** funcionando / caída / sin configurar, última comprobación,
    último ciclo, último fallo, nombres por completar y clientes que escriben
    el suyo.
  - **Comprobar ahora:** prueba la API en el momento; si anda, levanta el aviso
    y completa enseguida los nombres pendientes.
  - **Credenciales (App ID y token):** se prueban contra la API antes de
    guardarse (si las rechaza, no se guardan) y piden la contraseña del panel.
    Del token solo se ven los últimos 4. Quedan en la base y mandan sobre las
    del `.env`, que quedan de respaldo. No van a respaldos ni a la auditoría.
  - Rutas: `GET /api/cedula-api`, `POST /api/cedula-api/comprobar`,
    `PUT /api/cedula-api/credenciales`.
- **2 intentos por cédula y no más:** si la API no la encuentra en 2 pasadas,
  no se vuelve a consultar y el portal le pide el nombre a la persona.
- **La ventana del nombre** sale al tocar "Conectarme" tanto en el registro
  como en la reconexión (antes la reconexión la salteaba). Texto: "Para darte
  acceso, requerimos que registres tu nombre completo.", botón **Listo**, y
  después sigue el flujo normal (publicidad si está activa).
- **Regla del nombre:** nombre y apellido (2 palabras o más, de 2 letras o
  más, solo letras).
- **Nombre escrito por el cliente en azul** en las listas de clientes y el
  editor, con la leyenda "Escrito por el cliente". Migración 035
  (`wifi_clients.nombre_por_cliente`).

## 1.27.2 — 2026-10-10

- **Capturas del sistema** en `capturas/` (17 imágenes: el panel pantalla
  por pantalla, las luces de estado, el tema oscuro, el panel en el teléfono,
  y el portal con su política de privacidad), con su índice en
  `capturas/LEEME.md` y una galería en el README.
- **Todos los datos de las capturas son inventados** (nombres, cédulas,
  teléfonos, equipos, MAC, cifras): el panel se corrió con datos de
  demostración, sin servidor y sin tocar ninguna instalación real. En las del
  portal se usó "Empresa Demo C.A.".
- Sin cambios en el sistema.

## 1.27.1 — 2026-10-10

Documentación para clientes nuevos, y lo que hacía falta en el sistema para
que una empresa nueva se instale con el instalador vigente.

- **[CLIENTE-NUEVO.md](CLIENTE-NUEVO.md)**: guía de punta a punta para una
  empresa nueva (qué tener antes de ir, marca, paquete, servidor, instalador,
  MikroTik, red de UniFi, AP, pruebas y entrega), con listas de verificación.
- **Instalación vacía con el instalador vigente.** `Instalador-SUSE` solo
  servía para mudar una instalación con sus datos; para una empresa nueva
  remitía al instalador de `Instalacion`, que es el anterior y no tiene los
  arreglos de después (SELinux, puerto 80 ocupado, procesadores sin AVX, red
  hacia el WiFi, copias, versiones). Ahora:
  - `Crear-paquete-vacio.ps1` (o `Crear-paquete.ps1 -Vacio`) arma el paquete
    sin datos y sin necesitar Docker. Probado: 2 MB, sin `datos/`, sin `.env`.
  - `instalar.sh`, sin datos y sin `.env`, hace una instalación vacía: no
    restaura nada, pide el usuario del panel y el sistema crea sus tablas.
    La mudanza con datos sigue igual.
- **Copia fuera del servidor:** `portalwifi-copia-externa configurar` ahora
  pide la carpeta compartida (`\\IP\recurso`); antes la carpeta venía fija.
  Sin carpeta configurada no intenta copiar.
- **Sin datos de la primera instalación en el sistema:**
  - la base nueva arranca sin equipos ignorados (la migración 033 traía un AP
    de aquel sitio) y la pantalla de Puntos de acceso ya no lo nombra;
  - `validar-portal.sh` usa una MAC de AP de prueba (o `AP_PRUEBA=...`);
  - rutas por defecto de copias y registros en `/var/lib/portalwifi/`;
  - los scripts de versiones piden la IP del servidor y la guardan en
    `servidor.txt`; el programa del panel para las PC necesita su
    `servidor.txt` con IP y huella del certificado;
  - `mikrotik-hex-s.rsc` trae una MAC de servidor para completar;
  - dos textos del panel con fechas de aquella instalación.
- **Manuales como producto:** README reescrito; el MANUAL explica los dos
  modos (vacía y mudanza); la guía de reparación y los demás documentos sin
  IP, MAC ni carpetas de aquel sitio; la red de invitados es `10.99.0.0/21`
  en todos los documentos.
- El instalador de `Instalacion/` y `Crear paquete de instalacion.ps1` quedan
  marcados como anteriores (de esa carpeta se siguen usando el desinstalador
  y la configuración del MikroTik).
- Sin probar en un servidor real: el modo vacío del instalador (revisado con
  `bash -n` y leyendo el flujo). Hacer la primera instalación de una empresa
  nueva con esto en mente.

## 1.27.0 — 2026-10-10

Primera versión sin marca: el mismo sistema, listo para instalar en cualquier
empresa. Para ponerle el nombre, el logo, los colores y los datos legales de
cada empresa, ver [MARCA.md](MARCA.md).

Qué trae:

- **Portal cautivo**: registro con cédula (V/E/J/G/P) y teléfono, nombre
  completado solo por la API de cédulas, reconexión con un botón en las
  últimas 24 horas, espera tras agotar el tiempo, bloqueo, publicidad a
  pantalla completa (imagen o video, comprimida sola al subirla) y aviso de
  política de privacidad.
- **Panel de administración**: dispositivos conectados en vivo, clientes
  registrados, histórico de conexiones, bloqueados, clientes exclusivos
  (velocidad o tiempo propios), estadísticas, logs, publicidad,
  notificaciones con colores por gravedad, y configuración (red WiFi,
  invitados, puntos de acceso en malla, mantenimiento y acciones).
- **Barra superior** con luces en tiempo real (portal, APs, internet, panel)
  y botón Actualizar que no saca de la pantalla actual.
- **Animaciones de respuesta** en todo el panel, con soporte para "reducir
  movimiento".
- **Red**: UniFi (controlador en Docker) y MikroTik (velocidad aplicada por
  el router, vigilancia de cortes del proveedor).
- **Operación**: instalador para SUSE, respaldos automáticos cada 4 horas,
  copia fuera del servidor, reinicio nocturno del AP y guía de reparación.
