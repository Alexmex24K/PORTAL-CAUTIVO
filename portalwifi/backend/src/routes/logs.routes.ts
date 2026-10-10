import { Router } from "express";
import { requireAuth } from "../middleware/auth";
import { obtenerLogs, type TipoLog } from "../services/logsService";
import { generarExcelLogs, generarPdfLogs, generarTxtLogs } from "../services/exportService";
import {
    listarArchivosDeLogs,
    depurarLogs,
    proximaDepuracion,
} from "../services/logArchiveService";
import { recordAudit } from "../services/auditService";

export const logsRouter = Router();

const TIPOS_VALIDOS: TipoLog[] = ["admin", "clientes", "todo"];

function leerFiltro(query: Record<string, unknown>): { tipo: TipoLog; desde: string | null; hasta: string | null } {
    const tipoRaw = String(query.tipo ?? "todo") as TipoLog;
    const tipo = TIPOS_VALIDOS.includes(tipoRaw) ? tipoRaw : "todo";
    const desde = query.desde ? String(query.desde) : null;
    const hasta = query.hasta ? String(query.hasta) : null;
    return { tipo, desde, hasta };
}

function describirFiltro(tipo: TipoLog, desde: string | null, hasta: string | null): string {
    const nombres: Record<TipoLog, string> = {
        admin: "Acciones de administración",
        clientes: "Conexiones de clientes",
        todo: "Todo el registro",
    };
    const rango =
        desde || hasta
            ? ` · Desde ${desde ? new Date(desde).toLocaleString("es-VE") : "el inicio"} hasta ${
                  hasta ? new Date(hasta).toLocaleString("es-VE") : "ahora"
              }`
            : " · Sin filtro de fecha";
    return `${nombres[tipo]}${rango}`;
}

// GET /api/logs?tipo=admin|clientes|todo&desde=ISO&hasta=ISO
logsRouter.get("/", requireAuth, async (req, res, next) => {
    try {
        const { tipo, desde, hasta } = leerFiltro(req.query as Record<string, unknown>);
        const logs = await obtenerLogs({ tipo, desde, hasta });
        res.json({ logs, tipo, desde, hasta });
    } catch (err) {
        next(err);
    }
});

// GET /api/logs/export?format=excel|pdf&tipo=...&desde=...&hasta=...
// Descarga exactamente lo que el administrador está viendo (mismos filtros).
logsRouter.get("/export", requireAuth, async (req, res, next) => {
    try {
        const { tipo, desde, hasta } = leerFiltro(req.query as Record<string, unknown>);
        const formato = String(req.query.format ?? "excel");
        const logs = await obtenerLogs({ tipo, desde, hasta });
        const fecha = new Date().toISOString().slice(0, 10);

        if (formato === "pdf") {
            res.setHeader("Content-Type", "application/pdf");
            res.setHeader("Content-Disposition", `attachment; filename="logs-${tipo}-${fecha}.pdf"`);
            generarPdfLogs(logs, describirFiltro(tipo, desde, hasta)).pipe(res);
            return;
        }

        if (formato === "excel") {
            const buffer = await generarExcelLogs(logs);
            res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
            res.setHeader("Content-Disposition", `attachment; filename="logs-${tipo}-${fecha}.xlsx"`);
            res.send(buffer);
            return;
        }

        if (formato === "txt") {
            const texto = generarTxtLogs(logs, describirFiltro(tipo, desde, hasta));
            res.setHeader("Content-Type", "text/plain; charset=utf-8");
            res.setHeader("Content-Disposition", `attachment; filename="logs-${tipo}-${fecha}.txt"`);
            res.send(texto);
            return;
        }

        res.status(400).json({ error: "Formato inválido, usar ?format=excel, ?format=pdf o ?format=txt" });
    } catch (err) {
        next(err);
    }
});

// GET /api/logs/archives — "Histórico antiguo": los ZIP ya generados. Estos
// registros ya NO están en el sistema, solo en esos archivos.
logsRouter.get("/archives", requireAuth, async (_req, res, next) => {
    try {
        const [archivos, proxima] = await Promise.all([listarArchivosDeLogs(), proximaDepuracion()]);
        res.json({ archivos, proxima });
    } catch (err) {
        next(err);
    }
});

// POST /api/logs/archives — fuerza la depuración del período en curso sin
// esperar a que se cumplan los 2 años. Existe para poder probar el circuito
// completo y para adelantarlo a mano si hiciera falta.
logsRouter.post("/archives", requireAuth, async (req, res, next) => {
    try {
        const { desde, hasta } = await proximaDepuracion();
        // Se corta en "ahora" y no en el fin teórico del período: archivar un
        // futuro que todavía no pasó dejaría el próximo período arrancando
        // adelantado y se perderían los logs de ese hueco.
        const corte = new Date();
        const inicio = new Date(desde);

        if (corte.getTime() <= inicio.getTime()) {
            res.status(400).json({ error: "No hay un período con registros para archivar todavía" });
            return;
        }

        const archivo = await depurarLogs(inicio, corte);

        await recordAudit({
            action: "logs_depurados",
            actor: req.user?.username,
            actorId: req.user?.id,
            ipAddress: req.ip ?? null,
            metadata: { rango: archivo.rango, registros: archivo.registros, manual: true },
        });

        res.json({ archivo, periodoTeorico: { desde, hasta } });
    } catch (err) {
        next(err);
    }
});
