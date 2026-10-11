import { pool, withTransaction } from "../db/pool";
import { logger } from "../config/logger";
import { getSessionDurationSeconds, getReconnectCooldownSeconds } from "./settingsService";
import { parseCedula } from "./cedulaLookupService";
import {
    obtenerTiempoPersistente,
    heredarTiempoSiCorresponde,
    consumirParametrosPendientesSiCorresponde,
} from "./clientControlService";
import { recordAudit } from "./auditService";
import type { WifiClient, WifiSessionRecord } from "../types";

export class ValidationError extends Error {}

type DB = import("pg").Pool | import("pg").PoolClient;

// Cuánto dura la sesión que se le va a crear a este dispositivo: si tiene un
// tiempo fijo propio (el interruptor "mantener en cada conexión" del panel)
// vale ese, si no la duración general del sistema.
//
// minutosAsignados se guarda en la sesión para que el panel muestre el valor
// establecido y el cliente siga figurando como exclusivo por tiempo; queda en
// null cuando la duración es la del sistema, que no es una personalización.
//
// `db` es opcional (por defecto el pool) para que, llamado desde dentro de la
// transacción de registrarCliente, vea el tiempo fijo que se acaba de heredar
// o consumir de un pendiente en ESA MISMA transacción, todavía sin comitear.
async function duracionParaMac(
    mac: string,
    db: DB = pool
): Promise<{ sessionSeconds: number; minutosAsignados: number | null; sinVencimiento: boolean }> {
    const minutosFijos = await obtenerTiempoPersistente(mac, db);

    // 0 fijo = "sin vencimiento en cada conexión". Es el mismo criterio que usa
    // el resto del sistema para el 0, y hay que tratarlo aparte: multiplicarlo
    // por 60 daría una sesión de cero segundos, o sea vencida al nacer.
    //
    // A UniFi igual hay que darle un número de minutos concreto —no tiene un
    // "autorizar para siempre"— así que se le manda el año de
    // MINUTOS_SESION_ILIMITADA. Lo que hace que no venza de verdad es la marca
    // sin_vencimiento de la sesión, que deja fuera a esta fila de la consulta
    // de vencidas.
    if (minutosFijos === 0) {
        return {
            sessionSeconds: MINUTOS_SESION_ILIMITADA * 60,
            minutosAsignados: 0,
            sinVencimiento: true,
        };
    }

    if (minutosFijos !== null) {
        return { sessionSeconds: minutosFijos * 60, minutosAsignados: minutosFijos, sinVencimiento: false };
    }

    return {
        sessionSeconds: await getSessionDurationSeconds(),
        minutosAsignados: null,
        sinVencimiento: false,
    };
}

// UniFi no tiene un "autorizar para siempre" real para invitados — necesita
// un número de minutos concreto. Un año es, en la práctica, "no vence nunca"
// (mismo criterio que ya se usa para "bloqueo de por vida", tope de 525600 en
// bloqueoSchema del lado de la ruta).
export const MINUTOS_SESION_ILIMITADA = 525_600;

// Descarta cualquier teléfono que no tenga exactamente 11 dígitos, en vez de
// rechazar todo el registro — el HTML ya bloquea el envío si no cumple, esto
// es una segunda validación del lado del servidor.
export function normalizarTelefono(raw: string | null | undefined): string | null {
    if (!raw) return null;
    const soloDigitos = raw.replace(/\D/g, "");
    return soloDigitos.length === 11 ? soloDigitos : null;
}

// Único lugar donde entra un teléfono nuevo. Lo agrega a la lista de la
// persona y lo deja como el teléfono "actual" del cliente.
//
// Las dos cosas van juntas a propósito: `wifi_clients.telefono` (el que usan
// los listados y los reportes) y `wifi_client_telefonos` (la lista completa)
// tienen que contar lo mismo. Si esto se hiciera en dos lugares distintos,
// tarde o temprano uno diría una cosa y el otro otra.
// Recuerda el equipo con el que se conectó esta persona.
//
// Es una lista, igual que la de teléfonos: alguien puede tener dos equipos, o
// el mismo equipo puede cambiar de MAC (las aleatorias rotan solas). Lo que no
// puede pasar es que eso lo convierta en dos clientes distintos.
//
// El ON CONFLICT es lo que resuelve el caso de la MAC repetida: si ya estaba,
// no se duplica, sólo se anota que se la volvió a ver — y esa fecha es la que
// después decide cuál se poda y cuál se conserva.
export async function registrarMac(db: DB, clientId: string, mac: string): Promise<void> {
    const direccion = mac.toLowerCase();

    // UN EQUIPO ES DE QUIEN LO USÓ ÚLTIMO.
    //
    // Pasa de verdad: alguien se registra con su cédula desde el teléfono de un
    // familiar, y ese equipo queda en las dos fichas. La tabla lo permite
    // —su clave es (client_id, mac_address)— así que hay que sacarlo a mano.
    //
    // Por qué no puede quedar en las dos: la lista dice "los equipos de esta
    // persona", y desde ahí se elige cuál bloquear. Si el equipo sigue
    // figurando en la ficha de quien lo usó hace un mes, un administrador que
    // bloquea a esa persona le corta el internet a quien lo tiene hoy.
    //
    // El resto del sistema ya funcionaba así: para dejar entrar, y para saber
    // qué velocidad y qué tiempo le tocan, se mira siempre la sesión más
    // reciente de esa MAC. Esto alinea la lista con esa misma regla.
    //
    // El historial de conexiones del anterior NO se toca: esas sesiones
    // ocurrieron y siguen siendo suyas.
    const ajenas = await db.query("DELETE FROM wifi_client_macs WHERE mac_address = $1 AND client_id <> $2", [
        direccion,
        clientId,
    ]);
    if ((ajenas.rowCount ?? 0) > 0) {
        logger.info(
            { mac: direccion, fichas: ajenas.rowCount },
            "El equipo pasó a otra persona: se quitó de la ficha de quien lo usaba antes"
        );
    }

    await db.query(
        `INSERT INTO wifi_client_macs (client_id, mac_address)
         VALUES ($1, $2)
         ON CONFLICT (client_id, mac_address) DO UPDATE SET visto_at = now()`,
        [clientId, direccion]
    );

    // El tope se aplica acá mismo, no sólo en el barrido de cada hora: este es
    // el único momento en que la lista puede pasarse, así que aplicarlo ya
    // garantiza que nunca se vean más de MAX_MACS_POR_PERSONA.
    await podarMacsDeCliente(db, clientId, MAX_MACS_POR_PERSONA);
}

