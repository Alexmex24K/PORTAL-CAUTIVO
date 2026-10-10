import { useEffect, useRef, useState } from "react";

interface SessionSocketState {
    activeSessions: number | null;
    connected: boolean;
}

const RECONNECT_DELAY_MS = 3000;

export function useSessionSocket(): SessionSocketState {
    const [state, setState] = useState<SessionSocketState>({
        activeSessions: null,
        connected: false,
    });
    const reconnectTimer = useRef<number | null>(null);

    useEffect(() => {
        let socket: WebSocket | null = null;
        let cancelled = false;

        function connect(): void {
            const protocol = window.location.protocol === "https:" ? "wss" : "ws";
            socket = new WebSocket(`${protocol}://${window.location.host}/ws`);

            socket.onopen = () => {
                setState((prev) => ({ ...prev, connected: true }));
            };

            socket.onmessage = (event) => {
                try {
                    const msg = JSON.parse(event.data as string) as {
                        type?: string;
                        activeSessions?: number;
                    };

                    if (msg.type === "SESSION_STATS") {
                        setState((prev) => ({ ...prev, activeSessions: msg.activeSessions ?? 0 }));
                    }
                } catch {
                    // mensaje no-JSON, se ignora
                }
            };

            socket.onclose = () => {
                setState((prev) => ({ ...prev, connected: false }));
                if (!cancelled) {
                    reconnectTimer.current = window.setTimeout(connect, RECONNECT_DELAY_MS);
                }
            };

            socket.onerror = () => {
                socket?.close();
            };
        }

        connect();

        return () => {
            cancelled = true;
            if (reconnectTimer.current) {
                clearTimeout(reconnectTimer.current);
            }
            socket?.close();
        };
    }, []);

    return state;
}
