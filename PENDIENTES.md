# PORTALWIFI — Pendientes por mejorar

Problemas conocidos que **se notan** y que quedan anotados para mejorarlos más
adelante. No son fallas que haya que atender ya: se registraron a propósito.
Cuando uno se resuelve, se pasa al `CHANGELOG.md` con su versión y se borra de
acá.

---

## 1. La ventana del portal tarda unos 25 segundos en salir

**Anotado:** 17-10-2026 · **Estado:** pendiente de mejorar · **Prioridad:** media (se nota, molesta, pero el portal funciona)

**Qué se ve:** el cliente se conecta al WiFi y la ventana de registro tarda
unos 25 segundos en aparecer. Es igual en iPhone y Android, y en los dos AP.

**Lo medido (unos 190 teléfonos, 17-10):**
- Desde que el router le da IP al teléfono hasta que el AP lo manda al portal
  pasan unos 25 s (mediana 26). Casi ninguno tarda menos de 21 s.
- El controlador UniFi registra la conexión del teléfono con la misma demora
  (mediana 25 s).
- Después de eso, el teléfono llega al portal en 0-1 s y el servidor contesta
  en milisegundos.

**Descartado con pruebas en producción** (todas revertidas):
- El servidor y el portal.
- El nombre `wifi.portal`: 8 minutos con la IP, la demora fue igual.
- El DNS de los invitados en la pre-autorización de UniFi: 8 minutos, la
  demora fue igual.
- La comunicación entre los AP y el controlador: reportan cada ~1 s y la
  respuesta tarda 1 ms.

**Sospecha principal (sin confirmar):** el teléfono se vuelve a conectar a los
pocos segundos de entrar, a la otra antena o pasando de 2,4 a 5 GHz, y recién
ahí lo intercepta el AP. Apoyan la sospecha tres cosas:
- la red tiene la *transición BSS* encendida;
- hay dos U7 Pro desde el 05-10;
- los cambios de antena vienen en aumento.

**Próximo paso para mejorarlo:**
1. Apagar la *transición BSS* de la red WiFi-Invitados unos 10 minutos, medir
   igual y comparar.
2. Si eso no cambia nada, probar limitar a los invitados a una sola banda.

**Cómo medirlo:** ver `GUIA-DE-REPARACION.md`, punto 2.9.

---

## 2. Todos los invitados llegan al servidor con la misma dirección

**Anotado:** 17-10-2026 · **Estado:** pendiente · **Prioridad:** baja (mitigado en la 1.30.3)

El puerto 80 de los invitados se redirige al 8085 con un `REDIRECT`, que pasa
por docker-proxy. Por eso nginx y el backend ven a todos los teléfonos como
`172.18.0.1`. Tiene dos consecuencias:
- el límite de consultas del portal es para todo el local y no por teléfono.
  En la 1.30.3 se subió a 120 por minuto para que deje de rechazar en hora pico;
- los registros de nginx no dicen la IP de cada teléfono, y diagnosticar cuesta
  más.

**Mejora posible:** redirigir directo al contenedor de nginx (DNAT a su
dirección interna, fijándola en el `docker-compose.yml`) para que se vea la IP
real de cada teléfono. Hay que tener cuidado: la dirección del contenedor
cambia con cada versión si no se fija.
