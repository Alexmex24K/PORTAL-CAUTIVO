import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../middleware/auth";
import { recordAudit } from "../services/auditService";
import { setSetting } from "../services/settingsService";
import {
    CLAVE_APP_ID,
    CLAVE_TOKEN,
    credencialesCedula,
    finalDelToken,
    probarApiCedula,
    recargarCredencialesCedula,
} from "../services/cedulaLookupService";
import { comprobarApiAhora, obtenerEstadoApiCedula, registrarExito } from "../services/cedulaBackfillScheduler";
import { contarNombresPendientes } from "../services/clientSessionService";

// Pestaña "API de cédulas" del panel (1.28.0): el estado del servicio,
// "Comprobar ahora" y las credenciales (App ID y token).
//
// El token NUNCA sale de acá completo: el panel ve solo los últimos 4
// caracteres, y en la auditoría queda lo mismo.
export const cedulaApiRouter = Router();
cedulaApiRouter.use(requireAuth);

async function estadoCompleto() {
    const cred = credencialesCedula();
    const conteos = await contarNombresPendientes();
    return {
        ...obtenerEstadoApiCedula(),
        origen: cred.origen,
        appId: cred.appId,
        tokenFinal: finalDelToken(cred.token),
        pendientes: conteos.pendientes,
        pidenNombre: conteos.pidenNombre,
    };
}

// GET /api/cedula-api
cedulaApiRouter.get("/", async (_req, res, next) => {
    try {
        res.json(await estadoCompleto());
    } catch (err) {
        next(err);
    }
});

// POST /api/cedula-api/comprobar
cedulaApiRouter.post("/comprobar", async (req, res, next) => {
    try {
        const prueba = await comprobarApiAhora();
        await recordAudit({
            action: "cedula_api_comprobada",
            actor: req.user?.username,
            actorId: req.user?.id ?? null,
            ipAddress: req.ip ?? null,
            metadata: { resultado: prueba.resultado, motivo: prueba.motivo, ms: prueba.ms },
        });
        res.json({ prueba, estado: await estadoCompleto() });
    } catch (err) {
        next(err);
    }
});

const credencialesSchema = z.object({
    appId: z.string().trim().min(1).max(64),
    // Vacío = conservar el token actual (solo se cambia el App ID).
    token: z.string().trim().max(256).optional(),
    // Guardar aunque la API no haya contestado la prueba (no se pudo saber si
    // el token es bueno). Nunca guarda uno que la API rechazó.
    forzar: z.boolean().optional(),
});

// PUT /api/cedula-api/credenciales
// Primero se prueban las credenciales nuevas contra la API; recién si sirven
// se guardan. Un token que la API rechaza no se guarda nunca.
cedulaApiRouter.put("/credenciales", async (req, res, next) => {
    try {
        const parsed = credencialesSchema.safeParse(req.body);
        if (!parsed.success) {
            res.status(400).json({ error: "Datos inválidos: falta el App ID." });
            return;
        }
        const actuales = credencialesCedula();
        const nuevas = {
            appId: parsed.data.appId,
            token: parsed.data.token ? parsed.data.token : actuales.token,
        };
        if (!nuevas.token) {
            res.status(400).json({ error: "Falta el token." });
            return;
        }

        const prueba = await probarApiCedula(nuevas);
        if (prueba.resultado === "credenciales_invalidas" || prueba.resultado === "error") {
            res.status(400).json({
                error: `La API rechazó esas credenciales (${prueba.motivo ?? prueba.resultado}). No se guardaron.`,
                prueba,
            });
            return;
        }
        if (prueba.resultado === "no_responde" && !parsed.data.forzar) {
            res.status(409).json({
                error: "La API no contestó, así que no se pudo comprobar si las credenciales sirven.",
                puedeForzar: true,
                prueba,
            });
            return;
        }

        await setSetting(CLAVE_APP_ID, nuevas.appId, req.user?.id ?? null);
        await setSetting(CLAVE_TOKEN, nuevas.token, req.user?.id ?? null);
        await recargarCredencialesCedula();
        if (prueba.resultado === "funciona") {
            await registrarExito();
        }

        await recordAudit({
            action: "cedula_api_credenciales_cambiadas",
            actor: req.user?.username,
            actorId: req.user?.id ?? null,
            ipAddress: req.ip ?? null,
            // Nunca el token: solo el App ID y el final del token.
            metadata: {
                appId: nuevas.appId,
                tokenFinal: finalDelToken(nuevas.token),
                comprobado: prueba.resultado === "funciona",
            },
        });

        res.json({ prueba, estado: await estadoCompleto() });
    } catch (err) {
        next(err);
    }
});