// Cuántos equipos se le recuerdan a cada persona.
//
// Se conservan los últimos por ORDEN DE CONEXIÓN —haya navegado o no, porque
// lo que cuenta es haber pasado por el portal, no cuántos datos gastó—. Cuál
// se cae cuando entra uno nuevo lo decide ORDEN_DE_DESCARTE, más abajo: los
// desconocidos primero.
//
// Antes se podaban por antigüedad (3 días sin usar). Se cambió porque, para
// bloquear a alguien, el administrador necesita ver sus equipos: con la regla
// vieja a los pocos días le quedaba uno solo y no había entre qué elegir.
export const MAX_MACS_POR_PERSONA = 4;

// QUÉ SE DESCARTA CUANDO HAY QUE HACERLE LUGAR A UN EQUIPO NUEVO
//
// No se descarta simplemente el más viejo. El orden es:
//
//   1. El que se acaba de usar se queda SIEMPRE. Es el equipo con el que la
//      persona está entrando ahora; descartarlo sería lo peor que se puede
//      hacer, y podría pasar porque todavía no tiene nombre.
//   2. Después, los que tienen nombre conocido ("Redmi-10A"), del más
//      reciente al más viejo.
//   3. Último, los desconocidos: los que nunca se vieron conectados desde que
//      el sistema guarda el nombre. Son los primeros en caer.
//
// El nombre sólo se sabe si UniFi lo reportó mientras el equipo estaba en la
// red, así que un equipo con nombre es uno que se usó de verdad. Un
// desconocido puede ser una MAC aleatoria que el teléfono rotó una vez y no
// volvió a usar: recordarla no le sirve a nadie, y en cambio ocupa uno de los
// cuatro lugares que el administrador necesita para elegir cuál bloquear.
const ORDEN_DE_DESCARTE = `ORDER BY (visto_at = mas_reciente) DESC,
                                    (dispositivo IS NOT NULL) DESC,
                                    visto_at DESC`;

// Deja sólo `max` equipos en UNA persona, descartando según el orden de arriba.
export async function podarMacsDeCliente(db: DB, clientId: string, max: number): Promise<number> {
    const { rowCount } = await db.query(
        `WITH datos AS (
             SELECT mac_address, dispositivo, visto_at,
                    max(visto_at) OVER () AS mas_reciente
             FROM wifi_client_macs
             WHERE client_id = $1
         ), ordenados AS (
             SELECT mac_address, ROW_NUMBER() OVER (${ORDEN_DE_DESCARTE}) AS puesto
             FROM datos
         )
         DELETE FROM wifi_client_macs m
         USING ordenados o
         WHERE m.client_id = $1 AND m.mac_address = o.mac_address AND o.puesto > $2`,
        [clientId, max]
    );
    return rowCount ?? 0;
}

// Lo mismo para TODAS las personas. Es la red de seguridad del barrido: agarra
// lo que haya quedado de antes (filas que vienen del historial viejo o de un
// respaldo restaurado, que nunca pasaron por registrarMac).
export async function podarMacsSobrantes(max: number): Promise<number> {
    const { rowCount } = await pool.query(
        `WITH datos AS (
             SELECT client_id, mac_address, dispositivo, visto_at,
                    max(visto_at) OVER (PARTITION BY client_id) AS mas_reciente
             FROM wifi_client_macs
         ), ordenados AS (
             SELECT client_id, mac_address,
                    ROW_NUMBER() OVER (PARTITION BY client_id ${ORDEN_DE_DESCARTE}) AS puesto
             FROM datos
         )
         DELETE FROM wifi_client_macs m
         USING ordenados o
         WHERE m.client_id = o.client_id AND m.mac_address = o.mac_address AND o.puesto > $1`,
        [max]
    );
    return rowCount ?? 0;
}

// Anota cómo se llama cada equipo, con lo que reporta UniFi de los conectados.
// Es lo que después permite distinguirlos en el panel al elegir cuál bloquear.
export async function actualizarDispositivosDeMacs(
    equipos: Array<{ mac: string; dispositivo: string | null }>
): Promise<void> {
    const conNombre = equipos.filter((e) => e.dispositivo);
    if (conNombre.length === 0) return;

    await pool.query(
        `UPDATE wifi_client_macs m
         SET dispositivo = datos.dispositivo
         FROM (
             SELECT UNNEST($1::text[]) AS mac, UNNEST($2::text[]) AS dispositivo
         ) AS datos
         WHERE m.mac_address = datos.mac
           AND (m.dispositivo IS DISTINCT FROM datos.dispositivo)`,
        [conNombre.map((e) => e.mac.toLowerCase()), conNombre.map((e) => e.dispositivo)]
    );
}

export async function registrarTelefono(
    db: import("pg").PoolClient,
    clientId: string,
    telefono: string
): Promise<void> {
    await db.query(
        `INSERT INTO wifi_client_telefonos (client_id, telefono)
         VALUES ($1, $2)
         ON CONFLICT (client_id, telefono) DO NOTHING`,
        [clientId, telefono]
    );
    await db.query("UPDATE wifi_clients SET telefono = $1, updated_at = now() WHERE id = $2", [telefono, clientId]);
}

