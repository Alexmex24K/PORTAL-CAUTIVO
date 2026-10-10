import { Router, json } from "express";
import type { ErrorRequestHandler, Request, Response, NextFunction } from "express";
import { z } from "zod";
import { requireAuth } from "../middleware/auth";
import {
    getSessionDurationSeconds,
    getReconnectCooldownSeconds,
    getPedirDatosSiempre,
    getDefaultDownMbps,
    getDefaultUpMbps,
    setSetting,
} from "../services/settingsService";
import { recordAudit } from "../services/auditService";
import { sincronizarVelocidadPorDefecto } from "../services/defaultSpeedService";
import {
    generarRespaldo,
    validarRespaldo,
    restaurarRespaldo,
    RespaldoInvalidoError,
    RespaldoFallidoError,
} from "../services/respaldoService";
import {
    estadoDeRespaldos,
    ejecutarRespaldoAutomatico,
    reanudar,
} from "../services/respaldoAutomaticoService";
import { reinicioNocturnoActivo } from "../services/apReinicioNocturnoService";

export const settingsRouter = Router();

async function leerConfiguracion() {
    const [
        sessionDurationSeconds,
        reconnectCooldownSeconds,
        defaultDownMbps,
        defaultUpMbps,
        pedirDatosSiempre,
    ] = await Promise.all([
        getSessionDurationSeconds(),
        getReconnectCooldownSeconds(),
        getDefaultDownMbps(),
        getDefaultUpMbps(),
        getPedirDatosSiempre(),
    ]);

    // Los dos de la copia automática salen del mismo lugar para que el panel
    // los lea y escriba por el camino que ya existe.
    const respaldo = await estadoDeRespaldos();
    const reinicioAp = await reinicioNocturnoActivo();

    return {
        session_duration_seconds: sessionDurationSeconds,
        reconnect_cooldown_seconds: reconnectCooldownSeconds,
        default_down_mbps: defaultDownMbps,
        default_up_mbps: defaultUpMbps,
        pedir_datos_siempre: pedirDatosSiempre,
        respaldo_automatico_activo: respaldo.activo,
        reinicio_ap_nocturno: reinicioAp,
    };
}

settingsRouter.get("/", requireAuth, async (_req, res, next) => {
    try {
        res.json(await leerConfiguracion());
    } catch (err) {
        next(err);
    }
});

const updateSchema = z.object({
    session_duration_seconds: z.number().int().min(60).max(86_400).optional(),
    reconnect_cooldown_seconds: z.number().int().min(1).max(300).optional(),
    // 0 = sin límite de velocidad.
    default_down_mbps: z.number().int().min(0).max(10_000).optional(),
    default_up_mbps: z.number().int().min(0).max(10_000).optional(),
    pedir_datos_siempre: z.boolean().optional(),
    respaldo_automatico_activo: z.boolean().optional(),
    reinicio_ap_nocturno: z.boolean().optional(),
});

// GET /api/settings/respaldo — arma el respaldo, lo revisa y lo devuelve junto
// con el resultado de las comprobaciones.
//
// POR QUE DEVUELVE JSON Y NO EL ARCHIVO DIRECTO. El archivo se comprueba antes
// de entregarlo, y el panel muestra esas comprobaciones. Devolviendo el texto
// ya serializado se garantiza que lo que se revisó es EXACTAMENTE lo que se
// guarda: si el servidor lo generara dos veces —una para revisar y otra para
// descargar— se estaría revisando un archivo distinto al que queda en el disco.
//
// EL ARCHIVO LLEVA DATOS PERSONALES: cédulas y teléfonos de gente real. Es el
// mismo cuidado que con los ZIP de registros depurados — no sale del servidor.
settingsRouter.get("/respaldo", requireAuth, async (req, res, next) => {
    try {
        const verificado = await generarRespaldo();

        await recordAudit({
            action: "respaldo_exportado",
            actor: req.user?.username,
            actorId: req.user?.id ?? null,
            ipAddress: req.ip ?? null,
            metadata: { ...verificado.resumen, comprobaciones: verificado.comprobaciones.length },
        });

        res.json({
            nombre: `portalwifi-respaldo-${new Date().toISOString().slice(0, 10)}.json`,
            contenido: verificado.contenido,
            huellaArchivo: verificado.huellaArchivo,
            comprobaciones: verificado.comprobaciones,
            resumen: verificado.resumen,
        });
    } catch (err) {
        // Una comprobación fallida no es un error del servidor: es el sistema
        // negándose a entregar un respaldo que no serviría. Se devuelven todas
        // para que se vea cuál falló y por qué.
        if (err instanceof RespaldoFallidoError) {
            // Queda en la auditoría igual que un respaldo exitoso. Que el
            // sistema NO pueda respaldarse es más importante de saber que el
            // hecho de que sí pueda, así que sería raro anotar sólo lo bueno.
            await recordAudit({
                action: "respaldo_fallido",
                actor: req.user?.username,
                actorId: req.user?.id ?? null,
                ipAddress: req.ip ?? null,
                metadata: {
                    motivo: err.message,
                    fallidas: err.comprobaciones.filter((c) => !c.ok).map((c) => c.nombre),
                },
            });

            res.status(422).json({ error: err.message, comprobaciones: err.comprobaciones });
            return;
        }
        next(err);
    }
});

