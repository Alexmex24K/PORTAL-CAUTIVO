import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import { requireAuth } from "../middleware/auth";
import { recordAudit } from "../services/auditService";
import {
    consumoPorCliente,
    ErrorRed,
    iniciarTestVelocidad,
    iniciarTracert,
    listarPruebas,
    obtenerPrueba,
    resumenRed,
} from "../services/redService";

// Módulo Red del panel (1.40.0). Ver services/redService.ts.
export const redRouter = Router();
redRouter.use(requireAuth);

const tracertSchema = z.object({ destino: z.string().trim().toLowerCase().max(253).default("8.8.8.8") });

function manejar(fn: (req: Request, res: Response) => Promise<void>) {
    return async (req: Request, res: Response, next: NextFunction) => {
        try {
            await fn(req, res);
        } catch (err) {
            if (err instanceof ErrorRed) res.status(err.status).json({ error: err.message });
            else next(err);
        }
    };
}

function auditar(req: Request, action: string, metadata: Record<string, unknown>): Promise<void> {
    return recordAudit({ action, actor: req.user?.username, actorId: req.user?.id, ipAddress: req.ip ?? null, metadata });
}

redRouter.get("/resumen", manejar(async (_req, res) => {
    res.json(await resumenRed());
}));

redRouter.get("/consumo", manejar(async (_req, res) => {
    res.json(await consumoPorCliente());
}));

redRouter.get("/pruebas", manejar(async (_req, res) => {
    res.json({ pruebas: await listarPruebas() });
}));

redRouter.get("/pruebas/:id", manejar(async (req, res) => {
    const id = String(req.params.id);
    const prueba = /^[0-9a-f-]{36}$/i.test(id) ? await obtenerPrueba(id) : null;
    if (!prueba) {
        res.status(404).json({ error: "No existe esa prueba" });
        return;
    }
    res.json(prueba);
}));

redRouter.post("/velocidad", manejar(async (req, res) => {
    const prueba = await iniciarTestVelocidad(req.user?.username ?? null);
    await auditar(req, "red_test_velocidad", { id: prueba.id });
    res.status(202).json(prueba);
}));

redRouter.post("/tracert", manejar(async (req, res) => {
    const parsed = tracertSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
        res.status(400).json({ error: "Destino inválido" });
        return;
    }
    const destino = parsed.data.destino || "8.8.8.8";
    const prueba = await iniciarTracert(destino, req.user?.username ?? null);
    await auditar(req, "red_tracert", { id: prueba.id, destino });
    res.status(202).json(prueba);
}));
