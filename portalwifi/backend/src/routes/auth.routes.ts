import { Router } from "express";
import bcrypt from "bcrypt";
import { z } from "zod";
import { pool } from "../db/pool";
import { requireAuth, signAdminToken } from "../middleware/auth";
import { loginRateLimiter } from "../middleware/rateLimiter";
import { recordAudit } from "../services/auditService";

export const authRouter = Router();

const loginSchema = z.object({
    username: z.string().trim().min(1).max(50),
    password: z.string().min(1).max(200),
});

interface UserRow {
    id: string;
    username: string;
    password_hash: string;
    role: "admin" | "viewer";
    is_active: boolean;
}

authRouter.post("/login", loginRateLimiter, async (req, res, next) => {
    try {
        const parsed = loginSchema.safeParse(req.body);
        if (!parsed.success) {
            res.status(400).json({ error: "Usuario y contraseña son requeridos" });
            return;
        }

        const { username, password } = parsed.data;
        const ipAddress = req.ip ?? null;

        const { rows } = await pool.query<UserRow>(
            "SELECT id, username, password_hash, role, is_active FROM users WHERE username = $1",
            [username]
        );
        const user = rows[0];

        const passwordMatches = user ? await bcrypt.compare(password, user.password_hash) : false;

        if (!user || !user.is_active || !passwordMatches) {
            await recordAudit({ action: "admin_login_failed", ipAddress, metadata: { username } });
            res.status(401).json({ error: "Credenciales inválidas" });
            return;
        }

        const token = signAdminToken({ id: user.id, username: user.username, role: user.role });

        await recordAudit({ action: "admin_login", actor: user.username, actorId: user.id, ipAddress });

        res.json({
            token,
            user: { id: user.id, username: user.username, role: user.role },
        });
    } catch (err) {
        next(err);
    }
});

// GET /api/auth/me — el dashboard lo usa para validar el JWT guardado al recargar la página
authRouter.get("/me", requireAuth, (req, res) => {
    res.json({ user: req.user });
});

const verifyPasswordSchema = z.object({ password: z.string().min(1).max(200) });

// POST /api/auth/verify-password — confirma la contraseña del usuario YA
// autenticado (no crea sesión ni la cambia). Se usa antes de acciones
// delicadas (editar una persona, cambiar la API de cédulas).
authRouter.post("/verify-password", requireAuth, loginRateLimiter, async (req, res, next) => {
    try {
        const parsed = verifyPasswordSchema.safeParse(req.body);
        if (!parsed.success) {
            res.status(400).json({ error: "Falta la contraseña" });
            return;
        }

        const { rows } = await pool.query<UserRow>("SELECT password_hash FROM users WHERE id = $1", [req.user!.id]);
        const ok = rows[0] ? await bcrypt.compare(parsed.data.password, rows[0].password_hash) : false;

        res.json({ ok });
    } catch (err) {
        next(err);
    }
});
