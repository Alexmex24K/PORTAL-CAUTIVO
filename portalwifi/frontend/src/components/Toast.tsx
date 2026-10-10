import { useEffect, useRef, useState } from "react";

export interface MensajeToast {
    texto: string;
    tipo: "ok" | "error";
}

interface Props {
    mensaje: MensajeToast | null;
    onCerrar: () => void;
}

const DURACION_VISIBLE_MS = 10_000;
const DURACION_SALIDA_MS = 300;

// Notificación flotante para el resultado de una acción (bloquear, cambiar
// ancho de banda, guardar configuración, etc.). Antes era un cartel fijo
// arriba del contenido que había que cerrar a mano — ahora aparece, se
// mantiene 10 segundos y se retira solo con una animación.
export function Toast({ mensaje, onCerrar }: Props) {
    const [saliendo, setSaliendo] = useState(false);

    // onCerrar llega como una función nueva en cada render del componente
    // padre. Si estuviera en las dependencias del efecto, el temporizador se
    // reiniciaría en cada render: en el dashboard, que se refresca cada 2
    // segundos, la notificación no se cerraba NUNCA. Con la referencia el
    // efecto depende solo del mensaje, y aun así siempre llama a la última
    // versión de la función.
    const onCerrarRef = useRef(onCerrar);
    useEffect(() => {
        onCerrarRef.current = onCerrar;
    });

    useEffect(() => {
        if (!mensaje) return;
        setSaliendo(false);

        const salida = setTimeout(() => setSaliendo(true), DURACION_VISIBLE_MS);
        const cierre = setTimeout(() => onCerrarRef.current(), DURACION_VISIBLE_MS + DURACION_SALIDA_MS);

        return () => {
            clearTimeout(salida);
            clearTimeout(cierre);
        };
    }, [mensaje]);

    if (!mensaje) return null;

    return (
        <div
            className={`toast toast-${mensaje.tipo} ${saliendo ? "toast-saliendo" : ""}`}
            onClick={onCerrar}
            role="status"
            aria-live="polite"
        >
            {mensaje.texto}
        </div>
    );
}
