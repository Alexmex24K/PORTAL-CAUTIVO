# Instalar PORTALWIFI en una empresa nueva

La guía de punta a punta: qué tener antes de ir, en qué orden se hace cada
cosa y cómo se comprueba. El detalle de cada paso está en
[Instalador-SUSE/MANUAL.md](Instalador-SUSE/MANUAL.md); acá está el camino.

**Tiempo:** medio día. La instalación del servidor tarda 10 a 20 minutos;
lo que más lleva es el router, la red de UniFi y las pruebas.

---

## 0. Antes de ir: lo que hay que tener

### Equipos

- [ ] **Servidor** x86_64 con **openSUSE Leap 15.6 o 16.0** (gratis) o SUSE
      Linux Enterprise 15 **registrado**. Al menos 10 GB libres en `/var`.
- [ ] **Dos placas de red** en el servidor (recomendado):
  - una a la **red de la oficina**, con **IP fija** y salida a internet;
  - otra al **MikroTik**, para los AP y los teléfonos.
- [ ] **Router MikroTik** (hEX S hasta unos 500 dispositivos a la vez; RB5009 o
      RB3011 para más) y acceso a él (Winbox).
- [ ] **AP Ubiquiti UniFi**, con su alimentación PoE. Uno va por cable
      (principal); los demás pueden ir por aire (malla).
- [ ] Un **pendrive** y la **PC con Windows** donde está este proyecto.

### Datos de la empresa

- [ ] **Razón social, RIF, dirección** y fecha de inicio de la política de privacidad.
- [ ] **Logo** (SVG o PNG) y, si se quieren, los dos **colores** de la marca.
- [ ] **App ID y token de cedula.com.ve**, de una cuenta **de la empresa**:
      las consultas se cobran a esa cuenta. Sin ellos el sistema funciona,
      pero no completa el nombre de los clientes.

### Decisiones

- [ ] **¿El servidor ya tiene algo en el puerto 80 o 443?** (por ejemplo un
      Apache). No pasa nada: el instalador usa otros puertos y redirige solo el
      tráfico del WiFi. Pero hay que saberlo para no tocar lo que ya hay.
- [ ] **Dónde van las copias de seguridad** en el servidor (por defecto
      `/var/lib/portalwifi/respaldos`).
- [ ] **Copia fuera del servidor** (recomendado): una PC de la red con una
      carpeta compartida, y su usuario y contraseña.
- [ ] **Usuario y contraseña del panel** de administración, y del controlador UniFi.

---

## 1. Ponerle la marca (en la PC de Windows)

Seguí [MARCA.md](MARCA.md): los datos legales de la política de privacidad
(obligatorio), el logo, el nombre visible y los colores.

> **Una copia por empresa.** Conviene hacerlo en una rama de git propia
> (`cliente-NOMBRE`) o en una copia de la carpeta, para no mezclar la marca de
> una empresa con la de otra. Los arreglos del sistema se hacen en `main` y
> después se llevan a cada rama.

**Comprobar:** abrir `portalwifi/captive-portal/index.html` en el navegador y
tocar el enlace de la política: no tiene que quedar ningún `[RAZÓN SOCIAL]`,
`[RIF]`, `[DIRECCIÓN]` ni `[FECHA]`.

---

## 2. Armar el paquete vacío (en la PC de Windows)

Clic derecho sobre **`Instalador-SUSE/Crear-paquete-vacio.ps1`** →
**Ejecutar con PowerShell**.

Deja la carpeta `Escritorio\PORTALWIFI-paquete-vacio\PORTALWIFI` (unos 2 MB).
No lleva datos de nadie, ni contraseñas, ni certificados: el servidor genera
los suyos. Copiarla al pendrive.

> **No usar `Crear-paquete.ps1`** (sin "vacio"): ese es para mudar una
> instalación existente, con sus clientes.

---

## 3. Preparar el servidor

- [ ] Instalar openSUSE Leap (instalación de servidor, con o sin escritorio).
- [ ] **Placa de la oficina:** IP fija y puerta de enlace hacia internet.
- [ ] **Placa del MikroTik:** IP fija **`192.168.88.254/24` y SIN puerta de
      enlace**. Esa placa es solo para hablar con el router, los AP y los
      teléfonos; si le da internet, el servidor entero puede quedarse sin
      salida (ver el MANUAL, punto 9, *La red hacia el WiFi*).
