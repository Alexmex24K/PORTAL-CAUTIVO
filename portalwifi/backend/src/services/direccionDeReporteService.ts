import { logger } from "../config/logger";
import { asegurarDireccionDeReporteAps } from "./unifiService";
import { crearNotificacion } from "./notificacionesService";

// VIGILA LA DIRECCIÓN A LA QUE SE REPORTAN LOS AP
//
// Desde la versión 1.10.7 la revisa el backend solo, al arrancar y cada 30
// minutos, y la corrige si hace falta (ver asegurarDireccionDeReporteAps). Así
// no se vuelve a trabar la adopción de un AP nuevo —el principal, los de la
// malla— en ninguno de los casos en que la dirección se pierde:
//   - una instalación nueva, donde el instalador todavía no pudo ponerla;
//   - una copia de UniFi restaurada, que trae la dirección de donde se hizo;
//   - alguien que la cambia o la borra en la configuración del controlador.
//
// Corregirla no interrumpe nada: los AP ya adoptados siguen reportándose
// como estaban. Queda en los registros del backend y como aviso normal en la
// campanita.
const REVISAR_CADA_MS = 30 * 60_000;
const PRIMERA_REVISION_MS = 90_000;

let timer: ReturnType<typeof setInterval> | null = null;
let primera: ReturnType<typeof setTimeout> | null = null;

async function revisar(): Promise<void> {
    try {
        const r = await asegurarDireccionDeReporteAps();
        if (r.estado === "corregida") {
            logger.warn(
                { antes: r.antes, ahora: r.direccion },
                "Dirección de reporte de los AP corregida: los AP nuevos se van a poder adoptar"
            );
            await crearNotificacion({
                tipo: "inform_host_corregido",
                titulo: "Se corrigió la dirección de reporte de los AP",
                mensaje:
                    `El controlador UniFi les iba a indicar a los AP nuevos que se reportaran a "${r.antes ?? "(nada)"}", ` +
                    `que no alcanzan, y se iban a quedar trabados en "Adoptando". Ahora es ${r.direccion}. ` +
                    "Los AP que ya funcionaban no se tocaron.",
            });
        } else if (r.estado === "sin_dato") {
            logger.warn(
                "No se pudo revisar la dirección de reporte de los AP: el portal de UniFi no tiene configurada la IP del servidor (guest_access.custom_ip)"
            );
        }
    } catch (err) {
        logger.warn({ err }, "No se pudo revisar la dirección de reporte de los AP; se reintenta en 30 minutos");
    }
}

export function iniciarVigilanciaDireccionDeReporte(): void {
    if (timer) return;
    primera = setTimeout(() => void revisar(), PRIMERA_REVISION_MS);
    timer = setInterval(() => void revisar(), REVISAR_CADA_MS);
}

export function detenerVigilanciaDireccionDeReporte(): void {
    if (primera) clearTimeout(primera);
    if (timer) clearInterval(timer);
    primera = null;
    timer = null;
}
