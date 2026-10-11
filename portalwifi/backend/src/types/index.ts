export type WifiSessionStatus = "active" | "expired" | "kicked";

export interface WifiClient {
    id: string;
    cedula: string;
    nombre_completo: string | null;
    telefono: string | null;
    // La API de cédulas no pudo resolver el nombre: el portal se lo pide a la
    // persona antes de dejarla conectarse.
    requiere_nombre_manual: boolean;
    // El nombre lo escribió la persona en el portal (1.28.0).
    nombre_por_cliente: boolean;
    created_at: string;
    updated_at: string;
}

export interface WifiSessionRecord {
    id: string;
    client_id: string;
    mac_address: string;
    ip_address: string | null;
    started_at: string;
    expires_at: string;
    ended_at: string | null;
    status: WifiSessionStatus;
    // true = el administrador la dejó sin vencimiento. expires_at igual trae
    // una fecha real (a un año), para que el scheduler y los reportes sigan
    // funcionando sin casos especiales.
    sin_vencimiento: boolean;
    // Minutos que puso el administrador a mano (NULL = duración del sistema).
    // Es el valor que se muestra al reabrir el diálogo y lo que convierte al
    // cliente en "exclusivo por tiempo".
    minutos_asignados: number | null;
    created_at: string;
    // Presentes cuando la fila viene de un JOIN con wifi_clients
    cedula?: string;
    nombre_completo?: string | null;
    telefono?: string | null;
}

export interface AuthenticatedUser {
    id: string;
    username: string;
    role: "admin" | "viewer";
}

// Extiende Express.Request para adjuntar el usuario autenticado por JWT
declare global {
    namespace Express {
        interface Request {
            user?: AuthenticatedUser;
        }
    }
}

export interface WsOutboundMessage {
    type: "SESSION_STATS" | "PING";
    activeSessions?: number;
}
