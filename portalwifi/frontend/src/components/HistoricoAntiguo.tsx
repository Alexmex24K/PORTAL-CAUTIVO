import { useEffect, useState } from "react";
import { api, ApiError } from "../api/client";
import type { ArchivoDeLogs } from "../api/types";
import { useOrdenTabla, TituloOrdenable } from "../hooks/useOrdenTabla";

interface Props {
    abierto: boolean;
    onCerrar: () => void;
}

function tamanio(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function soloFecha(iso: string): string {
    return new Date(iso).toLocaleDateString();
}

// Lista de los ZIP con logs ya depurados. Ojo: estos registros ya NO están en
// el sistema, solo dentro de esos archivos en el equipo, así que acá se
// muestra la ruta exacta donde encontrarlos.
export function HistoricoAntiguo({ abierto, onCerrar }: Props) {
    // El período se ordena por su fecha de inicio, no por el texto: "01/03 al
    // 31/03" comparado como texto quedaría antes que "01/02 al 28/02" según el
    // día, que no es lo que nadie espera.

    const [archivos, setArchivos] = useState<ArchivoDeLogs[]>([]);

    const { filas, orden, alTocarTitulo } = useOrdenTabla(archivos, {
        periodo: (a) => new Date(a.periodo_desde),
        archivo: (a) => a.archivo,
        registros: (a) => a.registros,
        tamano: (a) => a.bytes,
        generado: (a) => new Date(a.created_at),
    });
    const [proxima, setProxima] = useState<{ desde: string; hasta: string } | null>(null);
    const [cargando, setCargando] = useState(true);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        if (!abierto) return;

        setCargando(true);
        setError(null);
        api.logArchives()
            .then((r) => {
                setArchivos(r.archivos);
                setProxima(r.proxima);
            })
            .catch((err) => setError(err instanceof ApiError ? err.message : "No se pudo cargar el histórico"))
            .finally(() => setCargando(false));
    }, [abierto]);

    useEffect(() => {
        if (!abierto) return;
        function onKey(e: KeyboardEvent): void {
            if (e.key === "Escape") onCerrar();
        }
        document.addEventListener("keydown", onKey);
        return () => document.removeEventListener("keydown", onKey);
    }, [abierto, onCerrar]);

    if (!abierto) return null;

    return (
        // Igual que el resto de las ventanas del panel: el fondo no la cierra.
        <div className="modal-overlay" role="presentation">
            <div className="modal-card modal-ancho" role="dialog" aria-modal="true" aria-labelledby="historico-titulo">
                <h3 id="historico-titulo">Histórico antiguo</h3>
                <p className="modal-descripcion">
                    Logs que ya se depuraron del sistema. Cada archivo es un ZIP de solo lectura guardado en el
                    equipo; adentro hay un archivo de texto que se abre con el Bloc de notas.
                </p>

                {proxima && (
                    <p className="modal-descripcion">
                        Próxima depuración: cubre desde el {soloFecha(proxima.desde)} y se ejecuta al llegar al{" "}
                        {soloFecha(proxima.hasta)}.
                    </p>
                )}

                {error && <p className="error-text">{error}</p>}
                {cargando && <p className="modal-descripcion">Consultando…</p>}

                {!cargando && archivos.length === 0 && !error && (
                    <p className="modal-descripcion">Todavía no se depuró ningún período.</p>
                )}

                {archivos.length > 0 && (
                    <div className="table-wrap historico-tabla">
                        <table>
                            <thead>
                                <tr>
                                    <TituloOrdenable campo="periodo" orden={orden} alTocar={alTocarTitulo}>
                                        Período
                                    </TituloOrdenable>
                                    <TituloOrdenable campo="archivo" orden={orden} alTocar={alTocarTitulo}>
                                        Archivo
                                    </TituloOrdenable>
                                    <TituloOrdenable campo="registros" orden={orden} alTocar={alTocarTitulo}>
                                        Registros
                                    </TituloOrdenable>
                                    <TituloOrdenable campo="tamano" orden={orden} alTocar={alTocarTitulo}>
                                        Tamaño
                                    </TituloOrdenable>
                                    <TituloOrdenable campo="generado" orden={orden} alTocar={alTocarTitulo}>
                                        Generado
                                    </TituloOrdenable>
                                </tr>
                            </thead>
                            <tbody>
                                {filas.map((a) => (
                                    <tr key={a.id}>
                                        <td>
                                            <div className="celda-principal">{a.rango}</div>
                                            <div className="celda-secundaria">
                                                {soloFecha(a.periodo_desde)} → {soloFecha(a.periodo_hasta)}
                                            </div>
                                        </td>
                                        <td>
                                            <div className="celda-principal mono">{a.archivo}</div>
                                            <div className="celda-secundaria mono">{a.ruta}</div>
                                        </td>
                                        <td>{a.registros}</td>
                                        <td>{tamanio(a.bytes)}</td>
                                        <td>
                                            <div className="celda-principal">{soloFecha(a.created_at)}</div>
                                            <div className="celda-secundaria mono" title={`SHA-256: ${a.checksum}`}>
                                                {a.checksum.slice(0, 12)}…
                                            </div>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}

                <div className="modal-acciones">
                    <button className="btn-secondary" type="button" onClick={onCerrar}>
                        Cerrar
                    </button>
                </div>
            </div>
        </div>
    );
}
