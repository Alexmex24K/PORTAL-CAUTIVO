import { createHash } from "crypto";
import fs from "fs/promises";
import path from "path";
import { pool } from "../db/pool";
import { logger } from "../config/logger";
import { generarRespaldo, validarRespaldo, RespaldoFallidoError, type Comprobacion } from "./respaldoService";
import { getSetting, setSetting } from "./settingsService";
import { crearNotificacion, resolverNotificaciones } from "./notificacionesService";

// COPIA DE SEGURIDAD AUTOMÁTICA
//
// Cada 4 horas se genera un respaldo solo. El administrador enciende el
// interruptor una vez y se olvida.
//
// DÓNDE CAEN LOS ARCHIVOS
// -----------------------
// En la carpeta "Respaldos" del equipo, igual que los ZIP de logs depurados
// caen en "Logs". El backend corre dentro de un contenedor, así que sólo puede
// escribir en las carpetas que el equipo le comparte: por eso el administrador
// elige una SUBCARPETA de esa, y no una ruta cualquiera del disco. Poner
// "C:\OtroLado" no daría un error visible — escribiría dentro del contenedor y
// el archivo se perdería al reiniciarlo, que es la peor forma de fallar.
//
// QUÉ SE CONSERVA
// ---------------
//   - Del día en curso, las 6 del día (una cada 4 horas).
//   - De cada día anterior, sólo la última que se generó ese día.
//   - Nada de más de 14 días.
//
// Así siempre hay dos semanas de historia diaria sin que la carpeta crezca sin
// control.
//
// SI FALLA
// --------
// Se reintenta hasta 3 veces. Si las 3 fallan se DETIENE —no se vuelve a
// intentar cada 4 horas— y se avisa por la campanita. Detenerse es a propósito:
// si el disco se llenó o la carpeta se desconectó, reintentar cada 4 horas sólo
// llena la pantalla de avisos iguales sin arreglar nada. Vuelve a andar cuando
// el administrador apaga y enciende el interruptor.

const CADA_4_HORAS_MS = 4 * 60 * 60 * 1000;
const INTENTOS = 3;
const DIAS_QUE_SE_CONSERVAN = 14;

// La carpeta compartida con el equipo. Mismo arreglo que usa la depuración de
// logs con "logs-archivados".
const RAIZ = path.join(process.cwd(), "respaldos");

// Lo que se le muestra al administrador: la ruta del EQUIPO, no la de adentro
// del contenedor, que no le sirve para encontrar el archivo.
function rutaVisible(carpeta: string): string {
    const base = process.env.RESPALDOS_RUTA_VISIBLE ?? "<carpeta del sistema>/Respaldos";
    return carpeta ? `${base}/${carpeta}` : base;
}

// La subcarpeta que eligió el administrador, saneada.
//
// El ".." es lo que hay que atajar: "../../etc" se saldría de la carpeta
// compartida y escribiría en cualquier lado del contenedor. Se resuelve la ruta
// y se comprueba que siga estando dentro — es la única forma segura, porque
// buscar ".." en el texto se puede esquivar de varias maneras.
export function carpetaSegura(elegida: string): { relativa: string; absoluta: string } | null {
    const limpia = (elegida ?? "").trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    const absoluta = path.resolve(RAIZ, limpia);
    const dentro = absoluta === RAIZ || absoluta.startsWith(RAIZ + path.sep);
    return dentro ? { relativa: limpia, absoluta } : null;
}

// "respaldo_automatico" es un aviso normal (se quita al verlo);
// "respaldo_fallido" es grave: queda hasta que la copia vuelve a andar o
// alguien la marca como solucionada (ver notificacionesService).
async function notificar(tipo: string, titulo: string, mensaje: string): Promise<void> {
    await crearNotificacion({
        tipo,
        titulo,
        mensaje,
        gravedad: tipo === "respaldo_fallido" ? "grave" : "info",
    });
}

