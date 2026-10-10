import { TarjetaRed, type ConteoRed, type VistaRed } from "./TarjetaRed";

interface Props {
    red: ConteoRed | null;
    vistaRed: VistaRed;
    onVistaRed: (v: VistaRed) => void;
    totalRegisteredClients: number;
    uptimeSeconds: number;
}

function formatUptime(totalSeconds: number): string {
    const h = Math.floor(totalSeconds / 3600);
    const m = Math.floor((totalSeconds % 3600) / 60);
    return `${h}h ${m}m`;
}

// Rediseño 1.24.0: las tres tarjetas sueltas pasan a ser una sola franja de
// cifras, como la de Estadísticas (rótulo arriba, cifra grande, contexto
// abajo). La tarjeta de la red se queda tal cual, con su desplegable.
export function StatsGrid({ red, vistaRed, onVistaRed, totalRegisteredClients, uptimeSeconds }: Props) {
    return (
        <section className="card stats-grid conn-resumen">
            <TarjetaRed conteo={red} vista={vistaRed} onVista={onVistaRed} />
            <div className="stat conn-cifra">
                <span className="stat-label">Clientes registrados (total)</span>
                <span className="stat-value">{totalRegisteredClients.toLocaleString("es-VE")}</span>
                <span className="conn-cifra-contexto">personas desde el principio</span>
            </div>
            <div className="stat conn-cifra">
                <span className="stat-label">Backend activo</span>
                <span className="stat-value">{formatUptime(uptimeSeconds)}</span>
                <span className="conn-cifra-contexto">desde el último reinicio</span>
            </div>
        </section>
    );
}
