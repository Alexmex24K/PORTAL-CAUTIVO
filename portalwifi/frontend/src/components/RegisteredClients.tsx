import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, type FormatoDescarga } from "../api/client";
import type { ResumenCliente } from "../api/types";
import { MenuDescarga } from "./MenuDescarga";
import { SelectorCalendario, textoDelValor, type ValorCalendario } from "./SelectorCalendario";
import { useOrdenTabla, TituloOrdenable } from "../hooks/useOrdenTabla";
import { NombreCliente, LeyendaNombreCliente } from "./NombreCliente";
import { FilasEsqueleto } from "./Esqueleto";
import { FILAS_POR_TANDA, PieTandas } from "./PieTandas";

interface Props {
    // MAC que UniFi ve conectadas ahora, para marcar "Conectado" en vez de la fecha.
    macsConectadas: Set<string>;
}

type Modo = "todo" | "dia" | "mes" | "anio" | "rango";

const MODOS: Array<{ id: Modo; etiqueta: string }> = [
    { id: "todo", etiqueta: "Todo" },
    { id: "dia", etiqueta: "Por día" },
    { id: "mes", etiqueta: "Por mes" },
    { id: "anio", etiqueta: "Por año" },
    { id: "rango", etiqueta: "Rango de fechas" },
];

function dosCifras(n: number): string {
    return String(n).padStart(2, "0");
}

// Los extremos reales del período, en hora local, como ISO — que es lo que el
// backend compara contra started_at. Sin fecha elegida todavía (recién se tocó
// la pestaña) se muestra todo, en vez de dejar la tabla vacía.
function limitesDelPeriodo(modo: Modo, valor: ValorCalendario | null) {
    const inicioDe = (fecha: string) => new Date(`${fecha}T00:00:00`).toISOString();
    const finDe = (fecha: string) => new Date(`${fecha}T23:59:59.999`).toISOString();

    if (modo === "todo" || !valor) return { desde: null, hasta: null };

    switch (valor.modo) {
        case "dia":
            return { desde: inicioDe(valor.dia), hasta: finDe(valor.dia) };
        case "mes": {
            // Día 0 del mes siguiente = último día de este mes. Así no hay que
            // saberse cuáles tienen 30, 31 o 28, ni acordarse de los bisiestos.
            const ultimo = new Date(valor.anio, valor.mes + 1, 0).getDate();
            const mm = dosCifras(valor.mes + 1);
            return {
                desde: inicioDe(`${valor.anio}-${mm}-01`),
                hasta: finDe(`${valor.anio}-${mm}-${dosCifras(ultimo)}`),
            };
        }
        case "anio":
            return { desde: inicioDe(`${valor.anio}-01-01`), hasta: finDe(`${valor.anio}-12-31`) };
        case "rango":
            return { desde: inicioDe(valor.desde), hasta: finDe(valor.hasta) };
    }
}

