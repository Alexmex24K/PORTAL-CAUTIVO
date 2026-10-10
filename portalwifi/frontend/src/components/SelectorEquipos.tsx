import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import type { EquipoRecordado } from "../api/types";

// Desplegable de equipos, con el mismo aspecto que el de teléfonos: una caja
// con su flecha, que al tocarla abre la lista completa.
//
// POR QUÉ NO ES UN <select> COMO EL DE TELÉFONOS
//
// Un desplegable nativo sólo admite UNA línea por opción, y acá cada equipo son
// dos: el nombre que publica en la red arriba y su dirección abajo. Juntos en
// una sola línea no entran en la columna —"HONOR-Play10 (fe:98:4a:cd:11:2…" se
// cortaba justo en la dirección, que es la mitad que sirve para saber cuál
// equipo es al bloquearlo.
//
// POR QUÉ EL PANEL VA CON position: fixed
//
// La tabla vive dentro de un contenedor con overflow (.table-wrap), que recorta
// cualquier panel dibujado dentro de la fila — el mismo motivo por el que los
// botones de acción usan el globo del navegador en vez de uno propio. Con
// position: fixed el panel se dibuja respecto de la ventana y se le calcula la
// posición al abrirlo, así queda por encima de todo.
//
// Se cierra al elegir, al tocar fuera, con Escape, y al desplazar la tabla —
// si no, quedaría flotando lejos del botón que lo abrió.

interface Props {
    equipos: EquipoRecordado[];
    // El de la última conexión: es el que viene elegido y sobre el que actúan
    // los botones de la fila. Elegir otro no cambia nada, es para consultar.
    macInicial: string | null;
}

function Equipo({ equipo }: { equipo: EquipoRecordado }) {
    // Sin nombre queda la dirección sola, y en el renglón de arriba: es el
    // único dato que hay, así que se lee como el principal.
    if (!equipo.dispositivo) {
        return <span className="equipo-mac-sola mono">{equipo.mac}</span>;
    }
    return (
        <>
            <span className="celda-principal">{equipo.dispositivo}</span>
            <span className="celda-secundaria mono">{equipo.mac}</span>
        </>
    );
}

export function SelectorEquipos({ equipos, macInicial }: Props) {
    const [abierto, setAbierto] = useState(false);
    const [elegida, setElegida] = useState(macInicial ?? equipos[0]?.mac ?? "");
    const [posicion, setPosicion] = useState<{ top: number; left: number; width: number } | null>(null);
    const boton = useRef<HTMLButtonElement>(null);
    const panel = useRef<HTMLDivElement>(null);

    const elegido = equipos.find((e) => e.mac === elegida) ?? equipos[0];

    // La posición se calcula ANTES de pintar (useLayoutEffect), para que el
    // panel no se vea saltar desde la esquina hasta su lugar.
    useLayoutEffect(() => {
        if (!abierto || !boton.current) return;
        const caja = boton.current.getBoundingClientRect();
        const alto = Math.min(equipos.length * 52 + 12, 260);
        const cabeAbajo = caja.bottom + alto < window.innerHeight;

        setPosicion({
            top: cabeAbajo ? caja.bottom + 4 : caja.top - alto - 4,
            left: caja.left,
            width: caja.width,
        });
    }, [abierto, equipos.length]);

    useEffect(() => {
        if (!abierto) return;

        function alTocarFuera(e: MouseEvent): void {
            const destino = e.target as Node;
            if (boton.current?.contains(destino) || panel.current?.contains(destino)) return;
            setAbierto(false);
        }
        function alTeclear(e: KeyboardEvent): void {
            if (e.key === "Escape") setAbierto(false);
        }
        // En captura: la tabla se desplaza en su propio contenedor, y ese
        // scroll no llega a window por burbujeo.
        function alDesplazar(): void {
            setAbierto(false);
        }

        document.addEventListener("mousedown", alTocarFuera);
        document.addEventListener("keydown", alTeclear);
        window.addEventListener("scroll", alDesplazar, true);
        window.addEventListener("resize", alDesplazar);
        return () => {
            document.removeEventListener("mousedown", alTocarFuera);
            document.removeEventListener("keydown", alTeclear);
            window.removeEventListener("scroll", alDesplazar, true);
            window.removeEventListener("resize", alDesplazar);
        };
    }, [abierto]);

    return (
        <>
            <button
                type="button"
                ref={boton}
                className="selector-equipos"
                aria-haspopup="listbox"
                aria-expanded={abierto}
                aria-label={`${equipos.length} equipos recordados`}
                title="Equipos que se le recuerdan a este cliente"
                onClick={() => setAbierto((v) => !v)}
            >
                <span className="selector-equipos-valor">
                    <Equipo equipo={elegido} />
                </span>
                <ChevronDown size={14} aria-hidden="true" className="selector-equipos-flecha" />
            </button>

            {abierto && posicion && (
                <div
                    ref={panel}
                    className="selector-equipos-panel"
                    role="listbox"
                    style={{ top: posicion.top, left: posicion.left, minWidth: posicion.width }}
                >
                    {equipos.map((e) => (
                        <button
                            key={e.mac}
                            type="button"
                            role="option"
                            aria-selected={e.mac === elegida}
                            className={`selector-equipos-opcion ${e.mac === elegida ? "elegida" : ""}`}
                            onClick={() => {
                                setElegida(e.mac);
                                setAbierto(false);
                            }}
                        >
                            <Equipo equipo={e} />
                        </button>
                    ))}
                </div>
            )}
        </>
    );
}
