import { createHash } from "crypto";
import { pool } from "../db/pool";
import { logger } from "../config/logger";
import { sincronizarVelocidadPorDefecto } from "./defaultSpeedService";
import { aplicarTopeCliente, ipDeCliente } from "./mikrotikService";

// Respaldo y restauración de la configuración de los clientes.
//
// QUÉ SE LLEVA Y QUÉ NO
// ---------------------
// Se lleva lo que costaría trabajo volver a cargar a mano:
//
//   - La configuración general: duración de sesión, espera de reconexión,
//     velocidad predeterminada y el modo prueba.
//   - Quién es cada persona: cédula, nombre y sus teléfonos.
//   - La velocidad propia de cada equipo, para los que tienen uno distinto al
//     del resto.
//
// NO se lleva el historial: sesiones, registros de auditoría, bloqueos,
// notificaciones ni la publicidad. Son cosas que pasan, no cosas que se
// configuran, y meterlas convertiría el archivo en una copia entera de la base
// —enorme y con mucho más dato personal del necesario—.
//
// EL ARCHIVO TIENE DATOS PERSONALES
// ---------------------------------
// Lleva cédulas y teléfonos de clientes reales. Es el mismo cuidado que con los
// ZIP de registros depurados: no sale del servidor, no se manda por correo y no
// se sube a ningún lado. El panel lo avisa antes de descargarlo.
//
// LA RESTAURACIÓN NO BORRA
// ------------------------
// Se combina con lo que ya hay: lo que está en el archivo se agrega o se
// actualiza, y lo que no está se deja como estaba. Restaurar un respaldo viejo
// nunca puede hacer desaparecer a un cliente que se registró después.

const VERSION_FORMATO = 1;

export interface Respaldo {
    version: number;
    generado: string;
    sistema: string;
    // Huella del contenido. Sirve para dos cosas: comprobar acá mismo que el
    // archivo salió entero, y detectar al restaurarlo si alguien lo editó o si
    // se copió a medias.
    checksum: string;
    configuracion: Record<string, string>;
    clientes: Array<{
        cedula: string;
        nombre_completo: string | null;
        telefonos: string[];
    }>;
    anchoDeBanda: Array<{
        mac_address: string;
        cedula: string | null;
        nombre_completo: string | null;
        hostname: string | null;
        down_mbps: number;
        up_mbps: number;
    }>;
}

// Sólo estas claves viajan. Se listan una por una a propósito: si mañana se
// agrega un ajuste con algo sensible (una contraseña, una clave de API), no se
// cuela en el archivo por descuido.
const CLAVES_DE_CONFIGURACION = [
    "session_duration_seconds",
    "reconnect_cooldown_seconds",
    "default_down_mbps",
    "default_up_mbps",
    "pedir_datos_siempre",
];

// ---------------------------------------------------------------------------
// Comprobaciones
// ---------------------------------------------------------------------------
//
// Un respaldo que no sirve es peor que no tener respaldo: da tranquilidad sin
// darla. Por eso el archivo no se entrega sin revisarlo, y las comprobaciones
// se muestran para que se vea qué se revisó.
//
// Están repartidas en tres etapas porque cada una atrapa cosas distintas: antes
// se ve si la base está en condiciones de dar un respaldo, durante se ve si lo
// que sale de ella es sano, y después se ve si el archivo que quedó se puede
// volver a leer.

export interface Comprobacion {
    etapa: "antes" | "durante" | "despues";
    nombre: string;
    ok: boolean;
    detalle: string;
}

export class RespaldoFallidoError extends Error {
    comprobaciones: Comprobacion[];
    constructor(comprobaciones: Comprobacion[]) {
        const fallidas = comprobaciones.filter((c) => !c.ok);
        super(fallidas[0]?.detalle ?? "No se pudo generar el respaldo.");
        this.comprobaciones = comprobaciones;

        // Un respaldo que no se pudo generar TIENE que dejar rastro. Antes se
        // devolvía el error a quien lo pidió y ahí moría: si nadie estaba
        // mirando la pantalla en ese momento, nadie se enteraba de que el
        // sistema lleva días sin poder respaldarse.
        logger.error(
            {
                fallidas: fallidas.map((c) => ({ etapa: c.etapa, nombre: c.nombre, detalle: c.detalle })),
                pasadas: comprobaciones.filter((c) => c.ok).length,
                total: comprobaciones.length,
            },
            "No se generó el respaldo: falló una comprobación"
        );
    }
}

