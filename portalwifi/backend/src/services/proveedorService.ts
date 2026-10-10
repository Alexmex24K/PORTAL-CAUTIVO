import { pool } from "../db/pool";
import { logger } from "../config/logger";
import { crearNotificacion, resolverNotificaciones } from "./notificacionesService";
import { estadoEnlaceProveedor, routerLlegaA, mikrotikConfigurado } from "./mikrotikService";

// VIGILANCIA DEL PROVEEDOR DE INTERNET (desde la 1.13.0)
//
// El 05-10-2026 "el equipo de pruebas no tiene internet" resultó ser el
// proveedor: el enlace del MikroTik (ether1) se cayó dos veces unos 5 minutos
// y llevaba 61 caídas en 6 días. Nadie se enteraba salvo mirando el log del
// router. Esto lo vigila solo y deja constancia, para reclamar con datos.
//
// Cada 30 segundos, a través del MikroTik:
//   - ¿la interfaz del proveedor está arriba?  Si no: corte por "enlace", ya.
//   - ¿el router llega a internet?             Si falla 2 veces seguidas (un
//     minuto): corte "sin_internet". Una sola falla puede ser un ping perdido.
//
// Mientras dura el corte hay una alerta GRAVE en la campanita, que se cierra
// sola al volver. Al volver queda un aviso con la duración. Si el enlace se
// cae y vuelve entre dos revisiones (un parpadeo), el contador de caídas del
// router lo delata y también se anota.
//
// Si el servidor no logra hablar con el router, esa revisión no cuenta: no se
// sabe nada del proveedor, y no se inventa un corte.

// 15 s desde la 1.15.0: la luz "Internet" de la barra superior sale de acá y
// tiene que enterarse rápido. Con 2 fallas seguidas, un corte se confirma en
// unos 30 s; la luz ya se pone en naranja con la primera.
const CADA_MS = 15_000;
const FALLAS_PARA_CORTE = 2;
const DESTINOS = ["8.8.8.8", "1.1.1.1"];
const TIPO_ALERTA = "proveedor_caido";
const TIPO_AVISO = "proveedor_volvio";
// Un parpadeo es "atención", no "bien": tiene su propio tipo desde la 1.19.0
// (antes usaba proveedor_volvio y no se podía colorear distinto).
const TIPO_PARPADEO = "proveedor_parpadeo";

let timer: ReturnType<typeof setInterval> | null = null;
let corriendo = false;
let caidasVistas: number | null = null; // contador link-downs de la revisión anterior
let fallasSeguidas = 0;
let primeraFalla: Date | null = null;

// Lo último que se supo, para la luz "Internet" de la barra superior.
export interface EstadoInternet {
    estado: "bien" | "dudoso" | "corte" | "sin_datos";
    motivo: "enlace" | "sin_internet" | null;
    desde: string | null;
    interfaz: string | null;
    revisado: string | null;
}
let ultimo: EstadoInternet = { estado: "sin_datos", motivo: null, desde: null, interfaz: null, revisado: null };

export function estadoInternet(): EstadoInternet {
    // Si hace más de un minuto que no se pudo revisar, ya no se sabe.
    if (ultimo.revisado && Date.now() - new Date(ultimo.revisado).getTime() > 60_000) {
        return { ...ultimo, estado: "sin_datos" };
    }
    return ultimo;
}

function anotar(estado: EstadoInternet["estado"], motivo: EstadoInternet["motivo"], desde: Date | null, interfaz: string | null): void {
    ultimo = { estado, motivo, desde: desde ? desde.toISOString() : null, interfaz, revisado: new Date().toISOString() };
}

function hhmm(d: Date): string {
    return d.toLocaleTimeString("es-VE", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "America/Caracas" });
}

function duracion(ms: number): string {
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return `${s} segundos`;
    const m = Math.round(s / 60);
    if (m < 60) return `${m} ${m === 1 ? "minuto" : "minutos"}`;
    const h = Math.floor(m / 60);
    const r = m % 60;
    return r ? `${h} h ${r} min` : `${h} h`;
}

