import { pool } from "../db/pool";
import { logger } from "../config/logger";
import { obtenerOCrearGrupoVelocidad, asignarGrupoVelocidad, obtenerUserIdPorMac } from "./unifiService";
import { aplicarTopeCliente, quitarTopeCliente, ipDeCliente } from "./mikrotikService";

// pool o el cliente de una transacción abierta (withTransaction). Las
// funciones que lo reciben así pueden llamarse DENTRO de una transacción
// ajena (ven sus escrituras todavía no comiteadas) o sueltas, sin abrir una
// propia.
type DB = import("pg").Pool | import("pg").PoolClient;

export interface ClienteBloqueado {
    id: string;
    mac_address: string;
    cedula: string | null;
    nombre_completo: string | null;
    // Teléfono registrado de esa cédula. Se busca por cédula y no se guarda en
    // client_blocks porque el bloqueo puede ser anterior al registro, y porque
    // si la persona corrige su teléfono tiene que verse el corregido.
    telefono: string | null;
    hostname: string | null;
    blocked_until: string | null; // null = de por vida
    motivo: string | null;
    created_by: string | null;
    created_at: string;
    // Tiene velocidad o tiempo de sesión propios (se pinta la fila).
    es_exclusivo: boolean;
}

// Un cliente es "exclusivo" si se le personalizó la velocidad, el tiempo de
// sesión, o ambos. Por eso las dos mitades pueden venir en null.
export interface ClienteExclusivo {
    mac_address: string;
    cedula: string | null;
    nombre_completo: string | null;
    telefono: string | null;
    hostname: string | null;
    // null = velocidad normal (exclusivo solo por tiempo).
    down_mbps: number | null;
    up_mbps: number | null;
    // null = tiempo normal (exclusivo solo por velocidad).
    minutos_asignados: number | null;
    sin_vencimiento: boolean;
    expires_at: string | null;
    // Minutos fijos que recibe este dispositivo cada vez que se conecta
    // (null = no tiene tiempo fijo, usa el del sistema).
    minutos_persistentes: number | null;
    created_by: string | null;
    updated_at: string;
}

interface DatosCliente {
    cedula?: string | null;
    nombreCompleto?: string | null;
    hostname?: string | null;
    actor?: string | null;
}

// Un problema del controlador (caído, sesión rechazada, red) no debe tumbar la
// operación entera: el cambio se guarda igual en la base y queda registrado
// en el log, para que el administrador vea qué pasó en vez de un error genérico.
async function sinRomperSiUnifiFalla<T>(descripcion: string, fn: () => Promise<T>): Promise<T | null> {
    try {
        return await fn();
    } catch (err) {
        logger.error({ err, operacion: descripcion }, "Operación de UniFi falló; se continúa igual");
        return null;
    }
}

// Datos de identificación del cliente a partir de su MAC, para poder mostrar
// la lista de bloqueados/exclusivos sin que el cliente esté conectado.
//
// Sale de la ficha (wifi_client_macs), no del historial de sesiones: si a
// alguien le quitaron ese equipo desde "Clientes Registrados", el equipo ya no
// es suyo y no puede quedar estampado con su cédula al bloquearlo. Ver la nota
// larga en identidadesPorMac (más abajo).
async function datosDesdeMac(mac: string): Promise<{ cedula: string | null; nombre: string | null }> {
    const { rows } = await pool.query<{ cedula: string; nombre_completo: string | null }>(
        `SELECT c.cedula, c.nombre_completo
         FROM wifi_client_macs m
         JOIN wifi_clients c ON c.id = m.client_id
         WHERE m.mac_address = $1
         ORDER BY m.visto_at DESC
         LIMIT 1`,
        [mac]
    );
    return { cedula: rows[0]?.cedula ?? null, nombre: rows[0]?.nombre_completo ?? null };
}

// ---------------------------------------------------------------------------
// Bloqueos
// ---------------------------------------------------------------------------

// minutos = 0 (o null) significa bloqueo de por vida.
export async function bloquearCliente(
    mac: string,
    minutos: number,
    datos: DatosCliente = {}
): Promise<ClienteBloqueado> {
    const macNormalizada = mac.toLowerCase();
    const identidad = await datosDesdeMac(macNormalizada);

    const bloqueadoHasta = minutos > 0 ? new Date(Date.now() + minutos * 60_000) : null;

    const { rows } = await pool.query<ClienteBloqueado>(
        `INSERT INTO client_blocks (mac_address, cedula, nombre_completo, hostname, blocked_until, motivo, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (mac_address) DO UPDATE
            SET blocked_until = EXCLUDED.blocked_until,
                motivo        = EXCLUDED.motivo,
                created_by    = EXCLUDED.created_by,
                hostname      = COALESCE(EXCLUDED.hostname, client_blocks.hostname),
                updated_at    = now()
         RETURNING *`,
        [
            macNormalizada,
            datos.cedula ?? identidad.cedula,
            datos.nombreCompleto ?? identidad.nombre,
            datos.hostname ?? null,
            bloqueadoHasta,
            null,
            datos.actor ?? null,
        ]
    );

    return rows[0];
}

export async function cambiarTiempoBloqueo(mac: string, minutos: number): Promise<ClienteBloqueado | null> {
    const bloqueadoHasta = minutos > 0 ? new Date(Date.now() + minutos * 60_000) : null;
    const { rows } = await pool.query<ClienteBloqueado>(
        `UPDATE client_blocks
         SET blocked_until = $1, updated_at = now()
         WHERE mac_address = $2
         RETURNING *`,
        [bloqueadoHasta, mac.toLowerCase()]
    );
    return rows[0] ?? null;
}

