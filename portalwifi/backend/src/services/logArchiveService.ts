import fs from "fs";
import path from "path";
import crypto from "crypto";
import AdmZip from "adm-zip";
import { pool, withTransaction } from "../db/pool";
import { logger } from "../config/logger";
import { getSetting } from "./settingsService";
import { obtenerLogsParaArchivar, type EntradaLog } from "./logsService";
import { crearNotificacion } from "./notificacionesService";

// Cada cuánto se depura. El reloj arranca el día que se instaló el sistema.
const ANIOS_ENTRE_DEPURACIONES = 2;

// Carpeta "Logs" del equipo. Dentro del contenedor es esta ruta; en el
// docker-compose está montada contra ./Logs del servidor, así que el
// administrador la abre como una carpeta normal.
const DIRECTORIO_ARCHIVOS = path.join(process.cwd(), "logs-archivados");

// Cuántas veces se reintenta generar el ZIP si alguna verificación falla.
const INTENTOS_MAXIMOS = 3;

const NOMBRE_TXT = "registro-de-actividad.txt";

export interface ArchivoDeLogs {
    id: string;
    rango: string;
    archivo: string;
    ruta: string;
    periodo_desde: string;
    periodo_hasta: string;
    registros: number;
    bytes: number;
    checksum: string;
    created_at: string;
}

class VerificacionFallida extends Error {}

function sha256(datos: Buffer | string): string {
    return crypto.createHash("sha256").update(datos).digest("hex");
}

export function rutaCarpetaLogs(): string {
    fs.mkdirSync(DIRECTORIO_ARCHIVOS, { recursive: true });
    return DIRECTORIO_ARCHIVOS;
}

// Ruta "linda" para mostrarle al usuario: la de su equipo, no la de adentro
// del contenedor. Se puede fijar con LOGS_RUTA_VISIBLE.
function rutaVisible(nombreArchivo: string): string {
    const base = process.env.LOGS_RUTA_VISIBLE ?? "<carpeta del sistema>/Logs";
    return `${base}/${nombreArchivo}`;
}

// ---------------------------------------------------------------------------
// Período a depurar
// ---------------------------------------------------------------------------

async function fechaDeInstalacion(): Promise<Date> {
    const valor = await getSetting("sistema_instalado_at", new Date().toISOString());
    return new Date(valor);
}

// El registro más viejo que hay en el sistema, mirando las dos fuentes que
// alimentan la pantalla de logs.
async function fechaDelLogMasViejo(): Promise<Date | null> {
    const { rows } = await pool.query<{ mas_viejo: string | null }>(
        `SELECT LEAST(
                    (SELECT MIN(created_at) FROM audit_log),
                    (SELECT MIN(started_at) FROM wifi_sessions)
                ) AS mas_viejo`
    );
    return rows[0]?.mas_viejo ? new Date(rows[0].mas_viejo) : null;
}

// El período arranca donde terminó la depuración anterior. La primera vez
// arranca en el registro más viejo que exista, no en la fecha de instalación:
// si el sistema ya venía funcionando cuando se agregó esta función (o si la
// fecha de instalación se registró después), todo lo anterior quedaría fuera
// de cualquier período y no se archivaría nunca.
async function inicioDelProximoPeriodo(): Promise<Date> {
    const { rows } = await pool.query<{ periodo_hasta: string }>(
        "SELECT periodo_hasta FROM log_archives ORDER BY periodo_hasta DESC LIMIT 1"
    );
    if (rows[0]) {
        return new Date(rows[0].periodo_hasta);
    }

    const instalacion = await fechaDeInstalacion();
    const masViejo = await fechaDelLogMasViejo();
    if (!masViejo) {
        return instalacion;
    }
    return masViejo.getTime() < instalacion.getTime() ? masViejo : instalacion;
}

function sumarAnios(fecha: Date, anios: number): Date {
    const resultado = new Date(fecha);
    resultado.setFullYear(resultado.getFullYear() + anios);
    return resultado;
}

// ---------------------------------------------------------------------------
// Texto del archivo (tiene que leerse cómodo en el Bloc de notas)
// ---------------------------------------------------------------------------

