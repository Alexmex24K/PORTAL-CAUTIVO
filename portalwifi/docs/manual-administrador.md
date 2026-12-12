# Manual de administración

Para quien va a operar el sistema día a día — no hace falta saber programar
para seguir esta guía.

## Qué es este sistema, en una frase

El cliente se conecta al WiFi de la tienda, escribe su cédula y teléfono una
sola vez desde su celular, y navega 30 minutos seguidos. Al agotarse el
tiempo se lo desconecta automáticamente para que otros clientes puedan
entrar; si vuelve dentro de las 24 horas siguientes, ya no tiene que volver a
escribir sus datos — solo toca un botón para reconectarse.

## Entrar al panel de administración

1. Abrí en el navegador: `https://IP-o-dominio-del-servidor/` (en la empresa,
   `https://IP-DEL-SERVIDOR`, o el programa `Panel PORTALWIFI (servidor).exe`).
   **Solo desde una PC conectada por cable**: desde el WiFi de invitados el
   panel no abre, a propósito.
2. Usuario y contraseña: los que te haya dado quien instaló el sistema
   (`ADMIN_DEFAULT_USERNAME` / `ADMIN_DEFAULT_PASSWORD` la primera vez).
3. **Cambiá la contraseña por defecto la primera vez que entres.** Todavía no
   hay un botón para esto en el panel — pedile a la persona técnica que la
   cambie por vos (es un solo comando), o seguí estos pasos si te sentís
   cómodo con la terminal:
   ```bash
   docker compose exec backend node -e "
   const bcrypt = require('bcrypt');
   bcrypt.hash('TU_CONTRASEÑA_NUEVA', 12).then(h => console.log(h));
   "
   ```
   Copiá el resultado y pedile a la persona técnica que lo ponga en la base
   de datos (`UPDATE users SET password_hash = '...' WHERE username = 'admin';`).

## El panel, sección por sección

**Clientes navegando ahora / Clientes registrados (total)**: cuántos
celulares tienen internet activo en este momento (conectados y con sesión), y cuántas personas
distintas se registraron alguna vez desde que existe el sistema.

**La barra de arriba** (rediseñada en la 1.15.0): a la izquierda, en qué
pantalla está. En el medio, cuatro luces: verde funciona, naranja trabajando o
aviso, rojo falla (late), gris sin datos. Cada una se toca para ver el detalle.
- *Portal*: si los teléfonos ven el formulario y se pueden registrar. Se
  revisa cada 10 segundos, como lo pediría un teléfono, y además que UniFi siga
  mandando a los invitados al servidor.
- *APs*: todos los puntos de acceso. Se despliega con la lista de cada uno
  (principal o esclavo, estado, equipos, señal) para saber **cuál** falla. Cada
  5 segundos; ojo: si un AP se apaga, UniFi tarda 30 a 60 segundos en notarlo.
- *Internet*: si el proveedor da internet, revisado desde el router cada 15
  segundos.
- *Panel*: si esta pantalla está recibiendo los datos en vivo.

A la derecha, **Actualizar**: vuelve a cargar los datos de la pantalla en la
que está, sin salir de ella. Y **F5** ya no devuelve a Dispositivos
conectados: la pantalla actual queda en la dirección (por ejemplo
`#estadisticas`), así que recarga en el mismo lugar y el botón Atrás del
navegador vuelve a la pantalla anterior.

**Configuración** (rediseñada en la 1.14.0): un menú arriba con seis
pestañas. Los ajustes se cambian en cualquiera y se guardan juntos con la barra
de abajo, que aparece sólo si hay algo sin guardar (y la pestaña con cambios
lleva un punto naranja).
- *Red WiFi*: nombre y visibilidad, con una vista previa de cómo se ve en el
  teléfono. Abajo, el **QR para conectarse** (desde la 1.30.0): los clientes
  lo escanean con la cámara y el teléfono se conecta solo a la red; después
  sale el portal de siempre. **Imprimir** arma una hoja A4 para pegar en la
  tienda (logo, el QR, el nombre de la red y los pasos); **Descargar imagen**
  baja el QR en PNG. El QR usa el nombre guardado: si se cambia el nombre de
  la red, el del panel se actualiza solo, pero **el impreso hay que volver a
  imprimirlo**.
