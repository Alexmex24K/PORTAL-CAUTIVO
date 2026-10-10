import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { HistorialNotificaciones, Notificacion } from "../api/types";
import { api, ApiError } from "../api/client";
import { Seccion, Tarjeta } from "./informe";
import { Toast, type MensajeToast } from "./Toast";
import { NOMBRE_CATEGORIA, NOMBRE_NIVEL, hora, luzDe, nombreDelDia, textoEstado } from "./notificacionesUi";

// NOTIFICACIONES (1.18.0)
//
// Todo lo que el sistema avisó, guardado para siempre: la campanita muestra
// los últimos 5 y esto el resto. Misma línea que Configuración y Publicidad:
//   1. ¿Hay algo para atender?  las alertas graves abiertas (con
//      "Marcar como solucionada") y las cifras de la semana.
//   2. Historial                 agrupado por día, con filtros de estado y
//      tema, búsqueda, y de a 50 ("Ver más").
//
// Se refresca sola cada 30 s, como la campanita.

type Estado = "todas" | "sin_ver" | "graves" | "abiertas";
type Categoria = Notificacion["categoria"];

const ESTADOS: Array<{ id: Estado; etiqueta: string }> = [
    { id: "todas", etiqueta: "Todas" },
    { id: "sin_ver", etiqueta: "Sin ver" },
    { id: "graves", etiqueta: "Alertas graves" },
    { id: "abiertas", etiqueta: "Abiertas" },
];

const num = (n: number): string => n.toLocaleString("es-VE");

interface Props {
    onCambio?: () => void; // para que la campanita y el menú se pongan al día
}

