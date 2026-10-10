import { Router } from "express";
import multer from "multer";
import crypto from "crypto";
import { z } from "zod";
import { requireAuth } from "../middleware/auth";
import { recordAudit } from "../services/auditService";
import {
    directorioSubidas,
    eliminarPromo,
    establecerActivo,
    extensionDesdeMime,
    guardarPromo,
    obtenerPromo,
    tipoDesdeMime,
    urlPromoPublica,
} from "../services/promoService";
import { optimizarEnSegundoPlano, usarOriginal } from "../services/optimizarPromoService";

export const promoRouter = Router();

const upload = multer({
    storage: multer.diskStorage({
        destination: (_req, _file, cb) => cb(null, directorioSubidas()),
        filename: (_req, file, cb) => cb(null, crypto.randomUUID() + extensionDesdeMime(file.mimetype)),
    }),
    // Un video de 10 segundos entra sobrado en 35MB con cualquier bitrate razonable.
    limits: { fileSize: 35 * 1024 * 1024 },
    fileFilter: (_req, file, cb) => {
        if (tipoDesdeMime(file.mimetype)) {
            cb(null, true);
        } else if (file.mimetype === "image/gif") {
            cb(new Error("Los GIF no se admiten. Subí un video corto (MP4) o una imagen (JPG/PNG/WEBP)."));
        } else {
            cb(new Error("Formato no admitido. Usá una imagen (JPG/PNG/WEBP) o un video (MP4/WEBM/MOV)."));
        }
    },
});

function respuestaPromo(promo: Awaited<ReturnType<typeof obtenerPromo>>) {
    return {
        activo: promo?.activo ?? false,
        tipo: promo?.tipo ?? null,
        url: urlPromoPublica(promo),
        actualizadoEn: promo?.updated_at ?? null,
        actualizadoPor: promo?.updated_by ?? null,
        bucle: promo?.bucle ?? false,
        // Compresión automática (1.16.0): el panel muestra "Optimizando…" y
        // después el peso antes y después.
        optimizacion: promo
            ? {
                  estado: promo.optimizacion,
                  detalle: promo.optimizacion_detalle,
                  bytesOriginal: promo.bytes_original === null ? null : Number(promo.bytes_original),
                  bytesFinal: promo.bytes_final === null ? null : Number(promo.bytes_final),
                  hayOriginal: Boolean(promo.archivo_original),
              }
            : null,
    };
}

// GET /api/promo — estado actual para el dashboard.
promoRouter.get("/", requireAuth, async (_req, res, next) => {
    try {
        res.json(respuestaPromo(await obtenerPromo()));
    } catch (err) {
        next(err);
    }
});

// POST /api/promo — sube (o reemplaza) el archivo de la promoción. No cambia
// el estado activo/inactivo, salvo que sea la primera vez (arranca inactiva).
promoRouter.post("/", requireAuth, (req, res, next) => {
    upload.single("archivo")(req, res, async (err) => {
        if (err) {
            res.status(400).json({ error: err instanceof Error ? err.message : "No se pudo subir el archivo" });
            return;
        }
        if (!req.file) {
            res.status(400).json({ error: "Falta el archivo" });
            return;
        }

        try {
            const tipo = tipoDesdeMime(req.file.mimetype);
            if (!tipo) {
                // No debería pasar (ya lo filtró fileFilter), pero por si acaso.
                res.status(400).json({ error: "Formato no admitido" });
                return;
            }

            const promo = await guardarPromo(req.file.filename, req.file.mimetype, tipo, req.user?.username ?? null);
            // Ya quedó publicada tal cual; la versión liviana llega sola.
            optimizarEnSegundoPlano(promo.archivo);

            await recordAudit({
                action: "promo_subida",
                actor: req.user?.username,
                actorId: req.user?.id ?? null,
                ipAddress: req.ip ?? null,
                metadata: { tipo },
            });

            res.json(respuestaPromo(promo));
        } catch (e) {
            next(e);
        }
    });
});

// POST /api/promo/original — vuelve al archivo tal como se subió, si la
// versión optimizada no convence.
promoRouter.post("/original", requireAuth, async (req, res, next) => {
    try {
        const promo = await usarOriginal();
        await recordAudit({
            action: "promo_original_restaurada",
            actor: req.user?.username,
            actorId: req.user?.id ?? null,
            ipAddress: req.ip ?? null,
        });
        res.json(respuestaPromo(promo));
    } catch (err) {
        if (err instanceof Error && err.message === "No hay un original guardado") {
            res.status(400).json({ error: err.message });
            return;
        }
        next(err);
    }
});

const activoSchema = z.object({ activo: z.boolean() });

// PATCH /api/promo — enciende/apaga la promoción sin volver a subir nada.
promoRouter.patch("/", requireAuth, async (req, res, next) => {
    try {
        const parsed = activoSchema.safeParse(req.body);
        if (!parsed.success) {
            res.status(400).json({ error: "Datos inválidos" });
            return;
        }

        const promo = await establecerActivo(parsed.data.activo, req.user?.username ?? null);

        await recordAudit({
            action: parsed.data.activo ? "promo_activada" : "promo_desactivada",
            actor: req.user?.username,
            actorId: req.user?.id ?? null,
            ipAddress: req.ip ?? null,
        });

        res.json(respuestaPromo(promo));
    } catch (err) {
        if (err instanceof Error && err.message === "Todavía no se cargó ninguna promoción") {
            res.status(400).json({ error: err.message });
            return;
        }
        next(err);
    }
});

// DELETE /api/promo — quita la promoción por completo (archivo + registro).
promoRouter.delete("/", requireAuth, async (req, res, next) => {
    try {
        await eliminarPromo();

        await recordAudit({
            action: "promo_eliminada",
            actor: req.user?.username,
            actorId: req.user?.id ?? null,
            ipAddress: req.ip ?? null,
        });

        res.json({ ok: true });
    } catch (err) {
        next(err);
    }
});