export async function liberarCliente(mac: string): Promise<boolean> {
    const macNormalizada = mac.toLowerCase();
    const { rowCount } = await pool.query("DELETE FROM client_blocks WHERE mac_address = $1", [macNormalizada]);
    return (rowCount ?? 0) > 0;
}

// es_exclusivo se calcula acá para poder pintar la fila del mismo amarillo que
// en el resto del panel: un cliente bloqueado igual puede tener velocidad o
// tiempo propios, y conviene verlo antes de liberarlo.
export async function listarBloqueados(): Promise<ClienteBloqueado[]> {
    const { rows } = await pool.query<ClienteBloqueado>(
        `SELECT b.*,
                (SELECT c.telefono FROM wifi_clients c WHERE c.cedula = b.cedula) AS telefono,
                (   EXISTS (SELECT 1 FROM client_bandwidth cb
                            WHERE cb.mac_address = b.mac_address)
                 OR EXISTS (SELECT 1 FROM client_session_time ct
                            WHERE ct.mac_address = b.mac_address)
                 OR EXISTS (SELECT 1 FROM wifi_sessions s
                            WHERE s.mac_address = b.mac_address
                              AND s.status = 'active'
                              AND s.minutos_asignados IS NOT NULL)
                ) AS es_exclusivo
         FROM client_blocks b
         ORDER BY b.created_at DESC`
    );
    return rows;
}

// Usado por el portal: un bloqueado no puede registrarse ni reconectarse.
// Los permanentes (blocked_until NULL) siempre cuentan como bloqueados.
export async function estaBloqueado(mac: string): Promise<{ bloqueado: boolean; hasta: string | null }> {
    const { rows } = await pool.query<{ blocked_until: string | null }>(
        `SELECT blocked_until FROM client_blocks
         WHERE mac_address = $1 AND (blocked_until IS NULL OR blocked_until > now())`,
        [mac.toLowerCase()]
    );
    if (rows.length === 0) return { bloqueado: false, hasta: null };
    return { bloqueado: true, hasta: rows[0].blocked_until };
}

// Bloqueos cuyo tiempo ya venció: el scheduler los libera.
export async function obtenerBloqueosVencidos(): Promise<ClienteBloqueado[]> {
    const { rows } = await pool.query<ClienteBloqueado>(
        "SELECT * FROM client_blocks WHERE blocked_until IS NOT NULL AND blocked_until <= now()"
    );
    return rows;
}

// ---------------------------------------------------------------------------
// Ancho de banda (velocidad) por cliente
// ---------------------------------------------------------------------------

// Todos los dispositivos de la misma persona. La velocidad es un ajuste DE LA
// PERSONA, no del equipo: si alguien tiene dos celulares registrados con su
// cédula, los dos reciben la misma velocidad (cada uno completa, no repartida
// entre ambos — UniFi aplica el límite por dispositivo).
//
// Si la MAC todavía no está asociada a ninguna cédula (un equipo conectado que
// nunca se registró en el portal), devuelve solo esa MAC: no hay persona a la
// cual propagarle nada.
async function macsDeLaMismaPersona(mac: string): Promise<string[]> {
    const { rows } = await pool.query<{ mac_address: string }>(
        `SELECT DISTINCT s.mac_address
         FROM wifi_sessions s
         JOIN wifi_clients c ON c.id = s.client_id
         WHERE c.cedula = (
             SELECT c2.cedula
             FROM wifi_sessions s2
             JOIN wifi_clients c2 ON c2.id = s2.client_id
             WHERE s2.mac_address = $1
             ORDER BY s2.created_at DESC
             LIMIT 1
         )`,
        [mac]
    );

    const macs = rows.map((r) => r.mac_address);
    return macs.includes(mac) ? macs : [mac, ...macs];
}

export async function asignarAnchoDeBanda(
    mac: string,
    downMbps: number,
    upMbps: number,
    datos: DatosCliente = {}
): Promise<{ macsAfectadas: string[] }> {
    const macNormalizada = mac.toLowerCase();
    const identidad = await datosDesdeMac(macNormalizada);
    const macs = await macsDeLaMismaPersona(macNormalizada);

    // El grupo de velocidad de UniFi se reutiliza entre todos: mismo par
    // bajada/subida, un solo grupo.
    const grupoId = await sinRomperSiUnifiFalla("crear grupo de velocidad", () =>
        obtenerOCrearGrupoVelocidad(downMbps, upMbps)
    );

    for (const macDestino of macs) {
        if (grupoId) {
            const userId = await sinRomperSiUnifiFalla("buscar cliente en UniFi", () =>
                obtenerUserIdPorMac(macDestino)
            );
            if (userId) {
                await sinRomperSiUnifiFalla("asignar velocidad", () => asignarGrupoVelocidad(userId, grupoId));
            } else {
                logger.warn(
                    { mac: macDestino },
                    "UniFi todavía no conoce esta MAC: la velocidad se aplicará cuando el cliente se conecte"
                );
            }
        }

        await pool.query(
            `INSERT INTO client_bandwidth
                (mac_address, cedula, nombre_completo, hostname, down_mbps, up_mbps, unifi_usergroup_id, created_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             ON CONFLICT (mac_address) DO UPDATE
                SET down_mbps          = EXCLUDED.down_mbps,
                    up_mbps            = EXCLUDED.up_mbps,
                    unifi_usergroup_id = EXCLUDED.unifi_usergroup_id,
                    created_by         = EXCLUDED.created_by,
                    hostname           = COALESCE(EXCLUDED.hostname, client_bandwidth.hostname),
                    updated_at         = now()`,
            [
                macDestino,
                datos.cedula ?? identidad.cedula,
                datos.nombreCompleto ?? identidad.nombre,
                macDestino === macNormalizada ? datos.hostname ?? null : null,
                downMbps,
                upMbps,
                grupoId,
                datos.actor ?? null,
            ]
        );

        // Y la cola en el router, que es la que se cumple de verdad. Necesita
        // la IP actual: si el equipo está apagado no la tiene, y la cola se va
        // a crear igual cuando vuelva a conectarse (ver
        // reaplicarAnchoDeBandaSiCorresponde).
        const ip = await ipDeCliente(macDestino);
        if (ip) {
            await aplicarTopeCliente(macDestino, ip, downMbps, upMbps);
        } else {
            logger.info(
                { mac: macDestino },
                "Sin dirección asignada todavía: la velocidad propia se aplicará al conectarse"
            );
        }
    }

    return { macsAfectadas: macs };
}