export function NotificacionesPage({ onCambio }: Props) {
    const [estado, setEstado] = useState<Estado>("todas");
    const [categoria, setCategoria] = useState<Categoria | null>(null);
    const [nivel, setNivel] = useState<Notificacion["nivel"] | null>(null);
    const [texto, setTexto] = useState("");
    const [busqueda, setBusqueda] = useState("");
    const [datos, setDatos] = useState<HistorialNotificaciones | null>(null);
    const [lista, setLista] = useState<Notificacion[]>([]);
    const [abiertas, setAbiertas] = useState<Notificacion[]>([]);
    const [cargando, setCargando] = useState(true);
    const [cargandoMas, setCargandoMas] = useState(false);
    const [mensaje, setMensaje] = useState<MensajeToast | null>(null);
    const [cerrando, setCerrando] = useState<string | null>(null);

    // La búsqueda espera a que se deje de escribir.
    useEffect(() => {
        const id = window.setTimeout(() => setBusqueda(texto.trim()), 350);
        return () => window.clearTimeout(id);
    }, [texto]);

    const cargar = useCallback(async () => {
        try {
            const [h, a] = await Promise.all([
                api.historialNotificaciones({ estado, categoria, nivel, q: busqueda }),
                api.historialNotificaciones({ estado: "abiertas", limite: 50 }),
            ]);
            setDatos(h);
            setLista(h.notificaciones);
            setAbiertas(a.notificaciones);
        } catch (err) {
            setMensaje({ texto: err instanceof ApiError ? err.message : "No se pudieron leer las notificaciones.", tipo: "error" });
        } finally {
            setCargando(false);
        }
    }, [estado, categoria, nivel, busqueda]);

    useEffect(() => {
        setCargando(true);
        void cargar();
    }, [cargar]);

    useEffect(() => {
        const id = window.setInterval(() => document.visibilityState === "visible" && void cargar(), 30_000);
        return () => window.clearInterval(id);
    }, [cargar]);

    async function verMas(): Promise<void> {
        const ultimo = lista[lista.length - 1];
        if (!ultimo) return;
        setCargandoMas(true);
        try {
            const h = await api.historialNotificaciones({ estado, categoria, nivel, q: busqueda, antesDe: ultimo.created_at });
            setLista((l) => [...l, ...h.notificaciones]);
            setDatos((d) => (d ? { ...d, hayMas: h.hayMas } : h));
        } catch {
            setMensaje({ texto: "No se pudieron traer más.", tipo: "error" });
        } finally {
            setCargandoMas(false);
        }
    }

    async function solucionar(n: Notificacion): Promise<void> {
        setCerrando(n.id);
        try {
            await api.marcarAlertaSolucionada(n.id);
            setMensaje({ texto: "Alerta marcada como solucionada.", tipo: "ok" });
            await cargar();
            onCambio?.();
        } catch (err) {
            setMensaje({ texto: err instanceof ApiError ? err.message : "No se pudo marcar.", tipo: "error" });
        } finally {
            setCerrando(null);
        }
    }

    async function marcarTodoVisto(): Promise<void> {
        try {
            const r = await api.marcarTodasNotificacionesVistas();
            setMensaje({ texto: r.vistas ? `${num(r.vistas)} marcadas como vistas.` : "No había nada sin ver.", tipo: "ok" });
            await cargar();
            onCambio?.();
        } catch {
            setMensaje({ texto: "No se pudieron marcar.", tipo: "error" });
        }
    }

    const r = datos?.resumen;

    // Agrupado por día, en el orden en que llegan (más nuevo primero).
    const grupos: Array<{ dia: string; items: Notificacion[] }> = [];
    for (const n of lista) {
        const dia = nombreDelDia(n.created_at);
        const ultimo = grupos[grupos.length - 1];
        if (ultimo && ultimo.dia === dia) ultimo.items.push(n);
        else grupos.push({ dia, items: [n] });
    }

    const lectura = !r ? (
        <>Leyendo…</>
    ) : r.abiertas > 0 ? (
        <>
            Hay <strong>{num(r.abiertas)}</strong>{" "}
            {r.abiertas === 1 ? "alerta grave abierta: algo no anda" : "alertas graves abiertas: hay cosas que no andan"}.
            Se cierran solas cuando el sistema comprueba que se arregló, o con «Marcar como solucionada».
        </>
    ) : (
        <>
            No hay nada pendiente. En los últimos 7 días hubo <strong>{num(r.ultimos7)}</strong>{" "}
            {r.ultimos7 === 1 ? "aviso" : "avisos"}
            {r.graves7 > 0 && (
                <>
                    {" "}
                    y <strong>{num(r.graves7)}</strong> {r.graves7 === 1 ? "alerta grave, ya resuelta" : "alertas graves, ya resueltas"}
                </>
            )}
            .
        </>
    );

    return (
        <section className="panel notif">
            <header className="panel-header">
                <div>
                    <h2>Notificaciones</h2>
                    <p className="panel-sub">Todo lo que avisó el sistema, guardado. La campanita muestra los últimos 5.</p>
                </div>
                <div className="tabs tabs-compacto">
                    {ESTADOS.map((e) => (
                        <button
                            key={e.id}
                            type="button"
                            className={`tab ${estado === e.id ? "activo" : ""}`}
                            onClick={() => setEstado(e.id)}
                        >
                            {e.etiqueta}
                            {e.id === "sin_ver" && r && r.sinVer > 0 && <span className="notif-tab-cuenta">{r.sinVer}</span>}
                            {e.id === "abiertas" && r && r.abiertas > 0 && (
                                <span className="notif-tab-cuenta notif-tab-cuenta--grave">{r.abiertas}</span>
                            )}
                        </button>
                    ))}
                </div>
            </header>

            <div className="est-cuerpo">
                {/* ======================= 1. ¿HAY ALGO PARA ATENDER? ======================= */}
                <Seccion titulo="¿Hay algo para atender?" lectura={lectura}>
                    {r && (
                        <div className="est-cifras notif-cifras">
                            <div className="est-cifra">
                                <span className="est-cifra-etiqueta">Alertas abiertas</span>
                                <span className={`est-cifra-valor ${r.abiertas > 0 ? "notif-cifra--grave" : ""}`}>{num(r.abiertas)}</span>
                                <span className="est-cifra-contexto">{r.abiertas > 0 ? "hay que atenderlas" : "nada que atender"}</span>
                            </div>
                            <div className="est-cifra">
                                <span className="est-cifra-etiqueta">Sin ver</span>
                                <span className="est-cifra-valor">{num(r.sinVer)}</span>
                                <span className="est-cifra-contexto">avisos nuevos</span>
                            </div>
                            <div className="est-cifra">
                                <span className="est-cifra-etiqueta">Últimos 7 días</span>
                                <span className="est-cifra-valor">{num(r.ultimos7)}</span>
                                <span className="est-cifra-contexto">
                                    {r.graves7 > 0 ? `${num(r.graves7)} ${r.graves7 === 1 ? "grave" : "graves"}` : "ninguna grave"}
                                </span>
                            </div>
                            <div className="est-cifra">
                                <span className="est-cifra-etiqueta">Guardadas</span>
                                <span className="est-cifra-valor">{num(r.total)}</span>
                                <span className="est-cifra-contexto">desde el principio</span>
                            </div>
                        </div>
                    )}

                    {abiertas.length > 0 && (
                        <div className="est-fila">
                            <Tarjeta tono="riesgo" titulo="Alertas abiertas" bajada="Lo que no anda ahora. Primero lo más reciente.">
                                <ul className="notif-lista">
                                    {abiertas.map((n) => (
                                        <FilaNotificacion
                                            key={n.id}
                                            n={n}
                                            accion={
                                                <button
                                                    type="button"
                                                    className="btn-mini"
                                                    disabled={cerrando === n.id}
                                                    onClick={() => void solucionar(n)}
                                                >
                                                    {cerrando === n.id ? "Marcando…" : "Marcar como solucionada"}
                                                </button>
                                            }
                                            conFecha
                                        />
                                    ))}
                                </ul>
                            </Tarjeta>
                        </div>
                    )}
                </Seccion>

                {/* ================================ 2. HISTORIAL ================================ */}
                <Seccion
                    titulo="Historial"
                    lectura={
                        <>
                            De lo más nuevo a lo más viejo, agrupado por día. El color dice qué tan importante es: rojo
                            grave, naranja atención, verde bien, gris rutina. Filtrá por nivel o por tema para no perderte
                            entre las copias de seguridad, que avisan cada 4 horas.
                        </>
                    }
                >
                    {(datos?.niveles ?? []).length > 0 && (
                        <div className="notif-temas notif-niveles" role="group" aria-label="Nivel">
                            <span className="notif-filtro-rotulo">Nivel</span>
                            <button
                                type="button"
                                className={`notif-tema ${nivel === null ? "notif-tema--activo" : ""}`}
                                onClick={() => setNivel(null)}
                            >
                                Todos
                            </button>
                            {(datos?.niveles ?? []).map((n) => (
                                <button
                                    key={n.nivel}
                                    type="button"
                                    className={`notif-tema notif-nivel notif-nivel--${n.nivel} ${nivel === n.nivel ? "notif-tema--activo" : ""}`}
                                    onClick={() => setNivel(nivel === n.nivel ? null : n.nivel)}
                                >
                                    <span className={`barra-punto barra-punto--${n.nivel === "grave" ? "rojo-quieto" : n.nivel === "atencion" ? "naranja" : n.nivel === "bien" ? "verde" : "gris"}`} aria-hidden="true" />
                                    {NOMBRE_NIVEL[n.nivel]} <span>{num(n.total)}</span>
                                </button>
                            ))}
                        </div>
                    )}
                    <div className="notif-filtros">
                        <div className="notif-temas" role="group" aria-label="Tema">
                            <span className="notif-filtro-rotulo">Tema</span>
                            <button
                                type="button"
                                className={`notif-tema ${categoria === null ? "notif-tema--activo" : ""}`}
                                onClick={() => setCategoria(null)}
                            >
                                Todos los temas
                            </button>
                            {(datos?.categorias ?? []).map((c) => (
                                <button
                                    key={c.categoria}
                                    type="button"
                                    className={`notif-tema ${categoria === c.categoria ? "notif-tema--activo" : ""}`}
                                    onClick={() => setCategoria(categoria === c.categoria ? null : c.categoria)}
                                >
                                    {NOMBRE_CATEGORIA[c.categoria]} <span>{num(c.total)}</span>
                                </button>
                            ))}
                        </div>
                        <div className="notif-filtros-derecha">
                            <input
                                className="buscador notif-buscar"
                                type="search"
                                placeholder="Buscar en las notificaciones"
                                value={texto}
                                onChange={(e) => setTexto(e.target.value)}
                                aria-label="Buscar en las notificaciones"
                            />
                            {r && r.sinVer > 0 && (
                                <button type="button" className="btn-mini" onClick={() => void marcarTodoVisto()}>
                                    Marcar todo como visto
                                </button>
                            )}
                        </div>
                    </div>

                    <Tarjeta titulo={estado === "todas" ? "Todas" : ESTADOS.find((e) => e.id === estado)!.etiqueta}>
                        {cargando && lista.length === 0 ? (
                            <p className="est-vacio">Leyendo…</p>
                        ) : lista.length === 0 ? (
                            <p className="est-vacio">No hay notificaciones con ese filtro.</p>
                        ) : (
                            <div className={`notif-dias ${cargando ? "est-cuerpo--actualizando" : ""}`}>
                                {grupos.map((g) => (
                                    <div key={g.dia + g.items[0].id} className="notif-dia">
                                        <p className="notif-dia-titulo">{g.dia}</p>
                                        <ul className="notif-lista">
                                            {g.items.map((n) => (
                                                <FilaNotificacion key={n.id} n={n} />
                                            ))}
                                        </ul>
                                    </div>
                                ))}
                                {datos?.hayMas && (
                                    <button type="button" className="btn-mini notif-mas" onClick={() => void verMas()} disabled={cargandoMas}>
                                        {cargandoMas ? "Trayendo…" : "Ver más"}
                                    </button>
                                )}
                            </div>
                        )}
                    </Tarjeta>
                </Seccion>
            </div>

            <Toast mensaje={mensaje} onCerrar={() => setMensaje(null)} />
        </section>
    );
}

