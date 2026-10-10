import { Router } from "express";
import { requireAuth } from "../middleware/auth";
import { pool } from "../db/pool";
import { redis } from "../config/redis";
import { getActiveSessionsCount, getTotalRegisteredClientsCount } from "../services/statsService";
import { obtenerEstadoApiCedula } from "../services/cedulaBackfillScheduler";
import { obtenerEstadoRedWifi } from "../services/networkStatusService";
import { estadoServicios, revisarServiciosAhora } from "../services/estadoServiciosService";

export const healthRouter = Router();

// GET /api/health — liveness/readiness simple para Docker/orquestador
healthRouter.get("/health", async (_req, res) => {
    const checks = { postgres: false, redis: false };

    try {
        await pool.query("SELECT 1");
        checks.postgres = true;
    } catch {
        checks.postgres = false;
    }

    try {
        await redis.ping();
        checks.redis = true;
    } catch {
        checks.redis = false;
    }

    const healthy = checks.postgres && checks.redis;
    res.status(healthy ? 200 : 503).json({ status: healthy ? "ok" : "degraded", checks });
});

// GET /api/red — SOLO el semáforo de la red, sin autenticación.
//
// Existe para el lanzador de Windows, que verifica que el AP respondió antes de
// dar el arranque por bueno y no tiene con qué autenticarse.
//
// Deliberadamente NO devuelve los conteos de clientes ni el estado interno del
// servicio de cédulas: eso está en /api/status, que sí pide token. Que alguien
// vea si el punto de acceso está en línea no le sirve de nada; saber cuántas
// personas tenés registradas, sí es información del negocio.
healthRouter.get("/red", async (_req, res, next) => {
    try {
        res.json(await obtenerEstadoRedWifi());
    } catch (err) {
        next(err);
    }
});

// GET /api/status — estado funcional para el dashboard.
//
// Pide token: además del semáforo lleva cuántas personas hay registradas,
// cuántas navegan y el estado interno del servicio de cédulas (incluido el
// último motivo de fallo). Antes era público, y como los invitados llegan al
// servidor por el puerto 443 para ver el portal, cualquiera conectado al WiFi
// podía leerlo desde el teléfono.
healthRouter.get("/status", requireAuth, async (req, res, next) => {
    try {
        // ?ahora=1 lo manda el botón "Actualizar" de la barra: revisa las
        // luces en el momento en vez de devolver la foto de hace unos segundos.
        const [activeSessions, totalClients, redWifi, servicios] = await Promise.all([
            getActiveSessionsCount(),
            getTotalRegisteredClientsCount(),
            obtenerEstadoRedWifi(),
            req.query.ahora === "1" ? revisarServiciosAhora() : Promise.resolve(estadoServicios()),
        ]);

        res.json({
            active_sessions: activeSessions,
            total_registered_clients: totalClients,
            uptime_seconds: Math.round(process.uptime()),
            // Para que el dashboard pueda avisar si el servicio de nombres
            // dejó de responder (5 fallos consecutivos).
            cedula_api: obtenerEstadoApiCedula(),
            // Semáforo de la barra superior: rojo (AP apagado), amarillo (AP
            // online sin internet), verde (todo bien).
            red_wifi: redWifi,
            // Las luces Portal · APs · Internet (1.15.0). Ver
            // services/estadoServiciosService.ts.
            servicios,
        });
    } catch (err) {
        next(err);
    }
});
