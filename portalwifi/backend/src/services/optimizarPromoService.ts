import fs from "fs";
import path from "path";
import crypto from "crypto";
import { spawn } from "child_process";
import { pool } from "../db/pool";
import { logger } from "../config/logger";
import { crearNotificacion } from "./notificacionesService";
import { directorioOriginales, directorioSubidas, obtenerArchivo, rutaArchivo, rutaOriginal, type PromoArchivoRow } from "./promoService";

// COMPRESIÓN AUTOMÁTICA DE LA PUBLICIDAD (1.16.0)
//
// El 05-10-2026 el video de la publicidad pesaba 4 MB y, con el WiFi cargado,
// tardaba en arrancar. Comprimido a mano con estos mismos parámetros quedó en
// 1,46 MB sin diferencia a la vista (SSIM 0,98). Esto lo hace solo con todo lo
// que se sube:
//
//   Video (MP4/MOV/WebM)  H.264 main, CRF 28, preset slow, lado corto ≤ 720
//                         (respeta lo vertical), sin audio (el portal lo
//                         reproduce mudo), yuv420p, faststart.
//   GIF                   NO se toca (1.16.1, decisión del usuario): pasarlo
//                         a video le pondría fondo negro a lo transparente.
//                         Se publica tal cual.
//   JPG                   ≤ 1080 px de ancho, calidad ~85.
//   PNG                   sin transparencia → JPG; con transparencia, PNG
//                         achicado (un JPG le pondría fondo negro).
//   WebP                  ≤ 1080 px de ancho, calidad 85.
//
// Reglas:
//   - Lo subido se publica en el acto (promoService.agregarArchivo): el portal
//     nunca se queda sin publicidad mientras se procesa.
//   - Desde la 1.35.0 (carrusel) cada publicidad se procesa por su id.
//   - Si el resultado no pesa menos, se deja lo subido ("sin_cambio").
//   - Lo subido se guarda en uploads/promo/originales/ para poder volver.
//   - Si ffmpeg falla, queda lo subido y un aviso en la campanita.
//   - Si mientras tanto esa publicidad se quitó, el resultado se descarta.
//
// Corre con prioridad baja (nice) para no quitarle CPU al portal: el
// servidor es viejo (sin AVX) y codificar 10 s de video lleva medio minuto.

const LIMITE_VIDEO_MS = 5 * 60_000;
const LIMITE_IMAGEN_MS = 60_000;

// Lado corto ≤ 720 y dimensiones pares (yuv420p las exige).
const ESCALA_VIDEO =
    "scale='if(gte(iw,ih),-2,trunc(min(iw,720)/2)*2)':'if(gte(iw,ih),trunc(min(ih,720)/2)*2,-2)'";
const ESCALA_IMAGEN = "scale='min(iw,1080)':-2";

interface Plan {
    salida: string;
    mime: string;
    tipo: "imagen" | "video";
    bucle: boolean;
    args: string[];
    limiteMs: number;
}

function correr(programa: string, args: string[], limiteMs: number): Promise<{ codigo: number | null; error: string }> {
    return new Promise((resolve) => {
        const hijo = spawn("nice", ["-n", "10", programa, ...args], { stdio: ["ignore", "pipe", "pipe"] });
        let error = "";
        let salida = "";
        hijo.stdout.on("data", (d) => (salida += d));
        hijo.stderr.on("data", (d) => {
            error += d;
            if (error.length > 8000) error = error.slice(-8000);
        });
        const reloj = setTimeout(() => hijo.kill("SIGKILL"), limiteMs);
        hijo.on("error", (e) => {
            clearTimeout(reloj);
            resolve({ codigo: -1, error: e.message });
        });
        hijo.on("close", (codigo) => {
            clearTimeout(reloj);
            resolve({ codigo, error: codigo === 0 ? salida : error });
        });
    });
}