async function cortesDeLaSemana(): Promise<number> {
    const { rows } = await pool.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM cortes_proveedor WHERE inicio > now() - interval '7 days'"
    );
    return rows[0]?.n ?? 0;
}

async function corteAbierto(): Promise<{ id: string; inicio: Date; motivo: string } | null> {
    const { rows } = await pool.query(
        "SELECT id, inicio, motivo FROM cortes_proveedor WHERE fin IS NULL ORDER BY inicio DESC LIMIT 1"
    );
    return rows[0] ?? null;
}

async function abrirCorte(inicio: Date, motivo: "enlace" | "sin_internet", interfaz: string): Promise<void> {
    await pool.query("INSERT INTO cortes_proveedor (inicio, motivo, interfaz) VALUES ($1, $2, $3)", [
        inicio,
        motivo,
        interfaz,
    ]);
    const queEs =
        motivo === "enlace"
            ? `Se cayó el enlace con el proveedor (puerto ${interfaz} del MikroTik): revisar el cable y el módem del proveedor.`
            : `El enlace está arriba pero no hay salida a internet: el problema está del lado del proveedor.`;
    await crearNotificacion({
        tipo: TIPO_ALERTA,
        gravedad: "grave",
        titulo: "Sin internet del proveedor",
        mensaje: `Desde las ${hhmm(inicio)}. ${queEs} Mientras dure, nadie en el WiFi tiene internet. Se cierra sola cuando vuelva.`,
    });
    logger.warn({ motivo, interfaz, inicio }, "Corte del proveedor de internet");
}

async function cerrarCorte(corte: { id: string; inicio: Date }, fin: Date): Promise<void> {
    await pool.query("UPDATE cortes_proveedor SET fin = $2 WHERE id = $1", [corte.id, fin]);
    await resolverNotificaciones(TIPO_ALERTA);
    const semana = await cortesDeLaSemana();
    await crearNotificacion({
        tipo: TIPO_AVISO,
        titulo: "Volvió internet del proveedor",
        mensaje: `Corte de ${duracion(fin.getTime() - new Date(corte.inicio).getTime())}, de ${hhmm(new Date(corte.inicio))} a ${hhmm(fin)}. Cortes en los últimos 7 días: ${semana}. El detalle está en Estadísticas.`,
    });
    logger.info({ inicio: corte.inicio, fin }, "Volvió internet del proveedor");
}

// Parpadeo: el enlace se cayó y volvió entre dos revisiones.
async function anotarParpadeo(inicio: Date, fin: Date, interfaz: string, cuantas: number): Promise<void> {
    await pool.query("INSERT INTO cortes_proveedor (inicio, fin, motivo, interfaz) VALUES ($1, $2, 'enlace', $3)", [
        inicio,
        fin,
        interfaz,
    ]);
    const semana = await cortesDeLaSemana();
    await crearNotificacion({
        tipo: TIPO_PARPADEO,
        titulo: "El enlace del proveedor parpadeó",
        mensaje: `A las ${hhmm(inicio)} se cortó ${duracion(fin.getTime() - inicio.getTime())}${cuantas > 1 ? ` (${cuantas} veces seguidas)` : ""} y volvió solo. Cortes en los últimos 7 días: ${semana}.`,
    });
}