// Histórico de conexiones visto por PERSONA, no por dispositivo: junta todos
// los equipos de una misma cédula y separa las veces que solo se conectó de
// las veces que realmente navegó.
export function RegisteredClients({ macsConectadas }: Props) {
    const [modo, setModo] = useState<Modo>("todo");
    // UNA sola fecha elegida, la del modo vigente. Antes había un estado por
    // modo (día, mes, año, rango) y todos sobrevivían al cambiar de pestaña,
    // así que quedaban fechas vivas en pestañas que no se estaban viendo. El
    // período es uno solo: cambiar de pestaña descarta lo anterior.
    const [valor, setValor] = useState<ValorCalendario | null>(null);
    const [busqueda, setBusqueda] = useState("");
    const [mostrar, setMostrar] = useState(FILAS_POR_TANDA);
    // La pestaña que tiene el calendario abierto, o null si está cerrado: el
    // panel se ubica debajo de ella y necesita su posición.
    const [anclaCalendario, setAnclaCalendario] = useState<HTMLElement | null>(null);
    const pestañas = useRef(new Map<Modo, HTMLButtonElement>());
    const cerrarCalendario = useCallback(() => setAnclaCalendario(null), []);
    const [clientes, setClientes] = useState<ResumenCliente[]>([]);
    const [cargando, setCargando] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [descargando, setDescargando] = useState<FormatoDescarga | null>(null);

    const cargar = useCallback(async (): Promise<void> => {
        setCargando(true);
        setError(null);
        try {
            const limites = limitesDelPeriodo(modo, valor);
            const res = await api.registeredClients(limites.desde, limites.hasta);
            setClientes(res.clientes);
            setMostrar(FILAS_POR_TANDA);
        } catch (err) {
            setError(err instanceof ApiError ? err.message : "No se pudieron cargar los clientes");
        } finally {
            setCargando(false);
        }
    }, [modo, valor]);

    useEffect(() => {
        void cargar();
    }, [cargar]);

    // Desde qué año ofrecer: el de la conexión más vieja que se haya cargado.
    // Con el filtro en "Todo" eso es el primer dato que existe; con un filtro
    // puesto puede quedar corto, pero entonces el año ya está elegido y la
    // lista sólo sirve para cambiarlo.
    const anioMinimo = clientes.reduce((min, c) => {
        if (!c.ultima_conexion) return min;
        return Math.min(min, new Date(c.ultima_conexion).getFullYear());
    }, new Date().getFullYear());

    // Se descarga exactamente lo que se está viendo: mismos filtros de fecha.
    async function descargar(formato: FormatoDescarga): Promise<void> {
        if (descargando) return;
        setDescargando(formato);
        setError(null);
        try {
            const limites = limitesDelPeriodo(modo, valor);
            await api.downloadRegisteredClients(formato, limites.desde, limites.hasta);
        } catch (err) {
            setError(err instanceof ApiError ? err.message : "No se pudo descargar");
        } finally {
            setDescargando(null);
        }
    }

    const filtrados = clientes.filter((c) => {
        if (!busqueda.trim()) return true;
        const t = busqueda.toLowerCase();
        return (
            (c.nombre_completo ?? "").toLowerCase().includes(t) ||
            c.cedula.toLowerCase().includes(t) ||
            (c.telefono ?? "").includes(t)
        );
    });

    // Orden predeterminado (pedido del usuario, igual que Clientes
    // Registrados): primero quien está conectado ahora, y después de la
    // conexión más reciente a la más antigua; los que nunca se conectaron, al
    // final. Tocar un título ordena por esa columna.
    // Conectado y fecha se calculan una vez por persona, no en cada comparación (1.42.1).
    const claveDe = new Map(
        filtrados.map((c) => [
            c,
            {
                conectado: c.macs.some((m) => macsConectadas.has(m)),
                fecha: c.ultima_conexion ? new Date(c.ultima_conexion).getTime() : -Infinity,
            },
        ])
    );
    const porConectadoYFecha = [...filtrados].sort((a, b) => {
        const ka = claveDe.get(a)!;
        const kb = claveDe.get(b)!;
        if (ka.conectado !== kb.conectado) return ka.conectado ? -1 : 1;
        return kb.fecha - ka.fecha;
    });

    // El orden va DESPUÉS del filtro: si fuera antes, buscar reordenaría la
    // tabla por su cuenta.
    const { filas, orden, alTocarTitulo } = useOrdenTabla(porConectadoYFecha, {
        cliente: (c) => c.nombre_completo ?? c.cedula,
        telefono: (c) => c.telefono,
        ultima: (c) => (c.ultima_conexion ? new Date(c.ultima_conexion) : null),
        navego: (c) => c.veces_navego,
        conecto: (c) => c.veces_conectado,
    });

    const totalNavego = filtrados.reduce((suma, c) => suma + c.veces_navego, 0);
    const totalConectado = filtrados.reduce((suma, c) => suma + c.veces_conectado, 0);

    return (
        <section className="panel">
            <header className="panel-header">
                <div>
                    <h2>Histórico De Conexiones</h2>
                    <p className="panel-sub hist-sub">
                        {cargando ? (
                            "Consultando…"
                        ) : (
                            <>
                                <span>
                                    <strong>{filtrados.length}</strong> {filtrados.length === 1 ? "persona" : "personas"}
                                </span>
                                <span className="hist-leyenda hist-leyenda--navego">
                                    <strong>{totalNavego}</strong> {totalNavego === 1 ? "vez que navegó" : "veces que navegaron"}
                                </span>
                                <span className="hist-leyenda hist-leyenda--solo">
                                    <strong>{totalConectado}</strong> solo conexión
                                </span>
                                {filtrados.some((c) => c.nombre_por_cliente) && <LeyendaNombreCliente />}
                                {valor && modo !== "todo" && <span className="hist-periodo">{textoDelValor(valor)}</span>}
                            </>
                        )}
                    </p>
                </div>

                {/* Mismo control que la barra de Estadísticas: las pestañas del
                    período abren el calendario del modo elegido. "Todo" no
                    muestra calendario porque no hay nada que acotar. */}
                <div className="tabs tabs-compacto">
                    {MODOS.map((m) => (
                        <button
                            key={m.id}
                            type="button"
                            ref={(el) => {
                                if (el) pestañas.current.set(m.id, el);
                            }}
                            className={`tab ${modo === m.id ? "activo" : ""}`}
                            aria-haspopup={m.id === "todo" ? undefined : "dialog"}
                            onClick={() => {
                                // Cambiar de pestaña descarta la fecha de la
                                // anterior: el período es uno solo.
                                if (m.id !== modo) setValor(null);
                                setModo(m.id);
                                const yaAbierto = anclaCalendario !== null && modo === m.id;
                                setAnclaCalendario(
                                    m.id === "todo" || yaAbierto ? null : pestañas.current.get(m.id) ?? null
                                );
                            }}
                        >
                            {m.etiqueta}
                        </button>
                    ))}

                    <span className="tabs-separador" aria-hidden="true" />

                    <button type="button" className="btn-mini" onClick={() => void cargar()}>
                        Actualizar
                    </button>
                </div>

                {anclaCalendario && modo !== "todo" && (
                    <SelectorCalendario
                        modo={modo}
                        valor={valor}
                        ancla={anclaCalendario}
                        onElegir={setValor}
                        onCerrar={cerrarCalendario}
                        anioMinimo={anioMinimo}
                    />
                )}
            </header>

            <div className="est-cuerpo logs-nuevo">
                <div className="logs-barra hist-herramientas">
                    <input
                        className="buscador hist-buscar"
                        type="search"
                        placeholder="Buscar por nombre, cédula o teléfono"
                        value={busqueda}
                        onChange={(e) => {
                            setBusqueda(e.target.value);
                            setMostrar(FILAS_POR_TANDA);
                        }}
                    />
                    <div className="logs-descargas">
                        <MenuDescarga onDescargar={(f) => void descargar(f)} descargando={descargando} />
                    </div>
                </div>

                {error && <p className="error-text">{error}</p>}

                <div className={`cli-caja ${cargando && clientes.length ? "est-cuerpo--actualizando" : ""}`}>
                    <div className="table-wrap cli-tabla hist-tabla">
                        <table>
                            <thead>
                                <tr>
                                    <TituloOrdenable campo="cliente" orden={orden} alTocar={alTocarTitulo}>
                                        Cliente
                                    </TituloOrdenable>
                                    <TituloOrdenable campo="telefono" orden={orden} alTocar={alTocarTitulo}>
                                        Teléfono
                                    </TituloOrdenable>
                                    <TituloOrdenable campo="ultima" orden={orden} alTocar={alTocarTitulo}>
                                        Última conexión
                                    </TituloOrdenable>
                                    <TituloOrdenable campo="navego" orden={orden} alTocar={alTocarTitulo}>
                                        Veces que navegó
                                    </TituloOrdenable>
                                    <TituloOrdenable campo="conecto" orden={orden} alTocar={alTocarTitulo}>
                                        Solo se conectó
                                    </TituloOrdenable>
                                </tr>
                            </thead>
                            <tbody>
                                {cargando && clientes.length === 0 && (
                                    <FilasEsqueleto columnas={["cliente", "texto", "cliente", "corto", "corto"]} />
                                )}
                                {filas.slice(0, mostrar).map((c) => {
                                    const conectado = c.macs.some((m) => macsConectadas.has(m));
                                    const fecha = c.ultima_conexion ? new Date(c.ultima_conexion) : null;
                                    return (
                                        <tr key={c.cedula} className={`hist-fila ${conectado ? "hist-fila--conectado" : ""}`}>
                                            <td>
                                                <div className="celda-principal">
                                                    {c.nombre_completo ? (
                                                        <NombreCliente nombre={c.nombre_completo} porCliente={c.nombre_por_cliente} />
                                                    ) : (
                                                        c.cedula
                                                    )}
                                                </div>
                                                <div className="celda-secundaria mono">{c.cedula}</div>
                                            </td>
                                            <td className="mono">{c.telefono ?? "—"}</td>
                                            <td className="nowrap">
                                                {conectado ? (
                                                    <span className="niv-etiqueta niv-etiqueta--bien">Conectado</span>
                                                ) : fecha ? (
                                                    <>
                                                        <div className="logs-dia">
                                                            {fecha.toLocaleDateString("es-VE", {
                                                                day: "numeric",
                                                                month: "short",
                                                                year: "numeric",
                                                            })}
                                                        </div>
                                                        <div className="logs-hora mono">{fecha.toLocaleTimeString()}</div>
                                                    </>
                                                ) : (
                                                    // Registrado pero sin ninguna conexión todavía. Sin
                                                    // esto salía "Invalid Date", que parece un error del
                                                    // sistema cuando en realidad es un dato que falta.
                                                    <span className="celda-secundaria">Nunca se conectó</span>
                                                )}
                                            </td>
                                            <td>
                                                <span className="hist-numero hist-numero--navego">{c.veces_navego}</span>
                                            </td>
                                            <td>
                                                <span className="hist-numero hist-numero--solo">{c.veces_conectado}</span>
                                            </td>
                                        </tr>
                                    );
                                })}
                                {filtrados.length === 0 && !cargando && (
                                    <tr>
                                        <td colSpan={5} className="empty-row">
                                            {clientes.length === 0
                                                ? "Nadie se conectó en este período"
                                                : "Ningún cliente coincide con la búsqueda"}
                                        </td>
                                    </tr>
                                )}
                            </tbody>
                        </table>
                    </div>
                    <PieTandas
                        mostrando={mostrar}
                        total={filas.length}
                        onMas={() => setMostrar((m) => m + FILAS_POR_TANDA)}
                    />
                </div>
            </div>
        </section>
    );
}