export interface EstadoMac {
    estado: "desconocido" | "activo" | "cooldown" | "conocido";
    segundosRestantesCooldown?: number;
    cliente?: { cedula: string; nombreCompleto: string | null; telefono: string | null };
    session?: WifiSessionRecord;
}

// El corte de "hoy" que usa todo el sistema, en la hora de Venezuela (la del
// proceso), NO en la de Postgres — que corre en UTC y adelantaría el corte
// cuatro horas. Se exporta para que quien necesite el mismo criterio lo use
// en vez de escribir su propio date_trunc y quedar corrido.
export function inicioDeHoy(): Date {
    const ahora = new Date();
    return new Date(ahora.getFullYear(), ahora.getMonth(), ahora.getDate());
}

async function obtenerUltimaSesionPorMac(mac: string): Promise<WifiSessionRecord | null> {
    const { rows } = await pool.query<WifiSessionRecord>(
        `SELECT s.*, c.cedula, c.nombre_completo, c.telefono
         FROM wifi_sessions s
         JOIN wifi_clients c ON c.id = s.client_id
         WHERE s.mac_address = $1
         ORDER BY s.created_at DESC
         LIMIT 1`,
        [mac]
    );
    return rows[0] ?? null;
}

// Decide qué debe ver el portal cautivo para este MAC: formulario completo
// (desconocido), botón único "Conectarme" (conocido, dentro de las 24h),
// mensaje de espera (cooldown tras ser expulsado), o nada que hacer (ya activo).
export async function evaluarEstadoMac(mac: string): Promise<EstadoMac> {
    const ultima = await obtenerUltimaSesionPorMac(mac);
    if (!ultima) {
        return { estado: "desconocido" };
    }

    const esDeHoy = new Date(ultima.created_at).getTime() >= inicioDeHoy().getTime();

    if (!esDeHoy) {
        return { estado: "desconocido" };
    }

    const cliente = {
        cedula: ultima.cedula!,
        nombreCompleto: ultima.nombre_completo ?? null,
        telefono: ultima.telefono ?? null,
    };

    if (ultima.status === "active" && new Date(ultima.expires_at).getTime() > Date.now()) {
        return { estado: "activo", cliente, session: ultima };
    }

    const cooldownSeconds = await getReconnectCooldownSeconds();
    const finDeSesion = ultima.ended_at ?? ultima.expires_at;
    const segundosDesdeFin = (Date.now() - new Date(finDeSesion).getTime()) / 1000;

    if (segundosDesdeFin < cooldownSeconds) {
        return {
            estado: "cooldown",
            segundosRestantesCooldown: Math.max(1, Math.ceil(cooldownSeconds - segundosDesdeFin)),
            cliente,
        };
    }

    return { estado: "conocido", cliente, session: ultima };
}

interface ResultadoConexion {
    cliente: WifiClient;
    session: WifiSessionRecord;
    sessionSeconds: number;
}

interface RegistrarClienteParams {
    cedulaInput: string;
    telefonoInput: string | null | undefined;
    mac: string;
    ip: string | null;
    // Nombre escrito por la persona en el portal, cuando el sistema se lo pidió
    // porque la API de cédulas no lo pudo resolver.
    nombreInput?: string | null;
}

// Se lanza cuando esa cédula tiene pendiente que la persona escriba su nombre.
// No es un error de datos: es el portal pidiendo un paso más antes de conectar.
export class NombreRequeridoError extends Error {
    constructor(public readonly cedula: string) {
        super("Falta el nombre completo");
        this.name = "NombreRequeridoError";
    }
}

