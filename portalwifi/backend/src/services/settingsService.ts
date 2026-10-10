import { pool } from "../db/pool";
import { redis } from "../config/redis";
import { env } from "../config/env";

const CACHE_TTL_SECONDS = 30;
const CACHE_PREFIX = "settings:";

// Redis es solo una caché: si está caído, se sigue contra Postgres. Antes un
// fallo de Redis se propagaba y tumbaba el registro de clientes en el portal,
// aunque el dato real estuviera perfectamente disponible en la base.
async function leerDeCache(clave: string): Promise<string | null> {
    try {
        return await redis.get(clave);
    } catch {
        return null; // caché no disponible = como si no estuviera cacheado
    }
}

async function guardarEnCache(clave: string, valor: string): Promise<void> {
    try {
        await redis.set(clave, valor, "EX", CACHE_TTL_SECONDS);
    } catch {
        // Que no se pueda cachear no es motivo para fallar la operación.
    }
}

export async function getSetting(key: string, fallback: string): Promise<string> {
    const cached = await leerDeCache(`${CACHE_PREFIX}${key}`);
    if (cached !== null) {
        return cached;
    }

    const { rows } = await pool.query<{ value: string }>("SELECT value FROM settings WHERE key = $1", [key]);
    const value = rows[0]?.value ?? fallback;

    await guardarEnCache(`${CACHE_PREFIX}${key}`, value);
    return value;
}

export async function getSessionDurationSeconds(): Promise<number> {
    const value = await getSetting("session_duration_seconds", String(env.defaultSessionDurationSeconds));
    return Number(value);
}

// ¿Se le piden los datos al invitado CADA vez que se conecta?
//
// Apagado (lo de siempre): un dispositivo que ya se registró en las últimas
// 24 horas vuelve a entrar con un solo botón, sin escribir nada. Es lo cómodo
// para el cliente que pasa seguido por el local.
//
// Encendido: no hay atajo. Cada conexión pide cédula y teléfono de nuevo,
// aunque el mismo teléfono se haya registrado hace un minuto. Sirve cuando
// interesa el registro por visita y no por dispositivo.
export async function getPedirDatosSiempre(): Promise<boolean> {
    return (await getSetting("pedir_datos_siempre", "false")) === "true";
}

export async function getReconnectCooldownSeconds(): Promise<number> {
    const value = await getSetting("reconnect_cooldown_seconds", String(env.defaultReconnectCooldownSeconds));
    return Number(value);
}

// Velocidad tope que se le aplica a todos los invitados (0 = sin límite).
export async function getDefaultDownMbps(): Promise<number> {
    return Number(await getSetting("default_down_mbps", String(env.defaultDownMbps)));
}

export async function getDefaultUpMbps(): Promise<number> {
    return Number(await getSetting("default_up_mbps", String(env.defaultUpMbps)));
}

export async function setSetting(key: string, value: string, updatedBy: string | null): Promise<void> {
    await pool.query(
        `INSERT INTO settings (key, value, updated_by, updated_at)
         VALUES ($1, $2, $3, now())
         ON CONFLICT (key) DO UPDATE SET value = $2, updated_by = $3, updated_at = now()`,
        [key, value, updatedBy]
    );
    // Si Redis está caído no se puede invalidar, pero la entrada vieja vence
    // sola por TTL y mientras tanto se lee de Postgres.
    try {
        await redis.del(`${CACHE_PREFIX}${key}`);
    } catch {
        // Sin caché que invalidar: el valor nuevo ya quedó guardado en la base.
    }
}
