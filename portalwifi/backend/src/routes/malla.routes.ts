import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import { requireAuth } from "../middleware/auth";
import { recordAudit } from "../services/auditService";
import {
    activarMallaDelSitio,
    agregarAp,
    ErrorMalla,
    estadoMalla,
    fijarCanal5,
    ignorarEquipo,
    quitarAp,
    reiniciarAp,
    reintentarAlta,
    renombrarAp,
    ubicarAp,
} from "../services/mallaService";
import { invalidarCacheDelAp } from "../services/networkStatusService";

// Puntos de acceso y malla (Configuración → Puntos de acceso). Ver
// services/mallaService.ts. Todo lo que cambia algo queda en la auditoría.
export const mallaRouter = Router();
mallaRouter.use(requireAuth);

const MAC = /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i;
const nombreSchema = z.object({ nombre: z.string().trim().min(1).max(40) });

function mac(req: Request): string {
    const m = String(req.params.mac ?? "").toLowerCase();
    if (!MAC.test(m)) throw new ErrorMalla("MAC inválida");
    return m;
}

function auditar(req: Request, action: string, metadata: Record<string, unknown>): Promise<void> {
    return recordAudit({
        action,
        actor: req.user?.username,
        actorId: req.user?.id,
        ipAddress: req.ip ?? null,
        metadata,
    });
}

// Errores de UniFi o de validación vuelven con su mensaje, que es lo único que
// le dice al administrador qué pasó.
function manejar(fn: (req: Request, res: Response) => Promise<void>) {
    return async (req: Request, res: Response, next: NextFunction) => {
        try {
            await fn(req, res);
        } catch (err) {
            if (err instanceof ErrorMalla) {
                res.status(err.status).json({ error: err.message });
            } else if (err instanceof Error && /UniFi|controlador/i.test(err.message)) {
                res.status(502).json({ error: err.message });
            } else {
                next(err);
            }
        }
    };
}

mallaRouter.get(
    "/",
    manejar(async (_req, res) => {
        res.json(await estadoMalla());
    })
);

mallaRouter.post(
    "/:mac/sumar",
    manejar(async (req, res) => {
        const p = nombreSchema.safeParse(req.body);
        if (!p.success) throw new ErrorMalla("Poné un nombre de 1 a 40 caracteres");
        const alta = await agregarAp(mac(req), p.data.nombre, req.user?.username ?? null);
        await auditar(req, "ap_sumar_pedido", { mac: alta.mac, nombre: alta.nombre, rol: alta.rol });
        res.json(alta);
    })
);

mallaRouter.post(
    "/:mac/reintentar",
    manejar(async (req, res) => {
        const r = await reintentarAlta(mac(req), req.user?.username ?? null);
        await auditar(req, "ap_sumar_reintento", { mac: mac(req), reiniciado_de_cero: r.alta === null });
        res.json(r);
    })
);

mallaRouter.put(
    "/:mac/nombre",
    manejar(async (req, res) => {
        const p = nombreSchema.safeParse(req.body);
        if (!p.success) throw new ErrorMalla("Poné un nombre de 1 a 40 caracteres");
        const { antes } = await renombrarAp(mac(req), p.data.nombre);
        await auditar(req, "ap_renombrado", { mac: mac(req), antes, despues: p.data.nombre });
        res.json({ ok: true });
    })
);

mallaRouter.post(
    "/:mac/ubicar",
    manejar(async (req, res) => {
        const encender = req.body?.encender !== false;
        await ubicarAp(mac(req), encender);
        res.json({ ok: true });
    })
);

mallaRouter.post(
    "/:mac/reiniciar",
    manejar(async (req, res) => {
        const nombre = await reiniciarAp(mac(req));
        invalidarCacheDelAp();
        await auditar(req, "ap_reiniciado_uno", { mac: mac(req), nombre });
        res.json({ ok: true });
    })
);

mallaRouter.delete(
    "/:mac",
    manejar(async (req, res) => {
        const nombre = await quitarAp(mac(req));
        invalidarCacheDelAp();
        await auditar(req, "ap_quitado", { mac: mac(req), nombre });
        res.json({ ok: true });
    })
);

mallaRouter.post(
    "/:mac/fijar-canal",
    manejar(async (req, res) => {
        const r = await fijarCanal5(mac(req));
        await auditar(req, "ap_canal_fijado", { mac: mac(req), canal: r.canal, cambio_de_canal: r.seMovio });
        res.json(r);
    })
);

mallaRouter.post(
    "/:mac/ignorar",
    manejar(async (req, res) => {
        const ignorar = req.body?.ignorar !== false;
        await ignorarEquipo(mac(req), ignorar, req.user?.id ?? null);
        await auditar(req, ignorar ? "ap_ignorado" : "ap_dejado_de_ignorar", { mac: mac(req) });
        res.json({ ok: true });
    })
);

mallaRouter.post(
    "/malla/activar",
    manejar(async (req, res) => {
        const cambio = await activarMallaDelSitio();
        if (cambio) await auditar(req, "malla_activada", {});
        res.json({ ok: true, cambio });
    })
);