export async function registrarCliente({
    cedulaInput,
    telefonoInput,
    mac,
    ip,
    nombreInput,
}: RegistrarClienteParams): Promise<ResultadoConexion> {
    const parsed = parseCedula(cedulaInput);
    if (!parsed) {
        throw new ValidationError("Cédula inválida. V y E llevan 7 u 8 dígitos; J, G y P llevan 7, 8 o 9.");
    }

    // Un documento de empresa u organismo llega con su nombre escrito a mano: el
    // registro civil no los resuelve, así que sin esto se quedarían para siempre
    // como una cédula suelta sin nadie detrás. El portal muestra el campo apenas
    // se elige uno de esos tipos; esta comprobación es la que de verdad decide.
    const esEmpresa = !esDocumentoDePersona(parsed.nacionalidad);
    let nombreDeEntidad: string | null = null;
    if (esEmpresa) {
        nombreDeEntidad = validarNombreDeEntidad(nombreInput);
        if (!nombreDeEntidad) {
            throw new ValidationError(
                `El documento ${parsed.nacionalidad} necesita el nombre asociado: al menos 2 letras.`
            );
        }
    }

    const telefono = normalizarTelefono(telefonoInput);

    const { cliente, session, sessionSeconds } = await withTransaction(async (dbClient) => {
        const existente = await dbClient.query<WifiClient>("SELECT * FROM wifi_clients WHERE cedula = $1", [
            parsed.normalizada,
        ]);

        let cliente: WifiClient;

        if (existente.rows[0]) {
            cliente = existente.rows[0];

            // Se le acabaron las pasadas por la API y todavía no escribió su
            // nombre: el portal tiene que pedírselo antes de dejarlo entrar.
            //
            // El corte va acá adentro, antes de abrir la sesión, para que un
            // registro a medias no deje al cliente navegando igual. Como está
            // dentro de la transacción, si sale por acá tampoco queda guardado
            // el teléfono de este intento.
            if (cliente.requiere_nombre_manual) {
                const nombre = validarNombreManual(nombreInput);
                if (!nombre) {
                    throw new NombreRequeridoError(cliente.cedula);
                }
                await guardarNombreEscritoPorCliente(dbClient, cliente.id, nombre);
                cliente.nombre_completo = nombre;
                cliente.requiere_nombre_manual = false;
            }

            // El nombre puede haber cambiado —o corregirse— entre una visita y
            // otra, así que se guarda el que llegó en este registro.
            if (nombreDeEntidad && nombreDeEntidad !== cliente.nombre_completo) {
                await dbClient.query(
                    `UPDATE wifi_clients
                     SET nombre_completo = $1,
                         nombre_consultado_at = now(),
                         requiere_nombre_manual = false,
                         updated_at = now()
                     WHERE id = $2`,
                    [nombreDeEntidad, cliente.id]
                );
                cliente.nombre_completo = nombreDeEntidad;
            }

            if (telefono) {
                await registrarTelefono(dbClient, cliente.id, telefono);
                cliente.telefono = telefono;
            }
        } else {
            // El nombre NO se consulta acá a propósito: el cliente se guarda sin
            // nombre y se conecta al WiFi de inmediato, sin depender de un
            // servicio externo. El proceso de fondo (cedulaBackfillScheduler)
            // completa el nombre después, consultando la API una sola vez por
            // cédula.
            // Con nombre de empresa se marca la cédula como ya consultada: el
            // proceso de fondo sólo busca a los que tienen el nombre en null, y
            // gastar una pasada de la API en una empresa que no va a resolver no
            // tiene sentido.
            // La marca de "ya consultada" va como parámetro aparte y no con un
            // CASE sobre $3: usar el mismo parámetro como texto y dentro de una
            // condición hace que Postgres no pueda deducirle un tipo único
            // ("inconsistent types deduced for parameter $3").
            const inserted = await dbClient.query<WifiClient>(
                `INSERT INTO wifi_clients (cedula, telefono, nombre_completo, nombre_consultado_at)
                 VALUES ($1, $2, $3, $4)
                 RETURNING *`,
                [parsed.normalizada, telefono, nombreDeEntidad, nombreDeEntidad ? new Date() : null]
            );
            cliente = inserted.rows[0];
            if (telefono) {
                await registrarTelefono(dbClient, cliente.id, telefono);
            }
        }

        // Van DENTRO de la transacción, con el MISMO dbClient, y justo antes de
        // calcular cuánto va a durar la sesión: si esta cédula tenía algo
        // preparado (client_pending_params) o si otro equipo suyo ya tiene
        // tiempo fijo propio, tienen que quedar aplicados ANTES de
        // duracionParaMac para que la sesión que se crea abajo ya nazca con la
        // duración correcta.
        //
        // Van acá y no antes del withTransaction a propósito: si el registro
        // se corta más abajo (NombreRequeridoError, por ejemplo), el rollback
        // tiene que deshacer también esto — si no, el pendiente se gastaría en
        // una MAC que se quedó sin sesión, y no quedaría ningún rastro en
        // wifi_sessions para que una reconexión posterior lo recuperara.
        // El equipo entra a la lista de esta persona. Va acá adentro, con el
        // mismo dbClient: si el registro se cae más abajo, tampoco queda
        // recordado un equipo de una sesión que nunca existió.
        await registrarMac(dbClient, cliente.id, mac);

        await consumirParametrosPendientesSiCorresponde(dbClient, parsed.normalizada, mac);
        await heredarTiempoSiCorresponde(dbClient, mac, parsed.normalizada);
        const { sessionSeconds, minutosAsignados, sinVencimiento } = await duracionParaMac(mac, dbClient);

        const sesionInsertada = await dbClient.query<WifiSessionRecord>(
            `INSERT INTO wifi_sessions (client_id, mac_address, ip_address, expires_at, minutos_asignados, sin_vencimiento)
             VALUES ($1, $2, $3, now() + ($4 || ' seconds')::interval, $5, $6)
             RETURNING *`,
            [cliente.id, mac, ip, sessionSeconds, minutosAsignados, sinVencimiento]
        );

        return { cliente, session: sesionInsertada.rows[0], sessionSeconds };
    });

    await recordAudit({
        action: "client_registered",
        ipAddress: ip,
        metadata: { cedula: cliente.cedula, mac, sessionId: session.id },
    });

    return { cliente, session, sessionSeconds };
}

interface ReconectarParams {
    mac: string;
    ip: string | null;
    // Solo llega cuando el portal se lo pidió (ver más abajo).
    nombreInput?: string | null;
}

// Para un MAC ya conocido dentro de la ventana de 24h: nueva sesión de 30
// minutos sin volver a pedir cédula/teléfono.
export async function reconectarCliente({ mac, ip, nombreInput }: ReconectarParams): Promise<ResultadoConexion> {
    const estado = await evaluarEstadoMac(mac);

    if (estado.estado !== "conocido" || !estado.cliente || !estado.session) {
        throw new ValidationError("Este dispositivo no tiene un registro reciente válido para reconectar");
    }

    // Mismo corte que en registrarCliente (1.28.0). Antes el botón de
    // reconexión no lo miraba, y quien tenía pendiente escribir su nombre
    // entraba igual tocando "Conectarme": el pedido se salteaba justo con los
    // clientes que vuelven, que son la mayoría.
    const marca = await pool.query<{ requiere_nombre_manual: boolean }>(
        "SELECT requiere_nombre_manual FROM wifi_clients WHERE id = $1",
        [estado.session.client_id]
    );
    if (marca.rows[0]?.requiere_nombre_manual) {
        const nombre = validarNombreManual(nombreInput);
        if (!nombre) {
            throw new NombreRequeridoError(estado.cliente.cedula);
        }
        await guardarNombreEscritoPorCliente(pool, estado.session.client_id, nombre);
    }

    // Reconectar no abre una transacción propia (no hay nada más que revertir
    // si algo de esto fallara), así que las dos van con el pool. Mismo motivo
    // que en registrarCliente: tienen que quedar aplicadas ANTES de
    // duracionParaMac para que la sesión nueva nazca con la duración correcta.
    const clientId = estado.session.client_id;

    // Reconectarse es volver con el MISMO equipo: no agrega una MAC nueva, sólo
    // corre su fecha de visto para que la poda no se lo lleve.
    await registrarMac(pool, clientId, mac);

    await consumirParametrosPendientesSiCorresponde(pool, estado.cliente.cedula, mac);
    await heredarTiempoSiCorresponde(pool, mac, estado.cliente.cedula);
    const { sessionSeconds, minutosAsignados, sinVencimiento } = await duracionParaMac(mac, pool);

    const { rows } = await pool.query<WifiSessionRecord>(
        `INSERT INTO wifi_sessions (client_id, mac_address, ip_address, expires_at, minutos_asignados, sin_vencimiento)
         VALUES ($1, $2, $3, now() + ($4 || ' seconds')::interval, $5, $6)
         RETURNING *`,
        [clientId, mac, ip, sessionSeconds, minutosAsignados, sinVencimiento]
    );

    await recordAudit({
        action: "client_reconnected",
        ipAddress: ip,
        metadata: { cedula: estado.cliente.cedula, mac, sessionId: rows[0].id },
    });

    const clienteRow = await pool.query<WifiClient>("SELECT * FROM wifi_clients WHERE id = $1", [clientId]);

    return { cliente: clienteRow.rows[0], session: rows[0], sessionSeconds };
}