// Cada registro se separa con esta línea: además de ordenar visualmente, es lo
// que permite contarlos de nuevo al verificar.
const SEPARADOR = "-".repeat(70);

function componerTexto(logs: EntradaLog[], desde: Date, hasta: Date): string {
    const lineas: string[] = [];
    lineas.push("Registro de actividad archivado");
    lineas.push(`Período: ${desde.toLocaleString("es-VE")}  a  ${hasta.toLocaleString("es-VE")}`);
    lineas.push(`Generado: ${new Date().toLocaleString("es-VE")}`);
    lineas.push(`Total de registros: ${logs.length}`);
    lineas.push("=".repeat(70));
    lineas.push("");

    for (const l of logs) {
        lineas.push(`Fecha:       ${new Date(l.fecha).toLocaleString("es-VE")}`);
        lineas.push(`Origen:      ${l.origen === "admin" ? "Administración" : "Cliente"}`);
        lineas.push(`Acción:      ${l.accion}`);
        lineas.push(`Responsable: ${l.actor ?? "—"}`);
        lineas.push(`Detalle:     ${l.detalle ?? "—"}`);
        lineas.push(`IP:          ${l.ip ?? "—"}`);
        lineas.push(SEPARADOR);
    }

    if (logs.length === 0) {
        lineas.push("(no hubo actividad registrada en este período)");
    }

    // CRLF para que el Bloc de notas de Windows lo muestre con saltos de línea.
    return lineas.join("\r\n");
}

function contarRegistrosEnTexto(texto: string): number {
    return texto.split("\r\n").filter((l) => l === SEPARADOR).length;
}

// ---------------------------------------------------------------------------
// Generación verificada del ZIP
//
// Cinco controles, como se pidió: 2 antes de generarlo, 1 mientras se genera y
// 2 después. Si alguno falla se borra el ZIP defectuoso y se reintenta desde
// cero. Los logs solo se borran de la base cuando los cinco pasaron.
// ---------------------------------------------------------------------------

interface ResultadoGeneracion {
    ruta: string;
    nombreArchivo: string;
    bytes: number;
    checksum: string;
    registros: number;
}