// Lo saca de la lista de exclusivos y lo devuelve al grupo por defecto de
// UniFi (la velocidad normal del resto de los invitados).
// Se quita de todos los dispositivos de la persona, igual que al asignarla:
// si no, el equipo restante seguiría con la velocidad vieja.
export async function quitarAnchoDeBanda(mac: string): Promise<boolean> {
    const macNormalizada = mac.toLowerCase();
    const macs = await macsDeLaMismaPersona(macNormalizada);
    let borradas = 0;

    for (const macDestino of macs) {
        const userId = await sinRomperSiUnifiFalla("buscar cliente en UniFi", () => obtenerUserIdPorMac(macDestino));
        if (userId) {
            await sinRomperSiUnifiFalla("devolver a velocidad normal", () => asignarGrupoVelocidad(userId, ""));
        }

        // La cola del router se borra siempre, exista o no la fila: si quedara
        // colgada, esa persona seguiría con su velocidad vieja para siempre.
        await quitarTopeCliente(macDestino);

        const { rowCount } = await pool.query("DELETE FROM client_bandwidth WHERE mac_address = $1", [macDestino]);
        borradas += rowCount ?? 0;
    }

    return borradas > 0;
}

// Tiempo fijo del dispositivo, el que se le vuelve a aplicar en cada conexión.
//
// `db` es opcional y por defecto es el pool: se pasa el cliente de una
// transacción abierta cuando hace falta ver, en la misma consulta, una fila
// que se acaba de escribir dentro de esa transacción y todavía no se comiteó
// (ver heredarTiempoSiCorresponde, llamado antes que esto en registrarCliente).
export async function obtenerTiempoPersistente(mac: string, db: DB = pool): Promise<number | null> {
    const { rows } = await db.query<{ minutos: number }>(
        "SELECT minutos FROM client_session_time WHERE mac_address = $1",
        [mac.toLowerCase()]
    );
    return rows[0]?.minutos ?? null;
}

export async function guardarTiempoPersistente(
    mac: string,
    minutos: number,
    datos: DatosCliente = {}
): Promise<void> {
    const macNormalizada = mac.toLowerCase();
    const identidad = await datosDesdeMac(macNormalizada);

    await pool.query(
        `INSERT INTO client_session_time (mac_address, minutos, cedula, nombre_completo, hostname, created_by)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (mac_address) DO UPDATE
            SET minutos    = EXCLUDED.minutos,
                created_by = EXCLUDED.created_by,
                hostname   = COALESCE(EXCLUDED.hostname, client_session_time.hostname),
                updated_at = now()`,
        [
            macNormalizada,
            minutos,
            datos.cedula ?? identidad.cedula,
            datos.nombreCompleto ?? identidad.nombre,
            datos.hostname ?? null,
            datos.actor ?? null,
        ]
    );
}

// Para pintar el estado del interruptor en cada fila sin una consulta por MAC.
export async function obtenerTiemposPersistentesPorMac(): Promise<Map<string, number>> {
    const { rows } = await pool.query<{ mac_address: string; minutos: number }>(
        "SELECT mac_address, minutos FROM client_session_time"
    );
    return new Map(rows.map((r) => [r.mac_address, r.minutos]));
}

export async function quitarTiempoPersistente(mac: string): Promise<boolean> {
    const { rowCount } = await pool.query("DELETE FROM client_session_time WHERE mac_address = $1", [
        mac.toLowerCase(),
    ]);
    return (rowCount ?? 0) > 0;
}

