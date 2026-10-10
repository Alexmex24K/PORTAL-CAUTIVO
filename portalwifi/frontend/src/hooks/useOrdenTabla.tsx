import { useMemo, useState, type ReactNode } from "react";

// Ordenar las tablas del panel tocando el título de la columna.
//
// CÓMO SE COMPORTA
// ----------------
// Primer clic ordena de menor a mayor, el segundo al revés, y el tercero vuelve
// a empezar. No se guarda en ningún lado: al recargar la página la tabla vuelve
// a su orden natural, que es el que trae el servidor —normalmente lo más
// reciente primero— y es el que uno espera encontrar al entrar.
//
// LOS VACÍOS VAN SIEMPRE AL FINAL
// -------------------------------
// Sin eso, ordenar por "Última conexión" de menor a mayor pondría arriba a todos
// los que nunca se conectaron, empujando fuera de la vista justo lo que se
// estaba buscando. Un dato que falta no es "el más chico": es un dato que falta,
// y su lugar es el final en los dos sentidos.

export type Direccion = "asc" | "desc";

// Lo que se puede comparar. Un valor null/undefined significa "no hay dato".
export type ValorOrdenable = string | number | boolean | Date | null | undefined;

export interface Orden<C extends string> {
    campo: C;
    direccion: Direccion;
}

export interface UsoDeOrden<T, C extends string> {
    filas: T[];
    orden: Orden<C> | null;
    alTocarTitulo: (campo: C) => void;
}

// `valores` dice, para cada columna ordenable, qué dato de la fila se compara.
// Se pasa como objeto y no como nombre de propiedad para poder ordenar por cosas
// que no son un campo suelto: el nombre con la cédula de respaldo, los minutos
// que quedan de sesión, la velocidad de bajada aunque venga anidada.
export function useOrdenTabla<T, C extends string>(
    filas: T[],
    valores: Record<C, (fila: T) => ValorOrdenable>
): UsoDeOrden<T, C> {
    const [orden, setOrden] = useState<Orden<C> | null>(null);

    function alTocarTitulo(campo: C): void {
        setOrden((actual) => {
            if (!actual || actual.campo !== campo) return { campo, direccion: "asc" };
            if (actual.direccion === "asc") return { campo, direccion: "desc" };
            // Tercer clic: se suelta el orden y la tabla vuelve como vino.
            return null;
        });
    }

    const ordenadas = useMemo(() => {
        if (!orden) return filas;

        const sacarValor = valores[orden.campo];
        if (!sacarValor) return filas;

        const signo = orden.direccion === "asc" ? 1 : -1;

        // Copia: ordenar la lista original mutaría el estado de quien la pasó.
        return [...filas].sort((a, b) => {
            const va = sacarValor(a);
            const vb = sacarValor(b);

            const aVacio = va === null || va === undefined || va === "";
            const bVacio = vb === null || vb === undefined || vb === "";
            if (aVacio && bVacio) return 0;
            // El signo NO se aplica acá: los vacíos van al final en los dos
            // sentidos, no se dan vuelta con el resto.
            if (aVacio) return 1;
            if (bVacio) return -1;

            return signo * comparar(va, vb);
        });
    }, [filas, orden, valores]);

    return { filas: ordenadas, orden, alTocarTitulo };
}

function comparar(a: NonNullable<ValorOrdenable>, b: NonNullable<ValorOrdenable>): number {
    if (a instanceof Date || b instanceof Date) {
        return new Date(a as Date).getTime() - new Date(b as Date).getTime();
    }
    if (typeof a === "number" && typeof b === "number") return a - b;
    if (typeof a === "boolean" && typeof b === "boolean") return Number(a) - Number(b);

    // Texto: se compara en español para que la Ñ y los acentos queden donde
    // corresponde, y sin distinguir mayúsculas, que es como uno lee una lista.
    return String(a).localeCompare(String(b), "es", { sensitivity: "base", numeric: true });
}

interface PropsTitulo<C extends string> {
    campo: C;
    orden: Orden<C> | null;
    alTocar: (campo: C) => void;
    children: ReactNode;
    className?: string;
}

// El título de una columna que se puede ordenar. Es un <button> de verdad y no
// un <th> con onClick: así se llega con el teclado y los lectores de pantalla
// dicen que se puede activar, en vez de leer un texto suelto.
export function TituloOrdenable<C extends string>({
    campo,
    orden,
    alTocar,
    children,
    className,
}: PropsTitulo<C>) {
    const activo = orden?.campo === campo;
    const direccion = activo ? orden.direccion : null;

    return (
        <th
            className={className}
            aria-sort={activo ? (direccion === "asc" ? "ascending" : "descending") : "none"}
        >
            <button
                type="button"
                className={`th-ordenable ${activo ? "activo" : ""}`}
                onClick={() => alTocar(campo)}
                title={
                    !activo
                        ? "Ordenar por esta columna"
                        : direccion === "asc"
                          ? "Ordenado de menor a mayor. Tocá de nuevo para invertirlo."
                          : "Ordenado de mayor a menor. Tocá de nuevo para quitar el orden."
                }
            >
                <span>{children}</span>
                {/* La flecha del inactivo se ve tenue: indica que la columna se
                    puede ordenar sin competir con la que está ordenando. */}
                <span className="th-flecha" aria-hidden="true">
                    {!activo ? "↕" : direccion === "asc" ? "↑" : "↓"}
                </span>
            </button>
        </th>
    );
}