function generarZipVerificado(
    logs: EntradaLog[],
    esperadosEnBase: number,
    desde: Date,
    hasta: Date,
    rango: string
): ResultadoGeneracion {
    const carpeta = rutaCarpetaLogs();
    const nombreArchivo = `logs-${rango}.zip`;
    const rutaZip = path.join(carpeta, nombreArchivo);

    // Un ZIP con este nombre que ya exista ANTES de empezar es el rastro de
    // una depuración que se cortó por la mitad (por ejemplo, el servidor se
    // apagó justo después de borrar los logs). Puede ser la única copia que
    // queda de esos registros, así que no se pisa: se aparta con otro nombre.
    // Perder eso significaría perder los logs para siempre.
    if (fs.existsSync(rutaZip)) {
        const marca = new Date().toISOString().replace(/[:.]/g, "-");
        const rutaHuerfano = path.join(carpeta, `logs-${rango}.huerfano-${marca}.zip`);
        try {
            fs.chmodSync(rutaZip, 0o600);
            fs.renameSync(rutaZip, rutaHuerfano);
            fs.chmodSync(rutaHuerfano, 0o444);
            logger.warn(
                { anterior: nombreArchivo, guardadoComo: path.basename(rutaHuerfano) },
                "Ya había un ZIP de este período sin registrar: se conservó aparte en vez de pisarlo"
            );
        } catch (err) {
            logger.error({ err }, "No se pudo apartar el ZIP anterior; se aborta para no perderlo");
            throw err;
        }
    }

    for (let intento = 1; intento <= INTENTOS_MAXIMOS; intento++) {
        try {
            // --- Verificación 1 (antes): lo que se va a archivar es
            // exactamente lo que se va a borrar de la base ---
            const esperados = logs.length;
            if (esperados !== esperadosEnBase) {
                throw new VerificacionFallida(
                    `Se van a borrar ${esperadosEnBase} registros pero solo se juntaron ${esperados} para archivar`
                );
            }

            const texto = componerTexto(logs, desde, hasta);
            const textoBuffer = Buffer.from(texto, "utf8");
            const checksumTexto = sha256(textoBuffer);

            // --- Verificación 2 (antes): el texto contiene exactamente esos registros ---
            const enTexto = contarRegistrosEnTexto(texto);
            if (enTexto !== esperados) {
                throw new VerificacionFallida(
                    `El texto quedó con ${enTexto} registros y la base tiene ${esperados}`
                );
            }

            // Un ZIP viejo del mismo rango se borra antes de escribir: si no,
            // un intento fallido anterior podría quedar mezclado.
            if (fs.existsSync(rutaZip)) {
                fs.chmodSync(rutaZip, 0o600);
                fs.rmSync(rutaZip, { force: true });
            }

            const zip = new AdmZip();
            zip.addFile(NOMBRE_TXT, textoBuffer);
            zip.writeZip(rutaZip);

            // --- Verificación 3 (durante): el archivo quedó escrito y no vacío ---
            if (!fs.existsSync(rutaZip)) {
                throw new VerificacionFallida("El ZIP no llegó a crearse en el disco");
            }
            const bytes = fs.statSync(rutaZip).size;
            if (bytes === 0) {
                throw new VerificacionFallida("El ZIP quedó vacío");
            }

            // --- Verificación 4 (después): se reabre y el contenido coincide ---
            const zipLeido = new AdmZip(rutaZip);
            const entrada = zipLeido.getEntry(NOMBRE_TXT);
            if (!entrada) {
                throw new VerificacionFallida(`El ZIP no contiene ${NOMBRE_TXT}`);
            }
            const contenidoLeido = zipLeido.readFile(entrada);
            if (!contenidoLeido || sha256(contenidoLeido) !== checksumTexto) {
                throw new VerificacionFallida("El contenido del ZIP no coincide con lo que se generó");
            }
            if (contarRegistrosEnTexto(contenidoLeido.toString("utf8")) !== esperados) {
                throw new VerificacionFallida("Al releer el ZIP la cantidad de registros no coincide");
            }

            // --- Verificación 5 (después): el ZIP en disco es legible y estable ---
            const zipEnDisco = fs.readFileSync(rutaZip);
            if (zipEnDisco.length !== bytes) {
                throw new VerificacionFallida("El tamaño del ZIP cambió entre la escritura y la lectura");
            }
            const checksumZip = sha256(zipEnDisco);

            // Recién ahora se deja de solo lectura. Se hace al final para no
            // pelear con los reintentos.
            fs.chmodSync(rutaZip, 0o444);

            logger.info(
                { archivo: nombreArchivo, registros: esperados, bytes, intento },
                "ZIP de logs generado y verificado (5/5)"
            );

            return { ruta: rutaZip, nombreArchivo, bytes, checksum: checksumZip, registros: esperados };
        } catch (err) {
            logger.error(
                { err, intento, archivo: nombreArchivo },
                "Falló una verificación del ZIP de logs; se borra y se reintenta"
            );
            try {
                if (fs.existsSync(rutaZip)) {
                    fs.chmodSync(rutaZip, 0o600);
                    fs.rmSync(rutaZip, { force: true });
                }
            } catch (errBorrado) {
                logger.error({ errBorrado }, "No se pudo borrar el ZIP defectuoso");
            }

            if (intento === INTENTOS_MAXIMOS) {
                throw err;
            }
        }
    }

    // Inalcanzable: el bucle o devuelve o lanza.
    throw new Error("No se pudo generar el ZIP de logs");
}

// ---------------------------------------------------------------------------
// Depuración completa
// ---------------------------------------------------------------------------