- *Invitados*: tiempo de navegación, espera para volver a entrar y velocidad.
- *Puntos de acceso*: la malla, su salud y sumar AP nuevos (ver abajo).
- *Mantenimiento*: reinicio nocturno y copia de seguridad automática.
- *API de cédulas*: si la API que completa los nombres anda, con
  **Comprobar ahora** y las credenciales (ver *Sobre el nombre del cliente*).
- *Acciones*: reiniciar todos los AP, respaldo a mano, y **Abrir UniFi**.
  *Abrir UniFi* (desde la 1.29.0) pide la clave de
  administrador (por ahora, la misma del panel) y abre la configuración de
  UniFi en otra pestaña, directo en su tablero. UniFi pide después su propio
  usuario y contraseña. A mano, la dirección es
  `https://IP-DEL-SERVIDOR:8443/manage/default/dashboard`: **no** entrar por `/manage` solo, que
  muestra "UniFi está teniendo problemas con esta dirección".

**Publicidad** (carrusel desde la 1.35.0): se pueden cargar **hasta 10
publicidades** y van turnándose. A cada cliente que se registra o se reconecta
le toca **la siguiente** de la lista (turno general para todo el local): con 4,
el primero ve la 1, el segundo la 2, el tercero la 3, el cuarto la 4 y el quinto
vuelve a la 1. Si alguien se reconecta, ve la que sigue en ese momento, no la
que ya vio. Abrir el portal sin registrarse no gasta turno.

Arriba a la derecha dice *En el aire · N*, *Apagada* o *Sin publicidad*. La
pantalla responde tres preguntas:
- *¿Qué ven los clientes al conectarse?*: la que le toca al **próximo**
  cliente, dentro de un teléfono, y el interruptor general *Mostrar en el
  portal* (apaga todo el carrusel).
- *Publicidades en el carrusel*: la lista en el orden del turno. Cada una tiene
  flechas ↑ ↓ para cambiar el orden, un interruptor para **pausarla** (sigue en
  la lista pero no le toca a nadie), *Usar la original* si se optimizó, y
  *Quitar*. Muestra su peso y cuántas veces se vio en 7 días. Abajo, *Agregar
  otra*: se arrastra el archivo o se toca para elegirlo, se ve cómo queda y se
  agrega **al final**. Requisitos: video MP4/WebM/MOV o imagen JPG/PNG/WebP,
  hasta 10 s y 35 MB, sin GIF.
- *¿La están viendo?*: los últimos 7 días (veces mostrada, equipos, completas,
  segundos mirándola), los mismos números de Estadísticas.

El archivo que ven los clientes en el portal después de
registrarse. Desde la 1.16.0 **se achica solo al subirlo**: se muestra de
inmediato tal como se subió, y en unos segundos (un video, hasta un minuto) lo
reemplaza una versión liviana que se ve igual. En la fila *Peso* dice
"Optimizando…" y después, por ejemplo, "4 MB → 1,5 MB, 64 % menos". Si no
convence, **Usar la original** vuelve al archivo tal como se subió. **No se
aceptan GIF**: para una animación, subir un video MP4 corto (pesa mucho menos).

**Puntos de acceso** (en Configuración, desde la 1.14.0):
- *Sumar uno*: enchufarlo; en 1 a 3 minutos aparece en "Esperando para
  sumarse". Ponerle nombre y tocar **Sumar**. Si llega por cable queda como
  principal; si llega por aire, como esclavo de la malla. El avance se ve en
  "En marcha" (Preparación, Adopción, Firmware, Configuración, Dando WiFi) y
  al terminar avisa en la campanita.
