import { logger } from "../config/logger";
import { getSetting, setSetting } from "./settingsService";
import { listarApsUnifi, reiniciarApsUnifi, unifiConfigurado, type DispositivoUnifi } from "./unifiService";
import { crearNotificacion, resolverNotificaciones, hayGraveAbierta } from "./notificacionesService";
import { recordAudit } from "./auditService";

// REINICIO NOCTURNO DE LOS AP
//
// Todas las noches, a la 1:00, se reinician los puntos de acceso adoptados,
// para que arranquen el día "frescos".
//
// Por qué: el 1 de octubre de 2026, de 17:42 a 18:12, en plena hora pico, el
// AP se colgó. Seguía conectado por cable y UniFi lo mostraba en línea, pero
// no pasaba el tráfico del WiFi: ningún teléfono consiguió dirección y el
// portal no apareció durante media hora. Se arregló reiniciándolo. Un
// reinicio de madrugada, con el local cerrado, no deja que un AP acumule días
// encendido.
//
// QUÉ SE COMPRUEBA
// El controlador acepta la orden de reiniciar aunque el AP no la cumpla, así
// que no alcanza con que diga "ok". Después de mandarla se espera a que cada AP
// vuelva a estar EN LÍNEA y con un tiempo encendido MENOR al que pasó desde la
// orden: eso prueba que se reinició de verdad. Se espera hasta 15 minutos (un
// U6+ tarda unos 2 min 15 s).
//
// QUÉ QUEDA ANOTADO
//   - En los registros del backend (docker compose logs backend, y la copia
//     diaria de registros): la orden, y cómo volvió cada AP.
//   - En la auditoría: "ap_reinicio_nocturno".
//   - En la campanita del panel:
//       * salió bien → aviso normal ("info"), se quita al verlo;
//       * un AP no volvió en 15 minutos → alerta GRAVE "ap_no_volvio", que se
//         quita sola cuando el AP vuelve a estar en línea (se mira cada minuto)
//         o cuando alguien la marca como solucionada;
//       * el controlador no aceptó la orden → alerta GRAVE
//         "ap_reinicio_fallido", que se quita sola la próxima vez que el
//         reinicio salga bien.
//
// Se puede apagar desde Configuración ("Reinicio nocturno del AP"). La hora
// se guarda en el ajuste "reinicio_ap_hora" (01:00 de fábrica).

const HORA_POR_DEFECTO = "01:00";
// Si a la hora justa el backend estaba apagado (un reinicio del servidor, una
// versión nueva), se hace igual al volver, siempre que no haya pasado más de
// una hora. Más tarde ya no: podría caer con el local abierto.
const VENTANA_MINUTOS = 60;
const REVISAR_CADA_MS = 60_000;
const ESPERA_INICIAL_MS = 60_000;
const ESPERA_MAXIMA_MS = 15 * 60_000;
const CONSULTAR_CADA_MS = 30_000;

let timer: ReturnType<typeof setInterval> | null = null;
let enCurso = false;