function FilaNotificacion({ n, accion, conFecha }: { n: Notificacion; accion?: ReactNode; conFecha?: boolean }) {
    return (
        <li className={`notif-fila notif-fila--${n.estado} niv niv--${n.nivel}`}>
            <span className="notif-hora">
                {conFecha ? nombreDelDia(n.created_at) + " " : ""}
                {hora(n.created_at)}
            </span>
            <span className={`barra-punto barra-punto--${luzDe(n)}`} aria-hidden="true" />
            <div className="notif-fila-cuerpo">
                <p className="notif-fila-titulo">
                    <span className={`niv-etiqueta niv-etiqueta--${n.nivel}`}>{NOMBRE_NIVEL[n.nivel]}</span>
                    {n.estado === "nueva" && <span className="niv-nueva">Nueva</span>}
                    <span>{n.titulo}</span>
                </p>
                <p className="notif-fila-mensaje">{n.mensaje}</p>
                <p className="notif-fila-pie">
                    <span>{NOMBRE_CATEGORIA[n.categoria]}</span>
                    {n.estado !== "nueva" && <span className={`cam-estado cam-estado--${n.estado}`}>{textoEstado(n)}</span>}
                </p>
            </div>
            {accion && <div className="notif-fila-accion">{accion}</div>}
        </li>
    );
}