- *La malla*: cada esclavo debajo de su principal, con su señal (buena,
  regular o débil), equipos conectados y botones Ubicar (parpadea la luz) y ⋯
  (nombre, reiniciar, quitar).
- *Salud de la malla*: malla activada, dirección del controlador, canal de
  5 GHz del principal (conviene **Fijar** antes del primer esclavo) y señal de
  los esclavos.
- El U6 LR de la oficina está en "Equipos ignorados": no se ofrece para sumar.

Los ajustes de antes, uno por uno:
- *Duración de la sesión de navegación*: cuántos minutos de internet le dan a
  un cliente desde que se registra o se reconecta. 1800 segundos (30 minutos)
  es el valor pensado por defecto.
- *Espera para reconectarse tras ser expulsado*: cuántos segundos tiene que
  esperar un cliente después de que se le acaben sus 30 minutos, antes de
  poder volver a entrar. 5 segundos por defecto — existe para que el cupo se
  libere de verdad antes de que alguien vuelva a ocuparlo.
- *Ventana sin volver a pedir cédula/teléfono*: cuántas horas recuerda el
  sistema a un cliente que ya se registró, para no volver a pedirle sus
  datos. 24 horas por defecto.
- *Velocidad de bajada / subida por defecto*: a qué velocidad navega un
  invitado que no tiene una velocidad propia asignada. 20/20 Mbps por
  defecto. Poner `0` para no limitar. No hay cuota de datos: un cliente puede
  navegar todo lo que quiera dentro de sus minutos, sólo se le limita la
  velocidad.

**Clientes registrados**: cédula, nombre (si se pudo completar
automáticamente, ver más abajo), teléfono, MAC del dispositivo, estado de la
conexión (activa / expirada / expulsado) y cuándo se conectó. Se ven de a
200 (botón *Mostrar 200 más* al pie); el buscador, el orden por columna y
*Descargar* trabajan sobre todos. Esta lista se actualiza cada 15 segundos y
al instante cuando alguien se conecta o desconecta.

**El panel no consulta nada con la pestaña oculta** (1.42.0): si queda abierto
en otra pestaña o minimizado, no carga al servidor; al volver se pone al día
solo. Mientras una sección carga se ve su silueta en gris (el "esqueleto"):
no es un error, son los datos llegando.

**Histórico De Conexiones**: también de a 200 personas con *Mostrar 200 más*
(1.42.1); buscar, ordenar, el período y *Descargar* son sobre todas.

**Logs**: registro de toda actividad relevante — logins de administración,
registros y reconexiones de clientes, fin de sesiones, cambios de
configuración. Útil para entender "¿qué pasó acá?" después del hecho.

**La tarjeta de la red** (la primera de arriba): la red en este momento. Con su
selector se elige qué cifra mirar:
- *Navegando*: equipos con sesión, o sea, con internet. Es la que se ve al
  entrar.
- *Conectados*: todos los equipos asociados al WiFi.
- *Sin sesión*: en el WiFi pero sin internet, porque todavía no pasaron por el
  portal o se les acabó el tiempo.

La barra de abajo muestra la proporción entre los que navegan (verde) y los
que no (gris). **La misma elección filtra la tabla de Dispositivos
conectados**: con "Sin sesión" la tabla muestra solo esos equipos, y arriba de
la tabla dice cuántos de cuántos se están mostrando, con un "Mostrar todos"
para volver a verlos a todos. El panel recuerda la última elección en esa
computadora.

**Estadísticas** (desde la versión 1.12.0) se lee de arriba hacia abajo como
un informe:

1. **El titular**: cuántas personas se conectaron al WiFi en el período, y en
   tres renglones cuántas vinieron por primera vez, cuántas volvieron y qué
   parte navegó.
2. **La franja de cinco cifras** (las de abajo). Si se elige un período
   (por día, mes, año o rango), cada cifra muestra contra el período anterior
   de la misma duración: **▲** o **▼** con el porcentaje, en verde si es bueno
   y en rojo si es malo. En "Todo" no hay con qué comparar y no aparece.
