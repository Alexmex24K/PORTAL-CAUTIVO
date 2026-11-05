// ESQUELETOS DE CARGA (1.42.0)
//
// Mientras una sección espera sus datos se ve la silueta de lo que va a
// aparecer (nombre, datos, íconos de acciones) en vez de un texto suelto o,
// peor, de "no hay nada" que después se desmiente. Las filas tienen el alto
// de las de verdad, así la tabla no salta al llegar los datos.
//
// El latido se repite unas pocas veces y queda quieto (ver .esq-pieza en
// index.css): en el servidor, sin GPU, una animación que no termina gasta CPU
// todo el tiempo aunque la carga se haya colgado.

export type CeldaEsqueleto = "cliente" | "texto" | "corto" | "acciones";

// Anchos que varían entre filas para que no parezca una grilla dibujada.
const ANCHOS = ["72%", "58%", "84%", "64%", "76%", "52%"];

function Celda({ tipo, fila }: { tipo: CeldaEsqueleto; fila: number }) {
    const ancho = ANCHOS[fila % ANCHOS.length];
    switch (tipo) {
        case "cliente":
            return (
                <span className="esq-lineas esq-cliente">
                    <i className="esq-pieza esq-barra" style={{ width: ancho }} />
                    <i className="esq-pieza esq-barra esq-barra--fina" />
                </span>
            );
        case "acciones":
            return (
                <div className="esq-acciones">
                    <span className="esq-pieza esq-icono" />
                    <span className="esq-pieza esq-icono" />
                    <span className="esq-pieza esq-icono" />
                </div>
            );
        case "corto":
            return <i className="esq-pieza esq-barra esq-barra--corta" />;
        default:
            return <i className="esq-pieza esq-barra" style={{ width: ancho }} />;
    }
}

// Filas para poner dentro del <tbody> de una tabla que ya tiene su encabezado.
export function FilasEsqueleto({ columnas, filas = 8 }: { columnas: CeldaEsqueleto[]; filas?: number }) {
    return (
        <>
            {Array.from({ length: filas }, (_, i) => (
                <tr key={i} className="esq-fila" aria-hidden="true">
                    {columnas.map((c, j) => (
                        <td key={j} className={c === "acciones" ? "col-acciones" : undefined}>
                            <Celda tipo={c} fila={i} />
                        </td>
                    ))}
                </tr>
            ))}
        </>
    );
}

// Tabla entera (sin encabezado) para secciones que, sin datos, no dibujan
// su tabla. `etiqueta` es lo que oye un lector de pantalla.
export function TablaEsqueleto({
    columnas,
    filas = 6,
    etiqueta = "Cargando…",
}: {
    columnas: CeldaEsqueleto[];
    filas?: number;
    etiqueta?: string;
}) {
    return (
        <div className="table-wrap cli-tabla" role="status" aria-label={etiqueta}>
            <table>
                <tbody>
                    <FilasEsqueleto columnas={columnas} filas={filas} />
                </tbody>
            </table>
        </div>
    );
}

// Lista de avisos: punto, título y una línea de detalle.
export function ListaEsqueleto({ items = 5, etiqueta = "Cargando…" }: { items?: number; etiqueta?: string }) {
    return (
        <ul className="esq-lista" role="status" aria-label={etiqueta}>
            {Array.from({ length: items }, (_, i) => (
                <li key={i} aria-hidden="true">
                    <span className="esq-pieza esq-circulo esq-circulo--chico" />
                    <span className="esq-lineas">
                        <i className="esq-pieza esq-barra" style={{ width: ANCHOS[i % ANCHOS.length] }} />
                        <i className="esq-pieza esq-barra esq-barra--fina" />
                    </span>
                </li>
            ))}
        </ul>
    );
}

// Informe: una fila de cifras y un gráfico.
export function InformeEsqueleto({ cifras = 4, etiqueta = "Cargando…" }: { cifras?: number; etiqueta?: string }) {
    return (
        <div className="esq-informe" role="status" aria-label={etiqueta}>
            <div className="esq-cifras" aria-hidden="true">
                {Array.from({ length: cifras }, (_, i) => (
                    <div key={i} className="esq-cifra">
                        <i className="esq-pieza esq-barra esq-barra--corta" />
                        <i className="esq-pieza esq-barra esq-barra--grande" />
                        <i className="esq-pieza esq-barra esq-barra--fina" />
                    </div>
                ))}
            </div>
            <div className="esq-pieza esq-grafico" aria-hidden="true" />
        </div>
    );
}