- [ ] Anotar la **MAC** de la placa del MikroTik: hace falta en el paso 5.
      ```bash
      ip -br link
      ```
- [ ] Si es SLES, registrarlo: `SUSEConnect -r CODIGO`.

---

## 4. Instalar

Con el pendrive puesto, en una terminal del servidor, como root (`su -`):

```bash
cp -r /run/media/*/*/PORTALWIFI /opt/
cd /opt/PORTALWIFI
bash instalar.sh
```

Al empezar dice **"Instalación VACÍA (empresa nueva)"**: es lo correcto.

Lo que pregunta, y qué responder:

| Pregunta | Respuesta |
|---|---|
| Usuario y contraseña del panel | Los que va a usar la empresa |
| Controlador UniFi | **1** (en este mismo servidor), y el usuario y la contraseña que se le van a poner |
| Puertos HTTP y HTTPS | Los sugeridos. Si el 80 o el 443 están ocupados, propone otros (8085 / 8444) |
| MikroTik | **Sí**; dirección `https://192.168.88.1` (la sugerida), usuario y contraseña del router; red de invitados `10.99.0.0/21` |
| Zona horaria | La del lugar (`America/Caracas` en Venezuela) |
| Minutos de navegación y velocidades | El punto de partida; se cambian después desde el panel |
| Carpeta de las copias | La elegida en el punto 0 |
| App ID y token de cédulas | Los de la cuenta de la empresa |

Al final pregunta si lo deja listo para **versiones con vuelta atrás**:
responder **que sí**.

**Comprobar:** el resumen final dice *Instalación completa* y *Backend OK*, y
el panel abre desde otra PC en la dirección que muestra (`https://IP/`, o con
el puerto elegido). Se entra con el usuario del panel.

---

## 5. Configurar el MikroTik

El paquete trae **`mikrotik-hex-s.rsc`**. Antes de aplicarlo, abrirlo y
cambiar el bloque **VALORES A REVISAR** de arriba:

| Valor | Qué poner |
|---|---|
| `ipServidor` | `192.168.88.254` (la IP de la placa del MikroTik en el servidor) |
| `macServidor` | La MAC anotada en el paso 3 |
| `modoWan`, `ipWan`, `gatewayWan` | Cómo sale el router a internet: `fija` (con su IP y puerta de enlace) o `dhcp` |
| `redInvitados` | `10.99.0.0/21` (dejarla así salvo que choque con otra red de la empresa) |

Después:

1. **Respaldo del router:** `/export file=backup-antes-de-portalwifi`.
2. Conectarse por **`ether3`**, no por `ether2`, y dejar el AP desconectado
   en la primera prueba.
3. En Winbox: *Files* → arrastrar `mikrotik-hex-s.rsc`; *Terminal* →
   `/import mikrotik-hex-s.rsc`. **Usar `/import`, no pegar el contenido.**

El archivo trae adentro su propia lista de verificación. Detalle:
[portalwifi/docs/mikrotik-setup.md](portalwifi/docs/mikrotik-setup.md).

**Comprobar** en el servidor:

```bash
portalwifi-red-wifi revisar
```

Tiene que decir que la ruta hacia los invitados está y que la placa del
MikroTik no da salida a internet. Si no, `portalwifi-red-wifi corregir`.

---

## 6. Crear la red WiFi de invitados en UniFi

El instalador deja el controlador andando y el portal apuntando a este
servidor, pero **la red de invitados se crea a mano**, una sola vez.

Entrar a `https://IP-DEL-SERVIDOR:8443/` con el usuario de UniFi del paso 4:

1. **Red:** *Settings → Networks → Create New Network*: VLAN **20**, subred
   `10.99.0.0/21`, gateway `10.99.0.1`, **sin DHCP en UniFi** (lo da el MikroTik).
2. **WiFi:** *Settings → WiFi → Create New WiFi Network*: el nombre que quiera
   la empresa, red = la VLAN 20, seguridad **abierta**, **Guest Network activado**.
