import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../middleware/auth";
import {
    historialNotificaciones,
    listarParaCampanita,
    marcarTodasVistas,
    marcarVistas,
    marcarSolucionada,
} from "../services/notificacionesService";
import { recordAudit } from "../services/auditService";
import { logger } from "../config/logger";

export const notificacionesRouter = Router();

// GET /api/notifications — lo que muestra la campanita de la barra superior:
// las alertas graves abiertas y los avisos que todavía no se vieron.
//
// Desde la 1.18.0: los últimos 5 avisos, vistos o no, con las graves abiertas
// siempre arriba. sinVer + abiertas es el número sobre la campanita.
notificacionesRouter.get("/", requireAuth, async (_req, res, next) => {
    try {
        const r = await listarParaCampanita();
        res.json({ ...r, total: r.notificaciones.length });
    } catch (err) {
        next(err);
    }
});

const historialSchema = z.object({
    estado: z.enum(["todas", "sin_ver", "graves", "abiertas"]).optional(),
    categoria: z.enum(["copias", "aps", "internet", "publicidad", "sistema"]).optional(),
    nivel: z.enum(["grave", "atencion", "bien", "rutina"]).optional(),
    q: z.string().trim().max(80).optional(),
    antesDe: z.string().datetime({ offset: true }).optional(),
    limite: z.coerce.number().int().min(1).max(200).optional(),
});

// GET /api/notifications/historial — la pantalla Notificaciones: todo lo que
// se avisó, con filtros y paginado por fecha.
notificacionesRouter.get("/historial", requireAuth, async (req, res, next) => {
    try {
        const parsed = historialSchema.safeParse(req.query);
        if (!parsed.success) {
            res.status(400).json({ error: "Filtro inválido" });
            return;
        }
        const f = parsed.data;
        res.json(
            await historialNotificaciones({
                estado: f.estado,
                categoria: f.categoria ?? null,
                nivel: f.nivel ?? null,
                texto: f.q || null,
                antesDe: f.antesDe ?? null,
                limite: f.limite,
            })
        );
    } catch (err) {
        next(err);
    }
});

// POST /api/notifications/vistas/todas — "Marcar todo como visto".
notificacionesRouter.post("/vistas/todas", requireAuth, async (_req, res, next) => {
    try {
        res.json({ vistas: await marcarTodasVistas() });
    } catch (err) {
        next(err);
    }
});

const idsSchema = z.object({ ids: z.array(z.string().uuid()).max(200) });

// POST /api/notifications/vistas — el administrador abrió la campanita y vio
// estos avisos. Los "info" dejan de mostrarse; los graves siguen.
notificacionesRouter.post("/vistas", requireAuth, async (req, res, next) => {
    try {
        const parsed = idsSchema.safeParse(req.body);
        if (!parsed.success) {
            res.status(400).json({ error: "Datos inválidos" });
            return;
        }
        const vistas = await marcarVistas(parsed.data.ids);
        res.json({ vistas });
    } catch (err) {
        next(err);
    }
});

// POST /api/notifications/:id/solucionada — "ya lo arreglé". Solo para las
// graves: queda en la auditoría quién la cerró.
notificacionesRouter.post("/:id/solucionada", requireAuth, async (req, res, next) => {
    try {
        const id = z.string().uuid().safeParse(req.params.id);
        if (!id.success) {
            res.status(400).json({ error: "Identificador inválido" });
            return;
        }
        const cerrada = await marcarSolucionada(id.data, req.user?.username ?? null);
        if (!cerrada) {
            res.status(404).json({ error: "Esa alerta no existe o ya estaba solucionada." });
            return;
        }
        logger.info(
            { tipo: cerrada.tipo, titulo: cerrada.titulo, usuario: req.user?.username },
            "Alerta grave marcada como solucionada desde el panel"
        );
        await recordAudit({
            action: "alerta_marcada_solucionada",
            actor: req.user?.username,
            actorId: req.user?.id ?? null,
            ipAddress: req.ip ?? null,
            metadata: { tipo: cerrada.tipo, titulo: cerrada.titulo },
        });
        res.json({ ok: true });
    } catch (err) {
        next(err);
    }
});
