// Listas largas por tandas (1.42.0, compartido desde 1.42.1). Con 9.000
// personas, dibujar la tabla entera congelaba el panel varios segundos y no
// dejaba ni cambiar de sección. Se dibujan FILAS_POR_TANDA y este pie suma
// otra tanda; buscar, ordenar y descargar siguen siendo sobre todos.
export const FILAS_POR_TANDA = 200;

export function PieTandas({ mostrando, total, onMas }: { mostrando: number; total: number; onMas: () => void }) {
    if (total <= mostrando) return null;
    return (
        <div className="reg-mas">
            <span>
                Mostrando <strong>{mostrando.toLocaleString("es-VE")}</strong> de {total.toLocaleString("es-VE")}
            </span>
            <button type="button" className="btn-secondary" onClick={onMas}>
                Mostrar {Math.min(FILAS_POR_TANDA, total - mostrando)} más
            </button>
        </div>
    );
}
