// Edición de una persona registrada (una cédula), desde el panel.
//
// Qué se puede tocar y qué no, y por qué:
//
//   nombre    NO se edita nunca. No lo escribe nadie: lo trae la API de
//             cédulas. Dejarlo editable significaría que alguien pueda poner
//             un nombre que no corresponde a esa cédula, y a partir de ahí no
//             habría forma de saber cuál de los dos es el bueno.
//
//   cédula    Sí. Es lo que se tipea en el portal y es donde se equivocan.
//             Al cambiarla, el nombre se borra: pertenecía a la cédula vieja.
//             Queda en el mismo estado que un registro nuevo para que el
//             proceso de fondo lo complete solo en la próxima pasada.
//
//   teléfono  Se puede editar cuando hay UNO solo, y borrar cuando hay más de
//             uno. Nunca se puede quedar sin ninguno: si hay uno solo y está
//             mal, lo que corresponde es corregirlo, no dejar a la persona sin
//             teléfono.
import { pool } from "../db/pool";
import { withTransaction } from "../db/pool";
import { parseCedula } from "./cedulaLookupService";
import { inicioDeHoy } from "./clientSessionService";
import {
    normalizarTelefono,
    registrarTelefono,
    validarNombreDeEntidad,
    esDocumentoDePersona,
} from "./clientSessionService";
import { logger } from "../config/logger";

export class PersonaError extends Error {
    codigo: number;

    constructor(mensaje: string, codigo = 400) {
        super(mensaje);
        this.codigo = codigo;
    }
}

export interface PersonaRegistrada {
    id: string;
    cedula: string;
    nombre_completo: string | null;
    // El nombre lo escribió la persona en el portal (1.28.0).
    nombre_por_cliente: boolean;
    telefonos: string[];
    // Cuántos dispositivos tiene asociados: se muestra al editar para que
    // quede claro a cuánta gente afecta el cambio.
    dispositivos: number;
    // Los equipos que se le recuerdan, del más reciente al más viejo, con el
    // nombre que publican en la red cuando se lo conoce. Son los que se pueden
    // desvincular desde el editor.
    equipos: Array<{ mac: string; dispositivo: string | null }>;
}

export async function obtenerPersona(cedulaInput: string): Promise<PersonaRegistrada | null> {
    const parsed = parseCedula(cedulaInput);
    if (!parsed) throw new PersonaError("Cédula inválida. V y E llevan 7 u 8 dígitos; J, G y P llevan 7, 8 o 9.");

    const { rows } = await pool.query<PersonaRegistrada>(
        `SELECT c.id,
                c.cedula,
                c.nombre_completo,
                c.nombre_por_cliente,
                COALESCE(
                    (SELECT array_agg(t.telefono ORDER BY t.created_at)
                     FROM wifi_client_telefonos t WHERE t.client_id = c.id),
                    ARRAY[]::varchar[]
                ) AS telefonos,
                (SELECT count(DISTINCT s.mac_address)::int
                 FROM wifi_sessions s WHERE s.client_id = c.id) AS dispositivos,
                COALESCE(
                    (SELECT jsonb_agg(
                                jsonb_build_object('mac', m.mac_address, 'dispositivo', m.dispositivo)
                                ORDER BY m.visto_at DESC)
                     FROM wifi_client_macs m WHERE m.client_id = c.id),
                    '[]'::jsonb
                ) AS equipos
         FROM wifi_clients c
         WHERE c.cedula = $1`,
        [parsed.normalizada]
    );

    return rows[0] ?? null;
}

