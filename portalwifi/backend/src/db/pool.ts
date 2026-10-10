import { Pool } from "pg";
import { env } from "../config/env";
import { logger } from "../config/logger";

export const pool = new Pool({
    connectionString: env.databaseUrl,
    // 50 en vez del default de 20: con 1000+ clientes registrándose en una
    // ventana corta (ej. apertura de la tienda), cada registro es una
    // transacción rápida (unos ms), pero un pool más chico haría que se
    // encolen más peticiones de las necesarias esperando conexión libre.
    max: 50,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
});

pool.on("error", (err) => {
    logger.error({ err }, "Error inesperado en el pool de Postgres");
});

export async function withTransaction<T>(fn: (client: import("pg").PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        const result = await fn(client);
        await client.query("COMMIT");
        return result;
    } catch (err) {
        await client.query("ROLLBACK");
        throw err;
    } finally {
        client.release();
    }
}