// Historial completo (sin límite de cantidad), para el botón de exportar
// Excel/PDF del dashboard — a diferencia de `obtenerSesionesRecientes`, que
// solo trae las últimas N para la tabla en vivo.
export async function obtenerTodasLasSesiones(): Promise<WifiSessionRecord[]> {
    const { rows } = await pool.query<WifiSessionRecord>(
        `SELECT s.*, c.cedula, c.nombre_completo, c.telefono
         FROM wifi_sessions s
         JOIN wifi_clients c ON c.id = s.client_id
         ORDER BY s.created_at DESC`
    );
    return rows;
}

export async function obtenerSesionesRecientes(limit = 50): Promise<WifiSessionRecord[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 500);
    const { rows } = await pool.query<WifiSessionRecord>(
        `SELECT s.*, c.cedula, c.nombre_completo, c.telefono
         FROM wifi_sessions s
         JOIN wifi_clients c ON c.id = s.client_id
         ORDER BY s.created_at DESC
         LIMIT $1`,
        [safeLimit]
    );
    return rows;
}

// Sesiones activas cuyo tiempo ya se agotó. El scheduler es quien decide cómo
// expulsarlas (necesita hablar con UniFi, que vive en otro servicio) y luego
// llama a `marcarSesionFinalizada`.
export async function obtenerSesionesVencidas(): Promise<WifiSessionRecord[]> {
    // Dos motivos para cerrar una sesión, y el segundo alcanza también a las
    // que no vencen nunca:
    //
    //   1. SE LE CUMPLIÓ EL TIEMPO. Las marcadas sin_vencimiento quedan fuera
    //      de esta parte: su expires_at es una fecha lejana sólo para no tener
    //      que permitir NULL en la columna, pero "no vence nunca" tiene que ser
    //      literal, no "vence dentro de un año".
    //
    //   2. ES DE UN DÍA ANTERIOR. Todas las sesiones se cierran al cambiar el
    //      día, sin excepción, y así al otro día todo el mundo vuelve a pasar
    //      por el portal.
    //
    //      POR QUÉ HIZO FALTA. A una sesión sin vencimiento se la autoriza en
    //      UniFi por un año, y su único cierre era la barrida que detecta que
    //      el equipo se fue de la red. Esa barrida se saltea entera cuando la
    //      lista de conectados viene vacía —no se puede distinguir "no hay
    //      nadie" de "el controlador no contestó"—, que es justo lo que pasa de
    //      noche cuando se va el último cliente. Entonces la sesión quedaba
    //      abierta, la autorización de UniFi seguía viva, y al día siguiente esa
    //      persona entraba sin que el portal llegara a aparecer.
    //
    //      Cerrarla acá revoca además su permiso en UniFi (lo hace el
    //      scheduler con lo que devuelve esta consulta), que es lo único que
    //      hace que el portal vuelva a salir.
    //
    //      A quien tiene tiempo fijo no le quita nada: al pasar por el portal
    //      recupera su acceso sin límite solo, porque está guardado contra su
    //      equipo y no contra la sesión que se cerró.
    //
    // El corte del día sale de Node y no de Postgres: la base corre en UTC y su
    // medianoche cae a las 20:00 hora de Venezuela.
    const { rows } = await pool.query<WifiSessionRecord>(
        `SELECT * FROM wifi_sessions
         WHERE status = 'active'
           AND (
               (expires_at <= now() AND NOT sin_vencimiento)
               OR created_at < $1
           )`,
        [inicioDeHoy()]
    );
    return rows;
}

// A quién le falta el nombre y hay que preguntarle a la API. Dos grupos:
//
//   1. Los que NUNCA se consultaron (nombre y fecha de consulta en null). Son
//      los recién registrados, y van PRIMERO siempre: a alguien que acaba de
//      entrar al local se le resuelve el nombre en el próximo ciclo, sin
//      quedar detrás de una tanda de refresco.
//
//   2. Los que quedaron cerrados como "No Encontrado" y ya pasó la ventana de
//      refresco. Antes eran definitivos —se consultaban una sola vez y nunca
//      más—, así que una cédula que el registro civil todavía no tenía cargada
//      quedaba marcada para siempre. Ahora se les vuelve a preguntar cada
//      tantos días, que es lo único que puede destrabarlas solas.
//
// La etiqueta "No Encontrado" NO se borra al reabrirlos: el panel la usa para
// saber que no es un nombre real (ETIQUETAS_SIN_NOMBRE en EditarClienteDialog)
// y borrarla dejaría la fila en blanco sin decir por qué. El cliente vuelve a
// la cola igual; lo que lo hace elegible es la fecha, no la etiqueta.
//
// `nombre_consultado_at IS NULL` con etiqueta puesta es el caso de los que
// vuelven de un respaldo: el archivo trae el nombre pero no el seguimiento, así
// que nunca se consultaron en esta base y entran al primer refresco.
//
// DESDE LA 1.28.0 YA NO SE REFRESCAN. Una cédula que agotó sus 2 pasadas queda
// como "No Encontrado" y el nombre lo escribe la persona en el portal: a la API
// no se le vuelve a preguntar por ella (pedido explícito). Por eso acá solo
// entran las que nunca se consultaron.
export async function obtenerClientesSinNombre(limite: number): Promise<Array<{ id: string; cedula: string }>> {
    const { rows } = await pool.query<{ id: string; cedula: string }>(
        `SELECT id, cedula
         FROM wifi_clients
         WHERE nombre_completo IS NULL AND nombre_consultado_at IS NULL
         ORDER BY created_at ASC
         LIMIT $1`,
        [limite]
    );
    return rows;
}

