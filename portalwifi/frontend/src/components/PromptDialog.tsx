import { useEffect, useState, type FormEvent } from "react";

export interface CampoNumerico {
    clave: string;
    etiqueta: string;
    ayuda?: string;
    valorInicial: number;
    min?: number;
    max?: number;
    // Si es true, el campo arranca vacío (no con valorInicial) y el botón de
    // confirmar queda deshabilitado hasta que el usuario escriba algo ahí.
    vacioInicial?: boolean;
}

// Interruptor opcional debajo de los campos. `soloSi` decide, según lo que
// haya escrito el usuario en ese momento, si tiene sentido activarlo: cuando
// no aplica queda deshabilitado y apagado (por ejemplo, "mantener el tiempo
// en cada conexión" no significa nada si la sesión no vence nunca).
export interface OpcionInterruptor {
    etiqueta: string;
    ayuda?: string;
    valorInicial: boolean;
    ayudaDeshabilitado?: string;
    soloSi?: (valores: Record<string, number>) => boolean;
}

// Desplegable opcional arriba de los campos, para elegir SOBRE QUÉ se aplica
// la acción (por ejemplo, cuál de los equipos de una persona se bloquea).
// Con una sola opción no se dibuja: no hay nada que elegir, pero igual se
// devuelve ese valor al confirmar.
export interface OpcionSelector {
    etiqueta: string;
    ayuda?: string;
    opciones: Array<{ valor: string; texto: string }>;
    valorInicial: string;
}

interface Props {
    abierto: boolean;
    titulo: string;
    descripcion?: string;
    campos: CampoNumerico[];
    selector?: OpcionSelector;
    interruptor?: OpcionInterruptor;
    textoConfirmar?: string;
    onConfirmar: (valores: Record<string, number>, interruptorActivo: boolean, elegido: string) => void;
    onCancelar: () => void;
}

// Ventana emergente para pedir valores numéricos antes de aplicar una acción
// (minutos de bloqueo, Mbps de bajada/subida). Reutiliza el mismo lenguaje
// visual que ConfirmDialog.
export function PromptDialog({
    abierto,
    titulo,
    descripcion,
    campos,
    selector,
    interruptor,
    textoConfirmar = "Aplicar",
    onConfirmar,
    onCancelar,
}: Props) {
    const [valores, setValores] = useState<Record<string, string>>({});
    const [interruptorActivo, setInterruptorActivo] = useState(false);
    const [elegido, setElegido] = useState("");

    // Al abrirse, se recargan los valores actuales del cliente elegido (salvo
    // los campos marcados "vacioInicial", que arrancan en blanco a propósito).
    useEffect(() => {
        if (abierto) {
            setValores(Object.fromEntries(campos.map((c) => [c.clave, c.vacioInicial ? "" : String(c.valorInicial)])));
            setInterruptorActivo(interruptor?.valorInicial ?? false);
            setElegido(selector?.valorInicial ?? "");
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [abierto]);

    const incompleto = campos.some((c) => (valores[c.clave] ?? "").trim() === "");

    const numeros = Object.fromEntries(campos.map((c) => [c.clave, Number(valores[c.clave] ?? c.valorInicial)]));
    const interruptorAplica = interruptor?.soloSi ? interruptor.soloSi(numeros) : true;
    // Aunque haya quedado encendido, si dejó de aplicar no se manda activado.
    const interruptorFinal = interruptorAplica && interruptorActivo;

    useEffect(() => {
        if (!abierto) return;
        function onKey(e: KeyboardEvent): void {
            if (e.key === "Escape") onCancelar();
        }
        document.addEventListener("keydown", onKey);
        return () => document.removeEventListener("keydown", onKey);
    }, [abierto, onCancelar]);

    if (!abierto) return null;

    function enviar(e: FormEvent): void {
        e.preventDefault();
        onConfirmar(numeros, interruptorFinal, elegido);
    }

    return (
        // El fondo NO cierra la ventana (ver ConfirmDialog): se cierra solo
        // con Cancelar o con Escape, para no perder lo que se estaba escribiendo.
        <div className="modal-overlay" role="presentation">
            <form
                className="modal-card"
                onSubmit={enviar}
                role="dialog"
                aria-modal="true"
            >
                <h3>{titulo}</h3>
                {descripcion && <p className="modal-descripcion">{descripcion}</p>}

                <div className="prompt-campos">
                    {selector && selector.opciones.length > 1 && (
                        <label>
                            {selector.etiqueta}
                            <select
                                className="prompt-selector"
                                value={elegido}
                                onChange={(e) => setElegido(e.target.value)}
                            >
                                {selector.opciones.map((o) => (
                                    <option key={o.valor} value={o.valor}>
                                        {o.texto}
                                    </option>
                                ))}
                            </select>
                            {selector.ayuda && <span className="prompt-ayuda">{selector.ayuda}</span>}
                        </label>
                    )}

                    {campos.map((c) => (
                        <label key={c.clave}>
                            {c.etiqueta}
                            <input
                                type="number"
                                min={c.min ?? 0}
                                max={c.max ?? 100000}
                                value={valores[c.clave] ?? ""}
                                onChange={(e) => setValores((v) => ({ ...v, [c.clave]: e.target.value }))}
                                required
                            />
                            {c.ayuda && <span className="prompt-ayuda">{c.ayuda}</span>}
                        </label>
                    ))}

                    {interruptor && (
                        <div className="prompt-interruptor">
                            <div className="prompt-interruptor-texto">
                                <span className="prompt-interruptor-etiqueta">{interruptor.etiqueta}</span>
                                <span className="prompt-ayuda">
                                    {interruptorAplica
                                        ? interruptor.ayuda
                                        : interruptor.ayudaDeshabilitado ?? interruptor.ayuda}
                                </span>
                            </div>
                            <button
                                type="button"
                                role="switch"
                                aria-checked={interruptorFinal}
                                aria-label={interruptor.etiqueta}
                                className={`toggle-switch ${interruptorFinal ? "activo" : ""}`}
                                onClick={() => setInterruptorActivo((v) => !v)}
                                disabled={!interruptorAplica}
                            >
                                <span className="toggle-switch-perilla" />
                            </button>
                        </div>
                    )}
                </div>

                <div className="modal-acciones">
                    <button className="btn-secondary" type="button" onClick={onCancelar}>
                        Cancelar
                    </button>
                    <button className="portal-btn" type="submit" disabled={incompleto}>
                        {textoConfirmar}
                    </button>
                </div>
            </form>
        </div>
    );
}
