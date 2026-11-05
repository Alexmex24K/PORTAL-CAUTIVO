import { useCallback, useEffect, useRef, useState } from "react";
import { CalendarDays, ChevronDown } from "lucide-react";
import { api, ApiError, type FormatoDescarga } from "../api/client";
import type { EntradaLog, TipoLog } from "../api/types";
import { MenuDescarga } from "./MenuDescarga";
import { HistoricoAntiguo } from "./HistoricoAntiguo";
import { SelectorCalendario, textoDelValor, type ValorCalendario } from "./SelectorCalendario";
import { useOrdenTabla, TituloOrdenable } from "../hooks/useOrdenTabla";
import { FilasEsqueleto } from "./Esqueleto";

const PESTAÑAS: Array<{ id: TipoLog; etiqueta: string }> = [
    { id: "admin", etiqueta: "Administración" },
    { id: "clientes", etiqueta: "Conexiones de clientes" },
    { id: "todo", etiqueta: "Todo" },
];

// Página con el registro de actividad (antes era una ventana emergente).
// Vive en el flujo normal del dashboard, como cualquier otra sección del
// menú lateral, con sus propios filtros de fecha/hora y descarga.
//
// Rediseño 1.21.0: mismo contenido y mismos botones, con la estética del
// resto del panel. Las pestañas pasan a la cabecera (como en Notificaciones),
// los filtros y las descargas van en una barra, y la tabla en una caja con
// una franja por origen: azul lo que hizo un administrador, verde lo que
// hicieron los clientes.
//
// 1.21.1: el rango de fechas se marca con el mismo calendario de
// Estadísticas (SelectorCalendario, modo "rango"): un clic marca el primer
// día, otro el último, y se ven las dos puntas y lo que queda en medio. Antes
// eran dos <input type="datetime-local">, cada uno con el calendario del
// navegador. Un solo día = tocar el mismo día dos veces.
export function LogsPage() {
    const [tipo, setTipo] = useState<TipoLog>("todo");
    // El rango marcado en el calendario (null = todas las fechas).
    const [rango, setRango] = useState<Extract<ValorCalendario, { modo: "rango" }> | null>(null);
    const [anclaCalendario, setAnclaCalendario] = useState<HTMLElement | null>(null);
    const botonFechas = useRef<HTMLButtonElement>(null);
    const cerrarCalendario = useCallback(() => setAnclaCalendario(null), []);
    // Del primer instante del primer día al último del último, en hora local.
    const desde = rango ? new Date(`${rango.desde}T00:00:00`).toISOString() : null;
    const hasta = rango ? new Date(`${rango.hasta}T23:59:59.999`).toISOString() : null;
    const [logs, setLogs] = useState<EntradaLog[]>([]);

    const { filas, orden, alTocarTitulo } = useOrdenTabla(logs, {
        fecha: (l) => new Date(l.fecha),
        accion: (l) => l.accion,
        responsable: (l) => l.actor,
        detalle: (l) => l.detalle,
    });
    // Arranca en true: si no, antes de la primera consulta se veía "Sin registros".
    const [cargando, setCargando] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [descargando, setDescargando] = useState<FormatoDescarga | null>(null);
    const [historicoAbierto, setHistoricoAbierto] = useState(false);

    const cargar = useCallback(async (): Promise<void> => {
        setCargando(true);
        setError(null);
        try {
            const res = await api.logs(tipo, desde, hasta);
            setLogs(res.logs);
        } catch (err) {
            setError(err instanceof ApiError ? err.message : "No se pudieron cargar los logs");
        } finally {
            setCargando(false);
        }
    }, [tipo, desde, hasta]);

    useEffect(() => {
        void cargar();
    }, [cargar]);

    async function descargar(format: FormatoDescarga): Promise<void> {
        if (descargando) return;
        setDescargando(format);
        setError(null);
        try {
            // Se descarga exactamente lo que se está viendo: mismos filtros.
            await api.downloadLogs(format, tipo, desde, hasta);
        } catch (err) {
            setError(err instanceof ApiError ? err.message : "No se pudo descargar");
        } finally {
            setDescargando(null);
        }
    }

    function limpiarFechas(): void {
        setRango(null);
    }

    return (
        <section className="panel">
            <header className="panel-header">
                <div>
                    <h2>Registro de actividad</h2>
                    <p className="panel-sub logs-sub">
                        <span>{cargando ? "Buscando…" : `${logs.length} ${logs.length === 1 ? "registro" : "registros"}`}</span>
                        <span className="logs-leyenda logs-leyenda--admin">Administración</span>
                        <span className="logs-leyenda logs-leyenda--clientes">Clientes</span>
                    </p>
                </div>
                <div className="tabs tabs-compacto">
                    {PESTAÑAS.map((p) => (
                        <button
                            key={p.id}
                            type="button"
                            className={`tab ${tipo === p.id ? "activo" : ""}`}
                            onClick={() => setTipo(p.id)}
                        >
                            {p.etiqueta}
                        </button>
                    ))}
                </div>
            </header>

            <div className="est-cuerpo logs-nuevo">
                <div className="logs-barra">
                    <div className="logs-rango">
                        <div className="logs-campo">
                            <span>Rango de fechas</span>
                            <button
                                ref={botonFechas}
                                type="button"
                                className={`logs-fechas ${rango ? "logs-fechas--elegido" : ""} ${anclaCalendario ? "logs-fechas--abierto" : ""}`}
                                aria-haspopup="dialog"
                                aria-expanded={anclaCalendario !== null}
                                onClick={() => setAnclaCalendario(anclaCalendario ? null : botonFechas.current)}
                            >
                                <CalendarDays size={16} aria-hidden="true" />
                                <span>
                                    {rango
                                        ? rango.desde === rango.hasta
                                            ? new Date(`${rango.desde}T12:00:00`).toLocaleDateString("es-VE", {
                                                  day: "numeric",
                                                  month: "long",
                                                  year: "numeric",
                                              })
                                            : textoDelValor(rango)
                                        : "Todas las fechas"}
                                </span>
                                <ChevronDown size={14} aria-hidden="true" className="logs-fechas-flecha" />
                            </button>
                        </div>
                        <button type="button" className="btn-mini logs-buscar" onClick={() => void cargar()}>
                            Buscar
                        </button>
                        {(desde || hasta) && (
                            <button type="button" className="btn-mini btn-mini--suave" onClick={limpiarFechas}>
                                Limpiar
                            </button>
                        )}
                    </div>
                    <div className="logs-descargas">
                        <button type="button" className="btn-mini" onClick={() => setHistoricoAbierto(true)}>
                            Histórico antiguo
                        </button>
                        <MenuDescarga onDescargar={(f) => void descargar(f)} descargando={descargando} />
                    </div>
                </div>

                {anclaCalendario && (
                    <SelectorCalendario
                        modo="rango"
                        valor={rango}
                        ancla={anclaCalendario}
                        onElegir={(v) => {
                            if (v.modo === "rango") setRango(v);
                        }}
                        onCerrar={cerrarCalendario}
                    />
                )}

                {error && <p className="error-text">{error}</p>}

                <div className={`cli-caja ${cargando && logs.length ? "est-cuerpo--actualizando" : ""}`}>
                    <div className="logs-tabla table-wrap cli-tabla">
                        <table>
                            <thead>
                                <tr>
                                    <TituloOrdenable campo="fecha" orden={orden} alTocar={alTocarTitulo}>
                                        Fecha y hora
                                    </TituloOrdenable>
                                    <TituloOrdenable campo="accion" orden={orden} alTocar={alTocarTitulo}>
                                        Acción
                                    </TituloOrdenable>
                                    <TituloOrdenable campo="responsable" orden={orden} alTocar={alTocarTitulo}>
                                        Responsable
                                    </TituloOrdenable>
                                    <TituloOrdenable campo="detalle" orden={orden} alTocar={alTocarTitulo}>
                                        Detalle
                                    </TituloOrdenable>
                                </tr>
                            </thead>
                            <tbody>
                                {cargando && logs.length === 0 && (
                                    <FilasEsqueleto columnas={["cliente", "texto", "texto", "texto"]} />
                                )}
                                {filas.map((l) => {
                                    const d = new Date(l.fecha);
                                    return (
                                        <tr key={`${l.origen}-${l.id}`} className={`logs-fila logs-fila--${l.origen}`}>
                                            <td className="nowrap">
                                                <div className="logs-dia">
                                                    {d.toLocaleDateString("es-VE", { day: "numeric", month: "short", year: "numeric" })}
                                                </div>
                                                <div className="logs-hora mono">{d.toLocaleTimeString()}</div>
                                            </td>
                                            <td>
                                                <span className={`logs-accion logs-accion--${l.origen}`}>{l.accion}</span>
                                            </td>
                                            <td>
                                                {l.actor ? (
                                                    <span className="logs-quien">
                                                        <span className="logs-inicial" aria-hidden="true">
                                                            {l.actor.slice(0, 1).toUpperCase()}
                                                        </span>
                                                        {l.actor}
                                                    </span>
                                                ) : (
                                                    "—"
                                                )}
                                            </td>
                                            <td className="celda-secundaria logs-detalle">{l.detalle ?? "—"}</td>
                                        </tr>
                                    );
                                })}
                                {logs.length === 0 && !cargando && (
                                    <tr>
                                        <td colSpan={4} className="empty-row">
                                            Sin registros para este filtro
                                        </td>
                                    </tr>
                                )}
                            </tbody>
                        </table>
                    </div>
                </div>
            </div>

            <HistoricoAntiguo abierto={historicoAbierto} onCerrar={() => setHistoricoAbierto(false)} />
        </section>
    );
}