// POST /api/settings/respaldo — restaura un archivo generado por la ruta de
// arriba. Combina con lo que ya hay: nunca borra clientes que no estén en el
// archivo, así que restaurar un respaldo viejo no hace desaparecer a nadie.
//
// Lleva su propio límite de tamaño: el global de la API es de 10 kB, pensado
// para formularios, y un respaldo de unos cientos de clientes lo pasa de largo.
// Un archivo dañado o que no es JSON revienta DENTRO del parser de arriba, o
// sea antes del manejador de la ruta: su try/catch nunca lo ve. Por eso este
// middleware de error va en el medio. Sin él, elegir un archivo equivocado
// mostraba "Error interno del servidor", que no dice nada y asusta.
const errorAlLeerElRespaldo: ErrorRequestHandler = (err, _req, res, next) => {
    const fallo = err as { type?: string };
    if (err instanceof SyntaxError || fallo?.type === "entity.parse.failed") {
        res.status(400).json({ error: "El archivo está dañado o no es un respaldo de PORTALWIFI." });
        return;
    }
    if (fallo?.type === "entity.too.large") {
        res.status(413).json({ error: "El archivo es demasiado grande (el máximo es 10 MB)." });
        return;
    }
    next(err);
};

settingsRouter.post(
    "/respaldo",
    requireAuth,
    json({ limit: "10mb" }),
    errorAlLeerElRespaldo,
    async (req: Request, res: Response, next: NextFunction) => {
        try {
            const respaldo = validarRespaldo(req.body);
            const resultado = await restaurarRespaldo(respaldo, req.user?.id ?? null);

            await recordAudit({
                action: "respaldo_restaurado",
                actor: req.user?.username,
                actorId: req.user?.id ?? null,
                ipAddress: req.ip ?? null,
                metadata: { generado: respaldo.generado, ...resultado },
            });

            res.json(resultado);
        } catch (err) {
            if (err instanceof RespaldoInvalidoError) {
                res.status(400).json({ error: err.message });
                return;
            }

            next(err);
        }
    }
);

settingsRouter.put("/", requireAuth, async (req, res, next) => {
    try {
        const parsed = updateSchema.safeParse(req.body);

        if (!parsed.success || Object.keys(parsed.data).length === 0) {
            res.status(400).json({ error: "Datos inválidos", details: parsed.success ? null : parsed.error.flatten() });
            return;
        }

        const updates = parsed.data;
        const updatedBy = req.user?.id ?? null;

        if (updates.session_duration_seconds !== undefined) {
            await setSetting("session_duration_seconds", String(updates.session_duration_seconds), updatedBy);
        }
        if (updates.reconnect_cooldown_seconds !== undefined) {
            await setSetting("reconnect_cooldown_seconds", String(updates.reconnect_cooldown_seconds), updatedBy);
        }
        if (updates.pedir_datos_siempre !== undefined) {
            await setSetting("pedir_datos_siempre", String(updates.pedir_datos_siempre), updatedBy);
        }

        if (updates.respaldo_automatico_activo !== undefined) {
            await setSetting("respaldo_automatico_activo", String(updates.respaldo_automatico_activo), updatedBy);
            // Encenderlo es lo que dice "ya lo arreglé": vuelve a habilitarla
            // si se había detenido sola tras 3 intentos fallidos.
            if (updates.respaldo_automatico_activo) await reanudar();
        }

        if (updates.reinicio_ap_nocturno !== undefined) {
            await setSetting("reinicio_ap_activo", String(updates.reinicio_ap_nocturno), updatedBy);
        }

        const cambioVelocidad =
            updates.default_down_mbps !== undefined || updates.default_up_mbps !== undefined;

        if (updates.default_down_mbps !== undefined) {
            await setSetting("default_down_mbps", String(updates.default_down_mbps), updatedBy);
        }
        if (updates.default_up_mbps !== undefined) {
            await setSetting("default_up_mbps", String(updates.default_up_mbps), updatedBy);
        }

        // La velocidad tope vive en el grupo de usuario de UniFi, así que hay
        // que empujarla al controlador además de guardarla.
        if (cambioVelocidad) {
            await sincronizarVelocidadPorDefecto();
        }

        await recordAudit({
            action: "settings_updated",
            actor: req.user?.username,
            actorId: updatedBy,
            ipAddress: req.ip ?? null,
            metadata: updates,
        });

        res.json(await leerConfiguracion());
    } catch (err) {
        next(err);
    }
});

// GET /api/settings/respaldos — cómo viene andando la copia automática: si está
// encendida, dónde caen los archivos, cuál fue la última y qué comprobaciones
// pasó. Es lo que pinta la tarjeta de Configuración.
settingsRouter.get("/respaldos", requireAuth, async (_req, res, next) => {
    try {
        res.json(await estadoDeRespaldos());
    } catch (err) {
        next(err);
    }
});

// POST /api/settings/respaldos/generar — genera una AHORA, sin esperar a que se
// cumplan las 4 horas. Sirve para comprobar que la carpeta elegida funciona de
// verdad, en vez de descubrirlo cuatro horas más tarde.
settingsRouter.post("/respaldos/generar", requireAuth, async (req, res, next) => {
    try {
        const resultado = await ejecutarRespaldoAutomatico();

        if (!resultado) {
            const estado = await estadoDeRespaldos();
            res.status(409).json({
                error: estado.detenido
                    ? `La copia automática está detenida: ${estado.motivo}`
                    : "La copia automática está apagada. Encendela primero.",
            });
            return;
        }

        await recordAudit({
            action: "respaldo_automatico_generado",
            actor: req.user?.username,
            actorId: req.user?.id ?? null,
            ipAddress: req.ip ?? null,
            metadata: { archivo: resultado.archivo, intentos: resultado.intentos },
        });

        res.json(resultado);
    } catch (err) {
        next(err);
    }
});