// Cuántos nombres esperan su consulta y cuántas personas tienen que escribir
// el suyo en el portal. Para la pestaña "API de cédulas" del panel.
export async function contarNombresPendientes(): Promise<{ pendientes: number; pidenNombre: number }> {
    const { rows } = await pool.query<{ pendientes: string; piden: string }>(
        `SELECT count(*) FILTER (WHERE nombre_completo IS NULL AND nombre_consultado_at IS NULL) AS pendientes,
                count(*) FILTER (WHERE requiere_nombre_manual) AS piden
         FROM wifi_clients`
    );
    return { pendientes: Number(rows[0]?.pendientes ?? 0), pidenNombre: Number(rows[0]?.piden ?? 0) };
}

// Guarda el nombre encontrado y marca la cédula como ya consultada.
//
// También apaga el pedido de nombre a mano: si el refresco terminó resolviendo
// la cédula, seguir pidiéndoselo a la persona en el portal sería pedirle algo
// que el sistema ya sabe. Antes no hacía falta —una cédula cerrada no se
// volvía a consultar nunca— pero ahora sí puede pasar.
export async function guardarNombreCliente(clienteId: string, nombre: string): Promise<void> {
    await pool.query(
        `UPDATE wifi_clients
         SET nombre_completo = $1,
             nombre_consultado_at = now(),
             intentos_nombre = 0,
             requiere_nombre_manual = false,
             nombre_por_cliente = false,
             updated_at = now()
         WHERE id = $2`,
        [nombre, clienteId]
    );
}

// Suma una pasada por la API y devuelve cuántas lleva. Solo se llama cuando la
// API realmente contestó algo sobre esa persona: si el servicio está caído, esa
// pasada no cuenta, porque nunca llegó a haber una respuesta que evaluar.
export async function sumarIntentoNombre(clienteId: string): Promise<number> {
    const { rows } = await pool.query<{ intentos_nombre: number }>(
        `UPDATE wifi_clients
         SET intentos_nombre = intentos_nombre + 1, updated_at = now()
         WHERE id = $1
         RETURNING intentos_nombre`,
        [clienteId]
    );
    return rows[0]?.intentos_nombre ?? 0;
}

// Se agotaron las pasadas de ESTA ronda: se deja la etiqueta como nombre para
// que el panel diga qué pasó en vez de mostrar la cédula sola, se anota la
// fecha —que es la que después decide cuándo toca refrescarla— y se activa el
// pedido de nombre en el portal, la única fuente que queda mientras tanto.
//
// El contador de pasadas vuelve a cero a propósito. Cuenta los intentos DE UNA
// RONDA, no los de toda la vida del cliente: si quedara en el tope, la próxima
// ronda de refresco se cerraría con una sola consulta en vez de darle las dos
// pasadas que manda la regla (o las cuatro, según el caso).
export async function marcarNombreAgotado(clienteId: string, etiqueta: string): Promise<void> {
    await pool.query(
        `UPDATE wifi_clients
         SET nombre_completo = $1,
             nombre_consultado_at = now(),
             requiere_nombre_manual = true,
             intentos_nombre = 0,
             updated_at = now()
         WHERE id = $2`,
        [etiqueta, clienteId]
    );
}

// Un nombre escrito por la persona en el portal: al menos 2 palabras (nombre y
// apellido) de 2 letras o más cada una.
//
// Hasta la 1.27 se pedían 3 palabras de 3 letras, y eso dejaba afuera nombres
// reales como "Ana Li" o "José de la Cruz". Con 2 letras por palabra siguen
// quedando afuera las iniciales sueltas. Se aceptan acentos y ñ; no se aceptan
// números ni símbolos, que en un nombre no tienen lugar.
export function validarNombreManual(raw: string | null | undefined): string | null {
    if (!raw) return null;

    const palabras = raw
        .replace(/\s+/g, " ")
        .trim()
        .split(" ")
        .filter((p) => p.length > 0);

    if (palabras.length < 2) return null;
    if (!palabras.every((p) => /^\p{L}+$/u.test(p) && p.length >= 2)) return null;

    return palabras.join(" ").toUpperCase();
}

// El nombre asociado a un documento que NO es de una persona (J, G, P).
//
// Vale otra regla que la de arriba, y es a propósito: "PANADERIA LA ESQUINA
// C.A." no tiene tres palabras de tres letras, y un nombre de empresa puede
// llevar puntos, comas, números o el signo &. Lo único que se descarta es lo que
// no dice nada: vacío, un renglón de símbolos, o una sola letra suelta.
//
// El mínimo de dos LETRAS —no dos caracteres— es lo que hace que "..." o "---"
// no pasen, sin tener que enumerar qué símbolos se aceptan.
export function validarNombreDeEntidad(raw: string | null | undefined): string | null {
    if (!raw) return null;

    const limpio = raw.replace(/\s+/g, " ").trim();
    if (!limpio) return null;

    const letras = limpio.match(/\p{L}/gu)?.length ?? 0;
    if (letras < 2) return null;

    return limpio.toUpperCase();
}

// Los documentos de personas. El resto (J, G, P) son empresas y organismos, y
// llevan el nombre escrito a mano porque el registro civil no los resuelve.
const DOCUMENTOS_DE_PERSONA = ["V", "E"];