// Borra los logs del período y registra el archivo EN LA MISMA TRANSACCIÓN.
//
// Tienen que ir juntos: si el servidor se corta entre una cosa y la otra, los
// logs quedarían borrados sin que exista el registro del ZIP que los guarda.
// La próxima depuración generaría un ZIP con el mismo nombre y pisaría al
// anterior, que para entonces era la única copia. Con la transacción, una
// caída deja todo como estaba y el ZIP suelto se descarta solo en el
// siguiente intento.
async function borrarYRegistrar(
    desde: Date,
    hasta: Date,
    rango: string,
    generado: ResultadoGeneracion
): Promise<ArchivoDeLogs> {
    return withTransaction(async (db) => {
        await db.query(`DELETE FROM audit_log WHERE created_at >= $1 AND created_at < $2`, [
            desde.toISOString(),
            hasta.toISOString(),
        ]);
        await db.query(`DELETE FROM wifi_sessions WHERE started_at >= $1 AND started_at < $2`, [
            desde.toISOString(),
            hasta.toISOString(),
        ]);

        const { rows } = await db.query<ArchivoDeLogs>(
            `INSERT INTO log_archives
                (rango, archivo, ruta, periodo_desde, periodo_hasta, registros, bytes, checksum)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             RETURNING *`,
            [
                rango,
                generado.nombreArchivo,
                rutaVisible(generado.nombreArchivo),
                desde.toISOString(),
                hasta.toISOString(),
                generado.registros,
                generado.bytes,
                generado.checksum,
            ]
        );
        return rows[0];
    });
}

async function avisarDepuracion(archivo: ArchivoDeLogs): Promise<void> {
    // Aviso normal: se quita en cuanto el administrador lo ve (desde la
    // versión 1.10.0; antes quedaba hasta la depuración siguiente). El archivo
    // sigue figurando en la página de Logs.
    await crearNotificacion({
        tipo: "logs_depurados",
        titulo: `Logs archivados (${archivo.rango})`,
        mensaje:
            `Se archivaron ${archivo.registros} registros del período ${archivo.rango} y se quitaron del sistema. ` +
            `El archivo quedó guardado en: ${archivo.ruta}`,
    });
}

// Hace la depuración de un período concreto. Devuelve null si no había nada
// que archivar todavía.
export async function depurarLogs(desde: Date, hasta: Date): Promise<ArchivoDeLogs> {
    const rango = `${desde.getFullYear()}-${hasta.getFullYear()}`;

    // Cuántas filas se van a borrar realmente. El ZIP tiene que contener
    // exactamente esa cantidad; si no, la verificación 1 aborta.
    const { rows: conteo } = await pool.query<{ total: string }>(
        `SELECT (
             (SELECT count(*) FROM audit_log WHERE created_at >= $1 AND created_at < $2)
           + (SELECT count(*) FROM wifi_sessions WHERE started_at >= $1 AND started_at < $2)
         ) AS total`,
        [desde.toISOString(), hasta.toISOString()]
    );
    const esperadosEnBase = Number(conteo[0]?.total ?? 0);

    const logs = await obtenerLogsParaArchivar(desde.toISOString(), hasta.toISOString());

    const generado = generarZipVerificado(logs, esperadosEnBase, desde, hasta, rango);

    // Las cinco verificaciones pasaron: recién ahora se sacan de la base, y
    // el borrado va junto con el registro del archivo en una sola transacción.
    const archivo = await borrarYRegistrar(desde, hasta, rango, generado);

    await avisarDepuracion(archivo);

    logger.info(
        { rango, registros: generado.registros, ruta: archivo.ruta },
        "Depuración de logs completada: los registros ya no están en el sistema"
    );

    return archivo;
}

// Lo llama el scheduler: depura solo si ya pasaron los 2 años del período.
export async function depurarLogsSiCorresponde(): Promise<ArchivoDeLogs | null> {
    const desde = await inicioDelProximoPeriodo();
    const hasta = sumarAnios(desde, ANIOS_ENTRE_DEPURACIONES);

    if (Date.now() < hasta.getTime()) {
        return null;
    }

    return depurarLogs(desde, hasta);
}

export async function listarArchivosDeLogs(): Promise<ArchivoDeLogs[]> {
    const { rows } = await pool.query<ArchivoDeLogs>(
        "SELECT * FROM log_archives ORDER BY periodo_hasta DESC"
    );
    return rows;
}

export async function proximaDepuracion(): Promise<{ desde: string; hasta: string }> {
    const desde = await inicioDelProximoPeriodo();
    return { desde: desde.toISOString(), hasta: sumarAnios(desde, ANIOS_ENTRE_DEPURACIONES).toISOString() };
}