// Cambia la cédula y deja el nombre como recién registrado.
export async function cambiarCedula(cedulaActual: string, cedulaNueva: string): Promise<PersonaRegistrada> {
    const actual = parseCedula(cedulaActual);
    const nueva = parseCedula(cedulaNueva);
    if (!actual) throw new PersonaError("Cédula actual inválida");
    if (!nueva) throw new PersonaError("Cédula nueva inválida. V y E llevan 7 u 8 dígitos; J, G y P llevan 7, 8 o 9.");

    if (actual.normalizada === nueva.normalizada) {
        throw new PersonaError("La cédula nueva es igual a la actual");
    }

    return withTransaction(async (db) => {
        const existente = await db.query<{ id: string }>("SELECT id FROM wifi_clients WHERE cedula = $1", [
            actual.normalizada,
        ]);
        if (!existente.rows[0]) throw new PersonaError("No existe esa cédula registrada", 404);

        const ocupada = await db.query<{ id: string }>("SELECT id FROM wifi_clients WHERE cedula = $1", [
            nueva.normalizada,
        ]);
        if (ocupada.rows[0]) {
            // Fusionar dos personas es otra operación distinta (¿de quién son
            // los dispositivos? ¿y los teléfonos?) y no está implementada.
            // Mejor negarse que fusionar mal y en silencio.
            throw new PersonaError("Ya hay otra persona registrada con esa cédula", 409);
        }

        // Corregir la cédula es lo ÚNICO que vuelve a mandar a esta persona a la
        // API: una vez marcada, no se la consulta nunca más. Por eso acá hay que
        // dejar el registro exactamente como uno recién creado, sin rastros del
        // intento anterior.
        //
        //   nombre_completo         pertenecía a la cédula vieja
        //   nombre_consultado_at    es la marca de "ya le pregunté a la API"; sin
        //                           borrarla, el proceso de fondo daría por
        //                           consultada la cédula nueva y nunca la miraría
        //   intentos_nombre         las pasadas gastadas eran de la cédula vieja.
        //                           Si no se reinicia, una cédula corregida podría
        //                           quedar marcada "No Encontrado" en la primera
        //                           pasada, arrastrando el contador de la que
        //                           estaba mal escrita
        //   requiere_nombre_manual  si quedara encendida, el portal le seguiría
        //                           pidiendo el nombre a mano aunque la cédula
        //                           corregida ahora sí se resuelva sola — y el
        //                           cliente terminaría escribiendo un nombre que
        //                           el sistema podía averiguar solo
        await db.query(
            `UPDATE wifi_clients
             SET cedula = $1,
                 nombre_completo = NULL,
                 nombre_consultado_at = NULL,
                 intentos_nombre = 0,
                 requiere_nombre_manual = false,
                 nombre_por_cliente = false,
                 updated_at = now()
             WHERE id = $2`,
            [nueva.normalizada, existente.rows[0].id]
        );

        // client_pending_params vive de la cédula, así que al corregirla se
        // vuelve una clave FUNCIONAL: si esto no se hiciera, un pendiente
        // preparado para la cédula vieja quedaría enterrado ahí, y como V/E
        // son cédulas reales del registro civil, esa vieja puede terminar
        // siendo la de otra persona real — que heredaría en silencio, en su
        // próxima conexión, un parámetro pensado para alguien más.
        const pendiente = await db.query<{
            nombre_completo: string | null;
            down_mbps: number | null;
            up_mbps: number | null;
            minutos: number | null;
            created_by: string | null;
        }>(
            `SELECT nombre_completo, down_mbps, up_mbps, minutos, created_by
             FROM client_pending_params WHERE cedula = $1`,
            [actual.normalizada]
        );
        if (pendiente.rows[0]) {
            const p = pendiente.rows[0];
            const movido = await db.query(
                `INSERT INTO client_pending_params (cedula, nombre_completo, down_mbps, up_mbps, minutos, created_by)
                 VALUES ($1, $2, $3, $4, $5, $6)
                 ON CONFLICT (cedula) DO NOTHING
                 RETURNING cedula`,
                [nueva.normalizada, p.nombre_completo, p.down_mbps, p.up_mbps, p.minutos, p.created_by]
            );
            await db.query("DELETE FROM client_pending_params WHERE cedula = $1", [actual.normalizada]);
            if (movido.rowCount === 0) {
                logger.warn(
                    { cedulaVieja: actual.normalizada, cedulaNueva: nueva.normalizada },
                    "cambiarCedula: la cédula nueva ya tenía su propio pendiente; se descartó el de la cédula vieja"
                );
            }
        }

        return (await leerPersona(db, existente.rows[0].id))!;
    });
}