async function revisar(): Promise<void> {
    if (corriendo) return;
    corriendo = true;
    try {
        const enlace = await estadoEnlaceProveedor();
        if (!enlace) {
            // No se pudo hablar con el router: no se sabe.
            ultimo = { ...ultimo, estado: "sin_datos", revisado: new Date().toISOString() };
            return;
        }
        const ahora = new Date();
        const abierto = await corteAbierto();

        if (!enlace.conectado) {
            fallasSeguidas = 0;
            primeraFalla = null;
            caidasVistas = enlace.caidas;
            if (!abierto) await abrirCorte(enlace.ultimaCaida ?? ahora, "enlace", enlace.interfaz);
            anotar("corte", "enlace", abierto ? new Date(abierto.inicio) : (enlace.ultimaCaida ?? ahora), enlace.interfaz);
            return;
        }

        // Enlace arriba. ¿Se cayó y volvió desde la revisión anterior?
        const nuevas = caidasVistas === null ? 0 : enlace.caidas - caidasVistas;
        caidasVistas = enlace.caidas;

        let llega: boolean | null = null;
        for (const ip of DESTINOS) {
            llega = await routerLlegaA(ip);
            if (llega !== false) break; // contestó, o no se pudo preguntar
        }
        if (llega === null) {
            ultimo = { ...ultimo, estado: "sin_datos", revisado: new Date().toISOString() };
            return;
        }

        if (llega) {
            fallasSeguidas = 0;
            primeraFalla = null;
            anotar("bien", null, null, enlace.interfaz);
            if (abierto) {
                // Si fue el enlace y acaba de volver, la hora exacta la da el
                // router. Si volvió hace rato pero seguía sin salida, cuenta
                // desde ahora, que es cuando de verdad volvió internet.
                const subio = enlace.ultimaSubida;
                const fin =
                    abierto.motivo === "enlace" && subio && ahora.getTime() - subio.getTime() < 45_000 ? subio : ahora;
                await cerrarCorte(abierto, fin < new Date(abierto.inicio) ? ahora : fin);
            } else if (nuevas > 0 && enlace.ultimaCaida && enlace.ultimaSubida) {
                const inicio = enlace.ultimaCaida;
                const fin = enlace.ultimaSubida > inicio ? enlace.ultimaSubida : inicio;
                await anotarParpadeo(inicio, fin, enlace.interfaz, nuevas);
            }
            return;
        }

        // El enlace está arriba pero el router no llega a internet.
        fallasSeguidas++;
        if (!primeraFalla) primeraFalla = ahora;
        if (fallasSeguidas >= FALLAS_PARA_CORTE && !abierto) {
            await abrirCorte(primeraFalla, "sin_internet", enlace.interfaz);
        }
        anotar(
            fallasSeguidas >= FALLAS_PARA_CORTE || abierto ? "corte" : "dudoso",
            "sin_internet",
            abierto ? new Date(abierto.inicio) : primeraFalla,
            enlace.interfaz
        );
    } catch (err) {
        logger.warn({ err }, "No se pudo revisar el enlace del proveedor (se reintenta en 30 segundos)");
    } finally {
        corriendo = false;
    }
}

export function iniciarVigilanciaProveedor(): void {
    if (timer || !mikrotikConfigurado()) return;
    setTimeout(() => void revisar(), 20_000);
    timer = setInterval(() => void revisar(), CADA_MS);
}

export function detenerVigilanciaProveedor(): void {
    if (timer) clearInterval(timer);
    timer = null;
}

// Para Estadísticas: los cortes que se cruzan con el período.
export interface ResumenCortes {
    cantidad: number;
    minutos: number;
    masLargoMin: number;
    enCurso: boolean;
    ultimos: { inicio: string; fin: string | null; minutos: number; motivo: string }[];
}

export async function resumenCortes(desde: Date | null, hasta: Date): Promise<ResumenCortes> {
    const { rows } = await pool.query(
        `SELECT inicio, fin, motivo,
                EXTRACT(EPOCH FROM (COALESCE(fin, now()) - inicio)) / 60 AS minutos
           FROM cortes_proveedor
          WHERE ($1::timestamptz IS NULL OR COALESCE(fin, now()) >= $1) AND inicio <= $2
          ORDER BY inicio DESC`,
        [desde, hasta]
    );
    const minutos = rows.map((r) => Number(r.minutos));
    return {
        cantidad: rows.length,
        minutos: minutos.reduce((a, b) => a + b, 0),
        masLargoMin: minutos.length ? Math.max(...minutos) : 0,
        enCurso: rows.some((r) => r.fin === null),
        ultimos: rows.slice(0, 8).map((r, i) => ({
            inicio: new Date(r.inicio).toISOString(),
            fin: r.fin ? new Date(r.fin).toISOString() : null,
            minutos: minutos[i],
            motivo: r.motivo,
        })),
    };
}