export function esDocumentoDePersona(nacionalidad: string): boolean {
    return DOCUMENTOS_DE_PERSONA.includes(nacionalidad.toUpperCase());
}

// Guarda el nombre que escribió la persona en el portal, apaga el pedido y
// deja la marca de que lo escribió ella: el panel lo sombrea en azul.
async function guardarNombreEscritoPorCliente(
    db: { query: typeof pool.query },
    clienteId: string,
    nombre: string
): Promise<void> {
    await db.query(
        `UPDATE wifi_clients
         SET nombre_completo = $1,
             nombre_consultado_at = now(),
             requiere_nombre_manual = false,
             nombre_por_cliente = true,
             updated_at = now()
         WHERE id = $2`,
        [nombre, clienteId]
    );
}

// TEMPORAL (pedido explícito para pruebas): borra TODOS los clientes
// registrados y su historial de sesiones. Pensado para poder repetir el flujo
// de registro desde cero durante las pruebas. Quitar antes de producción.
//
// Devuelve también las MAC afectadas: borrar solo la base no alcanza para que
// el portal vuelva a pedir los datos, porque UniFi sigue considerando
// autorizados a esos dispositivos hasta que se les revoca la autorización
// explícitamente (ver desautorizarClienteUnifi en la ruta que llama a esto).
export async function borrarTodosLosClientes(): Promise<{
    clientes: number;
    sesiones: number;
    macs: string[];
    macsExclusivas: string[];
}> {
    return withTransaction(async (dbClient) => {
        const macsRes = await dbClient.query<{ mac_address: string }>(
            "SELECT DISTINCT mac_address FROM wifi_sessions"
        );

        // Igual que al borrar una persona sola: lo que hace exclusivo a un
        // cliente se indexa por MAC y no cuelga de wifi_clients, así que sin
        // esto quedaban todos en "Clientes exclusivos" después de vaciar la
        // lista de registrados.
        const exclusivas = await dbClient.query<{ mac_address: string }>(
            `SELECT mac_address FROM client_bandwidth
              UNION
             SELECT mac_address FROM client_session_time`
        );
        await dbClient.query("DELETE FROM client_bandwidth");
        await dbClient.query("DELETE FROM client_session_time");
        // client_pending_params tampoco cuelga de wifi_clients con cascada:
        // sin este DELETE quedarían pendientes fantasma de cédulas que ya no
        // existen en ningún lado.
        await dbClient.query("DELETE FROM client_pending_params");

        // Las sesiones primero por la foreign key hacia wifi_clients.
        const sesiones = await dbClient.query("DELETE FROM wifi_sessions");
        const clientes = await dbClient.query("DELETE FROM wifi_clients");
        return {
            clientes: clientes.rowCount ?? 0,
            sesiones: sesiones.rowCount ?? 0,
            macs: macsRes.rows.map((r) => r.mac_address),
            macsExclusivas: exclusivas.rows.map((r) => r.mac_address),
        };
    });
}

// Guarda lo consumido por cada MAC conectada en su sesión activa. Se queda
// con el máximo: los contadores de UniFi se reinician al reasociarse un
// equipo, y bajar el valor perdería lo que ya había gastado en esa sesión.
export async function registrarConsumoDeSesiones(
    consumos: Array<{ mac: string; bytes: number }>
): Promise<void> {
    if (consumos.length === 0) return;

    // De paso se estampa visto_at: esta consulta ya recorre exactamente a los
    // que UniFi ve conectados en este momento, así que es el lugar natural para
    // anotar que siguen en la red. De esa marca depende saber quién se fue.
    await pool.query(
        `UPDATE wifi_sessions s
         SET consumo_bytes = GREATEST(s.consumo_bytes, datos.bytes),
             visto_at = now()
         FROM (
             SELECT UNNEST($1::text[]) AS mac, UNNEST($2::bigint[]) AS bytes
         ) AS datos
         WHERE s.mac_address = datos.mac AND s.status = 'active'`,
        [consumos.map((c) => c.mac), consumos.map((c) => Math.round(c.bytes))]
    );
}

// Sesiones SIN VENCIMIENTO cuyo equipo ya no está en la red.
//
// Sólo las sin vencimiento a propósito. Una sesión normal se agota sola en sus
// 30 minutos: si alguien se va y vuelve dentro de ese rato, el tiempo que le
// queda es suyo y no hay nada que cerrar. Las sin vencimiento, en cambio, no se
// agotan nunca — sin esto, quien se fue del local seguía autorizado en UniFi
// para siempre.
//
// El margen evita confundir un bache de señal con una ida: la cobertura de este
// local va de -75 a -93 dBm, así que un teléfono puede desaparecer de la lista
// unos segundos sin haberse movido.
export async function obtenerSesionesIlimitadasDesconectadas(
    minutosAusente: number
): Promise<WifiSessionRecord[]> {
    const { rows } = await pool.query<WifiSessionRecord>(
        `SELECT * FROM wifi_sessions
         WHERE status = 'active'
           AND sin_vencimiento
           AND visto_at < now() - ($1 || ' minutes')::interval`,
        [minutosAusente]
    );
    return rows;
}

// Corte entre "solo se conectó" y "navegó". 512 KB es poco más que abrir un
// par de páginas: por debajo de eso el teléfono prácticamente solo se asoció
// a la red (chequeos de conectividad, notificaciones) sin llegar a usarla.
export const BYTES_UMBRAL_NAVEGO = 512 * 1024;

export interface ResumenCliente {
    cedula: string;
    nombre_completo: string | null;
    // El nombre lo escribió la persona en el portal (1.28.0).
    nombre_por_cliente: boolean;
    telefono: string | null;
    // null = está registrado pero nunca llegó a conectarse. Pasa con los
    // clientes que vuelven de un respaldo: el archivo trae a las personas pero
    // no su historial, a propósito.
    ultima_conexion: string | null;
    veces_conectado: number;
    veces_navego: number;
    macs: string[];
}