// ¿El PNG tiene transparencia? pal8 puede tenerla (tRNS): se la trata como sí.
async function tieneTransparencia(ruta: string): Promise<boolean> {
    const r = await correr(
        "ffprobe",
        ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=pix_fmt", "-of", "csv=p=0", ruta],
        20_000
    );
    const fmt = r.codigo === 0 ? r.error.trim() : "";
    // Sin dato, se asume que sí: mejor un PNG un poco más pesado que una
    // imagen con fondo negro donde tenía que ser transparente.
    return !fmt || /rgba|bgra|argb|abgr|ya8|ya16|yuva|pal8/.test(fmt);
}

async function planPara(mime: string, entrada: string): Promise<Plan | null> {
    const nombre = (ext: string) => path.join(directorioSubidas(), `${crypto.randomUUID()}${ext}`);
    const base = ["-y", "-hide_banner", "-loglevel", "error", "-i", entrada];

    // Los GIF se publican tal cual (ver arriba).
    if (mime === "image/gif") return null;

    if (mime.startsWith("video/")) {
        const salida = nombre(".mp4");
        return {
            salida,
            mime: "video/mp4",
            tipo: "video",
            bucle: false,
            limiteMs: LIMITE_VIDEO_MS,
            args: [
                ...base,
                "-map", "0:v:0",
                "-an",
                "-vf", ESCALA_VIDEO,
                "-c:v", "libx264",
                "-profile:v", "main",
                "-preset", "slow",
                "-crf", "28",
                "-pix_fmt", "yuv420p",
                "-movflags", "+faststart",
                salida,
            ],
        };
    }
    if (mime === "image/jpeg" || (mime === "image/png" && !(await tieneTransparencia(entrada)))) {
        const salida = nombre(".jpg");
        return {
            salida,
            mime: "image/jpeg",
            tipo: "imagen",
            bucle: false,
            limiteMs: LIMITE_IMAGEN_MS,
            // -q:v 3 en la escala de ffmpeg equivale a una calidad JPEG de ~85-90.
            args: [...base, "-vf", ESCALA_IMAGEN, "-q:v", "3", "-pix_fmt", "yuvj420p", "-frames:v", "1", salida],
        };
    }
    if (mime === "image/png") {
        const salida = nombre(".png");
        return {
            salida,
            mime: "image/png",
            tipo: "imagen",
            bucle: false,
            limiteMs: LIMITE_IMAGEN_MS,
            args: [...base, "-vf", ESCALA_IMAGEN, "-compression_level", "9", "-frames:v", "1", salida],
        };
    }
    if (mime === "image/webp") {
        const salida = nombre(".webp");
        return {
            salida,
            mime: "image/webp",
            tipo: "imagen",
            bucle: false,
            limiteMs: LIMITE_IMAGEN_MS,
            args: [...base, "-vf", ESCALA_IMAGEN, "-c:v", "libwebp", "-quality", "85", "-frames:v", "1", salida],
        };
    }
    return null;
}

async function marcar(id: string, archivo: string, estado: PromoArchivoRow["optimizacion"], detalle: string | null, bytesFinal: number | null) {
    await pool.query(
        `UPDATE promo_archivos SET optimizacion = $3, optimizacion_detalle = $4, bytes_final = $5
          WHERE id = $1 AND archivo = $2`,
        [id, archivo, estado, detalle, bytesFinal]
    );
}

