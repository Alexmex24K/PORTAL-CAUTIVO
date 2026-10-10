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
