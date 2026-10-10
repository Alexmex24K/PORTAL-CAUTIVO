import { Router } from "express";
import { pool } from "../db/pool";
import { requireAuth } from "../middleware/auth";

export const auditRouter = Router();

// GET /api/audit — logs para el panel "Logs" del dashboard
auditRouter.get("/", requireAuth, async (req, res, next) => {
    try {
        const limit = Math.min(Math.max(Number(req.query.limit ?? 50), 1), 500);

        const { rows } = await pool.query(
            `SELECT a.id, a.action, a.actor, a.actor_id, a.ip_address, a.metadata, a.created_at
             FROM audit_log a
             ORDER BY a.created_at DESC
             LIMIT $1`,
            [limit]
        );

        res.json({ logs: rows });
    } catch (err) {
        next(err);
    }
});