// Corrige el teléfono. Solo cuando hay uno: con varios no habría forma de
// saber cuál se quiso cambiar.
export async function editarTelefono(cedulaInput: string, telefonoInput: string): Promise<PersonaRegistrada> {
    const parsed = parseCedula(cedulaInput);
    if (!parsed) throw new PersonaError("Cédula inválida");

    const telefono = normalizarTelefono(telefonoInput);
    if (!telefono) throw new PersonaError("El teléfono debe tener 11 dígitos");

    return withTransaction(async (db) => {
        const cliente = await db.query<{ id: string }>("SELECT id FROM wifi_clients WHERE cedula = $1", [
            parsed.normalizada,
        ]);
        if (!cliente.rows[0]) throw new PersonaError("No existe esa cédula registrada", 404);
        const id = cliente.rows[0].id;

        const actuales = await db.query<{ telefono: string }>(
            "SELECT telefono FROM wifi_client_telefonos WHERE client_id = $1",
            [id]
        );
        if (actuales.rows.length > 1) {
            throw new PersonaError("Esta persona tiene varios teléfonos. Borrá los que no correspondan y quedate con uno.", 409);
        }
        if (actuales.rows[0]?.telefono === telefono) {
            throw new PersonaError("Ese ya es el teléfono registrado");
        }

        await db.query("DELETE FROM wifi_client_telefonos WHERE client_id = $1", [id]);
        await registrarTelefono(db, id, telefono);

        return (await leerPersona(db, id))!;
    });
}

export async function eliminarTelefono(cedulaInput: string, telefonoInput: string): Promise<PersonaRegistrada> {
    const parsed = parseCedula(cedulaInput);
    if (!parsed) throw new PersonaError("Cédula inválida");

    const telefono = normalizarTelefono(telefonoInput);
    if (!telefono) throw new PersonaError("Teléfono inválido");

    return withTransaction(async (db) => {
        const cliente = await db.query<{ id: string }>("SELECT id FROM wifi_clients WHERE cedula = $1", [
            parsed.normalizada,
        ]);
        if (!cliente.rows[0]) throw new PersonaError("No existe esa cédula registrada", 404);
        const id = cliente.rows[0].id;

        const actuales = await db.query<{ telefono: string }>(
            "SELECT telefono FROM wifi_client_telefonos WHERE client_id = $1 ORDER BY created_at",
            [id]
        );
        if (!actuales.rows.some((t) => t.telefono === telefono)) {
            throw new PersonaError("Esa persona no tiene registrado ese teléfono", 404);
        }
        if (actuales.rows.length === 1) {
            throw new PersonaError("Es el único teléfono. Si está mal, editalo en vez de borrarlo.", 409);
        }

        await db.query("DELETE FROM wifi_client_telefonos WHERE client_id = $1 AND telefono = $2", [id, telefono]);

        // Si el borrado se llevó el teléfono "actual" del cliente, hay que
        // poner otro en su lugar: si no, los listados mostrarían un número que
        // ya no existe en la lista.
        const quedan = actuales.rows.filter((t) => t.telefono !== telefono).map((t) => t.telefono);
        await db.query("UPDATE wifi_clients SET telefono = $1, updated_at = now() WHERE id = $2 AND telefono = $3", [
            quedan[quedan.length - 1],
            id,
            telefono,
        ]);

        return (await leerPersona(db, id))!;
    });
}

