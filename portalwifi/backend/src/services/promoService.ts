import fs from "fs";
import path from "path";
import { pool } from "../db/pool";

export type TipoPromo = "imagen" | "gif" | "video";

export type EstadoOptimizacion = "optimizando" | "optimizada" | "sin_cambio" | "fallo" | "original";

export interface PromoRow {
    archivo: string;
    mime_type: string;
    tipo: TipoPromo;
    activo: boolean;
    updated_at: string;
    updated_by: string | null;
    // Desde la 1.16.0 (ver optimizarPromoService.ts).
    bucle: boolean;
    archivo_original: string | null;
    mime_original: string | null;
    tipo_original: TipoPromo | null;
    bytes_original: string | null; // BIGINT llega como texto
    bytes_final: string | null;
    optimizacion: EstadoOptimizacion | null;
    optimizacion_detalle: string | null;
}

const COLUMNAS = `archivo, mime_type, tipo, activo, updated_at, updated_by, bucle, archivo_original, mime_original,
                  tipo_original, bytes_original, bytes_final, optimizacion, optimizacion_detalle`;

// Directorio persistente (volumen `promo_uploads` en docker-compose.yml). Se
// crea al vuelo porque en un contenedor recién levantado el volumen puede
// estar vacío.
const UPLOAD_DIR = path.join(process.cwd(), "uploads", "promo");

const MIME_A_TIPO: Record<string, TipoPromo> = {
    // Sin "image/gif": desde la 1.16.2 los GIF no se aceptan (decisión del
    // usuario). Una publicidad GIF que ya estuviera cargada se sigue sirviendo:
    // el tipo "gif" queda en la base.
    "image/jpeg": "imagen",
    "image/png": "imagen",
    "image/webp": "imagen",
    "video/mp4": "video",
    "video/webm": "video",
    "video/quicktime": "video",
};

const MIME_A_EXTENSION: Record<string, string> = {
    "image/gif": ".gif",
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "video/mp4": ".mp4",
    "video/webm": ".webm",
    "video/quicktime": ".mov",
};

export function tipoDesdeMime(mime: string): TipoPromo | null {
    return MIME_A_TIPO[mime] ?? null;
}

export function extensionDesdeMime(mime: string): string {
    return MIME_A_EXTENSION[mime] ?? "";
}

export function directorioSubidas(): string {
    fs.mkdirSync(UPLOAD_DIR, { recursive: true });
    return UPLOAD_DIR;
}

export function rutaArchivo(nombre: string): string {
    return path.join(UPLOAD_DIR, nombre);
}

// Los originales de lo que se optimizó, por si hay que volver a ellos. Mismo
// volumen que las subidas, así sobreviven a reinicios y actualizaciones.
export function rutaOriginal(nombre: string): string {
    return path.join(UPLOAD_DIR, "originales", nombre);
}

export function directorioOriginales(): string {
    const dir = path.join(UPLOAD_DIR, "originales");
    fs.mkdirSync(dir, { recursive: true });
    return dir;
}

async function borrarArchivoSiExiste(nombre: string | null | undefined): Promise<void> {
    if (!nombre) return;
    try {
        await fs.promises.rm(rutaArchivo(nombre), { force: true });
    } catch {
        // No debe tumbar el flujo principal por un archivo que no se pudo borrar.
    }
}

async function borrarOriginalSiExiste(nombre: string | null | undefined): Promise<void> {
    if (!nombre) return;
    try {
        await fs.promises.rm(rutaOriginal(nombre), { force: true });
    } catch {
        /* idem */
    }
}

export async function obtenerPromo(): Promise<PromoRow | null> {
    const { rows } = await pool.query<PromoRow>(
        `SELECT ${COLUMNAS} FROM promo WHERE id = 1`
    );
    return rows[0] ?? null;
}

// Reemplaza el archivo actual (si había uno) por el recién subido. El estado
// "activo" se conserva tal cual estaba — subir un archivo nuevo no lo pone en
// vivo automáticamente ni lo apaga si ya estaba activo.
export async function guardarPromo(
    archivo: string,
    mimeType: string,
    tipo: TipoPromo,
    updatedBy: string | null
): Promise<PromoRow> {
    const anterior = await obtenerPromo();
    await borrarArchivoSiExiste(anterior?.archivo);
    await borrarOriginalSiExiste(anterior?.archivo_original);

    const activo = anterior?.activo ?? false;
    let bytes: number | null = null;
    try {
        bytes = (await fs.promises.stat(rutaArchivo(archivo))).size;
    } catch {
        /* sin tamaño: el panel no lo muestra */
    }

    // Se publica tal cual y queda "optimizando": la versión liviana la pone
    // optimizarPromoService cuando termina. Nunca hay un momento sin archivo.
    const { rows } = await pool.query<PromoRow>(
        `INSERT INTO promo (id, archivo, mime_type, tipo, activo, updated_by, updated_at,
                            bucle, archivo_original, mime_original, tipo_original,
                            bytes_original, bytes_final, optimizacion, optimizacion_detalle)
         VALUES (1, $1, $2, $3, $4, $5, now(), false, NULL, NULL, NULL, $6, NULL, 'optimizando', NULL)
         ON CONFLICT (id) DO UPDATE SET
             archivo = $1, mime_type = $2, tipo = $3, activo = $4, updated_by = $5, updated_at = now(),
             bucle = false, archivo_original = NULL, mime_original = NULL, tipo_original = NULL,
             bytes_original = $6, bytes_final = NULL, optimizacion = 'optimizando', optimizacion_detalle = NULL
         RETURNING ${COLUMNAS}`,
        [archivo, mimeType, tipo, activo, updatedBy, bytes]
    );
    return rows[0];
}

export async function establecerActivo(activo: boolean, updatedBy: string | null): Promise<PromoRow> {
    const { rows } = await pool.query<PromoRow>(
        `UPDATE promo SET activo = $1, updated_by = $2, updated_at = now()
         WHERE id = 1
         RETURNING ${COLUMNAS}`,
        [activo, updatedBy]
    );
    if (rows.length === 0) {
        throw new Error("Todavía no se cargó ninguna promoción");
    }
    return rows[0];
}

export async function eliminarPromo(): Promise<void> {
    const actual = await obtenerPromo();
    await borrarArchivoSiExiste(actual?.archivo);
    await borrarOriginalSiExiste(actual?.archivo_original);
    await pool.query("DELETE FROM promo WHERE id = 1");
}

// URL pública que sirve el archivo (ver portal.routes.ts). El cache-buster es
// la fecha de actualización, no Date.now(): así el navegador SÍ puede
// cachear el archivo entre pedidos mientras no cambie, pero pide uno nuevo
// apenas se reemplaza.
export function urlPromoPublica(promo: PromoRow | null): string | null {
    if (!promo?.archivo) return null;
    return `/api/portal/promo/archivo?v=${new Date(promo.updated_at).getTime()}`;
}
