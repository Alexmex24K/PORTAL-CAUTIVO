import { WebSocketServer, WebSocket } from "ws";
import type { Server as HttpServer } from "http";
import { logger } from "../config/logger";
import { getActiveSessionsCount } from "./statsService";
import type { WsOutboundMessage } from "../types";

let wss: WebSocketServer | null = null;
const clients = new Set<WebSocket>();

const HEARTBEAT_INTERVAL_MS = 30_000;

// Solo lo usa el dashboard de administración para refrescar en vivo el conteo
// de sesiones activas (ya no hay cajas POS que identificar por acá).
export function initWebSocketServer(httpServer: HttpServer): WebSocketServer {
    wss = new WebSocketServer({ server: httpServer, path: "/ws" });

    wss.on("connection", (socket: WebSocket & { isAlive?: boolean }, request) => {
        socket.isAlive = true;
        clients.add(socket);

        const ip = request.socket.remoteAddress ?? null;
        logger.info({ ip, totalClients: clients.size }, "Cliente WebSocket conectado");

        socket.on("pong", () => {
            socket.isAlive = true;
        });

        socket.on("close", () => {
            clients.delete(socket);
            logger.info({ totalClients: clients.size }, "Cliente WebSocket desconectado");
        });

        socket.on("error", (err) => {
            logger.warn({ err }, "Error en socket WebSocket");
        });
    });

    const heartbeat = setInterval(() => {
        for (const socket of clients as Set<WebSocket & { isAlive?: boolean }>) {
            if (socket.isAlive === false) {
                socket.terminate();
                clients.delete(socket);
                continue;
            }
            socket.isAlive = false;
            socket.ping();
        }
    }, HEARTBEAT_INTERVAL_MS);

    wss.on("close", () => clearInterval(heartbeat));

    return wss;
}

export function broadcast(message: WsOutboundMessage): void {
    const payload = JSON.stringify(message);
    let sent = 0;

    for (const socket of clients) {
        if (socket.readyState === WebSocket.OPEN) {
            socket.send(payload);
            sent += 1;
        }
    }

    logger.info({ message, sent }, "Mensaje difundido por WebSocket");
}

export async function broadcastSessionStats(): Promise<void> {
    const activeSessions = await getActiveSessionsCount();
    broadcast({ type: "SESSION_STATS", activeSessions });
}
