import fs from "fs";
import path from "path";
import { pool } from "./pool";
import { env } from "../config/env";
import { logger } from "../config/logger";

async function ensureMigrationsTable(): Promise<void> {
    await pool.query(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
            filename   VARCHAR(255) PRIMARY KEY,
            applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
    `);
}

async function getAppliedMigrations(): Promise<Set<string>> {
    const { rows } = await pool.query<{ filename: string }>("SELECT filename FROM schema_migrations");
    return new Set(rows.map((r) => r.filename));
}

async function runMigrations(): Promise<void> {
    const migrationsDir = path.resolve(__dirname, env.migrationsDir);

    if (!fs.existsSync(migrationsDir)) {
        throw new Error(`No se encontró el directorio de migraciones: ${migrationsDir}`);
    }

    const files = fs
        .readdirSync(migrationsDir)
        .filter((f) => f.endsWith(".sql"))
        .sort();

    await ensureMigrationsTable();
    const applied = await getAppliedMigrations();

    let appliedCount = 0;

    for (const file of files) {
        if (applied.has(file)) {
            continue;
        }

        const sql = fs.readFileSync(path.join(migrationsDir, file), "utf-8");
        const client = await pool.connect();

        try {
            await client.query("BEGIN");
            await client.query(sql);
            await client.query("INSERT INTO schema_migrations (filename) VALUES ($1)", [file]);
            await client.query("COMMIT");
            logger.info(`Migración aplicada: ${file}`);
            appliedCount += 1;
        } catch (err) {
            await client.query("ROLLBACK");
            logger.error({ err, file }, "Falló la migración");
            throw err;
        } finally {
            client.release();
        }
    }

    logger.info(`Migraciones completadas. ${appliedCount} nueva(s) aplicada(s), ${files.length} en total.`);
}

runMigrations()
    .then(() => pool.end())
    .catch((err) => {
        logger.error({ err }, "Error ejecutando migraciones");
        pool.end().finally(() => process.exit(1));
    });