3. **Cuatro secciones**, cada una con una pregunta y una frase que ya dice lo
   importante: *¿Quiénes vienen?*, *¿Cuándo vienen?*, *¿Cómo usan el WiFi?* y
   *Publicidad y sistema*.

En los gráficos, la columna más alta va en color pleno y con su valor; las
demás, en un tono suave. Debajo de cada gráfico, **Ver los números** muestra
la tabla exacta.

Las cifras de arriba (del período elegido):
- *Navegando ahora*: equipos conectados **con sesión** en este momento (el
  mismo número que "Navegando" en Dispositivos conectados), y el pico del
  período.
- *Clientes nuevos*: **cédulas que nunca se habían registrado**, contadas el
  día de su primera vez. Quien ya se había registrado antes no cuenta como
  nuevo, aunque lo hayan borrado del panel y haya vuelto a entrar.
- *Clientes recurrentes*: personas que vinieron en el período y **ya habían
  venido otro día** (antes del período o en otro día del período). Quien entró
  varias veces en el mismo día no cuenta como recurrente.
- *Clientes que navegaron*: personas (una por cédula, aunque hayan entrado
  varias veces o con dos teléfonos) que navegaron de verdad en el período, y
  qué porcentaje son de todas las que se conectaron. Las que se conectaron y no
  consumieron casi nada no cuentan.
- *GB consumidos*: el tráfico de internet del período.

**Estadísticas**, las tarjetas de abajo:
- *Gente conectada a la vez*: con sesión, hora por hora, y el pico.
- *Hora pico de conexiones*: con el selector de al lado del título se elige
  qué mirar: **con sesión** (con internet), **sin sesión** (en el WiFi sin
  internet) o **todos**. Se mide cada 5 minutos desde la versión 1.11.0; antes
  no se guardaba quién estaba sin sesión.
- *Tráfico por hora del día* y *Clientes nuevos por día*.
- *¿Alcanzan los 30 minutos?*: qué parte de las sesiones llega al límite y se
  corta por tiempo, cuántos minutos suma una persona por día, cuántas veces
  entra, y quiénes vuelven a entrar más. Sirve para decidir si subir o bajar
  el tiempo de cada sesión.
- *Se conectan pero no navegan*: **personas** que consiguieron sesión y no
  usaron internet en ninguna. Si sube mucho, suele ser que el portal cuesta de
  pasar.
- *Publicidad vista*: cuántas veces se mostró la publicidad del portal y
  cuántas se vieron hasta el final (y en cuántos equipos). Se mide desde la
  versión 1.11.0.
- *Copias de seguridad*: días del período que quedaron respaldados.

**Monitoreo de red** (1.40.0), en el menú Red:
- *¿Cómo está la conexión?*: el proveedor ahora, los cortes de las últimas
  24 h y la última velocidad medida.
- *¿Quién está usando la red?*: cada cliente con lo que baja y sube **en este
  momento**, su punto de acceso, la señal y lo que lleva consumido en la
  sesión. Arriba quedan los que más usan. Se actualiza cada 5 segundos, solo
  mientras la pantalla está abierta. La lista va en su propio cuadro con 10 a
  la vista: el resto se ve desplazándose dentro del cuadro (todos se
  actualizan igual).
- *Medir velocidad*: la mide el MikroTik, por la misma salida que los
  clientes, con 2 descargas a la vez de un servidor en Miami (como speedtest).
  Dura unos 20 segundos, descarga unos 200 MB y mientras tanto el WiFi anda
  más lento: mejor hacerla con poca gente. Mientras corre se ve en qué paso va
  (latencia, descarga) y cuántos segundos lleva. Debajo sale un
  análisis en frases cortas (por ejemplo, si está más lento que las pruebas
  anteriores). Mide la bajada, la latencia y la pérdida.
