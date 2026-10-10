import { useEffect } from "react";

export interface CambioPendiente {
    etiqueta: string;
    antes: string;
    despues: string;
}

interface Props {
    abierto: boolean;
    titulo: string;
    descripcion?: string;
    cambios: CambioPendiente[];
    textoConfirmar?: string;
    onConfirmar: () => void;
    onCancelar: () => void;
}

// Ventana de confirmación reutilizable: antes de aplicar cualquier cambio
// muestra "¿Estás seguro?" junto con el detalle exacto de qué se va a
// modificar en ese momento (valor actual -> valor nuevo).
export function ConfirmDialog({
    abierto,
    titulo,
    descripcion,
    cambios,
    textoConfirmar = "Sí, aplicar",
    onConfirmar,
    onCancelar,
}: Props) {
    useEffect(() => {
        if (!abierto) return;
        function onKey(e: KeyboardEvent): void {
            if (e.key === "Escape") onCancelar();
        }
        document.addEventListener("keydown", onKey);
        return () => document.removeEventListener("keydown", onKey);
    }, [abierto, onCancelar]);

    if (!abierto) return null;

    return (
        // El fondo NO cierra la ventana: un clic afuera sin querer no debe
        // descartar lo que el administrador estaba por confirmar. Se cierra
        // solo con Cancelar o con Escape.
        <div className="modal-overlay" role="presentation">
            <div
                className="modal-card"
                role="dialog"
                aria-modal="true"
                aria-labelledby="confirm-titulo"
            >
                <h3 id="confirm-titulo">¿Estás seguro?</h3>
                <p className="modal-subtitulo">{titulo}</p>
                {descripcion && <p className="modal-descripcion">{descripcion}</p>}

                {cambios.length > 0 && (
                    <ul className="modal-cambios">
                        {cambios.map((c) => (
                            <li key={c.etiqueta}>
                                <span className="modal-cambio-label">{c.etiqueta}</span>
                                <span className="modal-cambio-valores">
                                    <span className="modal-antes">{c.antes}</span>
                                    <span className="modal-flecha">→</span>
                                    <span className="modal-despues">{c.despues}</span>
                                </span>
                            </li>
                        ))}
                    </ul>
                )}

                <div className="modal-acciones">
                    <button className="btn-secondary" type="button" onClick={onCancelar}>
                        Cancelar
                    </button>
                    <button className="portal-btn" type="button" onClick={onConfirmar}>
                        {textoConfirmar}
                    </button>
                </div>
            </div>
        </div>
    );
}
