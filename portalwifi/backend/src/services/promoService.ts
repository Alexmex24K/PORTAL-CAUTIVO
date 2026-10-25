import fs from "fs";
import path from "path";
import { pool } from "../db/pool";
import { getSetting, setSetting } from "./settingsService";

export type TipoPromo = "imagen" | "gif" | "video";

export type EstadoOptimizacion = "optimizando" | "optimizada" | "sin_cambio" | "fallo" | "original";

// CARRUSEL DE PUBLICIDAD (1.35.0)
//
// Una lista de publicidades en orden. Cada vez que el portal muestra una, le
// toca a la siguiente: el turno es general para todo el local (secuencia
// promo_turno) y se gasta recién cuando la publicidad se muestra, al terminar
// el registro o la reconexión. Abrir el portal no gasta turno.
//
// Con 4 (A B C D): Ana ve A, Luis B, Ana se reconecta y ve C, Pedro D, Marta A.
//
// Las pausadas siguen en la lista pero no entran en el turno. El interruptor
// general ("Mostrar en el portal") vive en settings: con la lista vacía igual
// tiene que poder guardarse.

export interface PromoArchivoRow {
    id: string;
    orden: number;
    archivo: string;
    mime_type: string;
    tipo: TipoPromo;
    activo: boolean;
    updated_at: string;
    updated_by: string | null;
    bucle: boolean;
    archivo_original: string | null;
    mime_original: string | null;
    tipo_original: TipoPromo | null;
    bytes_original: string | null; // BIGINT llega como texto
    bytes_final: string | null;
    optimizacion: EstadoOptimizacion | null;
    optimizacion_detalle: string | null;
}

export const MAXIMO_PUBLICIDADES = 10;

const COLUMNAS = `id, orden, archivo, mime_type, tipo, activo, updated_at, updated_by, bucle, archivo_original,
                  mime_original, tipo_original, bytes_original, bytes_final, optimizacion, optimizacion_detalle`;

const CLAVE_ACTIVO = "promo_activo";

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

export class PromoError extends Error {}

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