// El día LOCAL (America/Caracas), que es el que vive la gente. La base corre en
// UTC y su medianoche cae a las 20:00 de acá: usar su fecha partiría los días
// en el lugar equivocado y "el último del día" sería el de las 8 de la noche.
function diaLocal(fecha: Date): string {
    const y = fecha.getFullYear();
    const m = String(fecha.getMonth() + 1).padStart(2, "0");
    const d = String(fecha.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
}

// CÓMO SE LLAMAN LOS ARCHIVOS
//
//   14-09-2026-Diario(3).json   la tercera copia de ese día
//   14-09-2026-Sem(7).json      la que quedó como copia de ese día
//
// El número de "Diario" es cuál de las seis del día es: a las 6 de la mañana
// sale la (1), a las 10 la (2), y así. Sirve para ver de un vistazo si faltó
// alguna sin tener que mirar las horas.
//
// Al cerrar el día, la última que quedó se renombra a "Sem", y su número es el
// día de la semana: lunes 1, domingo 7. Así la carpeta se lee como una semana
// —Sem(1) a Sem(7)— en vez de como una lista de fechas sueltas.
//
// La extensión .json se conserva aunque no estaba en el pedido: sin ella
// Windows no sabe con qué abrir el archivo y no lo muestra como texto.
function fechaDDMMYYYY(fecha: Date): string {
    const d = String(fecha.getDate()).padStart(2, "0");
    const m = String(fecha.getMonth() + 1).padStart(2, "0");
    return `${d}-${m}-${fecha.getFullYear()}`;
}

// Lunes 1 … domingo 7. getDay() cuenta desde el domingo, así que se corre.
function diaDeLaSemana(fecha: Date): number {
    return ((fecha.getDay() + 6) % 7) + 1;
}

// Cuál de las del día es esta. Se cuenta lo que ya hay anotado de hoy: si un
// intento falló y se reintenta, el número no salta.
async function numeroDelDia(dia: string): Promise<number> {
    const { rows } = await pool.query<{ n: string }>(
        "SELECT count(*) AS n FROM respaldos_automaticos WHERE dia = $1::date",
        [dia]
    );
    return Number(rows[0]?.n ?? 0) + 1;
}

export interface ResultadoRespaldo {
    archivo: string;
    carpeta: string;
    rutaVisible: string;
    tamanoBytes: number;
    huella: string;
    intentos: number;
    comprobaciones: Comprobacion[];
}

// Genera UN respaldo y lo deja escrito y verificado en el disco.
//
// LAS CINCO COMPROBACIONES
// Las hace generarRespaldo(): dos antes de leer la base, una mientras arma los
// datos, y dos sobre el resultado. Las dos últimas se REHACEN acá sobre el
// archivo ya escrito, releyéndolo del disco, porque es lo único que responde la
// pregunta que importa: "el archivo que quedó guardado, ¿sirve?". Comprobarlo
// en memoria no dice nada de lo que llegó al disco.
//
// Si cualquiera de las cinco falla, el archivo a medias se borra y se vuelve a
// empezar.
async function intentarUnRespaldo(carpetaAbsoluta: string, carpetaRelativa: string): Promise<ResultadoRespaldo> {
    const verificado = await generarRespaldo();

    await fs.mkdir(carpetaAbsoluta, { recursive: true });

    const ahora = new Date();
    const archivo = `${fechaDDMMYYYY(ahora)}-Diario(${await numeroDelDia(diaLocal(ahora))}).json`;
    const destino = path.join(carpetaAbsoluta, archivo);

    await fs.writeFile(destino, verificado.contenido, "utf8");

    // Las dos "después" se reemplazan por las del archivo real.
    const comprobaciones = verificado.comprobaciones.filter((c) => c.etapa !== "despues");

    const enDisco = await fs.readFile(destino, "utf8");
    const huellaEnDisco = createHash("sha256").update(enDisco).digest("hex");

    // DESPUÉS 1: el archivo guardado se puede volver a leer y restaurar.
    let legible = true;
    let detalleLectura = "";
    try {
        validarRespaldo(JSON.parse(enDisco));
        detalleLectura = `Se releyó del disco entero y se puede restaurar (${huellaEnDisco.slice(0, 12)}…).`;
    } catch (err) {
        legible = false;
        detalleLectura = `El archivo guardado no se pudo releer: ${(err as Error).message}`;
    }
    comprobaciones.push({
        etapa: "despues",
        nombre: "El archivo guardado se puede restaurar",
        ok: legible,
        detalle: detalleLectura,
    });

    // DESPUÉS 2: llegó al disco entero, byte por byte.
    //
    // Atrapa el disco lleno, que deja el archivo cortado sin dar ningún error.
    const intacto = huellaEnDisco === verificado.huellaArchivo && enDisco.length === verificado.contenido.length;
    comprobaciones.push({
        etapa: "despues",
        nombre: "Llegó al disco entero",
        ok: intacto,
        detalle: intacto
            ? `Quedaron ${verificado.resumen.clientes} clientes, ${verificado.resumen.telefonos} teléfonos y ${verificado.resumen.anchoDeBanda} velocidades propias.`
            : "Lo que quedó en el disco no coincide con lo que se escribió: puede que no haya espacio.",
    });

    if (comprobaciones.some((c) => !c.ok)) {
        // El archivo a medias no se deja: parecería un respaldo bueno.
        await fs.rm(destino, { force: true });
        throw new RespaldoFallidoError(comprobaciones);
    }

    return {
        archivo,
        carpeta: carpetaRelativa,
        rutaVisible: rutaVisible(carpetaRelativa),
        tamanoBytes: Buffer.byteLength(enDisco, "utf8"),
        huella: huellaEnDisco,
        intentos: 1,
        comprobaciones,
    };
}

// Deja en la carpeta y en la tabla sólo lo que corresponde conservar.
//
// Los errores al borrar no se propagan: que sobre un archivo viejo es mucho
// menos grave que dar por fallado un respaldo que sí se generó bien.
async function aplicarRetencion(): Promise<number> {
    const hoy = diaLocal(new Date());

    const { rows: sobrantes } = await pool.query<{ id: string; archivo: string; carpeta: string }>(
        `SELECT id, archivo, carpeta FROM respaldos_automaticos
         WHERE
             -- De los días ya cerrados queda sólo el último de cada día.
             (dia < $1::date AND id NOT IN (
                 SELECT DISTINCT ON (dia) id FROM respaldos_automaticos
                 WHERE dia < $1::date
                 ORDER BY dia, creado_at DESC
             ))
             -- Y nada de más de dos semanas, ni siquiera el diario.
             OR dia < $1::date - $2::int`,
        [hoy, DIAS_QUE_SE_CONSERVAN]
    );

    for (const r of sobrantes) {
        const carpeta = carpetaSegura(r.carpeta);
        if (!carpeta) continue;
        try {
            await fs.rm(path.join(carpeta.absoluta, r.archivo), { force: true });
        } catch (err) {
            logger.warn({ err, archivo: r.archivo }, "No se pudo borrar una copia vieja");
        }
    }

    if (sobrantes.length > 0) {
        await pool.query("DELETE FROM respaldos_automaticos WHERE id = ANY($1::uuid[])", [
            sobrantes.map((r) => r.id),
        ]);
    }

    await pasarLasDelDiaCerradoASemana(hoy);

    return sobrantes.length;
}

// La que sobrevivió de un día ya cerrado deja de ser "la tercera de hoy" y pasa
// a ser "la del martes": se la renombra de Diario(n) a Sem(n).
//
// Se hace acá, después de borrar las otras, y no al generarla: mientras el día
// está abierto no se sabe cuál va a ser la última.
async function pasarLasDelDiaCerradoASemana(hoy: string): Promise<void> {
    const { rows } = await pool.query<{ id: string; archivo: string; carpeta: string; dia: string }>(
        `SELECT id, archivo, carpeta, to_char(dia, 'YYYY-MM-DD') AS dia
         FROM respaldos_automaticos
         WHERE dia < $1::date AND archivo LIKE '%-Diario(%'`,
        [hoy]
    );

    for (const r of rows) {
        const carpeta = carpetaSegura(r.carpeta);
        if (!carpeta) continue;

        // El día se arma a mano y no con new Date("2026-09-14"), que lo
        // interpreta en UTC y en Venezuela lo corre al día anterior.
        const [y, m, d] = r.dia.split("-").map(Number);
        const fecha = new Date(y, m - 1, d);
        const nuevo = `${fechaDDMMYYYY(fecha)}-Sem(${diaDeLaSemana(fecha)}).json`;
        if (nuevo === r.archivo) continue;

        try {
            await fs.rename(path.join(carpeta.absoluta, r.archivo), path.join(carpeta.absoluta, nuevo));
            await pool.query("UPDATE respaldos_automaticos SET archivo = $1 WHERE id = $2", [nuevo, r.id]);
        } catch (err) {
            // Que no se pueda renombrar no invalida la copia: sigue siendo
            // buena, sólo conserva el nombre viejo.
            logger.warn({ err, de: r.archivo, a: nuevo }, "No se pudo renombrar una copia al cerrar el día");
        }
    }
}

// Un ciclo completo: genera, reintenta si hace falta, guarda, limpia y avisa.
export async function ejecutarRespaldoAutomatico(): Promise<ResultadoRespaldo | null> {
    if ((await getSetting("respaldo_automatico_activo", "false")) !== "true") return null;

    // Detenida por fallos anteriores: no se reintenta hasta que el
    // administrador la reactive.
    if ((await getSetting("respaldo_detenido", "false")) === "true") return null;

    const carpeta = carpetaSegura(await getSetting("respaldo_carpeta", ""));
    if (!carpeta) {
        await detener("La carpeta configurada se sale de la carpeta de respaldos del equipo.");
        return null;
    }

    const fallos: string[] = [];

    for (let intento = 1; intento <= INTENTOS; intento++) {
        try {
            const resultado = await intentarUnRespaldo(carpeta.absoluta, carpeta.relativa);
            resultado.intentos = intento;

            await pool.query(
                `INSERT INTO respaldos_automaticos
                     (archivo, carpeta, dia, tamano_bytes, huella, comprobaciones, intentos)
                 VALUES ($1, $2, $3::date, $4, $5, $6::jsonb, $7)`,
                [
                    resultado.archivo,
                    resultado.carpeta,
                    diaLocal(new Date()),
                    resultado.tamanoBytes,
                    resultado.huella,
                    JSON.stringify(resultado.comprobaciones),
                    intento,
                ]
            );

            const borrados = await aplicarRetencion();

            // Salió bien: si había quedado abierta la alerta de que se había
            // detenido, se cierra sola. Es lo que la soluciona de verdad, no
            // encender el interruptor.
            await resolverNotificaciones("respaldo_fallido");

            const kb = Math.max(1, Math.round(resultado.tamanoBytes / 1024));
            await notificar(
                "respaldo_automatico",
                "Copia de seguridad generada",
                `Se guardó "${resultado.archivo}" (${kb} KB) en ${resultado.rutaVisible}. ` +
                    `Pasó las 5 comprobaciones` +
                    (intento > 1 ? ` en el intento ${intento} de ${INTENTOS}.` : ".") +
                    (borrados > 0 ? ` Se quitaron ${borrados} copias viejas.` : "")
            );

            logger.info(
                { archivo: resultado.archivo, intento, bytes: resultado.tamanoBytes, borrados },
                "Copia de seguridad automática generada"
            );
            return resultado;
        } catch (err) {
            const detalle =
                err instanceof RespaldoFallidoError
                    ? (err.comprobaciones.find((c) => !c.ok)?.detalle ?? err.message)
                    : (err as Error).message;
            fallos.push(`intento ${intento}: ${detalle}`);
            logger.error({ err, intento }, "Falló un intento de copia de seguridad automática");
        }
    }

    await detener(fallos.join(" · "));
    return null;
}

// Se apaga sola y avisa. No vuelve a intentar hasta que alguien la reactive.
async function detener(motivo: string): Promise<void> {
    await setSetting("respaldo_detenido", "true", null);
    await setSetting("respaldo_detenido_motivo", motivo, null);

    await notificar(
        "respaldo_fallido",
        `La copia de seguridad se detuvo tras ${INTENTOS} intentos`,
        `No se pudo generar la copia de seguridad en ${INTENTOS} intentos seguidos, así que se detuvo para no seguir reintentando cada 4 horas. ` +
            `Motivo: ${motivo}. ` +
            `Revisá la carpeta configurada y volvé a encender el interruptor en Configuración.`
    );

    logger.error({ motivo }, "Copia de seguridad automática detenida tras 3 intentos fallidos");
}

// Vuelve a habilitarla después de un corte. La llama el panel al encender el
// interruptor: encenderlo es lo que dice "ya lo arreglé, probá de nuevo".
export async function reanudar(): Promise<void> {
    await setSetting("respaldo_detenido", "false", null);
    await setSetting("respaldo_detenido_motivo", "", null);
}

export interface EstadoRespaldos {
    activo: boolean;
    detenido: boolean;
    motivo: string;
    carpeta: string;
    rutaVisible: string;
    ultimo: {
        archivo: string;
        creado_at: string;
        tamano_bytes: number;
        intentos: number;
        comprobaciones: Comprobacion[];
    } | null;
    copias: number;
    dias: number;
}

export async function estadoDeRespaldos(): Promise<EstadoRespaldos> {
    const carpeta = await getSetting("respaldo_carpeta", "");

    const { rows: ultimo } = await pool.query<NonNullable<EstadoRespaldos["ultimo"]>>(
        `SELECT archivo, creado_at, tamano_bytes, intentos, comprobaciones
         FROM respaldos_automaticos ORDER BY creado_at DESC LIMIT 1`
    );
    const { rows: cuenta } = await pool.query<{ copias: string; dias: string }>(
        "SELECT count(*) AS copias, count(DISTINCT dia) AS dias FROM respaldos_automaticos"
    );

    return {
        activo: (await getSetting("respaldo_automatico_activo", "false")) === "true",
        detenido: (await getSetting("respaldo_detenido", "false")) === "true",
        motivo: await getSetting("respaldo_detenido_motivo", ""),
        carpeta,
        rutaVisible: rutaVisible(carpeta),
        ultimo: ultimo[0] ?? null,
        copias: Number(cuenta[0]?.copias ?? 0),
        dias: Number(cuenta[0]?.dias ?? 0),
    };
}

let timer: ReturnType<typeof setInterval> | null = null;
let enCurso = false;

// CUÁNDO TOCA LA SIGUIENTE
//
// Antes era un setInterval de 4 horas contadas desde que arrancaba el backend.
// Cada reinicio —cada versión publicada, cada vuelta atrás— volvía el reloj a
// cero, y con varios reinicios seguidos el 29-09-2026 pasaron más de 11 horas
// sin copia. Ahora el reloj es la ÚLTIMA COPIA GUARDADA: cada 10 minutos se
// mira cuánto hace de ella y, si pasaron 4 horas, se hace otra.
//
// Sigue sin generarse una "porque sí" al arrancar: si la última es reciente,
// arrancar no hace nada, así que los reinicios no llenan la carpeta de copias
// iguales.
const REVISAR_CADA_MS = 10 * 60 * 1000;

async function tocaUnaCopia(): Promise<void> {
    if (enCurso) return;
    enCurso = true;
    try {
        const { rows } = await pool.query<{ ultima: Date | null }>(
            "SELECT max(creado_at) AS ultima FROM respaldos_automaticos"
        );
        const ultima = rows[0]?.ultima;
        if (ultima && Date.now() - new Date(ultima).getTime() < CADA_4_HORAS_MS) return;
        await ejecutarRespaldoAutomatico();
    } catch (err) {
        logger.error({ err }, "No se pudo revisar si tocaba una copia de seguridad");
    } finally {
        enCurso = false;
    }
}

export function iniciarRespaldosAutomaticos(): void {
    if (timer) return;

    timer = setInterval(() => void tocaUnaCopia(), REVISAR_CADA_MS);
    // La primera revisión, un minuto después de arrancar: da tiempo a que la
    // base termine de levantar tras un reinicio del equipo.
    setTimeout(() => void tocaUnaCopia(), 60 * 1000);

    logger.info(
        { cadaHoras: CADA_4_HORAS_MS / 3_600_000, seConservanDias: DIAS_QUE_SE_CONSERVAN },
        "Copias de seguridad automáticas programadas"
    );
}

export function detenerRespaldosAutomaticos(): void {
    if (timer) clearInterval(timer);
    timer = null;
}
