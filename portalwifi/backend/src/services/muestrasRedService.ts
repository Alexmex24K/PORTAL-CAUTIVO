import { pool } from "../db/pool";
import { logger } from "../config/logger";
import { listarClientesConectadosUnifi, unifiConfigurado } from "./unifiService";

// MUESTRAS DE LA RED (para "Hora pico de conexiones")
//
// Cada 5 minutos se anota cuántos equipos había en el WiFi, cuántos con sesión
// (navegando) y cuántos sin sesión. Las sesiones guardan a los que navegaron,
// pero los conectados SIN sesión no quedaban registrados en ningún lado.
//
// El criterio es el mismo de toda la aplicación (statsService
// .getActiveSessionsCount): navegando = conectado al WiFi Y con sesión activa.
//
// Si UniFi no contesta, esa muestra no se anota: un hueco dice "no se sabe",
// mientras que un cero diría "no había nadie", que sería falso.
const CADA_MS = 5 * 60_000;
const CONSERVAR_DIAS = 400;

let timer: ReturnType<typeof setInterval> | null = null;
let primera: ReturnType<typeof setTimeout> | null = null;

async function tomarMuestra(): Promise<void> {
    if (!unifiConfigurado()) return;
    try {
        const conectados = await listarClientesConectadosUnifi();
        let navegando = 0;
        if (conectados.length > 0) {
            const { rows } = await pool.query<{ n: number }>(
                `SELECT count(DISTINCT mac_address)::int AS n
                   FROM wifi_sessions
                  WHERE mac_address = ANY($1::text[]) AND status = 'active'`,
                [conectados.map((c) => c.mac)]
            );
            navegando = rows[0]?.n ?? 0;
        }
        await pool.query(
            "INSERT INTO muestras_red (conectados, navegando, sin_sesion) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
            [conectados.length, navegando, Math.max(0, conectados.length - navegando)]
        );
        // Una vez por día alcanza para la limpieza; se hace con la muestra de
        // las 4 de la mañana, con el local cerrado.
        const ahora = new Date();
        if (ahora.getHours() === 4 && ahora.getMinutes() < 5) {
            await pool.query(`DELETE FROM muestras_red WHERE momento < now() - interval '${CONSERVAR_DIAS} days'`);
        }
    } catch (err) {
        logger.warn({ err }, "No se pudo tomar la muestra de la red (se reintenta en 5 minutos)");
    }
}

export function iniciarMuestrasDeRed(): void {
    if (timer) return;
    primera = setTimeout(() => void tomarMuestra(), 30_000);
    timer = setInterval(() => void tomarMuestra(), CADA_MS);
}

export function detenerMuestrasDeRed(): void {
    if (primera) clearTimeout(primera);
    if (timer) clearInterval(timer);
    primera = null;
    timer = null;
}