// Une las tres formas de ser exclusivo: velocidad propia, tiempo propio en la
// sesión actual, o tiempo fijo que se repite en cada conexión.
//
// La mitad de "tiempo de la sesión actual" sale de la sesión ACTIVA: por eso
// un tiempo finito de una sola vez desaparece solo de la lista cuando esa
// sesión vence. En cambio un tiempo fijo (client_session_time) o uno sin
// vencimiento se quedan hasta que un administrador los restablezca. Y si el
// cliente conserva alguna otra característica exclusiva, sigue en la lista
// aunque pierda las demás.
export async function listarExclusivos(): Promise<ClienteExclusivo[]> {
    const { rows } = await pool.query<ClienteExclusivo>(
        `WITH sesion_personalizada AS (
             SELECT DISTINCT ON (s.mac_address)
                    s.mac_address, s.expires_at, s.sin_vencimiento, s.minutos_asignados, s.client_id
             FROM wifi_sessions s
             WHERE s.status = 'active' AND s.minutos_asignados IS NOT NULL
             ORDER BY s.mac_address, s.created_at DESC
         ),
         macs AS (
             SELECT mac_address FROM client_bandwidth
             UNION
             SELECT mac_address FROM sesion_personalizada
             UNION
             SELECT mac_address FROM client_session_time
         )
         SELECT m.mac_address,
                COALESCE(b.cedula, t.cedula, c.cedula)                   AS cedula,
                COALESCE(b.nombre_completo, t.nombre_completo, c.nombre_completo) AS nombre_completo,
                -- Se resuelve contra wifi_clients por cédula: client_bandwidth y
                -- client_session_time guardan una copia del nombre pero no del
                -- teléfono, y además así se ve el teléfono corregido si se
                -- editó desde el panel.
                COALESCE(
                    c.telefono,
                    (SELECT w.telefono FROM wifi_clients w
                     WHERE w.cedula = COALESCE(b.cedula, t.cedula))
                )                                                        AS telefono,
                COALESCE(b.hostname, t.hostname)                         AS hostname,
                b.down_mbps,
                b.up_mbps,
                sp.minutos_asignados,
                COALESCE(sp.sin_vencimiento, false)                      AS sin_vencimiento,
                sp.expires_at,
                t.minutos                                                AS minutos_persistentes,
                COALESCE(b.created_by, t.created_by)                     AS created_by,
                COALESCE(b.updated_at, t.updated_at, sp.expires_at)      AS updated_at
         FROM macs m
         LEFT JOIN client_bandwidth b      ON b.mac_address = m.mac_address
         LEFT JOIN sesion_personalizada sp ON sp.mac_address = m.mac_address
         LEFT JOIN client_session_time t   ON t.mac_address = m.mac_address
         LEFT JOIN wifi_clients c          ON c.id = sp.client_id
         ORDER BY updated_at DESC`
    );
    return unirPorPersona(rows);
}

// UNA FILA POR PERSONA, no por equipo.
//
// La consulta de arriba trabaja por MAC, porque así están guardadas la
// velocidad y el tiempo. Pero alguien con dos equipos aparecía dos veces, como
// si fueran dos clientes exclusivos distintos —y peor: cada fila mostraba sólo
// la mitad de lo que tiene, porque la velocidad podía estar en un equipo y el
// tiempo fijo en el otro.
//
// Acá se juntan en una sola fila con TODO lo que esa persona tiene. De cada
// característica se toma la del equipo que se tocó más recientemente, que es la
// que está vigente; las filas ya vienen ordenadas por eso.
//
// Los botones de la fila actúan sobre `mac_address`, y eso sigue siendo
// correcto con una sola fila: asignar o restablecer velocidad y tiempo se
// propaga a todos los equipos de la misma cédula (ver macsDeLaMismaPersona).
//
// Quien no tiene cédula —un equipo que UniFi conoce pero que nunca pasó por el
// portal— no se puede agrupar con nadie, así que se queda con su propia fila.
function unirPorPersona(filas: ClienteExclusivo[]): ClienteExclusivo[] {
    const porPersona = new Map<string, ClienteExclusivo>();

    for (const fila of filas) {
        const clave = fila.cedula ?? `mac:${fila.mac_address}`;
        const previa = porPersona.get(clave);

        if (!previa) {
            porPersona.set(clave, { ...fila });
            continue;
        }

        // `previa` es la más reciente (las filas llegan ordenadas), así que
        // sólo se completa lo que le falte con lo del equipo más viejo.
        porPersona.set(clave, {
            ...previa,
            nombre_completo: previa.nombre_completo ?? fila.nombre_completo,
            telefono: previa.telefono ?? fila.telefono,
            hostname: previa.hostname ?? fila.hostname,
            down_mbps: previa.down_mbps ?? fila.down_mbps,
            up_mbps: previa.up_mbps ?? fila.up_mbps,
            minutos_asignados: previa.minutos_asignados ?? fila.minutos_asignados,
            sin_vencimiento: previa.sin_vencimiento || fila.sin_vencimiento,
            expires_at: previa.expires_at ?? fila.expires_at,
            minutos_persistentes: previa.minutos_persistentes ?? fila.minutos_persistentes,
            created_by: previa.created_by ?? fila.created_by,
        });
    }

    return [...porPersona.values()];
}

