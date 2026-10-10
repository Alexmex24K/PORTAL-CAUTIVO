import type { LucideIcon } from "lucide-react";

interface Props {
    Icono: LucideIcon;
    etiqueta: string;
    onClick: () => void;
    peligro?: boolean;
    disabled?: boolean;
    // Texto alternativo cuando el botón está deshabilitado, para explicar por qué.
    etiquetaDeshabilitado?: string;
}

// Botón de acción de las tablas: solo el símbolo, y el nombre de la función
// aparece al dejar el mouse encima alrededor de un segundo.
//
// El nombre va en el atributo `title` nativo a propósito, en vez de un tooltip
// propio: las tablas están dentro de un contenedor con overflow (.table-wrap),
// que recortaría cualquier globo posicionado dentro de la fila. El del
// navegador se dibuja por encima de todo y ya trae esa demora.
//
// aria-label repite el nombre para que el botón siga siendo entendible sin
// ver el ícono (lectores de pantalla).
export function BotonAccion({
    Icono,
    etiqueta,
    onClick,
    peligro = false,
    disabled = false,
    etiquetaDeshabilitado,
}: Props) {
    return (
        <button
            type="button"
            className={`btn-icono ${peligro ? "btn-icono-peligro" : ""}`}
            onClick={onClick}
            disabled={disabled}
            title={disabled ? etiquetaDeshabilitado ?? etiqueta : etiqueta}
            aria-label={etiqueta}
        >
            <Icono size={16} strokeWidth={1.9} aria-hidden="true" />
        </button>
    );
}