// Una fila por PERSONA (no por dispositivo): junta todas las sesiones de
// todos sus equipos dentro del rango de fechas pedido.
//
// POR QUE ES UN LEFT JOIN Y NO UN JOIN
//
// Con un JOIN normal, quien está registrado pero nunca abrió una sesión
// desaparecía de la lista. Y "Clientes Registrados" es el padrón: si alguien
// está registrado tiene que estar ahí, se haya conectado o no.
//
// Se notó al restaurar un respaldo. El archivo trae a las personas pero NO su
// historial de conexiones —eso es a propósito, ver respaldoService— así que
// después de restaurar quedaban 134 de 177 clientes invisibles: estaban en la
// base, pero la pantalla no los mostraba. Pasaba lo mismo, sin que nadie lo
// hubiera notado, con cualquier cliente cuyas sesiones se hubieran depurado.
//
// Detalles que importan en esta consulta:
//
//   - Las fechas van en el ON y no en el WHERE. En el WHERE descartarían las
//     filas sin sesión, que es justo lo que se quiere conservar.
//   - COUNT(s.id) y no COUNT(*): con COUNT(*) un cliente sin sesiones contaría
//     una, porque el LEFT JOIN le deja igual una fila con todo en null.
//   - El ARRAY_AGG lleva FILTER: sin él, ese mismo cliente saldría con un
//     arreglo {null} en vez de vacío.
//   - Cuando SÍ hay filtro de fechas se exige tener sesión, porque preguntar
//     "quién se conectó en marzo" no debería devolver a quien nunca se conectó.
export async function obtenerResumenClientes(
    desde: string | null,
    hasta: string | null
): Promise<ResumenCliente[]> {
    const { rows } = await pool.query<ResumenCliente>(
        `SELECT c.cedula,
                c.nombre_completo,
                c.nombre_por_cliente,
                c.telefono,
                MAX(s.started_at)                                            AS ultima_conexion,
                COUNT(s.id) FILTER (WHERE s.consumo_bytes <= $3)::int        AS veces_conectado,
                COUNT(s.id) FILTER (WHERE s.consumo_bytes >  $3)::int        AS veces_navego,
                COALESCE(
                    ARRAY_AGG(DISTINCT s.mac_address) FILTER (WHERE s.mac_address IS NOT NULL),
                    ARRAY[]::varchar[]
                )                                                            AS macs
         FROM wifi_clients c
         LEFT JOIN wifi_sessions s
                ON s.client_id = c.id
               AND ($1::timestamptz IS NULL OR s.started_at >= $1)
               AND ($2::timestamptz IS NULL OR s.started_at <= $2)
         WHERE ($1::timestamptz IS NULL AND $2::timestamptz IS NULL)
            OR s.id IS NOT NULL
         GROUP BY c.id, c.cedula, c.nombre_completo, c.nombre_por_cliente, c.telefono
         ORDER BY MAX(s.started_at) DESC NULLS LAST, c.cedula`,
        [desde, hasta, BYTES_UMBRAL_NAVEGO]
    );
    return rows;
}

export async function marcarSesionFinalizada(sessionId: string, status: "expired" | "kicked"): Promise<void> {
    await pool.query(`UPDATE wifi_sessions SET status = $1, ended_at = now() WHERE id = $2`, [status, sessionId]);
}

// Cambia cuánto le falta a la sesión ACTIVA de esta MAC para vencer — a
// diferencia de bloquear/ancho de banda, esto no tiene sentido si el cliente
// no está conectado en este momento (no hay "sesión" para extender). Devuelve
// null si no hay ninguna sesión activa para esa MAC.
// minutos = 0 -> no vence nunca. Eso se guarda en sin_vencimiento, no se
// deduce de expires_at: así el panel puede volver a mostrar exactamente el 0
// que se aplicó, en vez de los minutos que falten para la fecha lejana.
//
// minutos_asignados guarda el valor tal cual lo escribió el administrador,
// que es lo que se muestra al reabrir el diálogo y lo que hace que el cliente
// figure como exclusivo por tiempo.
export async function extenderSesion(mac: string, minutos: number): Promise<WifiSessionRecord | null> {
    const sinVencimiento = minutos <= 0;
    const minutosEfectivos = sinVencimiento ? MINUTOS_SESION_ILIMITADA : minutos;

    const { rows } = await pool.query<WifiSessionRecord>(
        `UPDATE wifi_sessions
         SET expires_at = now() + ($1 || ' minutes')::interval,
             sin_vencimiento = $2,
             minutos_asignados = $3
         WHERE id = (
             SELECT id FROM wifi_sessions
             WHERE mac_address = $4 AND status = 'active'
             ORDER BY created_at DESC
             LIMIT 1
         )
         RETURNING *`,
        [minutosEfectivos, sinVencimiento, sinVencimiento ? 0 : minutos, mac.toLowerCase()]
    );
    return rows[0] ?? null;
}

// Deshace la personalización: la sesión vuelve a la duración del sistema
// (contada desde ahora) y el cliente deja de figurar como exclusivo por
// tiempo. Se usa desde "Clientes exclusivos" -> Restablecer.
export async function restablecerSesionPorDefecto(mac: string): Promise<WifiSessionRecord | null> {
    const segundos = await getSessionDurationSeconds();

    const { rows } = await pool.query<WifiSessionRecord>(
        `UPDATE wifi_sessions
         SET expires_at = now() + ($1 || ' seconds')::interval,
             sin_vencimiento = false,
             minutos_asignados = NULL
         WHERE id = (
             SELECT id FROM wifi_sessions
             WHERE mac_address = $2 AND status = 'active'
             ORDER BY created_at DESC
             LIMIT 1
         )
         RETURNING *`,
        [segundos, mac.toLowerCase()]
    );
    return rows[0] ?? null;
}