export interface RespaldoVerificado {
    // El archivo tal cual, ya serializado. Se entrega ESTE texto y no uno
    // generado de nuevo: lo que se comprobó tiene que ser lo que se guarda.
    contenido: string;
    // Huella del texto de arriba, byte por byte. Es distinta de la que va
    // DENTRO del archivo: aquella firma los datos, esta firma el archivo
    // entero. Sirve para que quien lo recibe compruebe que llegó igual que como
    // salió, antes de escribirlo en el disco.
    huellaArchivo: string;
    comprobaciones: Comprobacion[];
    resumen: { clientes: number; telefonos: number; anchoDeBanda: number; ajustes: number };
}

const TABLAS_NECESARIAS = ["settings", "wifi_clients", "wifi_client_telefonos", "client_bandwidth"];

// La huella se calcula sobre el contenido SIN el checksum: si no, se estaría
// firmando la propia firma.
function calcularChecksum(datos: Omit<Respaldo, "checksum">): string {
    return createHash("sha256").update(JSON.stringify(datos)).digest("hex");
}

const MAC_VALIDA = /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/i;

export async function generarRespaldo(): Promise<RespaldoVerificado> {
    const comprobaciones: Comprobacion[] = [];
    const anotar = (etapa: Comprobacion["etapa"], nombre: string, ok: boolean, detalle: string): void => {
        comprobaciones.push({ etapa, nombre, ok, detalle });
    };

    // --- ANTES 1: la base está entera -------------------------------------
    //
    // Si falta una tabla —una migración a medias, por ejemplo— las consultas de
    // más abajo fallarían con un error de SQL que no le dice nada a nadie.
    // Mejor decirlo con nombre y apellido antes de empezar.
    const { rows: tablas } = await pool.query<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables
          WHERE table_schema = 'public' AND table_name = ANY($1::text[])`,
        [TABLAS_NECESARIAS]
    );
    const presentes = new Set(tablas.map((t) => t.table_name));
    const faltantes = TABLAS_NECESARIAS.filter((t) => !presentes.has(t));
    anotar(
        "antes",
        "La base de datos está completa",
        faltantes.length === 0,
        faltantes.length === 0
            ? `Están las ${TABLAS_NECESARIAS.length} tablas necesarias.`
            : `Faltan tablas en la base: ${faltantes.join(", ")}.`
    );

    // --- ANTES 2: la configuración está completa --------------------------
    //
    // Un respaldo al que le falte un ajuste deja un hueco silencioso: al
    // restaurarlo ese valor se queda como esté, y nadie se entera.
    const { rows: ajustes } = await pool.query<{ key: string; value: string }>(
        "SELECT key, value FROM settings WHERE key = ANY($1::text[])",
        [CLAVES_DE_CONFIGURACION]
    );
    const ajustesFaltantes = CLAVES_DE_CONFIGURACION.filter((k) => !ajustes.some((a) => a.key === k));
    anotar(
        "antes",
        "La configuración está completa",
        ajustesFaltantes.length === 0,
        ajustesFaltantes.length === 0
            ? `Están guardados los ${CLAVES_DE_CONFIGURACION.length} ajustes del sistema.`
            : `No están guardados estos ajustes: ${ajustesFaltantes.join(", ")}.`
    );

    // Sin base o sin configuración no tiene sentido leer: lo que salga va a
    // estar incompleto igual.
    if (comprobaciones.some((c) => !c.ok)) throw new RespaldoFallidoError(comprobaciones);

    // --- Lectura ----------------------------------------------------------
    const { rows: clientes } = await pool.query<{
        cedula: string;
        nombre_completo: string | null;
        telefono: string | null;
        telefonos: string[] | null;
    }>(
        `SELECT c.cedula,
                c.nombre_completo,
                c.telefono,
                COALESCE(
                    ARRAY(
                        SELECT t.telefono FROM wifi_client_telefonos t
                        WHERE t.client_id = c.id
                        ORDER BY t.created_at
                    ),
                    '{}'
                ) AS telefonos
           FROM wifi_clients c
          ORDER BY c.cedula`
    );

    const { rows: anchos } = await pool.query<Respaldo["anchoDeBanda"][number]>(
        `SELECT mac_address, cedula, nombre_completo, hostname, down_mbps, up_mbps
           FROM client_bandwidth
          ORDER BY mac_address`
    );

    const clientesArmados = clientes.map((c) => ({
        cedula: c.cedula,
        nombre_completo: c.nombre_completo,
        // El teléfono suelto de la ficha se suma a la lista: en registros
        // viejos puede estar ahí y no en la tabla de teléfonos.
        telefonos: Array.from(new Set([...(c.telefonos ?? []), ...(c.telefono ? [c.telefono] : [])])),
    }));

    // --- DURANTE: cada registro que sale de la base es sano ---------------
    //
    // Se mira uno por uno mientras se arma. Un cliente sin cédula o una
    // velocidad negativa no rompen nada acá, pero al restaurar sí: ese cliente
    // se perdería en silencio, o el equipo quedaría con un límite absurdo.
    const problemas: string[] = [];
    for (const c of clientesArmados) {
        if (!c.cedula || !c.cedula.trim()) problemas.push("hay un cliente sin cédula");
    }
    for (const b of anchos) {
        if (!MAC_VALIDA.test(b.mac_address)) {
            problemas.push(`la dirección "${b.mac_address}" no tiene forma de MAC`);
        }
        if (
            !Number.isInteger(b.down_mbps) ||
            !Number.isInteger(b.up_mbps) ||
            b.down_mbps < 0 ||
            b.up_mbps < 0
        ) {
            problemas.push(`la velocidad de ${b.mac_address} no es un número válido`);
        }
    }
    const unicos = Array.from(new Set(problemas));
    anotar(
        "durante",
        "Cada registro leído es válido",
        unicos.length === 0,
        unicos.length === 0
            ? `Se revisaron uno por uno ${clientesArmados.length} clientes y ${anchos.length} velocidades propias.`
            : `Registros con problemas: ${unicos.slice(0, 3).join("; ")}.`
    );

    if (comprobaciones.some((c) => !c.ok)) throw new RespaldoFallidoError(comprobaciones);

    // --- Armado -----------------------------------------------------------
    const sinChecksum: Omit<Respaldo, "checksum"> = {
        version: VERSION_FORMATO,
        generado: new Date().toISOString(),
        sistema: "PORTALWIFI",
        configuracion: Object.fromEntries(ajustes.map((a) => [a.key, a.value])),
        clientes: clientesArmados,
        anchoDeBanda: anchos,
    };
    const respaldo: Respaldo = { ...sinChecksum, checksum: calcularChecksum(sinChecksum) };
    const contenido = JSON.stringify(respaldo, null, 2);

    // --- DESPUÉS 1: el archivo se puede volver a leer ---------------------
    //
    // Se relee y se pasa por EL MISMO validador que usa la restauración, más la
    // huella. Es la comprobación que de verdad importa: responde "¿este archivo
    // va a servir el día que lo necesite?" y no sólo "¿los datos estaban bien?".
    let legible = true;
    let detalleLectura = "";
    try {
        const releido = validarRespaldo(JSON.parse(contenido));
        const { checksum, ...cuerpo } = releido;
        if (checksum !== calcularChecksum(cuerpo)) {
            legible = false;
            detalleLectura = "La huella del archivo no coincide con su contenido.";
        } else {
            detalleLectura = `Se releyó entero y su huella coincide (${checksum.slice(0, 12)}…).`;
        }
    } catch (err) {
        legible = false;
        detalleLectura = `No se pudo releer: ${(err as Error).message}`;
    }
    anotar("despues", "El archivo se puede restaurar", legible, detalleLectura);

    // --- DESPUÉS 2: no se perdió nada al escribirlo -----------------------
    //
    // Se compara contra lo que se LEYÓ, no contra la base. En un local abierto
    // se registra gente mientras el respaldo se arma, así que compararse con la
    // base daría fallos falsos. Lo que importa acá es que nada se haya perdido
    // entre la lectura y el archivo.
    let completo = false;
    let detalleCompleto = "";
    try {
        const releido = JSON.parse(contenido) as Respaldo;
        const telefonosLeidos = clientesArmados.reduce((n, c) => n + c.telefonos.length, 0);
        const telefonosArchivo = releido.clientes.reduce((n, c) => n + c.telefonos.length, 0);
        completo =
            releido.clientes.length === clientesArmados.length &&
            releido.anchoDeBanda.length === anchos.length &&
            Object.keys(releido.configuracion).length === ajustes.length &&
            telefonosArchivo === telefonosLeidos;
        detalleCompleto = completo
            ? `Quedaron los ${clientesArmados.length} clientes, ${telefonosLeidos} teléfonos, ${anchos.length} velocidades propias y ${ajustes.length} ajustes.`
            : "Lo que quedó en el archivo no coincide con lo que se leyó de la base.";
    } catch {
        detalleCompleto = "No se pudo contar lo que quedó en el archivo.";
    }
    anotar("despues", "No se perdió nada al escribirlo", completo, detalleCompleto);

    // Si algo falló acá, el texto que se armó NO sale de esta función: se va con
    // ella cuando termina. No hay archivo a medias que borrar porque nunca se
    // escribió ninguno — el respaldo se arma entero en memoria y sólo se
    // entrega si pasó las cinco comprobaciones. Es a propósito: un archivo con
    // cédulas y teléfonos no debería quedar dando vueltas en el disco del
    // servidor ni siquiera un instante.
    if (comprobaciones.some((c) => !c.ok)) throw new RespaldoFallidoError(comprobaciones);

    return {
        contenido,
        huellaArchivo: createHash("sha256").update(contenido).digest("hex"),
        comprobaciones,
        resumen: {
            clientes: clientesArmados.length,
            telefonos: clientesArmados.reduce((n, c) => n + c.telefonos.length, 0),
            anchoDeBanda: anchos.length,
            ajustes: ajustes.length,
        },
    };
}

export class RespaldoInvalidoError extends Error {}

// Comprueba que el archivo sea uno de los nuestros ANTES de tocar la base.
// Restaurar a medias sería peor que no restaurar.
export function validarRespaldo(datos: unknown): Respaldo {
    if (!datos || typeof datos !== "object") {
        throw new RespaldoInvalidoError("El archivo no tiene el formato esperado.");
    }

    const r = datos as Partial<Respaldo>;

    if (r.sistema !== "PORTALWIFI") {
        throw new RespaldoInvalidoError("Ese archivo no es un respaldo de PORTALWIFI.");
    }
    if (typeof r.version !== "number" || r.version > VERSION_FORMATO) {
        throw new RespaldoInvalidoError(
            `El archivo es de una versión más nueva del sistema (formato ${String(r.version)}). Actualizá PORTALWIFI antes de restaurarlo.`
        );
    }
    if (!Array.isArray(r.clientes) || !Array.isArray(r.anchoDeBanda) || typeof r.configuracion !== "object") {
        throw new RespaldoInvalidoError("El archivo está incompleto o dañado.");
    }

    // La huella tiene que coincidir con el contenido. Detecta un archivo que se
    // copió a medias, que se editó a mano, o que se corrompió guardándolo.
    //
    // Los respaldos de la primera versión no la traían, así que se acepta que
    // falte: rechazarlos dejaría sin poder restaurar archivos que son legítimos.
    // Lo que no se acepta es una huella que NO coincida, que es otra cosa.
    if (typeof r.checksum === "string" && r.checksum.length > 0) {
        const { checksum, ...cuerpo } = r as Respaldo;
        if (calcularChecksum(cuerpo) !== checksum) {
            throw new RespaldoInvalidoError(
                "El archivo no coincide con su huella: está dañado o fue modificado después de generarse."
            );
        }
    }

    return r as Respaldo;
}

export interface ResultadoRestauracion {
    clientes: number;
    telefonos: number;
    anchoDeBanda: number;
    configuracion: number;
    // Equipos cuya velocidad quedó guardada pero no se pudo poner en el router
    // porque no están conectados. Se aplica sola cuando vuelvan.
    velocidadesPendientes: number;
}

export async function restaurarRespaldo(datos: Respaldo, actorId: string | null): Promise<ResultadoRestauracion> {
    const resultado: ResultadoRestauracion = {
        clientes: 0,
        telefonos: 0,
        anchoDeBanda: 0,
        configuracion: 0,
        velocidadesPendientes: 0,
    };

    // Todo en una transacción: si algo falla a mitad, la base queda como estaba.
    const cliente = await pool.connect();
    try {
        await cliente.query("BEGIN");

        for (const c of datos.clientes) {
            if (!c.cedula) continue;

            const { rows } = await cliente.query<{ id: string }>(
                `INSERT INTO wifi_clients (cedula, nombre_completo, telefono)
                      VALUES ($1, $2, $3)
                 ON CONFLICT (cedula) DO UPDATE
                        SET nombre_completo = COALESCE(EXCLUDED.nombre_completo, wifi_clients.nombre_completo),
                            telefono        = COALESCE(EXCLUDED.telefono, wifi_clients.telefono),
                            updated_at      = now()
                   RETURNING id`,
                [c.cedula, c.nombre_completo ?? null, c.telefonos?.[0] ?? null]
            );
            resultado.clientes += 1;

            const clientId = rows[0]?.id;
            if (!clientId) continue;

            for (const tel of c.telefonos ?? []) {
                const r = await cliente.query(
                    `INSERT INTO wifi_client_telefonos (client_id, telefono)
                          VALUES ($1, $2)
                     ON CONFLICT DO NOTHING`,
                    [clientId, tel]
                );
                resultado.telefonos += r.rowCount ?? 0;
            }
        }

        for (const b of datos.anchoDeBanda) {
            if (!b.mac_address) continue;
            await cliente.query(
                `INSERT INTO client_bandwidth
                        (mac_address, cedula, nombre_completo, hostname, down_mbps, up_mbps)
                      VALUES ($1, $2, $3, $4, $5, $6)
                 ON CONFLICT (mac_address) DO UPDATE
                        SET cedula          = COALESCE(EXCLUDED.cedula, client_bandwidth.cedula),
                            nombre_completo = COALESCE(EXCLUDED.nombre_completo, client_bandwidth.nombre_completo),
                            hostname        = COALESCE(EXCLUDED.hostname, client_bandwidth.hostname),
                            down_mbps       = EXCLUDED.down_mbps,
                            up_mbps         = EXCLUDED.up_mbps,
                            updated_at      = now()`,
                [
                    b.mac_address.toLowerCase(),
                    b.cedula ?? null,
                    b.nombre_completo ?? null,
                    b.hostname ?? null,
                    b.down_mbps,
                    b.up_mbps,
                ]
            );
            resultado.anchoDeBanda += 1;
        }

        for (const clave of CLAVES_DE_CONFIGURACION) {
            const valor = datos.configuracion[clave];
            if (valor === undefined) continue;
            await cliente.query(
                `INSERT INTO settings (key, value, updated_by)
                      VALUES ($1, $2, $3)
                 ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by`,
                [clave, String(valor), actorId]
            );
            resultado.configuracion += 1;
        }

        await cliente.query("COMMIT");
    } catch (err) {
        await cliente.query("ROLLBACK");
        throw err;
    } finally {
        cliente.release();
    }

    // Recién con la base ya guardada se toca el resto. Si algo de esto falla, el
    // respaldo igual quedó restaurado: son cosas que se reintentan solas.
    try {
        await sincronizarVelocidadPorDefecto();
    } catch (err) {
        logger.error({ err }, "Respaldo restaurado, pero no se pudo sincronizar la velocidad por defecto");
    }

    for (const b of datos.anchoDeBanda) {
        try {
            const ip = await ipDeCliente(b.mac_address);
            if (!ip) {
                resultado.velocidadesPendientes += 1;
                continue;
            }
            await aplicarTopeCliente(b.mac_address, ip, b.down_mbps, b.up_mbps);
        } catch {
            resultado.velocidadesPendientes += 1;
        }
    }

    logger.info(resultado, "Respaldo restaurado");
    return resultado;
}