- *Tracert*: el recorrido hasta 8.8.8.8 (o hasta el sitio que se escriba).
  El salto 1 es el equipo del proveedor. Verde es bien; naranja, un equipo que
  no contesta o tarda pero el camino sigue (no es falla); rojo, ahí se corta.
  El análisis de abajo dice en qué tramo está el problema. Al lado de cada IP
  dice de quién es el equipo (la empresa y el país; en el salto 1, el
  proveedor) y, si tiene, su nombre debajo (`dns.google`). Las
  IP internas del proveedor (192.168…, 10…) dicen "Red interna del proveedor".
  Con el mouse sobre la empresa se ve su número de AS, que sirve para reclamar.
- Se guardan las últimas 30 pruebas (*Pruebas anteriores*).

**Bloqueados** (1.20.1): la lista de los que no pueden conectarse, con
pestañas Todos / Por tiempo / De por vida y buscador. Rojo es de por vida,
naranja por tiempo (se liberan solos). Cada fila: quién bloqueó y cuándo,
*Cambiar tiempo* y *Liberar*.

**Clientes exclusivos** (1.20.1): los que tienen velocidad o tiempo propios,
con pestañas Todos / Velocidad / Tiempo / Conectados y buscador. Arriba dice lo
normal; en la lista, ▲ verde es más que lo normal y ▼ rojo es menos, y la
columna *Ahora* dice si está conectado. Si hay velocidad o tiempo preparados
por cédula para alguien sin equipo, aparecen abajo en *Preparados para su
próxima conexión*.

**Notificaciones** (menú lateral, desde la 1.18.0): todo lo que avisó el
sistema, guardado para siempre. Arriba, *¿Hay algo para atender?*: alertas
graves abiertas (con *Marcar como solucionada*), avisos sin ver, los de la
última semana y el total. Abajo, el *Historial* agrupado por día, con pestañas
(Todas, Sin ver, Alertas graves, Abiertas), filtros por tema (Copias de
seguridad, Puntos de acceso, Internet, Publicidad, Sistema), búsqueda y
*Ver más*. El número del menú es lo que falta atender (en rojo si hay una
alerta grave).

**Colores de las notificaciones** (desde la 1.19.0): cada aviso tiene una
franja y una etiqueta según qué tan importante es, y el color no cambia
aunque ya se haya visto o resuelto:

| Color | Nivel | Ejemplos |
|---|---|---|
| Rojo | Grave: algo dejó de andar y afecta a los clientes | Sin internet del proveedor, AP que no volvió, copia de seguridad detenida |
| Naranja | Atención: no está caído, pero conviene mirarlo | El enlace del proveedor parpadeó, publicidad sin optimizar, dirección de los AP corregida |
| Verde | Bien: algo se arregló o salió bien | Volvió internet, se sumó un AP, reinicio nocturno hecho |
| Gris | Rutina: pasa siempre y no pide nada | Copia de seguridad generada |

Lo nuevo va en negrita con la pastilla azul *Nueva*; una alerta grave abierta,
con fondo rojo suave y el punto latiendo. El número de la campanita toma el
color de lo más grave que falta atender. En la pantalla Notificaciones se
puede filtrar por nivel.

**La campanita** desde la 1.18.0 muestra siempre **los últimos 5 avisos**,
vistos o no, con las alertas graves abiertas arriba. Al abrirla se apaga el
número, pero los avisos **no** desaparecen: quedan marcados como vistos.
Abajo, *Ver todas las notificaciones* lleva a la pantalla de arriba.

**La campanita (arriba a la derecha)**: los avisos del sistema. Hay dos clases:

- **Avisos normales** (número en azul): "pasó esto". Se generó una copia de
  seguridad, se archivaron registros, el punto de acceso se reinició de noche
  y volvió bien. **Se quitan solos** en cuanto se abre la campanita: se pueden
  leer mientras está abierta y desaparecen al cerrarla.
