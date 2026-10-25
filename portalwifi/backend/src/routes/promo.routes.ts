import { Router, type NextFunction, type Request, type Response } from "express";
import multer from "multer";
import crypto from "crypto";
import { z } from "zod";
import { requireAuth } from "../middleware/auth";
import { recordAudit } from "../services/auditService";
import {
    agregarArchivo,
    carruselActivo,
    directorioSubidas,
    eliminarArchivo,
    establecerActivoArchivo,
    establecerCarruselActivo,
    extensionDesdeMime,
    listarArchivos,
    MAXIMO_PUBLICIDADES,
    PromoError,
    publicidadQueToca,
    reordenar,
    tipoDesdeMime,
    urlArchivo,
    type PromoArchivoRow,
} from "../services/promoService";
import { optimizarEnSegundoPlano, usarOriginal } from "../services/optimizarPromoService";

// CARRUSEL DE PUBLICIDAD (1.35.0): una lista en orden; ver promoService.ts.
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

function vistaArchivo(a: PromoArchivoRow) {
    return {
        id: a.id,
        orden: a.orden,
        activo: a.activo,
        tipo: a.tipo,
        url: urlArchivo(a),
        actualizadoEn: a.updated_at,
        actualizadoPor: a.updated_by,
        bucle: a.bucle,
        // Compresión automática (1.16.0): el panel muestra "Optimizando…" y
        // después el peso antes y después.
        optimizacion: {
            estado: a.optimizacion,
            detalle: a.optimizacion_detalle,
            bytesOriginal: a.bytes_original === null ? null : Number(a.bytes_original),
            bytesFinal: a.bytes_final === null ? null : Number(a.bytes_final),
            hayOriginal: Boolean(a.archivo_original),
        },
    };
}

async function respuestaCarrusel() {
    const [activo, archivos, toca] = await Promise.all([carruselActivo(), listarArchivos(), publicidadQueToca()]);
    return {
        activo,
        maximo: MAXIMO_PUBLICIDADES,
        // La que le va a tocar al próximo que se conecte (null si está apagado
        // o no hay ninguna encendida).
        siguienteId: toca?.id ?? null,
        archivos: archivos.map(vistaArchivo),
    };
}

function auditar(req: Request, action: string, metadata?: Record<string, unknown>) {
    return recordAudit({
        action,
        actor: req.user?.username,
        actorId: req.user?.id ?? null,
        ipAddress: req.ip ?? null,
        metadata,
    });
}

// Los errores esperables (tope de 10, una publicidad que ya no existe) van al
// panel con su mensaje; el resto, al manejador general.
function responderError(err: unknown, res: Response, next: NextFunction): void {
    if (err instanceof PromoError || (err instanceof Error && err.message === "No hay un original guardado")) {
        res.status(400).json({ error: err.message });
        return;
    }
    next(err);
}

const idSchema = z.string().uuid();

// GET /api/promo — el carrusel completo para el panel.
promoRouter.get("/", requireAuth, async (_req, res, next) => {
    try {
        res.json(await respuestaCarrusel());
    } catch (err) {
        next(err);
    }
});

// POST /api/promo — agrega una publicidad al final de la lista.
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
                res.status(400).json({ error: "Formato no admitido" });
                return;
            }
            const nueva = await agregarArchivo(req.file.filename, req.file.mimetype, tipo, req.user?.username ?? null);
            // Ya quedó publicada tal cual; la versión liviana llega sola.
            optimizarEnSegundoPlano(nueva.id, nueva.archivo);
            await auditar(req, "promo_subida", { tipo, orden: nueva.orden });
            res.json(await respuestaCarrusel());
        } catch (e) {
            responderError(e, res, next);
        }
    });
});

const activoSchema = z.object({ activo: z.boolean() });

// PATCH /api/promo — interruptor general "Mostrar en el portal".
promoRouter.patch("/", requireAuth, async (req, res, next) => {
    try {
        const parsed = activoSchema.safeParse(req.body);
        if (!parsed.success) {
            res.status(400).json({ error: "Datos inválidos" });
            return;
        }
        await establecerCarruselActivo(parsed.data.activo, req.user?.id ?? null);
        await auditar(req, parsed.data.activo ? "promo_activada" : "promo_desactivada");
        res.json(await respuestaCarrusel());
    } catch (err) {
        next(err);
    }
});

// PUT /api/promo/orden — la lista completa de ids en el orden nuevo.
promoRouter.put("/orden", requireAuth, async (req, res, next) => {
    try {
        const parsed = z.object({ ids: z.array(idSchema).max(MAXIMO_PUBLICIDADES) }).safeParse(req.body);
        if (!parsed.success) {
            res.status(400).json({ error: "Datos inválidos" });
            return;
        }
        await reordenar(parsed.data.ids);
        await auditar(req, "promo_reordenada");
        res.json(await respuestaCarrusel());
    } catch (err) {
        responderError(err, res, next);
    }
});

// PATCH /api/promo/archivos/:id — pausa o vuelve a encender una sola.
promoRouter.patch("/archivos/:id", requireAuth, async (req, res, next) => {
    try {
        const id = idSchema.safeParse(req.params.id);
        const parsed = activoSchema.safeParse(req.body);
        if (!id.success || !parsed.success) {
            res.status(400).json({ error: "Datos inválidos" });
            return;
        }
        const a = await establecerActivoArchivo(id.data, parsed.data.activo, req.user?.username ?? null);
        await auditar(req, parsed.data.activo ? "promo_reanudada" : "promo_pausada", { orden: a.orden });
        res.json(await respuestaCarrusel());
    } catch (err) {
        responderError(err, res, next);
    }
});

// DELETE /api/promo/archivos/:id — la quita de la lista (archivo incluido).
promoRouter.delete("/archivos/:id", requireAuth, async (req, res, next) => {
    try {
        const id = idSchema.safeParse(req.params.id);
        if (!id.success) {
            res.status(400).json({ error: "Datos inválidos" });
            return;
        }
        const borrada = await eliminarArchivo(id.data);
        await auditar(req, "promo_eliminada", { orden: borrada.orden, tipo: borrada.tipo });
        res.json(await respuestaCarrusel());
    } catch (err) {
        responderError(err, res, next);
    }
});

// POST /api/promo/archivos/:id/original — vuelve al archivo tal como se subió.
promoRouter.post("/archivos/:id/original", requireAuth, async (req, res, next) => {
    try {
        const id = idSchema.safeParse(req.params.id);
        if (!id.success) {
            res.status(400).json({ error: "Datos inválidos" });
            return;
        }
        const a = await usarOriginal(id.data);
        await auditar(req, "promo_original_restaurada", { orden: a.orden });
        res.json(await respuestaCarrusel());
    } catch (err) {
        responderError(err, res, next);
    }
});