export async function borrarArchivoSiExiste(nombre: string | null | undefined): Promise<void> {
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

// --- Interruptor general --------------------------------------------------

export async function carruselActivo(): Promise<boolean> {
    return (await getSetting(CLAVE_ACTIVO, "false")) === "true";
}

export async function establecerCarruselActivo(activo: boolean, userId: string | null): Promise<void> {
    await setSetting(CLAVE_ACTIVO, activo ? "true" : "false", userId);
}

// --- La lista -------------------------------------------------------------

export async function listarArchivos(): Promise<PromoArchivoRow[]> {
    const { rows } = await pool.query<PromoArchivoRow>(`SELECT ${COLUMNAS} FROM promo_archivos ORDER BY orden, created_at`);
    return rows;
}

export async function obtenerArchivo(id: string): Promise<PromoArchivoRow | null> {
    const { rows } = await pool.query<PromoArchivoRow>(`SELECT ${COLUMNAS} FROM promo_archivos WHERE id = $1`, [id]);
    return rows[0] ?? null;
}

// Se agrega al final de la lista, encendida. Se publica tal cual y queda
// "optimizando": la versión liviana la pone optimizarPromoService.
export async function agregarArchivo(
    archivo: string,
    mimeType: string,
    tipo: TipoPromo,
    updatedBy: string | null
): Promise<PromoArchivoRow> {
    let bytes: number | null = null;
    try {
        bytes = (await fs.promises.stat(rutaArchivo(archivo))).size;
    } catch {
        /* sin tamaño: el panel no lo muestra */
    }
    // shortcut: el tope se cuenta en la misma consulta, pero dos subidas en el
    // mismo instante podrían dejar 11; con un solo administrador no pasa.
    const { rows } = await pool.query<PromoArchivoRow>(
        `INSERT INTO promo_archivos (orden, archivo, mime_type, tipo, activo, updated_by, bytes_original, optimizacion)
         SELECT COALESCE(max(orden), 0) + 1, $1, $2, $3, true, $4, $5, 'optimizando'
           FROM promo_archivos
         HAVING count(*) < $6
         RETURNING ${COLUMNAS}`,
        [archivo, mimeType, tipo, updatedBy, bytes, MAXIMO_PUBLICIDADES]
    );
    if (rows.length === 0) {
        await borrarArchivoSiExiste(archivo);
        throw new PromoError(`Ya hay ${MAXIMO_PUBLICIDADES} publicidades. Quitá una para agregar otra.`);
    }
    return rows[0];
}

export async function establecerActivoArchivo(id: string, activo: boolean, updatedBy: string | null): Promise<PromoArchivoRow> {
    const { rows } = await pool.query<PromoArchivoRow>(
        `UPDATE promo_archivos SET activo = $2, updated_by = $3 WHERE id = $1 RETURNING ${COLUMNAS}`,
        [id, activo, updatedBy]
    );
    if (rows.length === 0) throw new PromoError("Esa publicidad ya no existe.");
    return rows[0];
}

// `ids` es la lista completa en el orden nuevo.
export async function reordenar(ids: string[]): Promise<void> {
    const actuales = await listarArchivos();
    const mismos = ids.length === actuales.length && actuales.every((a) => ids.includes(a.id));
    if (!mismos) throw new PromoError("La lista cambió mientras la ordenabas. Volvé a intentarlo.");
    await pool.query(
        `UPDATE promo_archivos a SET orden = n.orden
           FROM (SELECT UNNEST($1::uuid[]) AS id, generate_series(1, $2) AS orden) n
          WHERE a.id = n.id`,
        [ids, ids.length]
    );
}

export async function eliminarArchivo(id: string): Promise<PromoArchivoRow> {
    const { rows } = await pool.query<PromoArchivoRow>(`DELETE FROM promo_archivos WHERE id = $1 RETURNING ${COLUMNAS}`, [id]);
    const borrada = rows[0];
    if (!borrada) throw new PromoError("Esa publicidad ya no existe.");
    await borrarArchivoSiExiste(borrada.archivo);
    await borrarOriginalSiExiste(borrada.archivo_original);
    return borrada;
}

// --- El turno -------------------------------------------------------------

async function activasEnOrden(): Promise<PromoArchivoRow[]> {
    const { rows } = await pool.query<PromoArchivoRow>(
        `SELECT ${COLUMNAS} FROM promo_archivos WHERE activo ORDER BY orden, created_at`
    );
    return rows;
}

function deTurno(activas: PromoArchivoRow[], turno: number): PromoArchivoRow {
    return activas[(((turno - 1) % activas.length) + activas.length) % activas.length];
}

// La que toca AHORA, sin gastar el turno. La pide el portal al abrirse para
// ir bajándola mientras la persona llena el formulario.
export async function publicidadQueToca(): Promise<PromoArchivoRow | null> {
    if (!(await carruselActivo())) return null;
    const activas = await activasEnOrden();
    if (activas.length === 0) return null;
    const { rows } = await pool.query<{ last_value: string; is_called: boolean }>(
        "SELECT last_value, is_called FROM promo_turno"
    );
    const proximo = rows[0].is_called ? Number(rows[0].last_value) + 1 : Number(rows[0].last_value);
    return deTurno(activas, proximo);
}

// Gasta el turno: se llama cuando la publicidad se va a mostrar.
export async function siguienteTurno(): Promise<PromoArchivoRow | null> {
    if (!(await carruselActivo())) return null;
    const activas = await activasEnOrden();
    if (activas.length === 0) return null;
    const { rows } = await pool.query<{ turno: string }>("SELECT nextval('promo_turno') AS turno");
    return deTurno(activas, Number(rows[0].turno));
}

// URL pública del archivo (ver portal.routes.ts). Lleva el id y la fecha de
// actualización: el navegador puede cachearlo, y pide uno nuevo apenas se
// optimiza o se vuelve a la original.
export function urlArchivo(a: Pick<PromoArchivoRow, "id" | "updated_at">): string {
    return `/api/portal/promo/archivo/${a.id}?v=${new Date(a.updated_at).getTime()}`;
}
