import { pool } from "../db/pool";
import { listarClientesConectadosUnifi } from "./unifiService";

// Antes contaba sesiones nuestras sin vencer (status='active' AND expires_at
// > now()), pero eso no significa que el dispositivo siga físicamente en la
// red: si el cliente apaga el WiFi o se aleja antes de que se cumplan sus 30
// minutos, la sesión sigue "activa" en la base mientras UniFi ya no lo ve.
// Esto hacía que "Clientes navegando ahora" mostrara 1 mientras la tabla de
// "Dispositivos conectados" (que sí sale de UniFi en vivo) mostraba 0 — el
// mismo número que "Dispositivos conectados" para que nunca se contradigan.
//
// Desde la 1.10.3 cuenta los conectados QUE TIENEN SESIÓN: estar asociado al
// WiFi no es navegar. Contaba a todos los conectados (31) mientras debajo
// "Navegando (con sesión)" decía 21; ahora es el mismo criterio en las tres
// pantallas (esta tarjeta, Dispositivos conectados y Estadísticas).
export async function getActiveSessionsCount(): Promise<number> {
    const conectados = await listarClientesConectadosUnifi();
    if (conectados.length === 0) return 0;
    const { rows } = await pool.query<{ n: number }>(
        `SELECT count(DISTINCT mac_address)::int AS n
           FROM wifi_sessions
          WHERE mac_address = ANY($1::text[]) AND status = 'active'`,
        [conectados.map((c) => c.mac)]
    );
    return rows[0]?.n ?? 0;
}

export async function getTotalRegisteredClientsCount(): Promise<number> {
    const { rows } = await pool.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM wifi_clients");
    return rows[0]?.count ?? 0;
}