// Reaplica la velocidad guardada cuando el cliente se conecta.
//
// Hace falta porque al asignar la velocidad UniFi puede no conocer todavía esa
// MAC (nunca se asoció a la red): en ese momento el grupo no se le puede
// asignar y quedaría guardado en la base pero sin efecto real. Al registrarse
// o reconectarse el cliente ya existe en UniFi, así que es el momento correcto
// para aplicarlo.
export async function reaplicarAnchoDeBandaSiCorresponde(mac: string): Promise<void> {
    const macNormalizada = mac.toLowerCase();

    const { rows } = await pool.query<{ down_mbps: number; up_mbps: number; unifi_usergroup_id: string | null }>(
        "SELECT down_mbps, up_mbps, unifi_usergroup_id FROM client_bandwidth WHERE mac_address = $1",
        [macNormalizada]
    );
    let config = rows[0];

    // Equipo nuevo de una persona que ya tenía velocidad propia: la hereda,
    // porque el ajuste es de la persona y no del dispositivo. Recién acá se
    // puede hacer: es el momento en que este MAC queda ligado a una cédula.
    if (!config) {
        const heredado = await pool.query<{
            down_mbps: number;
            up_mbps: number;
            unifi_usergroup_id: string | null;
        }>(
            `SELECT b.down_mbps, b.up_mbps, b.unifi_usergroup_id
             FROM client_bandwidth b
             WHERE b.mac_address = ANY($1::text[])
             LIMIT 1`,
            [await macsDeLaMismaPersona(macNormalizada)]
        );
        config = heredado.rows[0];
        if (!config) return;

        const identidad = await datosDesdeMac(macNormalizada);
        await pool.query(
            `INSERT INTO client_bandwidth
                (mac_address, cedula, nombre_completo, down_mbps, up_mbps, unifi_usergroup_id)
             VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT (mac_address) DO NOTHING`,
            [
                macNormalizada,
                identidad.cedula,
                identidad.nombre,
                config.down_mbps,
                config.up_mbps,
                config.unifi_usergroup_id,
            ]
        );
        logger.info(
            { mac: macNormalizada, down: config.down_mbps, up: config.up_mbps },
            "Dispositivo nuevo hereda la velocidad propia de su dueño"
        );
    }

    await sinRomperSiUnifiFalla("reaplicar velocidad al conectarse", async () => {
        const grupoId = config.unifi_usergroup_id ?? (await obtenerOCrearGrupoVelocidad(config.down_mbps, config.up_mbps));
        if (!grupoId) return null;

        const userId = await obtenerUserIdPorMac(macNormalizada);
        if (!userId) return null;

        await asignarGrupoVelocidad(userId, grupoId);
        logger.info({ mac: macNormalizada, grupoId }, "Velocidad personalizada reaplicada al conectarse");
        return true;
    });
}

// Rehace la cola del router para un cliente con velocidad propia.
//
// POR QUÉ VA APARTE Y EN CADA CONEXIÓN. Las colas de RouterOS trabajan sobre
// direcciones IP, y la del invitado la reparte el DHCP: cambia sola cada tanto,
// y con más razón en un teléfono que entra y sale del local. Una cola apuntando
// a una dirección vieja no limita a nadie —y peor, podría limitar a quien
// heredara esa dirección después—. Por eso se rehace en cada registro y en cada
// reconexión, que es cuando sabemos que el equipo está adentro y con dirección
// puesta.
export async function reaplicarColaDelRouterSiCorresponde(mac: string): Promise<void> {
    const macNormalizada = mac.toLowerCase();

    // NADA de acá adentro puede impedir que una persona entre a internet.
    //
    // Esto corre dentro del registro y de la reconexión del portal. Si el router
    // estuviera apagado o la consulta fallara, sin este try la excepción subiría
    // hasta la ruta, el portal devolvería error y el invitado se quedaría sin
    // conectarse — por no poder ajustarle una velocidad que casi nadie tiene.
    // El precio de fallar acá es que esa persona navega a la velocidad normal.
    try {
        const { rows } = await pool.query<{ down_mbps: number; up_mbps: number }>(
            "SELECT down_mbps, up_mbps FROM client_bandwidth WHERE mac_address = $1",
            [macNormalizada]
        );
        const config = rows[0];
        // Sin velocidad propia no hay nada que hacer: la cola base ya le da la
        // velocidad normal sin que tengamos que tocar el router. Es el caso de
        // casi todos, y por eso se sale antes de hacerle ninguna consulta.
        if (!config) return;

        const ip = await ipDeCliente(macNormalizada);
        if (!ip) {
            logger.warn(
                { mac: macNormalizada },
                "MikroTik: no se encontró la dirección del cliente, no se pudo aplicar su velocidad"
            );
            return;
        }

        await aplicarTopeCliente(macNormalizada, ip, config.down_mbps, config.up_mbps);
    } catch (err) {
        logger.error({ err, mac: macNormalizada }, "MikroTik: falló al reaplicar la velocidad propia, se sigue igual");
    }
}

// Equivalente a "heredar velocidad" (más arriba) pero para el tiempo fijo.
//
// La velocidad ya sigue a la persona: reaplicarAnchoDeBandaSiCorresponde
// recorre macsDeLaMismaPersona() y hereda la fila a un equipo nuevo. El
// tiempo fijo NO tenía nada equivalente — obtenerTiempoPersistente solo mira
// la MAC exacta — así que un segundo dispositivo de la misma persona volvía
// al tiempo por defecto. Confirmado con una prueba real el 07-09-2026:
// velocidad se heredaba, tiempo no.
//
// Va ANTES de duracionParaMac en registrarCliente/reconectarCliente, con el
// mismo `db` que esté usando quien llama, para que la sesión que se está por
// crear ya vea el tiempo heredado (o el consumido de un pendiente, ver más
// abajo) al decidir cuánto va a durar.
export async function heredarTiempoSiCorresponde(db: DB, mac: string, cedula: string): Promise<void> {
    const macNormalizada = mac.toLowerCase();

    const propio = await db.query<{ minutos: number }>(
        "SELECT minutos FROM client_session_time WHERE mac_address = $1",
        [macNormalizada]
    );
    if (propio.rows[0]) return; // esta MAC ya tiene su propio tiempo fijo.

    // Por wifi_sessions/wifi_clients, no por la columna .cedula de
    // client_session_time: esa columna es solo una copia para mostrar y en
    // filas viejas puede no coincidir con quién es dueño de verdad hoy.
    const heredado = await db.query<{ minutos: number }>(
        `SELECT t.minutos
         FROM client_session_time t
         WHERE t.mac_address = ANY(
             SELECT DISTINCT s.mac_address
             FROM wifi_sessions s
             JOIN wifi_clients c ON c.id = s.client_id
             WHERE c.cedula = $1
         )
         LIMIT 1`,
        [cedula]
    );
    const config = heredado.rows[0];
    if (!config) return;

    await db.query(
        `INSERT INTO client_session_time (mac_address, minutos, cedula)
         VALUES ($1, $2, $3)
         ON CONFLICT (mac_address) DO NOTHING`,
        [macNormalizada, config.minutos, cedula]
    );
    logger.info(
        { mac: macNormalizada, minutos: config.minutos },
        "Dispositivo nuevo hereda el tiempo fijo de su dueño"
    );
}