- **Alertas graves** (número en rojo, recuadro rojo, siempre arriba): "esto
  no anda". La copia de seguridad se detuvo, el punto de acceso no volvió
  después del reinicio de la noche. **No se quitan por verlas.** Se quitan
  solas cuando el sistema comprueba que se solucionó (por ejemplo, el AP
  volvió a estar en línea), o con el botón **Marcar como solucionada**. Queda
  anotado en Logs quién la marcó y cuándo.

  Si se marca como solucionada pero el problema sigue, el sistema vuelve a
  avisar la próxima vez que lo detecte.

**Reinicio nocturno de los AP** (en Configuración → Mantenimiento): todas las
noches a la 1:00 el sistema reinicia los puntos de acceso (primero los
esclavos de la malla, después los principales), para que arranque el día fresco.
Existe porque el 1 de octubre de 2026 el AP se colgó en hora pico: seguía
conectado pero dejó de pasar el WiFi, y solo volvió al reiniciarlo. Durante
unos 2 minutos no hay WiFi, así que los que estén conectados a esa hora se
desconectan. Después del reinicio el sistema comprueba que el AP volvió y deja
el resultado en la campanita: un aviso normal si salió bien, o una alerta grave
si el AP no volvió en 15 minutos. Se puede apagar con su interruptor.

## Sobre el nombre del cliente

El sistema puede completar automáticamente el nombre completo a partir de la
cédula, pero **eso depende de un servicio externo de pago** (no es un dato
que el sistema "adivine" solo). Si la persona técnica no configuró ese
servicio, el nombre queda vacío en la tabla de clientes — el registro
funciona igual, solo que sin ese dato. Esto es normal y no es un error.

**La pestaña "API de cédulas"** (en Configuración, desde la versión 1.28.0):

- Dice si el servicio funciona, cuántos nombres faltan completar y cuántos
  clientes van a escribir el suyo.
- El botón **Comprobar ahora** prueba la API en el momento, sin esperar los 30
  minutos del ciclo automático. Si funciona, el aviso de "Servicio de nombres
  caído" se va y los nombres pendientes se completan enseguida.
- Ahí también se cambian el **App ID y el token** de la cuenta de
  cedula.com.ve. Antes de guardarlos se prueban: si la API los rechaza, no se
  guardan. Pide la contraseña del panel. Del token solo se ven los últimos 4
  caracteres.

**Cuando la cédula no aparece.** Cada cédula se consulta como máximo 2 veces.
Si en las dos la API no la encuentra, no se vuelve a consultar: la próxima vez
que la persona toque "Conectarme" en el portal le aparece una ventana que le
pide su nombre completo (nombre y apellido, solo letras) y un botón **Listo**.
Después se conecta normal, con la publicidad si está activa.