3. **Portal:** *Guest Control / Hotspot*: portal externo hacia la IP del
   servidor (el instalador ya lo dejó así). Revisar que **"Use hostname"** y
   **"Redirect using HTTPS"** estén **desactivados**: activados, el portal no
   aparece y no queda ningún error a la vista.

Detalle: [portalwifi/docs/unifi-setup.md](portalwifi/docs/unifi-setup.md),
puntos 1 a 3.

> El nombre de la red se puede cambiar después desde el panel:
> *Configuración → Red WiFi*.

---

## 7. Sumar los AP

Desde el panel: **Configuración → Puntos de acceso**.

1. Conectar el **AP principal** por cable al MikroTik. En 1 a 3 minutos
   aparece en *Esperando para sumarse*. Ponerle nombre y tocar **Sumar**.
   Tarda 3 a 8 minutos (casi siempre por la actualización de firmware).
2. **Antes del primer AP por aire:** en *Salud de la malla*, **Fijar** el
   canal de 5 GHz del principal.
3. Los AP por aire: enchufarlos solo a la corriente, **cerca del principal**
   (la misma sala para sumarlos; después se llevan a su lugar). Aparecen con
   "Llega por aire → será esclavo". Nombre y **Sumar**.

Si un AP se queda en "Adoptando" para siempre: MANUAL, punto 8, *Adoptar un AP
nuevo*.

**Comprobar:** la luz **APs** de la barra superior del panel en verde.

---

## 8. Probar

En el servidor:

```bash
cd /opt/PORTALWIFI/sistema
./scripts/validar-portal.sh
```

Son unas 20 comprobaciones; al final dice qué hay que probar a mano.

Con **un Android y un iPhone**, conectarse al WiFi de invitados y comprobar:

- [ ] El portal aparece solo, con el logo y el nombre de la empresa.
- [ ] La política de privacidad abre y cierra con la X, sin marcadores sin llenar.
- [ ] Registrarse con cédula y teléfono → hay internet.
- [ ] En el panel aparece en **Dispositivos conectados**, con el nombre completado.
- [ ] La velocidad se cumple (una prueba de velocidad en el teléfono).
- [ ] Subir una **publicidad** en el panel y ver que la muestra el portal.
- [ ] Las luces de la barra superior (Portal, APs, Internet, Panel) en verde.

---

## 9. Dejarlo funcionando

- [ ] **Copia fuera del servidor:** `portalwifi-copia-externa configurar`
      (pide la carpeta compartida `\\IP\recurso`, el usuario y la contraseña
      de esa PC) y después `portalwifi-copia-externa copiar` para la primera.
- [ ] **Certificado en las PC que usen el panel**, para que el navegador no
      avise: `sistema/nginx/ssl/portalwifi-ca.crt`, instalado como autoridad
      de confianza.
- [ ] Opcional: el programa **Panel para las PC de la oficina** (ver su
      `LEEME.txt`; lleva un `servidor.txt` con la IP y la huella del certificado).
- [ ] Para publicar versiones nuevas desde Windows: en `Versiones PORTALWIFI`,
      la primera vez pide la IP del servidor y la guarda en `servidor.txt`.
- [ ] Entregarle a la empresa el
      [manual del administrador](portalwifi/docs/manual-administrador.md).
- [ ] Guardar en un lugar seguro: la contraseña de root del servidor, el
      usuario del panel, el de UniFi y el del MikroTik. El resto de las
      contraseñas las generó el instalador y están en el `.env` del servidor.

---

## Lista final

- [ ] La marca puesta y la política sin marcadores.
- [ ] El instalador terminó con *Instalación completa* y *Backend OK*.
- [ ] `portalwifi-red-wifi revisar` sin problemas.
- [ ] La red de invitados creada en UniFi, sin "Use hostname" ni HTTPS.
- [ ] Todos los AP sumados y la luz APs en verde.
- [ ] `validar-portal.sh` sin fallas.
- [ ] Probado con un Android y un iPhone de verdad.
- [ ] Copia fuera del servidor configurada.
- [ ] Contraseñas guardadas y manual entregado.

Si algo no anda: [Instalador-SUSE/GUIA-DE-REPARACION.md](Instalador-SUSE/GUIA-DE-REPARACION.md).
