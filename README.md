# PORTALWIFI — Portal Cautivo WiFi Marca Blanca

[![CI](https://github.com/Alexmex24K/PORTAL-CAUTIVO/actions/workflows/ci.yml/badge.svg)](https://github.com/Alexmex24K/PORTAL-CAUTIVO/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
![TypeScript](https://img.shields.io/badge/TypeScript-5.5-3178C6?logo=typescript&logoColor=white)
![React](https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=black)
![Node.js](https://img.shields.io/badge/Node.js-20-339933?logo=node.js&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-4169E1?logo=postgresql&logoColor=white)
![Redis](https://img.shields.io/badge/Redis-7-DC382D?logo=redis&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)

## Arquitectura General

```mermaid
flowchart LR
    Guest["Cliente WiFi (Móvil / Laptop)"] --> AP["Ubiquiti UniFi APs"]
    AP --> Router["MikroTik RouterOS<br/>(Hotspot + Colas + ACLs)"]
    Router --> Nginx["Nginx Reverse Proxy"]
    Nginx --> Portal["Portal Cautivo"]
    Nginx --> Dash["Panel Admin (React + Vite)"]
    Nginx --> API["Backend API (Node.js + Express + TS + WS)"]
    API --> PG[("PostgreSQL")]
    API --> Redis[("Redis")]
    API --> Router
```

## Vistas del Sistema *(datos de demostración)*

| Panel de Clientes Registrados | Estadísticas en Tiempo Real |
|---|---|
| ![Clientes Registrados](capturas/04-clientes-registrados.png) | ![Estadísticas](capturas/03-estadisticas.png) |

| Tema Oscuro | Portal Cautivo Móvil |
|---|---|
| ![Tema Oscuro](capturas/14-tema-oscuro.png) | <img src="capturas/16-portal-del-cliente.png" width="240" alt="Portal del cliente" /> |

---


Sistema de registro de invitados por WiFi, sin marca: listo para instalar en
cualquier empresa. Versión actual: **1.40.1** (ver [CHANGELOG.md](CHANGELOG.md)).

El cliente se conecta a la red, le aparece un portal cautivo en el celular,
escribe su cédula y su teléfono, y sale a navegar. El nombre lo completa solo
el sistema consultando la cédula. Desde el panel de administración se ve quién
está conectado, se controla la velocidad y el tiempo de cada uno, se sube la
publicidad que ve el cliente al conectarse, y queda el histórico de
conexiones.

Las cajas POS no participan: no hay nada que instalar en ellas.

---

## Cómo se ve

Datos de demostración, inventados ([todas las capturas](capturas/LEEME.md)).

| | |
|---|---|
| ![Dispositivos conectados](capturas/02-dispositivos-conectados.png) | ![Estadísticas](capturas/03-estadisticas.png) |
| **Dispositivos conectados**: quién está en el WiFi, con velocidad y tiempo | **Estadísticas**: quiénes vienen, cuándo y cuánto navegan |
| ![Puntos de acceso](capturas/12-puntos-de-acceso.png) | ![Publicidad](capturas/09-publicidad.png) |
| **Puntos de acceso**: los AP en malla y sumar uno nuevo | **Publicidad**: lo que ve el cliente al conectarse |
| ![Portal del cliente](capturas/16-portal-del-cliente.png) | ![Tema oscuro](capturas/14-tema-oscuro.png) |
| **El portal** en el teléfono del cliente | **Tema oscuro** |
| ![QR del WiFi](capturas/19-qr-del-wifi.png) | ![Hoja del QR para imprimir](capturas/20-hoja-qr-para-imprimir.png) |
| **QR para conectarse**, con el nombre actual de la red | **La hoja para imprimir** y pegar en la tienda |

---

## Empezar por acá

| Si querés... | Leé |
|---|---|
| **Instalarlo en una empresa nueva** | **[CLIENTE-NUEVO.md](CLIENTE-NUEVO.md)**: la guía de punta a punta, con lista de verificación |
| Ponerle el nombre, el logo y los datos legales de la empresa | [MARCA.md](MARCA.md) |
| El detalle de la instalación en el servidor | [Instalador-SUSE/MANUAL.md](Instalador-SUSE/MANUAL.md) |
| Arreglar algo que dejó de andar | [Instalador-SUSE/GUIA-DE-REPARACION.md](Instalador-SUSE/GUIA-DE-REPARACION.md) |
| Enseñarle a la empresa a usar el panel | [portalwifi/docs/manual-administrador.md](portalwifi/docs/manual-administrador.md) |
| Modificar el código | [portalwifi/docs/manual-desarrollador.md](portalwifi/docs/manual-desarrollador.md) |

---

## Qué hace falta

| Equipo | Para qué |
|---|---|
| **Servidor Linux** x86_64: openSUSE Leap 15.6 / 16.0 (gratis) o SUSE Linux Enterprise 15 registrado | Corre todo el sistema en Docker: portal, panel, base de datos y el controlador de los AP |
| **Uno o más AP Ubiquiti UniFi** (por ejemplo U6+, U7 Pro) | El WiFi. Varios AP se unen en malla desde el panel |
| **Router MikroTik** (hEX S hasta ~500 dispositivos a la vez; RB5009 o RB3011 para más) | Separa la red de invitados y aplica el límite de velocidad |
| **Cuenta en cedula.com.ve** (App ID y token) | Completa el nombre de cada cliente a partir de la cédula. **Una cuenta por empresa** |
| PC con Windows | Para armar el paquete de instalación |

El servidor necesita IP fija, al menos 10 GB libres en `/var` y salida a
internet durante la instalación. Lo ideal son **dos placas de red**: una a la
red de la oficina (salida a internet) y otra al MikroTik (los AP y los
teléfonos). El detalle está en el manual.

---

## Cómo se instala, en corto

1. **Poner la marca** de la empresa (nombre, logo, datos legales): [MARCA.md](MARCA.md).
2. **Armar el paquete vacío** en la PC de Windows: clic derecho sobre
   `Instalador-SUSE/Crear-paquete-vacio.ps1` → *Ejecutar con PowerShell*.
3. **Copiarlo al servidor** (`/opt/PORTALWIFI`) y correr `bash instalar.sh`.
   El instalador hace todo solo y va preguntando lo que necesita.
4. **Configurar el MikroTik** con `mikrotik-hex-s.rsc` (viene en el paquete).
5. **Sumar los AP** desde el panel: *Configuración → Puntos de acceso*.
6. **Probar** con `scripts/validar-portal.sh` y con un teléfono de verdad.

Cada paso, con lo que hay que revisar, está en [CLIENTE-NUEVO.md](CLIENTE-NUEVO.md).

---

## Capacidad

Dimensionado para **500 dispositivos conectados a la vez** con un MikroTik hEX S.

| | |
|---|---|
| Cómodo | 300 – 400 dispositivos |
| Al límite, con lentitud | 600 – 700 |
| Techo por tabla de conexiones | ~800 – 900 |

Más AP mejoran la **cobertura** y cuánta gente se asocia sin pelearse por el
aire, pero todo el tráfico pasa por el mismo router: para más de 700
simultáneos hay que cambiar el router (un RB5009 o un RB3011), no agregar AP.

---

## Dos decisiones de diseño que no hay que "arreglar"

**El portal va por HTTP a propósito.** Con certificado autofirmado, el
navegador de portal cautivo de los teléfonos no deja continuar y falla sin
dejar rastro. El panel de administración sí va por HTTPS.

**HSTS está apagado, también a propósito.** Con certificado autofirmado no
protege de nada, pero convierte cualquier problema del certificado en un
bloqueo total sin botón para continuar. Si algún día el sistema sale a un
dominio público con Let's Encrypt, hay que volver a activarlo (la línea está
comentada en `portalwifi/nginx/conf.d/wifi-portal.conf`).

---

## Qué hay en cada carpeta

| Carpeta | Qué tiene |
|---|---|
| `portalwifi/` | El sistema: `backend/` (Node + TypeScript), `frontend/` (el panel, React + Vite), `captive-portal/` (la página que ve el cliente), `database/` (migraciones), `nginx/`, `scripts/` y `docs/` |
| `Instalador-SUSE/` | **El instalador** (`instalar.sh`), los dos empaquetadores (vacío y con datos), el manual, la guía de reparación y la de operación de Docker |
| `Instalacion/` | El desinstalador y la configuración del MikroTik (el empaquetador los toma de acá). Su `instalar.sh` es el instalador vacío anterior: **no usarlo**, el de `Instalador-SUSE` es el vigente |
| `Versiones PORTALWIFI/` | Publicar una versión nueva en el servidor y volver a la anterior, desde Windows |
| `Panel para las PC de la oficina/` | Un programa para abrir el panel desde las PC de la empresa (se compila con `compilar.ps1`) |

---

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
`backend/src` necesita `docker compose build backend`**.

Cada cambio lleva número de versión y entrada en [CHANGELOG.md](CHANGELOG.md).

---

## Documentación

En `Instalador-SUSE/` (lo de producción):

| Archivo | Para qué |
|---|---|
| `QUE HACER SI FALLA EL WIFI.txt` | Guía corta para la oficina, sin comandos |
| `GUIA-DE-REPARACION.md` | Cada falla conocida, paso a paso (Sistemas) |
| `MANUAL.md` | El manual del servidor: instalación, red, UniFi, AP, copias |
| `OPERACION-DOCKER.md` | El día a día: encender, apagar, registros |

Seguimiento de mejoras e incidencias: [**GitHub Issues**](https://github.com/Alexmex24K/PORTAL-CAUTIVO/issues).


| Archivo | Para qué |
|---|---|
| [CLIENTE-NUEVO.md](CLIENTE-NUEVO.md) | Instalar en una empresa nueva, de punta a punta |
| [MARCA.md](MARCA.md) | Nombre, logo, colores y datos legales |
| [CHANGELOG.md](CHANGELOG.md) | Versiones |
| `Instalador-SUSE/MANUAL.md` | Instalación en el servidor (vacía o mudanza con datos), con todo el detalle |
| `Instalador-SUSE/GUIA-DE-REPARACION.md` | Qué hacer cuando algo no anda |
| `Instalador-SUSE/OPERACION-DOCKER.md` | Manejo diario de los contenedores |
| `portalwifi/docs/manual-administrador.md` | Uso diario del panel |
| `portalwifi/docs/manual-desarrollador.md` | Arquitectura y desarrollo |
| `portalwifi/docs/unifi-setup.md` | SSID, VLAN y el portal externo de UniFi |
| `portalwifi/docs/mikrotik-setup.md` | VLAN de invitados y firewall del router |
| `portalwifi/docs/respaldo.md` / `recuperacion.md` | Copias de seguridad y recuperación |
| `portalwifi/.env.example` | Todos los ajustes de una instalación, comentados |
