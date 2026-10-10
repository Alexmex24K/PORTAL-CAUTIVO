import bcrypt from "bcrypt";
import { pool } from "./pool";
import { env } from "../config/env";
import { logger } from "../config/logger";

const DEFAULT_SETTINGS: Array<{ key: string; value: string; description: string }> = [
    {
        key: "session_duration_seconds",
        value: String(env.defaultSessionDurationSeconds),
        description: "Segundos de navegación ininterrumpida otorgados al registrarse en el portal cautivo",
    },
    {
        key: "reconnect_cooldown_seconds",
        value: String(env.defaultReconnectCooldownSeconds),
        description: "Segundos de espera obligatorios tras ser expulsado del WiFi antes de poder reconectarse",
    },
    {
        // Solo se escribe la primera vez (el INSERT es ON CONFLICT DO NOTHING),
        // así que queda fija la fecha real de instalación. Desde acá se cuentan
        // los 2 años para depurar los logs.
        key: "sistema_instalado_at",
        value: new Date().toISOString(),
        description: "Fecha de instalación del sistema; desde acá se cuentan los períodos de depuración de logs",
    },
];

async function seedAdminUser(): Promise<void> {
    const { rows } = await pool.query("SELECT id FROM users WHERE username = $1", [env.adminDefaultUsername]);

    if (rows.length > 0) {
        logger.info(`Usuario admin '${env.adminDefaultUsername}' ya existe, no se recrea.`);
        return;
    }

    const passwordHash = await bcrypt.hash(env.adminDefaultPassword, 12);

    await pool.query(
        "INSERT INTO users (username, password_hash, role) VALUES ($1, $2, 'admin')",
        [env.adminDefaultUsername, passwordHash]
    );

    logger.info(`Usuario admin '${env.adminDefaultUsername}' creado. Cambia la contraseña por defecto.`);
}

async function seedSettings(): Promise<void> {
    for (const setting of DEFAULT_SETTINGS) {
        await pool.query(
            `INSERT INTO settings (key, value, description)
             VALUES ($1, $2, $3)
             ON CONFLICT (key) DO NOTHING`,
            [setting.key, setting.value, setting.description]
        );
    }
    logger.info("Configuración por defecto verificada.");
}

async function seed(): Promise<void> {
    await seedAdminUser();
    await seedSettings();
}

seed()
    .then(() => pool.end())
    .catch((err) => {
        logger.error({ err }, "Error ejecutando el seed");
        pool.end().finally(() => process.exit(1));
    });