// Borra una persona registrada por completo: sus datos, sus teléfonos y todo
// su historial de sesiones (las dos tablas cuelgan de wifi_clients con ON
// DELETE CASCADE).
//
// Devuelve las MAC que tenía, porque borrar la base no alcanza: si UniFi
// todavía las considera autorizadas, esos dispositivos siguen con internet y el
// portal no les vuelve a pedir nada. La revocación la hace la ruta, que es
// quien puede hablar con el controlador.
// Cambia el nombre de una empresa u organismo.
//
// SÓLO PARA J, G y P, y no es una restricción caprichosa: el nombre de una
// persona (V, E) lo trae la consulta de cédula al registro civil. Si se pudiera
// escribir a mano, esa consulta lo pisaría en el próximo ciclo del proceso de
// fondo y el cambio se perdería sin que nadie entienda por qué. Los documentos
// de empresa no los resuelve ninguna API: su nombre lo escribió una persona al
// registrarse, y por eso es el único que tiene sentido corregir desde el panel.
export async function editarNombre(cedulaInput: string, nombreInput: string): Promise<PersonaRegistrada> {
    const parsed = parseCedula(cedulaInput);
    if (!parsed) throw new PersonaError("Cédula inválida");

    if (esDocumentoDePersona(parsed.nacionalidad)) {
        throw new PersonaError(
            "El nombre de una cédula V o E no se escribe a mano: lo trae la consulta al registro civil.",
            409
        );
    }

    const nombre = validarNombreDeEntidad(nombreInput);
    if (!nombre) throw new PersonaError("El nombre necesita al menos 2 letras");

    return withTransaction(async (db) => {
        const cliente = await db.query<{ id: string; nombre_completo: string | null }>(
            "SELECT id, nombre_completo FROM wifi_clients WHERE cedula = $1",
            [parsed.normalizada]
        );
        if (!cliente.rows[0]) throw new PersonaError("No existe esa cédula registrada", 404);
        if (cliente.rows[0].nombre_completo === nombre) {
            throw new PersonaError("Ese ya es el nombre registrado");
        }

        await db.query(
            `UPDATE wifi_clients
             SET nombre_completo = $1,
                 nombre_consultado_at = now(),
                 requiere_nombre_manual = false,
                 updated_at = now()
             WHERE id = $2`,
            [nombre, cliente.rows[0].id]
        );

        // Las copias del nombre que guardan las tablas de exclusivos se
        // actualizan también: si no, el panel mostraría el nombre viejo en
        // "Clientes exclusivos" y el nuevo en el resto, y nadie sabría cuál vale.
        await db.query("UPDATE client_bandwidth SET nombre_completo = $1 WHERE cedula = $2", [
            nombre,
            parsed.normalizada,
        ]);
        await db.query("UPDATE client_session_time SET nombre_completo = $1 WHERE cedula = $2", [
            nombre,
            parsed.normalizada,
        ]);
        await db.query("UPDATE client_blocks SET nombre_completo = $1 WHERE cedula = $2", [
            nombre,
            parsed.normalizada,
        ]);

        const persona = await leerPersona(db, cliente.rows[0].id);
        if (!persona) throw new PersonaError("No existe esa cédula registrada", 404);
        return persona;
    });
}

