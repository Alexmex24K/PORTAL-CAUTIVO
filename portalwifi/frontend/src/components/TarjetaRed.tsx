import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { ChevronDown, Check } from "lucide-react";

export type VistaRed = "navegando" | "conectados" | "sin_sesion";

export interface ConteoRed {
    conectados: number;
    navegando: number;
    sinSesion: number;
}

interface Props {
    conteo: ConteoRed | null;
    vista: VistaRed;
    onVista: (v: VistaRed) => void;
}

// Las tres maneras de mirar la red. El texto de ayuda dice qué es cada una en
// palabras de quien atiende la caja, no del sistema.
const OPCIONES: Array<{ id: VistaRed; nombre: string; ayuda: string }> = [
    { id: "navegando", nombre: "Navegando", ayuda: "Con sesión: tienen internet ahora" },
    { id: "conectados", nombre: "Conectados", ayuda: "Todos los equipos en el WiFi" },
    { id: "sin_sesion", nombre: "Sin sesión", ayuda: "En el WiFi, pero sin internet" },
];

function valorDe(conteo: ConteoRed, vista: VistaRed): number {
    if (vista === "navegando") return conteo.navegando;
    if (vista === "sin_sesion") return conteo.sinSesion;
    return conteo.conectados;
}

// Primera tarjeta de la barra de arriba: la red en este momento.
//
// Antes eran cuatro cosas sueltas —"Clientes navegando ahora" arriba y tres
// tarjetas más dentro de Dispositivos conectados— que decían casi lo mismo.
// Ahora es una sola: el selector elige qué cifra se lee en grande, la barra
// muestra de un vistazo la proporción entre los que navegan y los que no, y la
// misma elección filtra la tabla de abajo.
export function TarjetaRed({ conteo, vista, onVista }: Props) {
    const [abierto, setAbierto] = useState(false);
    const [resaltada, setResaltada] = useState(0);
    const raiz = useRef<HTMLDivElement>(null);
    const boton = useRef<HTMLButtonElement>(null);
    const idLista = useId();

    const actual = OPCIONES.find((o) => o.id === vista) ?? OPCIONES[0];

    useEffect(() => {
        if (!abierto) return;
        function fuera(e: MouseEvent): void {
            if (raiz.current && !raiz.current.contains(e.target as Node)) setAbierto(false);
        }
        document.addEventListener("mousedown", fuera);
        return () => document.removeEventListener("mousedown", fuera);
    }, [abierto]);

    function abrir(): void {
        setResaltada(Math.max(0, OPCIONES.findIndex((o) => o.id === vista)));
        setAbierto(true);
    }

    function elegir(v: VistaRed): void {
        onVista(v);
        setAbierto(false);
        boton.current?.focus();
    }

    function alTeclear(e: KeyboardEvent): void {
        if (!abierto) {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                abrir();
            }
            return;
        }
        if (e.key === "Escape" || e.key === "Tab") {
            setAbierto(false);
            if (e.key === "Escape") boton.current?.focus();
        } else if (e.key === "ArrowDown") {
            e.preventDefault();
            setResaltada((i) => (i + 1) % OPCIONES.length);
        } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setResaltada((i) => (i - 1 + OPCIONES.length) % OPCIONES.length);
        } else if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            elegir(OPCIONES[resaltada].id);
        }
    }

    const total = conteo?.conectados ?? 0;
    const pctNavegando = conteo && total > 0 ? (conteo.navegando / total) * 100 : 0;

    return (
        <div className={`stat tarjeta-red tarjeta-red--${vista}`} ref={raiz} onKeyDown={alTeclear}>
            <div className="tarjeta-red-cabeza">
                <button
                    ref={boton}
                    type="button"
                    className="tarjeta-red-selector"
                    aria-haspopup="listbox"
                    aria-expanded={abierto}
                    aria-controls={idLista}
                    aria-activedescendant={abierto ? `${idLista}-${OPCIONES[resaltada].id}` : undefined}
                    onClick={() => (abierto ? setAbierto(false) : abrir())}
                >
                    <span className={`tarjeta-red-punto tarjeta-red-punto--${vista}`} aria-hidden="true" />
                    {actual.nombre}
                    <ChevronDown size={15} strokeWidth={2.2} className="tarjeta-red-flecha" aria-hidden="true" />
                </button>
                <span className="tarjeta-red-vivo">
                    <span className="tarjeta-red-latido" aria-hidden="true" />
                    En vivo
                </span>

                {abierto && (
                    <ul className="tarjeta-red-menu" role="listbox" id={idLista} aria-label="Qué mostrar">
                        {OPCIONES.map((o, i) => (
                            <li
                                key={o.id}
                                id={`${idLista}-${o.id}`}
                                role="option"
                                aria-selected={o.id === vista}
                                className={`tarjeta-red-opcion ${i === resaltada ? "resaltada" : ""}`}
                                onMouseEnter={() => setResaltada(i)}
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => elegir(o.id)}
                            >
                                <span className={`tarjeta-red-punto tarjeta-red-punto--${o.id}`} aria-hidden="true" />
                                <span className="tarjeta-red-opcion-texto">
                                    <span className="tarjeta-red-opcion-nombre">{o.nombre}</span>
                                    <span className="tarjeta-red-opcion-ayuda">{o.ayuda}</span>
                                </span>
                                <span className="tarjeta-red-opcion-cifra">{conteo ? valorDe(conteo, o.id) : "–"}</span>
                                {o.id === vista ? (
                                    <Check size={15} strokeWidth={2.4} className="tarjeta-red-check" aria-hidden="true" />
                                ) : (
                                    <span className="tarjeta-red-check" aria-hidden="true" />
                                )}
                            </li>
                        ))}
                    </ul>
                )}
            </div>

            <div className="tarjeta-red-cifra" aria-live="polite">
                <span className="stat-value">{conteo ? valorDe(conteo, vista) : "–"}</span>
                {conteo && vista !== "conectados" && (
                    <span className="tarjeta-red-de">de {total} en la red</span>
                )}
                {conteo && vista === "conectados" && (
                    <span className="tarjeta-red-de">{total === 1 ? "equipo en la red" : "equipos en la red"}</span>
                )}
            </div>

            {/* La barra es siempre la misma foto —los que navegan contra los que
                no— y la vista elegida solo cambia cuál de las dos partes se lee
                fuerte. */}
            <div
                className="tarjeta-red-barra"
                role="img"
                aria-label={
                    conteo
                        ? `${conteo.navegando} navegando y ${conteo.sinSesion} sin sesión, de ${total} conectados`
                        : "Sin datos todavía"
                }
            >
                <span className="tarjeta-red-barra-navegando" style={{ width: `${pctNavegando}%` }} />
                <span className="tarjeta-red-barra-sin" style={{ width: `${total > 0 ? 100 - pctNavegando : 0}%` }} />
            </div>

            <div className="tarjeta-red-leyenda">
                <span>
                    <span className="tarjeta-red-punto tarjeta-red-punto--navegando" aria-hidden="true" />
                    {conteo?.navegando ?? 0} con sesión
                </span>
                <span>
                    <span className="tarjeta-red-punto tarjeta-red-punto--sin_sesion" aria-hidden="true" />
                    {conteo?.sinSesion ?? 0} sin sesión
                </span>
            </div>
        </div>
    );
}