// ---------------------------------------------------------------------------
// Parámetros pendientes por cédula (sin necesitar un dispositivo)
// ---------------------------------------------------------------------------
//
// client_bandwidth y client_session_time exigen mac_address: no hay dónde
// dejar "para esta persona, cuando aparezca" para alguien que nunca se
// conectó o que hoy no tiene ningún dispositivo visible. client_pending_params
// es ese buzón, indexado por cédula (migración 023).
//
// Es un pendiente de un solo uso: al primer registro/reconexión de esa
// cédula (con la MAC que sea) se copia a las tablas de siempre para esa MAC y
// la fila de acá se borra. De ahí en más, esa MAC ya tiene su propia fila y
// sigue las reglas normales (incluida la herencia a otros equipos del mismo
// dueño, arriba).

export interface ParametroPendiente {
    cedula: string;
    nombre_completo: string | null;
    down_mbps: number | null;
    up_mbps: number | null;
    minutos: number | null;
    created_by: string | null;
    updated_at: string;
    // false = la cédula todavía no está en wifi_clients (se preparó de
    // antemano, para alguien que ni se registró). El panel lo puede avisar.
    persona_existe: boolean;
}

async function datosPersonaPorCedula(cedula: string): Promise<{ existe: boolean; nombre: string | null }> {
    const { rows } = await pool.query<{ nombre_completo: string | null }>(
        "SELECT nombre_completo FROM wifi_clients WHERE cedula = $1",
        [cedula]
    );
    return { existe: rows.length > 0, nombre: rows[0]?.nombre_completo ?? null };
}

export async function listarPendientes(): Promise<ParametroPendiente[]> {
    const { rows } = await pool.query<ParametroPendiente>(
        `SELECT p.cedula, p.nombre_completo, p.down_mbps, p.up_mbps, p.minutos, p.created_by, p.updated_at,
                EXISTS (SELECT 1 FROM wifi_clients w WHERE w.cedula = p.cedula) AS persona_existe
         FROM client_pending_params p
         ORDER BY p.updated_at DESC`
    );
    return rows;
}

export async function guardarPendienteAncho(
    cedula: string,
    downMbps: number,
    upMbps: number,
    datos: DatosCliente = {}
): Promise<ParametroPendiente> {
    const persona = await datosPersonaPorCedula(cedula);
    const nombre = datos.nombreCompleto ?? persona.nombre;

    const { rows } = await pool.query<Omit<ParametroPendiente, "persona_existe">>(
        `INSERT INTO client_pending_params (cedula, nombre_completo, down_mbps, up_mbps, created_by)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (cedula) DO UPDATE
            SET down_mbps       = EXCLUDED.down_mbps,
                up_mbps         = EXCLUDED.up_mbps,
                nombre_completo = COALESCE(EXCLUDED.nombre_completo, client_pending_params.nombre_completo),
                created_by      = EXCLUDED.created_by,
                updated_at      = now()
         RETURNING cedula, nombre_completo, down_mbps, up_mbps, minutos, created_by, updated_at`,
        [cedula, nombre, downMbps, upMbps, datos.actor ?? null]
    );
    return { ...rows[0], persona_existe: persona.existe };
}

// Quita solo la mitad de velocidad. Si no queda tiempo pendiente tampoco, se
// borra la fila entera: el CHECK de la tabla no admite las dos mitades vacías
// a la vez.
export async function quitarPendienteAncho(cedula: string): Promise<boolean> {
    const { rows } = await pool.query<{ minutos: number | null }>(
        "SELECT minutos FROM client_pending_params WHERE cedula = $1",
        [cedula]
    );
    if (!rows[0]) return false;

    if (rows[0].minutos === null) {
        await pool.query("DELETE FROM client_pending_params WHERE cedula = $1", [cedula]);
    } else {
        await pool.query(
            "UPDATE client_pending_params SET down_mbps = NULL, up_mbps = NULL, updated_at = now() WHERE cedula = $1",
            [cedula]
        );
    }
    return true;
}

export async function guardarPendienteTiempo(
    cedula: string,
    minutos: number,
    datos: DatosCliente = {}
): Promise<ParametroPendiente> {
    const persona = await datosPersonaPorCedula(cedula);
    const nombre = datos.nombreCompleto ?? persona.nombre;

    const { rows } = await pool.query<Omit<ParametroPendiente, "persona_existe">>(
        `INSERT INTO client_pending_params (cedula, nombre_completo, minutos, created_by)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (cedula) DO UPDATE
            SET minutos         = EXCLUDED.minutos,
                nombre_completo = COALESCE(EXCLUDED.nombre_completo, client_pending_params.nombre_completo),
                created_by      = EXCLUDED.created_by,
                updated_at      = now()
         RETURNING cedula, nombre_completo, down_mbps, up_mbps, minutos, created_by, updated_at`,
        [cedula, nombre, minutos, datos.actor ?? null]
    );
    return { ...rows[0], persona_existe: persona.existe };
}