// Desvincula un equipo de una persona.
//
// QUÉ SIGNIFICA "BORRAR LA MAC", Y POR QUÉ NO ALCANZA CON UNA LÍNEA.
//
// Quien decide que el portal no le pida los datos otra vez a alguien NO es la
// lista de equipos (wifi_client_macs): es su última sesión del día
// (evaluarEstadoMac mira wifi_sessions). Así que borrar sólo la fila de la
// lista dejaría un botón decorativo: el equipo desaparecería de la ficha y
// seguiría entrando sin registrarse, que es justo lo contrario de lo que
// espera quien lo toca.
//
// Por eso se hacen las tres cosas que hacen falta para que quede desvinculado
// de verdad:
//   1. se lo saca de la lista de equipos de esa persona;
//   2. se borran sus sesiones de HOY, que son las únicas que el portal mira
//      para reconocerlo — las de días anteriores quedan, porque son el
//      historial de consumo y ya no lo hacen entrar sin registrarse;
//   3. la ruta le revoca la autorización en UniFi. Sin eso el equipo sigue
//      navegando con el permiso que ya tiene y el portal ni aparece.
//
// Lo que NO se toca: su velocidad y su tiempo propios (client_bandwidth,
// client_session_time). Si esa persona vuelve a registrarse con ese mismo
// equipo, los hereda de nuevo por cédula, que es el comportamiento que ya
// tiene el sistema.
export async function eliminarEquipo(
    cedulaInput: string,
    macInput: string
): Promise<{ persona: PersonaRegistrada; mac: string; sesionesBorradas: number }> {
    const parsed = parseCedula(cedulaInput);
    if (!parsed) throw new PersonaError("Cédula inválida");

    const mac = macInput.trim().toLowerCase();
    if (!/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(mac)) {
        throw new PersonaError("La dirección del equipo no tiene el formato esperado");
    }

    return withTransaction(async (db) => {
        const cliente = await db.query<{ id: string }>("SELECT id FROM wifi_clients WHERE cedula = $1", [
            parsed.normalizada,
        ]);
        if (!cliente.rows[0]) throw new PersonaError("No existe esa cédula registrada", 404);
        const id = cliente.rows[0].id;

        const borradas = await db.query("DELETE FROM wifi_client_macs WHERE client_id = $1 AND mac_address = $2", [
            id,
            mac,
        ]);
        if (borradas.rowCount === 0) {
            throw new PersonaError("Esa persona no tiene registrado ese equipo", 404);
        }

        // El corte del día sale de Node, no de Postgres: el contenedor de la
        // base corre en UTC y su date_trunc('day') cae a las 20:00 del día
        // anterior hora de Venezuela, así que se llevaría sesiones de ayer que
        // el portal ya no mira.
        const sesiones = await db.query(
            "DELETE FROM wifi_sessions WHERE client_id = $1 AND mac_address = $2 AND created_at >= $3",
            [id, mac, inicioDeHoy()]
        );

        return { persona: (await leerPersona(db, id))!, mac, sesionesBorradas: sesiones.rowCount ?? 0 };
    });
}