function diaLocal(fecha: Date): string {
    const y = fecha.getFullYear();
    const m = String(fecha.getMonth() + 1).padStart(2, "0");
    const d = String(fecha.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
}

function minutosDelDia(hora: string): number | null {
    const m = /^(\d{1,2}):(\d{2})$/.exec(hora.trim());
    if (!m) return null;
    const h = Number(m[1]);
    const min = Number(m[2]);
    if (h > 23 || min > 59) return null;
    return h * 60 + min;
}

function duracion(ms: number): string {
    const s = Math.round(ms / 1000);
    const min = Math.floor(s / 60);
    return min > 0 ? `${min} min ${s % 60} s` : `${s} s`;
}

const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function reinicioNocturnoActivo(): Promise<boolean> {
    return (await getSetting("reinicio_ap_activo", "true")) === "true";
}

// ¿Toca ahora? Sí si estamos dentro de la ventana de la hora configurada y
// hoy todavía no se hizo.
export async function tocaAhora(ahora: Date): Promise<boolean> {
    if (!(await reinicioNocturnoActivo())) return false;
    const hora = minutosDelDia(await getSetting("reinicio_ap_hora", HORA_POR_DEFECTO));
    if (hora === null) return false;
    const actual = ahora.getHours() * 60 + ahora.getMinutes();
    if (actual < hora || actual >= hora + VENTANA_MINUTOS) return false;
    return (await getSetting("reinicio_ap_ultimo_dia", "")) !== diaLocal(ahora);
}

// Espera a que vuelvan los AP reiniciados. Devuelve, por cada uno, en cuánto
// volvió, o que no volvió, o que nunca se apagó.
async function esperarVuelta(
    aps: DispositivoUnifi[],
    desde: number
): Promise<{ volvieron: { ap: string; en: number }[]; noVolvieron: string[]; noSeReiniciaron: string[] }> {
    const pendientes = new Map(aps.map((ap) => [ap.mac, ap]));
    const volvieron: { ap: string; en: number }[] = [];
    let ultimo: DispositivoUnifi[] = [];

    await esperar(ESPERA_INICIAL_MS);
    while (pendientes.size > 0 && Date.now() - desde < ESPERA_MAXIMA_MS) {
        try {
            ultimo = await listarApsUnifi();
        } catch (err) {
            // Es normal que el controlador tarde en contestar justo ahora.
            logger.warn({ err }, "Reinicio nocturno: no se pudo consultar el estado de los AP, se reintenta");
        }
        const transcurrido = Date.now() - desde;
        for (const ap of ultimo) {
            if (!pendientes.has(ap.mac) || !ap.online || ap.uptime === null) continue;
            // Encendido desde DESPUÉS de la orden: se reinició y volvió. Se
            // dejan 30 s de margen por la diferencia de relojes.
            if (ap.uptime * 1000 < transcurrido + 30_000) {
                volvieron.push({ ap: ap.name, en: transcurrido });
                logger.info(
                    { ap: ap.name, mac: ap.mac, volvioEn: duracion(transcurrido), uptimeSegundos: ap.uptime },
                    "Reinicio nocturno: el AP volvió en línea"
                );
                pendientes.delete(ap.mac);
            }
        }
        if (pendientes.size > 0) await esperar(CONSULTAR_CADA_MS);
    }

    // Los que quedaron: en línea pero sin haberse reiniciado, o sin volver.
    const noVolvieron: string[] = [];
    const noSeReiniciaron: string[] = [];
    for (const ap of pendientes.values()) {
        const visto = ultimo.find((x) => x.mac === ap.mac);
        if (visto?.online) noSeReiniciaron.push(ap.name);
        else noVolvieron.push(ap.name);
    }
    return { volvieron, noVolvieron, noSeReiniciaron };
}

export async function ejecutarReinicioNocturno(): Promise<void> {
    if (enCurso) return;
    enCurso = true;
    const hoy = diaLocal(new Date());
    try {
        // Se anota ANTES de reiniciar: si el backend se cae a la mitad, al
        // volver no lo repite.
        await setSetting("reinicio_ap_ultimo_dia", hoy, null);

        if (!unifiConfigurado()) {
            logger.info("Reinicio nocturno de los AP: UniFi no está configurado, no hay nada que reiniciar");
            return;
        }

        const aps = (await listarApsUnifi()).filter((ap) => ap.adoptado);
        if (aps.length === 0) {
            logger.warn("Reinicio nocturno de los AP: no hay ningún AP adoptado en el controlador");
            return;
        }
        const caidosAntes = aps.filter((ap) => !ap.online).map((ap) => ap.name);
        if (caidosAntes.length > 0) {
            logger.warn({ aps: caidosAntes }, "Reinicio nocturno: estos AP ya estaban desconectados antes de reiniciar");
        }

        logger.info({ aps: aps.map((ap) => `${ap.name} (${ap.mac})`) }, "Reinicio nocturno de los AP: mandando la orden");
        const desde = Date.now();
        let resultado: Awaited<ReturnType<typeof reiniciarApsUnifi>>;
        try {
            resultado = await reiniciarApsUnifi();
        } catch (err) {
            const motivo = (err as Error).message;
            logger.error({ err }, "Reinicio nocturno de los AP: el controlador no aceptó la orden");
            await crearNotificacion({
                tipo: "ap_reinicio_fallido",
                gravedad: "grave",
                titulo: "No se pudo hacer el reinicio nocturno del AP",
                mensaje:
                    `A las ${new Date(desde).toLocaleTimeString("es-VE", { hour: "2-digit", minute: "2-digit" })} ` +
                    `el controlador UniFi no aceptó la orden de reiniciar (${motivo}). El AP sigue funcionando como ` +
                    "estaba, pero sin el reinicio de la noche. Esta alerta se quita sola cuando un reinicio salga bien.",
            });
            return;
        }

        await recordAudit({
            action: "ap_reinicio_nocturno",
            actor: "sistema",
            metadata: { reiniciados: resultado.reiniciados, fallidos: resultado.fallidos },
        });
        logger.info(
            { reiniciados: resultado.reiniciados, fallidos: resultado.fallidos },
            "Reinicio nocturno de los AP: orden enviada, esperando a que vuelvan"
        );

        const aceptados = aps.filter((ap) => resultado.reiniciados.includes(ap.name));
        const { volvieron, noVolvieron, noSeReiniciaron } = await esperarVuelta(aceptados, desde);

        if (resultado.fallidos.length > 0) {
            await crearNotificacion({
                tipo: "ap_reinicio_fallido",
                gravedad: "grave",
                titulo: "El reinicio nocturno no llegó a todos los AP",
                mensaje:
                    `El controlador no aceptó reiniciar: ${resultado.fallidos.join(", ")}. Siguen funcionando como ` +
                    "estaban, pero sin el reinicio de la noche. Esta alerta se quita sola cuando un reinicio salga bien.",
            });
        }

        if (noVolvieron.length > 0) {
            logger.error(
                { aps: noVolvieron, esperado: duracion(ESPERA_MAXIMA_MS) },
                "Reinicio nocturno: estos AP NO volvieron en línea"
            );
            await crearNotificacion({
                tipo: "ap_no_volvio",
                gravedad: "grave",
                titulo: `El AP no volvió después del reinicio nocturno: ${noVolvieron.join(", ")}`,
                mensaje:
                    `Se reinició a las ${new Date(desde).toLocaleTimeString("es-VE", { hour: "2-digit", minute: "2-digit" })} ` +
                    `y a los ${duracion(ESPERA_MAXIMA_MS)} todavía no estaba en línea. Sin el AP no hay WiFi ni ` +
                    "portal. Revisar que esté enchufado (cable o inyector PoE) y, si hace falta, desenchufarlo 10 " +
                    "segundos. Esta alerta se quita sola en cuanto el AP vuelva.",
            });
        }

        if (noSeReiniciaron.length > 0) {
            logger.warn({ aps: noSeReiniciaron }, "Reinicio nocturno: el AP aceptó la orden pero no se reinició");
        }

        if (resultado.fallidos.length === 0 && noVolvieron.length === 0) {
            await resolverNotificaciones("ap_reinicio_fallido");
            const detalle = volvieron.map((v) => `${v.ap} se reinició y volvió en ${duracion(v.en)}.`).join(" ");
            const sinReinicio = noSeReiniciaron.length
                ? `${noSeReiniciaron.join(", ")} aceptó la orden pero no se reinició: sigue funcionando normal, sin el reinicio de esta noche.`
                : "";
            await crearNotificacion({
                tipo: "ap_reinicio_nocturno",
                titulo: volvieron.length > 0 ? "Reinicio nocturno del AP: hecho" : "Reinicio nocturno del AP: no se reinició",
                mensaje: [detalle, sinReinicio].filter(Boolean).join(" "),
            });
            logger.info({ volvieron: detalle, noSeReiniciaron }, "Reinicio nocturno de los AP: terminado bien");
        }
    } catch (err) {
        logger.error({ err }, "Reinicio nocturno de los AP: falló sin terminar");
    } finally {
        enCurso = false;
    }
}

// Si quedó abierta la alerta de que un AP no volvió, se cierra sola en cuanto
// todos los AP adoptados están en línea otra vez.
export async function revisarSiVolvio(): Promise<void> {
    if (enCurso || !(await hayGraveAbierta("ap_no_volvio"))) return;
    try {
        const aps = (await listarApsUnifi()).filter((ap) => ap.adoptado);
        if (aps.length > 0 && aps.every((ap) => ap.online)) {
            await resolverNotificaciones("ap_no_volvio");
            await crearNotificacion({
                tipo: "ap_volvio",
                titulo: "El AP volvió a estar en línea",
                mensaje: `${aps.map((ap) => ap.name).join(", ")} ya está en línea. Se cerró la alerta del reinicio nocturno.`,
            });
            logger.info({ aps: aps.map((ap) => ap.name) }, "El AP volvió en línea: se cerró la alerta del reinicio nocturno");
        }
    } catch (err) {
        logger.warn({ err }, "No se pudo revisar si el AP volvió");
    }
}

async function cadaMinuto(): Promise<void> {
    try {
        await revisarSiVolvio();
        if (await tocaAhora(new Date())) void ejecutarReinicioNocturno();
    } catch (err) {
        logger.error({ err }, "No se pudo revisar si tocaba el reinicio nocturno de los AP");
    }
}

export function iniciarReinicioNocturnoDeAps(): void {
    if (timer) return;
    timer = setInterval(() => void cadaMinuto(), REVISAR_CADA_MS);
    logger.info({ hora: HORA_POR_DEFECTO }, "Reinicio nocturno de los AP programado (se puede cambiar en el ajuste reinicio_ap_hora)");
}

export function detenerReinicioNocturnoDeAps(): void {
    if (timer) clearInterval(timer);
    timer = null;
}
