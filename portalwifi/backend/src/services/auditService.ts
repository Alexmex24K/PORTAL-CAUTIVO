import { pool } from "../db/pool";
import { logger } from "../config/logger";

interface AuditEntry {
    action: string;
    actor?: string;
    actorId?: string | null;
    ipAddress?: string | null;
    metadata?: Record<string, unknown>;
}

export async function recordAudit(entry: AuditEntry): Promise<void> {
    try {
        await pool.query(
            `INSERT INTO audit_log (action, actor, actor_id, ip_address, metadata)
             VALUES ($1, $2, $3, $4, $5)`,
            [
                entry.action,
                entry.actor ?? "system",
                entry.actorId ?? null,
                entry.ipAddress ?? null,
                entry.metadata ? JSON.stringify(entry.metadata) : null,
            ]
        );
    } catch (err) {
        // La auditoría nunca debe tumbar el flujo principal
        logger.error({ err, entry }, "No se pudo escribir en audit_log");
    }
}