export async function borrarPersona(
    cedulaInput: string
): Promise<{
    cedula: string;
    nombre: string | null;
    sesiones: number;
    telefonos: number;
    macs: string[];
    // Equipos a los que se les quitó su configuración de exclusivo. Se
    // devuelven para poder sacarles también la cola del router.
    macsExclusivas: string[];
}> {
    // Para BORRAR no se exige que el tipo de documento siga siendo válido.
    //
    // Si un tipo se deja de aceptar —pasó con la "C" el 06-09-2026— los clientes
    // que ya estaban guardados con él quedarían atrapados: el panel no podría
    // borrarlos porque su cédula ya no pasa la validación, y sacarlos exigiría
    // meter mano en la base. Guardar y editar sí validan; borrar no tiene por
    // qué, porque el dato ya está adentro y lo único que se quiere es sacarlo.
    const parsed = parseCedula(cedulaInput);
    const buscada = parsed?.normalizada ?? cedulaInput.trim().toUpperCase();
    if (!buscada) throw new PersonaError("Cédula inválida");

    return withTransaction(async (db) => {
        const cliente = await db.query<{ id: string; cedula: string; nombre_completo: string | null }>(
            "SELECT id, cedula, nombre_completo FROM wifi_clients WHERE cedula = $1",
            [buscada]
        );
        if (!cliente.rows[0]) throw new PersonaError("No existe esa cédula registrada", 404);
        const { id, cedula, nombre_completo } = cliente.rows[0];

        // Se leen ANTES del borrado: después, el cascade ya se las llevó.
        const macs = await db.query<{ mac_address: string }>(
            "SELECT DISTINCT mac_address FROM wifi_sessions WHERE client_id = $1",
            [id]
        );
        const sesiones = await db.query<{ n: string }>(
            "SELECT count(*)::text AS n FROM wifi_sessions WHERE client_id = $1",
            [id]
        );
        const telefonos = await db.query<{ n: string }>(
            "SELECT count(*)::text AS n FROM wifi_client_telefonos WHERE client_id = $1",
            [id]
        );

        // Lo que hace exclusivo a un cliente NO se va por cascada.
        //
        // wifi_client_telefonos y wifi_sessions cuelgan de wifi_clients, así que
        // desaparecen solas. Pero client_bandwidth y client_session_time se
        // indexan por MAC, no por el id del cliente, y quedaban en pie: la
        // persona se borraba de "Clientes Registrados" y seguía apareciendo en
        // "Clientes exclusivos" como un fantasma, con una velocidad propia
        // asignada a alguien que ya no existe.
        //
        // Se busca por cédula Y por sus MAC: la cédula sola no alcanza porque
        // esas tablas la guardan opcionalmente, y las MAC solas tampoco porque
        // se le puede haber asignado una velocidad a un equipo que todavía no
        // abrió ninguna sesión.
        const listaMacs = macs.rows.map((r) => r.mac_address);
        const exclusivas = await db.query<{ mac_address: string }>(
            `SELECT mac_address FROM client_bandwidth
              WHERE cedula = $1 OR mac_address = ANY($2::text[])
              UNION
             SELECT mac_address FROM client_session_time
              WHERE cedula = $1 OR mac_address = ANY($2::text[])`,
            [cedula, listaMacs]
        );

        await db.query(
            "DELETE FROM client_bandwidth WHERE cedula = $1 OR mac_address = ANY($2::text[])",
            [cedula, listaMacs]
        );
        await db.query(
            "DELETE FROM client_session_time WHERE cedula = $1 OR mac_address = ANY($2::text[])",
            [cedula, listaMacs]
        );
        // Tampoco cuelga de wifi_clients con cascada: sin esto quedaría un
        // pendiente fantasma para una cédula que ya no existe.
        await db.query("DELETE FROM client_pending_params WHERE cedula = $1", [cedula]);

        await db.query("DELETE FROM wifi_clients WHERE id = $1", [id]);

        return {
            cedula,
            nombre: nombre_completo,
            sesiones: Number(sesiones.rows[0]?.n ?? 0),
            telefonos: Number(telefonos.rows[0]?.n ?? 0),
            macs: listaMacs,
            macsExclusivas: exclusivas.rows.map((r) => r.mac_address),
        };
    });
}

async function leerPersona(db: import("pg").PoolClient, id: string): Promise<PersonaRegistrada | null> {
    const { rows } = await db.query<PersonaRegistrada>(
        `SELECT c.id,
                c.cedula,
                c.nombre_completo,
                c.nombre_por_cliente,
                COALESCE(
                    (SELECT array_agg(t.telefono ORDER BY t.created_at)
                     FROM wifi_client_telefonos t WHERE t.client_id = c.id),
                    ARRAY[]::varchar[]
                ) AS telefonos,
                (SELECT count(DISTINCT s.mac_address)::int
                 FROM wifi_sessions s WHERE s.client_id = c.id) AS dispositivos,
                COALESCE(
                    (SELECT jsonb_agg(
                                jsonb_build_object('mac', m.mac_address, 'dispositivo', m.dispositivo)
                                ORDER BY m.visto_at DESC)
                     FROM wifi_client_macs m WHERE m.client_id = c.id),
                    '[]'::jsonb
                ) AS equipos
         FROM wifi_clients c
         WHERE c.id = $1`,
        [id]
    );
    return rows[0] ?? null;
}