// Quita solo la mitad de tiempo. Misma regla que arriba: si tampoco queda
// velocidad pendiente, se borra la fila entera.
export async function quitarPendienteTiempo(cedula: string): Promise<boolean> {
    const { rows } = await pool.query<{ down_mbps: number | null }>(
        "SELECT down_mbps FROM client_pending_params WHERE cedula = $1",
        [cedula]
    );
    if (!rows[0]) return false;

    if (rows[0].down_mbps === null) {
        await pool.query("DELETE FROM client_pending_params WHERE cedula = $1", [cedula]);
    } else {
        await pool.query(
            "UPDATE client_pending_params SET minutos = NULL, updated_at = now() WHERE cedula = $1",
            [cedula]
        );
    }
    return true;
}

// Aplica lo que quedó pendiente para esta cédula al equipo con el que se está
// conectando ahora mismo (registro o reconexión). Va con el mismo `db` que
// esté usando quien llama: dentro de la transacción de registrarCliente, un
// rollback (ej. NombreRequeridoError) deshace este consumo junto con todo lo
// demás, en vez de gastar el pendiente en una sesión que nunca llegó a abrirse.
//
// NO hace falta hablar acá con UniFi ni con el router: la fila que esto deja
// en client_bandwidth la recoge reaplicarAnchoDeBandaSiCorresponde (ya se
// llama después de autorizar, en portal.routes.ts) y le asigna el grupo de
// UniFi y la cola del MikroTik como si la velocidad se hubiera puesto a mano
// sobre esa MAC. Y la fila en client_session_time la usa duracionParaMac,
// llamado después de esto, para calcular cuánto dura la sesión que se está
// por crear.
//
// Si la MAC ya tenía su propia fila (caso raro: alguien le asignó algo a mano
// a un equipo que todavía no se había registrado, y ahora se registra con esa
// misma MAC) gana la propia: ON CONFLICT DO NOTHING.
export async function consumirParametrosPendientesSiCorresponde(db: DB, cedula: string, mac: string): Promise<void> {
    const macNormalizada = mac.toLowerCase();

    const { rows } = await db.query<{
        nombre_completo: string | null;
        down_mbps: number | null;
        up_mbps: number | null;
        minutos: number | null;
        created_by: string | null;
    }>(
        "SELECT nombre_completo, down_mbps, up_mbps, minutos, created_by FROM client_pending_params WHERE cedula = $1",
        [cedula]
    );
    const pendiente = rows[0];
    if (!pendiente) return;

    if (pendiente.down_mbps !== null && pendiente.up_mbps !== null) {
        await db.query(
            `INSERT INTO client_bandwidth (mac_address, cedula, nombre_completo, down_mbps, up_mbps, created_by)
             VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT (mac_address) DO NOTHING`,
            [macNormalizada, cedula, pendiente.nombre_completo, pendiente.down_mbps, pendiente.up_mbps, pendiente.created_by]
        );
    }

    if (pendiente.minutos !== null) {
        await db.query(
            `INSERT INTO client_session_time (mac_address, minutos, cedula, nombre_completo, created_by)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (mac_address) DO NOTHING`,
            [macNormalizada, pendiente.minutos, cedula, pendiente.nombre_completo, pendiente.created_by]
        );
    }

    await db.query("DELETE FROM client_pending_params WHERE cedula = $1", [cedula]);

    logger.info(
        { cedula, mac: macNormalizada, down: pendiente.down_mbps, up: pendiente.up_mbps, minutos: pendiente.minutos },
        "Parámetros pendientes aplicados al primer dispositivo de esta cédula"
    );
}

// Para pintar la velocidad actual en la fila de cada cliente conectado.
export async function obtenerAnchosDeBandaPorMac(): Promise<Map<string, { down: number; up: number }>> {
    const { rows } = await pool.query<{ mac_address: string; down_mbps: number; up_mbps: number }>(
        "SELECT mac_address, down_mbps, up_mbps FROM client_bandwidth"
    );
    return new Map(rows.map((r) => [r.mac_address, { down: r.down_mbps, up: r.up_mbps }]));
}

// ---------------------------------------------------------------------------
// Historial de usuarios conectados
// ---------------------------------------------------------------------------

// Un equipo recordado. `dispositivo` es cómo se llama a sí mismo el equipo
// según UniFi; queda en null mientras no se lo haya visto conectado desde que
// existe la columna, y ahí el panel muestra la MAC sola.
export interface EquipoRecordado {
    mac: string;
    dispositivo: string | null;
}

export interface ClienteHistorial {
    cedula: string;
    nombre_completo: string | null;
    // El nombre lo escribió la persona en el portal (1.28.0).
    nombre_por_cliente: boolean;
    // El último teléfono usado. Se conserva porque es lo que muestran los
    // reportes y las demás pantallas cuando alcanza con uno.
    telefono: string | null;
    // Todos los teléfonos que esa cédula registró alguna vez, del más viejo al
    // más nuevo. Con más de uno, el panel muestra un desplegable en vez de un
    // dato suelto.
    telefonos: string[];
    // Estos cuatro vienen en null cuando la persona está registrada pero nunca
    // abrió una sesión: no hay dispositivo del que contarlos.
    //
    // mac_address es el equipo de su ÚLTIMA conexión, que es sobre el que
    // actúan los botones de la fila. Los demás equipos que se le recuerdan van
    // en `macs`, igual que los teléfonos.
    mac_address: string | null;
    macs: EquipoRecordado[];
    ultima_conexion: string | null;
    estado: string | null;
    expires_at: string | null;
    sin_vencimiento: boolean;
    minutos_asignados: number | null;
}

