import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Download } from "lucide-react";
import type { FormatoDescarga } from "../api/client";

interface Props {
    onDescargar: (formato: FormatoDescarga) => void;
    descargando: FormatoDescarga | null;
}

const OPCIONES: Array<{ formato: FormatoDescarga; etiqueta: string }> = [
    { formato: "pdf", etiqueta: "PDF" },
    { formato: "excel", etiqueta: "Excel" },
    { formato: "txt", etiqueta: "Bloc de notas" },
];

// Un solo botón "Descargar" que despliega los formatos, en vez de tres botones
// sueltos ocupando toda la fila.
//
// El menú se dibuja con un portal al <body> y posición fija, NO dentro de la
// tabla: los paneles tienen `overflow: hidden` (lo necesitan para las esquinas
// redondeadas) y eso recortaba el desplegable por abajo. Contra un recorte por
// overflow no alcanza con subir el z-index, hay que salir del contenedor.
//
// A diferencia de las ventanas emergentes del panel, este menú SÍ se cierra al
// hacer clic afuera: no hay nada escrito que se pueda perder.
export function MenuDescarga({ onDescargar, descargando }: Props) {
    const [abierto, setAbierto] = useState(false);
    const [posicion, setPosicion] = useState({ top: 0, right: 0 });
    const boton = useRef<HTMLButtonElement>(null);
    const menu = useRef<HTMLDivElement>(null);

    const ubicar = useCallback(() => {
        const rect = boton.current?.getBoundingClientRect();
        if (!rect) return;
        // Se ancla al borde derecho del botón, igual que antes, pero en
        // coordenadas de la ventana.
        setPosicion({ top: rect.bottom + 6, right: window.innerWidth - rect.right });
    }, []);

    useLayoutEffect(() => {
        if (abierto) ubicar();
    }, [abierto, ubicar]);

    useEffect(() => {
        if (!abierto) return;

        function alClickear(e: MouseEvent): void {
            const destino = e.target as Node;
            // El menú vive fuera del botón (portal), así que hay que consultar
            // los dos antes de cerrar; si no, el clic en una opción cerraría el
            // menú antes de que se dispare.
            if (boton.current?.contains(destino) || menu.current?.contains(destino)) return;
            setAbierto(false);
        }
        function alPresionarTecla(e: KeyboardEvent): void {
            if (e.key === "Escape") setAbierto(false);
        }

        document.addEventListener("mousedown", alClickear);
        document.addEventListener("keydown", alPresionarTecla);
        window.addEventListener("resize", ubicar);
        // capture: true para enterarse también del scroll de los contenedores
        // internos, no solo del de la página.
        window.addEventListener("scroll", ubicar, true);

        return () => {
            document.removeEventListener("mousedown", alClickear);
            document.removeEventListener("keydown", alPresionarTecla);
            window.removeEventListener("resize", ubicar);
            window.removeEventListener("scroll", ubicar, true);
        };
    }, [abierto, ubicar]);

    return (
        <div className="dropdown">
            <button
                ref={boton}
                type="button"
                className="btn-mini"
                onClick={() => setAbierto((v) => !v)}
                disabled={descargando !== null}
                aria-haspopup="menu"
                aria-expanded={abierto}
            >
                <Download size={14} strokeWidth={1.9} aria-hidden="true" />
                {descargando ? "Generando…" : "Descargar"}
                <span className="dropdown-caret">▾</span>
            </button>

            {abierto &&
                createPortal(
                    <div
                        ref={menu}
                        className="dropdown-menu dropdown-menu-flotante"
                        role="menu"
                        style={{ top: posicion.top, right: posicion.right }}
                    >
                        {OPCIONES.map((o) => (
                            <button
                                key={o.formato}
                                type="button"
                                role="menuitem"
                                onClick={() => {
                                    setAbierto(false);
                                    onDescargar(o.formato);
                                }}
                            >
                                {o.etiqueta}
                            </button>
                        ))}
                    </div>,
                    document.body
                )}
        </div>
    );
}