**Nombre en azul.** En las listas de clientes, los nombres que escribió la
propia persona en el portal se ven con un fondo azul suave ("Escrito por el
cliente"). Sirve para saber cuáles no vienen del registro civil.

## La pantalla que ve el cliente

Al conectarse al WiFi, el celular del cliente lo lleva automáticamente a una
página que le pide cédula y teléfono (con un botón "Conectarme" que solo se
activa cuando el teléfono tiene los 11 dígitos completos). Si el mismo
celular ya se había registrado en las últimas 24 horas, en vez del formulario
ve directamente un botón para reconectarse, sin escribir nada de nuevo.
Cuando se le agotan los 30 minutos, se lo desconecta del WiFi solo; si
intenta volver a entrar enseguida, ve un mensaje pidiéndole que espere unos
segundos antes de reconectarse.

Al pie de esa pantalla, en letra chica gris, está el aviso "Al conectarte
aceptás la política de privacidad y uso de datos" (desde la versión 1.26.0).
Al tocarlo se abre la política de la empresa en una ventana que se
cierra con la X de arriba a la derecha. Si alguien pide conocer, corregir o
borrar sus datos (lo que la política le ofrece hacer en cualquier tienda),
se busca su cédula en "Clientes registrados". Para cambiar el texto de la
política hace falta una versión nueva del sistema: está en
`captive-portal/index.html`, en el bloque `id="privacidad"`.

## Problemas comunes

| Pasa esto | Probablemente sea | Qué hacer |
|---|---|---|
| El panel no abre | Si es desde el teléfono o el WiFi: es a propósito, el panel solo abre por cable. Si es desde una PC con cable: el servidor está apagado o sin red | Probar desde una PC con cable; si tampoco, avisar a soporte técnico |
| A ningún cliente le aparece la página de registro | El AP colgado, o falla algo de la red | Mirar las luces de la barra. Reiniciar los AP (Configuración → Acciones → Reiniciar todos) y esperar 2 minutos; si sigue, avisar a soporte técnico |
| La página de registro tarda en aparecer después de conectarse | Problema conocido: tarda **unos 25 segundos** (medido el 17-10-2026). Está anotado para mejorarlo más adelante (seguimiento en *GitHub Issues*) | Pedirle al cliente que espere. Si pasa claramente de 40 segundos para todos, es otra cosa: ver la fila de abajo |
| A un solo cliente no le aparece la página de registro | Ya tiene sesión, o el teléfono tiene el "DNS privado" puesto a mano | Que apague y prenda el WiFi del teléfono; en Android, poner *DNS privado* en *Automático* |
| UniFi muestra "UniFi está teniendo problemas con esta dirección" | Se entró por la dirección equivocada | Usar *Configuración → Acciones → Abrir UniFi*, o la dirección `https://IP-DEL-SERVIDOR:8443/manage/default/dashboard` |
| La pestaña "API de cédulas" tiene un **!** | La API que completa los nombres no contesta | Tocar **Comprobar ahora**. Mientras tanto el WiFi anda: el portal le pide el nombre al cliente |
| El QR impreso no conecta | Se cambió el nombre de la red después de imprimirlo | Imprimir uno nuevo desde Configuración → Red WiFi → QR para conectarse |
| Un cliente dice que no lo deja escribir el teléfono | El campo solo acepta exactamente 11 dígitos numéricos, ni más ni menos | Confirmar que esté escribiendo el número completo, sin espacios ni guiones |
| Un cliente dice que se quedó sin internet de golpe | Se le acabaron sus 30 minutos de navegación | Es el comportamiento normal — puede reconectarse solo, sin pedir nada en caja |
| Un cliente vuelve a los pocos minutos y el sistema le pide los datos de nuevo | Pasaron más de 24 horas desde su último registro, o es un dispositivo distinto (otro celular) | Es el comportamiento normal — hay que volver a registrarse |
| Necesito revisar quién se conectó y cuándo | — | Sección "Clientes registrados" en el panel |
| La campanita tiene el número en rojo | Hay una alerta grave | Abrirla y leerla. Se quita sola cuando se solucione; si ya se resolvió a mano, "Marcar como solucionada" |
| "No se pudo sumar el AP …" en la campanita | El AP no terminó de sumarse en 20 minutos | Configuración → Puntos de acceso → **Reintentar**. Si lo quita del controlador para empezar de cero, esperar que vuelva a aparecer y tocar Sumar. Si no aparece, reset de fábrica (botón 10 segundos) |
| La campanita dice "Sin internet del proveedor" | Se cayó el enlace con el proveedor (o no hay salida a internet). Nadie en el WiFi navega mientras dura | Revisar el cable y el módem del proveedor; si se repite, reclamar con la lista de Estadísticas → "Cortes del proveedor de internet". La alerta se quita sola al volver |
| Alerta "El AP no volvió después del reinicio nocturno" | El punto de acceso no arrancó después de la 1:00 | Revisar que esté enchufado y desenchufarlo 10 segundos. La alerta se quita sola cuando vuelve |

Para la oficina, la guía corta es `QUE HACER SI FALLA EL WIFI.txt` (en la
carpeta `documentacion`). Para problemas más técnicos (el sistema no arranca,
hay que restaurar un respaldo, etc.), esa parte es para soporte técnico: ver
`GUIA-DE-REPARACION.md` y `docs/recuperacion.md`.