// UNA FILA POR PERSONA. No por dispositivo.
//
// Antes era una fila por MAC, y eso mostraba dos veces a la misma persona
// cuando tenía dos equipos —o cuando su teléfono rotaba la MAC aleatoria, que
// es lo normal hoy—. La MAC no identifica a nadie: sirve para recordar el
// equipo y no volver a pedirle los datos a quien ya se registró. Quien
// identifica es la cédula.
//
// Se muestra la sesión más reciente de la persona (con cualquiera de sus
// equipos) y la lista de MAC que se le recuerdan, igual que con los teléfonos.
//
// POR QUE SALE DE wifi_clients Y NO DE wifi_sessions
//
// Antes empezaba en wifi_sessions, así que quien estaba registrado pero nunca
// había abierto una sesión no existía para esta pantalla. Y esta pantalla se
// llama "Clientes Registrados": si alguien está registrado tiene que verse.
//
// Se notó al restaurar un respaldo. El archivo trae a las personas pero NO su
// historial de conexiones —es a propósito, ver respaldoService— así que después
// de restaurar quedaban 134 de 177 clientes invisibles: estaban en la base, pero
// la pantalla mostraba 44. Le pasaba lo mismo, sin que nadie lo hubiera notado,
// a cualquier cliente cuyas sesiones se hubieran depurado.
//
// La sesión más reciente de cada MAC se calcula aparte y después se pega con un
// LEFT JOIN. Hacerlo al revés —DISTINCT ON sobre el join— volvería a descartar a
// las personas sin sesión, que es justo lo que se quiere conservar.
export async function obtenerHistorialConectados(): Promise<ClienteHistorial[]> {
    const { rows } = await pool.query<ClienteHistorial>(
        `WITH ultima_por_cliente AS (
             SELECT DISTINCT ON (s.client_id)
                    s.mac_address, s.client_id, s.started_at, s.status,
                    s.expires_at, s.sin_vencimiento, s.minutos_asignados
             FROM wifi_sessions s
             ORDER BY s.client_id, s.started_at DESC
         ),
         -- Teléfonos y equipos agrupados una sola vez para todos (1.42.0): antes
         -- eran dos subconsultas por cliente, 18.000 búsquedas con 9.000 clientes.
         -- El segundo criterio de orden desempata registros del mismo instante.
         telefonos AS (
             SELECT t.client_id, array_agg(t.telefono ORDER BY t.created_at, t.telefono) AS telefonos
             FROM wifi_client_telefonos t
             GROUP BY t.client_id
         ),
         macs AS (
             SELECT m.client_id,
                    jsonb_agg(jsonb_build_object('mac', m.mac_address, 'dispositivo', m.dispositivo)
                              ORDER BY m.visto_at DESC, m.mac_address) AS macs
             FROM wifi_client_macs m
             GROUP BY m.client_id
         )
         SELECT u.mac_address,
                c.cedula, c.nombre_completo, c.nombre_por_cliente, c.telefono,
                COALESCE(t.telefonos, ARRAY[]::varchar[]) AS telefonos,
                COALESCE(m.macs, '[]'::jsonb) AS macs,
                u.started_at AS ultima_conexion, u.status AS estado, u.expires_at,
                u.sin_vencimiento, u.minutos_asignados
         FROM wifi_clients c
         LEFT JOIN ultima_por_cliente u ON u.client_id = c.id
         LEFT JOIN telefonos t ON t.client_id = c.id
         LEFT JOIN macs m ON m.client_id = c.id
         ORDER BY u.started_at DESC NULLS LAST, c.cedula`
    );
    return rows;
}

// Identidad (cédula + nombre) de cada MAC conectada, para mostrarla junto al
// dispositivo.
//
// Sale de wifi_client_macs —la lista de equipos de la ficha— y NO del historial
// de sesiones. La diferencia importa cuando un administrador le quita un equipo
// a alguien desde "Clientes Registrados": eso borra la fila de la ficha y las
// sesiones de HOY, pero las de días anteriores quedan a propósito, porque son
// el historial de consumo. Resolviendo por sesiones, esa sesión vieja seguía
// poniéndole el nombre del ex dueño al equipo acá, así que el equipo quitado
// seguía apareciendo como suyo. La ficha es la única fuente que el
// administrador edita, y por lo tanto la única que debe mandar.
export async function identidadesPorMac(
    macs: string[]
): Promise<Map<string, { cedula: string; nombre: string | null; nombrePorCliente: boolean }>> {
    if (macs.length === 0) return new Map();

    const { rows } = await pool.query<{
        mac_address: string;
        cedula: string;
        nombre_completo: string | null;
        nombre_por_cliente: boolean;
    }>(
        `SELECT DISTINCT ON (m.mac_address) m.mac_address, c.cedula, c.nombre_completo, c.nombre_por_cliente
         FROM wifi_client_macs m
         JOIN wifi_clients c ON c.id = m.client_id
         WHERE m.mac_address = ANY($1::text[])
         ORDER BY m.mac_address, m.visto_at DESC`,
        [macs]
    );

    return new Map(
        rows.map((r) => [
            r.mac_address,
            { cedula: r.cedula, nombre: r.nombre_completo, nombrePorCliente: r.nombre_por_cliente },
        ])
    );
}
