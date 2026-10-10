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
