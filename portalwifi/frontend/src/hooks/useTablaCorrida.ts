import { useEffect, useRef, useState } from "react";

// Avisa si la tabla no entra entera y hay que desplazarla.
//
// Sirve para dibujar la línea que separa la columna de acciones —que queda
// anclada al borde derecho— de los datos que se deslizan por detrás. Si la
// tabla entra completa no hay nada que separar, y esa línea sería una raya
// suelta en el medio del panel.
//
// Se vuelve a medir al cambiar el tamaño del contenedor (el panel lateral se
// pliega, la ventana cambia) y cuando cambian las filas.
export function useTablaCorrida<T extends HTMLElement>(dependencia?: unknown): {
    ref: React.RefObject<T>;
    corrida: boolean;
} {
    // El ref arranca en null y React lo llena al montar; el tipo lo declara ya
    // apuntando al nodo porque es lo que espera el atributo ref del elemento.
    const ref = useRef<T>(null as unknown as T);
    const [corrida, setCorrida] = useState(false);

    useEffect(() => {
        const nodo = ref.current;
        if (!nodo) return;

        const medir = (): void => setCorrida(nodo.scrollWidth > nodo.clientWidth + 1);
        medir();

        const observador = new ResizeObserver(medir);
        observador.observe(nodo);
        return () => observador.disconnect();
    }, [dependencia]);

    return { ref, corrida };
}
