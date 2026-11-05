import { pool } from "../db/pool";

// Las tres pestañas de la ventana de logs.
export type TipoLog = "admin" | "clientes" | "todo";

// Una fila unificada, para que la pestaña "todo" pueda mezclar las dos
// fuentes (auditoría de administración e historial de conexiones) en una sola
// tabla ordenada por fecha.
export interface EntradaLog {
    id: string;
    fecha: string;
    origen: "admin" | "cliente";
    accion: string;
    actor: string | null;
    detalle: string | null;
    ip: string | null;
}

interface FiltroLogs {
    tipo: TipoLog;
    desde?: string | null;
    hasta?: string | null;
    limite?: number;
}

// Nombres tomados de los `action:` reales que se escriben en audit_log.
const ACCIONES_LEGIBLES: Record<string, string> = {
    admin_login: "Inició sesión",
    admin_login_failed: "Intento de sesión fallido",
    settings_updated: "Cambió la configuración",
    respaldo_exportado: "Descargó un respaldo",
    respaldo_restaurado: "Restauró un respaldo",
    respaldo_fallido: "No se pudo generar un respaldo",
    unifi_ap_restart: "Reinició PortalWifi",
    cliente_cedula_editada: "Corrigió la cédula de un cliente",
    cliente_telefono_editado: "Corrigió el teléfono de un cliente",
    cliente_nombre_editado: "Corrigió el nombre de un cliente",
    cliente_telefono_borrado: "Borró un teléfono de un cliente",
    cliente_borrado: "Borró un cliente registrado",
    unifi_ssid_changed: "Cambió el nombre de la red WiFi",
    unifi_panel_abierto: "Abrió el panel de UniFi",
    promo_original_restaurada: "Volvió a la publicidad original (sin optimizar)",
    ap_sumar_pedido: "Pidió sumar un punto de acceso",
    ap_sumar_reintento: "Reintentó sumar un punto de acceso",
    ap_sumado: "Se sumó un punto de acceso",
    ap_alta_fallida: "No se pudo sumar un punto de acceso",
    ap_renombrado: "Cambió el nombre de un punto de acceso",
    ap_reiniciado_uno: "Reinició un punto de acceso",
    ap_quitado: "Quitó un punto de acceso",
    ap_canal_fijado: "Fijó el canal de 5 GHz de un punto de acceso",
    red_test_velocidad: "Corrió un test de velocidad",
    red_tracert: "Hizo un tracert",
    ap_ignorado: "Ignoró un equipo para no sumarlo",
    ap_dejado_de_ignorar: "Dejó de ignorar un equipo",
    malla_activada: "Activó la malla inalámbrica",
    unifi_ssid_visibility_changed: "Cambió la visibilidad de la red WiFi",
    clients_purged: "Borró los usuarios registrados",
    client_registered: "Se registró en el portal",
    client_reconnected: "Se reconectó",
    client_session_ended: "Se le acabó el tiempo de navegación",
    client_blocked: "Bloqueó un cliente",
    client_unblocked: "Liberó un cliente",
    client_disconnected: "Desconectó un cliente",
    client_bandwidth_set: "Cambió el ancho de banda",
    client_bandwidth_removed: "Quitó el ancho de banda personalizado",
    client_session_extended: "Cambió el tiempo de sesión",
    client_session_reset: "Restableció el tiempo de sesión",
    cedula_api_caida: "La API de cédulas dejó de responder",
    cedula_api_recuperada: "La API de cédulas se recuperó",
    cedula_api_comprobada: "Comprobó la API de cédulas",
    cedula_api_credenciales_cambiadas: "Cambió las credenciales de la API de cédulas",
    promo_subida: "Agregó una publicidad",
    promo_activada: "Encendió la publicidad",
    promo_desactivada: "Apagó la publicidad",
    promo_eliminada: "Quitó una publicidad",
    promo_reordenada: "Cambió el orden de la publicidad",
    promo_pausada: "Pausó una publicidad",
    promo_reanudada: "Volvió a encender una publicidad",
};

function describir(accion: string): string {
    return ACCIONES_LEGIBLES[accion] ?? accion;
}

function resumirMetadata(metadata: unknown): string | null {
    if (!metadata || typeof metadata !== "object") return null;
    const partes = Object.entries(metadata as Record<string, unknown>)
        .filter(([, v]) => v !== null && v !== undefined && v !== "")
        .map(([k, v]) => `${k}: ${typeof v === "object" ? JSON.stringify(v) : String(v)}`);
    return partes.length > 0 ? partes.join(" · ") : null;
}

