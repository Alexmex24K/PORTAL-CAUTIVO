# Cómo ponerle la marca de cada empresa

El sistema viene sin marca: se llama **PORTALWIFI**, trae un logo genérico
(un ícono de WiFi) y la política de privacidad tiene espacios para llenar.
Antes de instalarlo en una empresa, cambiar lo siguiente.

## 1. Datos legales de la política de privacidad (obligatorio)

En `portalwifi/captive-portal/index.html`, reemplazar en todo el archivo:

| Marcador | Qué va |
|---|---|
| `[RAZÓN SOCIAL]` | Nombre legal de la empresa (por ejemplo "Comercial Ejemplo C.A."). También aparece en el pie del portal (`©[RAZÓN SOCIAL]`). |
| `[RIF]` | RIF de la empresa |
| `[DIRECCIÓN]` | Dirección fiscal o de la oficina principal |
| `[FECHA]` | Fecha desde la que rige la política |

Revisar también el texto de la política (bloque `id="privacidad"`): habla de
"tiendas de su franquicia" y cita el artículo 28 de la Constitución de
Venezuela. Ajustarlo a cada empresa y, si se puede, hacerlo revisar por un
abogado.

## 2. Logo

- Portal: `portalwifi/captive-portal/assets/logo.svg`
- Panel (inicio de sesión e ícono de la pestaña): `portalwifi/frontend/public/logo.svg`

Se pueden reemplazar por el logo de la empresa con el mismo nombre. Si el
logo es PNG, cambiar la extensión en `captive-portal/index.html` (etiqueta
`<img class="logo">`), en `frontend/src/pages/LoginPage.tsx` y en
`frontend/index.html`.

## 3. Nombre visible

El nombre aparece en dos colores ("Portal" + "Wifi"):

- Portal: `captive-portal/index.html`, el `<h1>` con `marca-nombre` y `marca-wifi`.
- Panel: `frontend/src/components/Sidebar.tsx` (la marca arriba a la izquierda)
  y `frontend/src/components/Header.tsx` ("Panel de WiFi").
- Título de la pestaña del portal: `<title>` de `captive-portal/index.html`.

## 4. Colores

Viene con una paleta **azul y celeste sobre blanco** (desde la 1.29.0):

| Variable | Valor | Para qué |
|---|---|---|
| `--portal-verde` (panel) / `--verde` (portal) | `#1d4ed8` azul | Color principal: botones, menú activo, sello, enlaces |
| `--portal-rojo` (panel) / `--rojo` (portal) | `#0ea5e9` celeste | Color secundario: título del portal, círculos, paso del mouse |

Los nombres de las variables quedaron de la versión original (verde y rojo):
lo que manda es el valor. Para la marca de una empresa se cambian:

- Panel: en `frontend/src/styles/index.css`, en los tres bloques `:root` (el
  claro y los dos oscuros).
- Portal: al principio de `captive-portal/style.css`.

**Los colores de estado no siguen a la marca** y no hace falta tocarlos:
verde "bien / conectado / funciona" (`--niv-bien`), rojo "grave / caída"
(`--niv-grave`), naranja "atención", y en el portal el rojo de los errores y
del bloqueo (`--error`). El nombre escrito por el cliente va en violeta.
También cambiar el color del logo (`fill` del `logo.svg`, en el portal y en
`frontend/public`).

## 5. Datos de la instalación (en el `.env`, no en el código)

- Credenciales de la API de cédulas: `CEDULA_API_APP_ID` y `CEDULA_API_TOKEN`.
  **Cada empresa con su propia cuenta**: las consultas se cobran a esa cuenta.
- Usuario y contraseña de UniFi y del MikroTik, IP del servidor, red de
  invitados, etc.: ver `portalwifi/.env.example` y `Instalador-SUSE/MANUAL.md`.

Después de cambiar algo, subir la versión (ver CHANGELOG.md).
