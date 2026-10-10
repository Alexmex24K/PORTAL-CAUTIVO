import type { ReactNode } from "react";

// Piezas compartidas por las pantallas que se leen como un informe
// (Estadísticas desde la 1.12.0, Configuración desde la 1.14.0): una sección
// responde una pregunta y abre con una frase que dice cómo está; adentro van
// tarjetas con título y una bajada que explica para qué sirve cada cosa.

export function Seccion(props: { titulo: string; lectura: ReactNode; children: ReactNode }) {
    return (
        <section className="est-seccion">
            <header className="est-seccion-cabeza">
                <h3>{props.titulo}</h3>
                <p>{props.lectura}</p>
            </header>
            {props.children}
        </section>
    );
}

export function Tarjeta(props: {
    titulo: string;
    bajada?: ReactNode;
    accion?: ReactNode;
    tono?: "riesgo";
    children: ReactNode;
}) {
    return (
        <article className={`est-tarjeta ${props.tono === "riesgo" ? "est-tarjeta--riesgo" : ""}`}>
            <header className="est-tarjeta-cabeza">
                <div>
                    <h4>{props.titulo}</h4>
                    {props.bajada && <p>{props.bajada}</p>}
                </div>
                {props.accion}
            </header>
            {props.children}
        </article>
    );
}

const num = (n: number, decimales = 0): string =>
    n.toLocaleString("es-VE", { maximumFractionDigits: decimales, minimumFractionDigits: 0 });

// Una proporción contra el total: barra fina con su pista en un tono suave del
// mismo color. (Vivía en Estadísticas; desde la 1.17.0 también la usa
// Publicidad.)
export function Medidor(props: { porcentaje: number; color: string; etiqueta: string }) {
    const p = Math.max(0, Math.min(100, props.porcentaje));
    return (
        <div className="est-medidor">
            <div className="est-medidor-cifra">
                <span className="est-medidor-valor">{num(props.porcentaje, props.porcentaje < 10 ? 1 : 0)} %</span>
                <span className="est-medidor-etiqueta">{props.etiqueta}</span>
            </div>
            <div
                className="est-medidor-pista"
                style={{ background: `color-mix(in srgb, ${props.color} 16%, var(--surface))` }}
                role="img"
                aria-label={`${num(props.porcentaje, 1)} %`}
            >
                <div className="est-medidor-relleno" style={{ width: `${p}%`, background: props.color }} />
            </div>
        </div>
    );
}