// Auditoría: acciones hechas por un administrador desde el dashboard.
// Se excluyen las acciones de clientes, que tienen su propia pestaña.
async function obtenerLogsAdmin(desde: string | null, hasta: string | null, limite: number): Promise<EntradaLog[]> {
    const { rows } = await pool.query<{
        id: string;
        created_at: string;
        action: string;
        actor: string | null;
        ip_address: string | null;
        metadata: unknown;
    }>(
        `SELECT id, created_at, action, actor, ip_address, metadata
         FROM audit_log
         WHERE action NOT IN ('client_registered', 'client_reconnected')
           AND ($1::timestamptz IS NULL OR created_at >= $1)
           AND ($2::timestamptz IS NULL OR created_at <= $2)
         ORDER BY created_at DESC
         LIMIT $3`,
        [desde, hasta, limite]
    );

    return rows.map((r) => ({
        id: r.id,
        fecha: r.created_at,
        origen: "admin" as const,
        accion: describir(r.action),
        actor: r.actor,
        detalle: resumirMetadata(r.metadata),
        ip: r.ip_address,
    }));
}

// Conexiones de clientes: quién se conectó, cuándo y desde qué dispositivo.
async function obtenerLogsClientes(desde: string | null, hasta: string | null, limite: number): Promise<EntradaLog[]> {
    const { rows } = await pool.query<{
        id: string;
        started_at: string;
        cedula: string;
        nombre_completo: string | null;
        mac_address: string;
        ip_address: string | null;
        status: string;
        expires_at: string;
        ended_at: string | null;
    }>(
        `SELECT s.id, s.started_at, s.mac_address, s.ip_address, s.status, s.expires_at, s.ended_at,
                c.cedula, c.nombre_completo
         FROM wifi_sessions s
         JOIN wifi_clients c ON c.id = s.client_id
         WHERE ($1::timestamptz IS NULL OR s.started_at >= $1)
           AND ($2::timestamptz IS NULL OR s.started_at <= $2)
         ORDER BY s.started_at DESC
         LIMIT $3`,
        [desde, hasta, limite]
    );

    const estados: Record<string, string> = { active: "Activa", expired: "Expirada", kicked: "Expulsado" };

    return rows.map((r) => ({
        id: r.id,
        fecha: r.started_at,
        origen: "cliente" as const,
        accion: "Conexión al WiFi",
        actor: r.nombre_completo ? `${r.nombre_completo} (${r.cedula})` : r.cedula,
        detalle: `Dispositivo: ${r.mac_address} · Estado: ${estados[r.status] ?? r.status}`,
        ip: r.ip_address,
    }));
}

export async function obtenerLogs({ tipo, desde, hasta, limite = 500 }: FiltroLogs): Promise<EntradaLog[]> {
    const tope = Math.min(Math.max(limite, 1), 5000);
    const desdeSql = desde && desde.trim() ? desde : null;
    const hastaSql = hasta && hasta.trim() ? hasta : null;

    if (tipo === "admin") {
        return obtenerLogsAdmin(desdeSql, hastaSql, tope);
    }
    if (tipo === "clientes") {
        return obtenerLogsClientes(desdeSql, hastaSql, tope);
    }

    // "todo": se traen ambas y se mezclan por fecha.
    const [admin, clientes] = await Promise.all([
        obtenerLogsAdmin(desdeSql, hastaSql, tope),
        obtenerLogsClientes(desdeSql, hastaSql, tope),
    ]);

    return [...admin, ...clientes]
        .sort((a, b) => new Date(b.fecha).getTime() - new Date(a.fecha).getTime())
        .slice(0, tope);
}

// Para la depuración: TODO lo que se va a borrar del período, sin el filtro de
// la pantalla.
//
// La vista de logs esconde client_registered/client_reconnected de la pestaña
// de administración porque esos mismos hechos ya se muestran desde
// wifi_sessions. Pero al depurar se borran las dos tablas, así que si se
// archivara con el filtro de la pantalla se estarían borrando registros que
// nunca entraron al ZIP. Acá se traen todos.
export async function obtenerLogsParaArchivar(desde: string, hasta: string): Promise<EntradaLog[]> {
    const { rows: admin } = await pool.query<{
        id: string;
        created_at: string;
        action: string;
        actor: string | null;
        ip_address: string | null;
        metadata: unknown;
    }>(
        `SELECT id, created_at, action, actor, ip_address, metadata
         FROM audit_log
         WHERE created_at >= $1 AND created_at < $2
         ORDER BY created_at DESC`,
        [desde, hasta]
    );

    const clientes = await obtenerLogsClientes(desde, hasta, 1_000_000);

    const entradasAdmin: EntradaLog[] = admin.map((r) => ({
        id: r.id,
        fecha: r.created_at,
        origen: "admin" as const,
        accion: describir(r.action),
        actor: r.actor,
        detalle: resumirMetadata(r.metadata),
        ip: r.ip_address,
    }));

    return [...entradasAdmin, ...clientes].sort(
        (a, b) => new Date(b.fecha).getTime() - new Date(a.fecha).getTime()
    );
}