async function optimizar(id: string, archivo: string): Promise<void> {
    const promo = await obtenerArchivo(id);
    if (!promo || promo.archivo !== archivo) return; // se quitó o ya cambió
    const entrada = rutaArchivo(archivo);
    const antes = (await fs.promises.stat(entrada)).size;

    const plan = await planPara(promo.mime_type, entrada);
    if (!plan) {
        await marcar(
            id,
            archivo,
            "sin_cambio",
            promo.mime_type === "image/gif" ? "Los GIF se publican tal cual, sin comprimir." : "Formato sin optimización.",
            antes
        );
        return;
    }

    const t = Date.now();
    const r = await correr("ffmpeg", plan.args, plan.limiteMs);
    if (r.codigo !== 0) {
        await fs.promises.rm(plan.salida, { force: true });
        const motivo = r.codigo === null ? "tardó demasiado" : r.error.split("\n").filter(Boolean).slice(-1)[0] ?? "error";
        logger.warn({ archivo, motivo }, "No se pudo optimizar la publicidad; queda la original");
        await marcar(id, archivo, "fallo", motivo.slice(0, 300), antes);
        await crearNotificacion({
            tipo: "promo_no_optimizada",
            titulo: "La publicidad no se pudo optimizar",
            mensaje:
                "Se está mostrando el archivo tal como se subió, así que funciona igual, pero pesa más y puede tardar en cargar en el portal.",
        });
        return;
    }

    const despues = (await fs.promises.stat(plan.salida)).size;
    if (despues >= antes) {
        await fs.promises.rm(plan.salida, { force: true });
        await marcar(id, archivo, "sin_cambio", "Ya era liviano: se dejó como se subió.", antes);
        logger.info({ archivo, antes, despues }, "Publicidad: la versión optimizada no pesaba menos; queda la original");
        return;
    }

    // Se cambia sólo si la publicidad sigue ahí con el mismo archivo.
    const nuevo = path.basename(plan.salida);
    const { rowCount } = await pool.query(
        `UPDATE promo_archivos SET archivo = $2, mime_type = $3, tipo = $4, bucle = $5,
                archivo_original = $1, mime_original = mime_type, tipo_original = tipo,
                bytes_final = $6, optimizacion = 'optimizada', optimizacion_detalle = NULL, updated_at = now()
          WHERE id = $7 AND archivo = $1`,
        [archivo, nuevo, plan.mime, plan.tipo, plan.bucle, despues, id]
    );
    if (!rowCount) {
        await fs.promises.rm(plan.salida, { force: true });
        return;
    }
    directorioOriginales();
    await fs.promises.rename(entrada, rutaOriginal(archivo));
    // Las vistas de Estadísticas se cuentan por archivo: es la misma publicidad.
    await pool.query("UPDATE promo_vistas SET archivo = $2 WHERE archivo = $1", [archivo, nuevo]);
    logger.info(
        { archivo, nuevo, antes, despues, segundos: Math.round((Date.now() - t) / 1000) },
        "Publicidad optimizada"
    );
}

// De a una: dos subidas seguidas no corren dos ffmpeg a la vez.
let cola: Promise<void> = Promise.resolve();

export function optimizarEnSegundoPlano(id: string, archivo: string): void {
    cola = cola
        .then(() => optimizar(id, archivo))
        .catch(async (err) => {
            logger.error({ err, id, archivo }, "Error optimizando la publicidad");
            await marcar(id, archivo, "fallo", "Error inesperado.", null).catch(() => undefined);
        });
}

// Al arrancar: si el backend se reinició a mitad de una optimización, se
// retoman todas las que quedaron a medias.
export async function retomarOptimizacionPendiente(): Promise<void> {
    try {
        const { rows } = await pool.query<{ id: string; archivo: string }>(
            "SELECT id, archivo FROM promo_archivos WHERE optimizacion = 'optimizando' ORDER BY orden"
        );
        for (const r of rows) optimizarEnSegundoPlano(r.id, r.archivo);
    } catch (err) {
        logger.warn({ err }, "No se pudo revisar si había una optimización pendiente");
    }
}

// Volver al archivo tal como se subió (botón del panel).
export async function usarOriginal(id: string): Promise<PromoArchivoRow> {
    const promo = await obtenerArchivo(id);
    if (!promo?.archivo_original) throw new Error("No hay un original guardado");
    const optimizado = promo.archivo;
    await fs.promises.rename(rutaOriginal(promo.archivo_original), rutaArchivo(promo.archivo_original));
    await pool.query(
        `UPDATE promo_archivos SET archivo = archivo_original, mime_type = mime_original, tipo = tipo_original, bucle = false,
                archivo_original = NULL, mime_original = NULL, tipo_original = NULL,
                bytes_final = bytes_original, optimizacion = 'original', updated_at = now()
          WHERE id = $1`,
        [id]
    );
    await pool.query("UPDATE promo_vistas SET archivo = $2 WHERE archivo = $1", [optimizado, promo.archivo_original]);
    await fs.promises.rm(rutaArchivo(optimizado), { force: true });
    return (await obtenerArchivo(id))!;
}
