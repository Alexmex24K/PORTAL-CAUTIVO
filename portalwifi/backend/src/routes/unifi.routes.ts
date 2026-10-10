import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../middleware/auth";
import { reiniciarApsUnifi, obtenerRedWifi, actualizarRedWifi } from "../services/unifiService";
import { invalidarCacheDelAp } from "../services/networkStatusService";
import { recordAudit } from "../services/auditService";

export const unifiRouter = Router();

// GET /api/unifi/ssid — nombre y visibilidad actuales de la red de invitados.
unifiRouter.get("/ssid", requireAuth, async (_req, res, next) => {
    try {
        res.json(await obtenerRedWifi());
    } catch (err) {
        next(err);
    }
});

// Los dos campos son opcionales para poder tocar uno sin mandar el otro, pero
// al menos uno tiene que venir: un PUT vacío sería un cambio fantasma que
// igual quedaría escrito en la auditoría.
const ssidSchema = z
    .object({
        nombre: z.string().trim().min(1).max(32).optional(),
        oculta: z.boolean().optional(),
    })
    .refine((d) => d.nombre !== undefined || d.oculta !== undefined, {
        message: "No hay nada que cambiar",
    });

// PUT /api/unifi/ssid — cambia el nombre y/o la visibilidad de la red.
// UniFi (y el estándar WiFi) limita el SSID a 32 caracteres.
unifiRouter.put("/ssid", requireAuth, async (req, res, next) => {
    try {
        const parsed = ssidSchema.safeParse(req.body);
        if (!parsed.success) {
            // El error del refine ("no hay nada que cambiar") no tiene nada que
            // ver con el largo del nombre; decir siempre lo del largo manda a
            // buscar el problema al lugar equivocado.
            const esNombre = parsed.error.issues.some((i) => i.path[0] === "nombre");
            res.status(400).json({
                error: esNombre ? "El nombre debe tener entre 1 y 32 caracteres" : "No hay nada que cambiar",
            });
            return;
        }

        const antes = await obtenerRedWifi();
        const ok = await actualizarRedWifi(parsed.data);
        if (!ok) {
            res.status(502).json({ error: "No se pudo cambiar la red en UniFi" });
            return;
        }

        const despues = {
            nombre: parsed.data.nombre ?? antes.nombre,
            oculta: parsed.data.oculta ?? antes.oculta,
        };

        // Se auditan por separado porque son decisiones distintas: renombrar la
        // red es cosmético, esconderla deja a los invitados sin poder encontrarla.
        if (parsed.data.nombre !== undefined && parsed.data.nombre !== antes.nombre) {
            await recordAudit({
                action: "unifi_ssid_changed",
                actor: req.user?.username,
                actorId: req.user?.id,
                ipAddress: req.ip ?? null,
                metadata: { antes: antes.nombre, despues: parsed.data.nombre },
            });
        }
        if (parsed.data.oculta !== undefined && parsed.data.oculta !== antes.oculta) {
            await recordAudit({
                action: "unifi_ssid_visibility_changed",
                actor: req.user?.username,
                actorId: req.user?.id,
                ipAddress: req.ip ?? null,
                metadata: { red: despues.nombre, visible: !parsed.data.oculta },
            });
        }

        res.json({ ok: true, ...despues });
    } catch (err) {
        next(err);
    }
});

// POST /api/unifi/restart-ap — reinicia el/los AP adoptados en el controlador.
unifiRouter.post("/restart-ap", requireAuth, async (req, res, next) => {
    try {
        const resultado = await reiniciarApsUnifi();

        // El AP acaba de cambiar de estado: seguir contestando con el valor
        // cacheado de hace unos segundos mostraría "en línea" un rato después
        // de haberlo apagado.
        invalidarCacheDelAp();

        await recordAudit({
            action: "unifi_ap_restart",
            actor: req.user?.username,
            actorId: req.user?.id,
            ipAddress: req.ip ?? null,
            metadata: resultado,
        });

        if (!resultado.ok && resultado.reiniciados.length === 0) {
            res.status(502).json({ error: "No se pudo reiniciar ningún AP", detalle: resultado });
            return;
        }

        res.json(resultado);
    } catch (err) {
        next(err);
    }
});
