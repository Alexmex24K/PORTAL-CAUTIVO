import { useCallback, useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { api, ApiError } from "../api/client";
import type { Estadisticas } from "../api/types";
import { SelectorCalendario, type ValorCalendario } from "./SelectorCalendario";
import { Medidor, Seccion, Tarjeta } from "./informe";

// =====================================================================
// ESTADÍSTICAS (rediseño de la versión 1.12.0)
// =====================================================================
//
// La pantalla responde preguntas de negocio, en este orden, y cada sección
// abre con una frase que dice lo que muestran los números:
//
//   Resumen              cuánta gente vino, y las cinco cifras de siempre
//                        contra el período anterior
//   ¿Quiénes vienen?     nuevos por día, recurrentes, los que no navegan
//   ¿Cuándo vienen?      a qué hora hay más gente, con y sin sesión
//   ¿Cómo usan el WiFi?  si alcanzan los 30 minutos, a qué hora se consume
//   Publicidad y sistema la publicidad vista, las copias de seguridad y los cortes del proveedor
//
// Reglas de los gráficos: columnas finas con eje y guías tenues; la columna
// que importa (el pico) en el color pleno y con su valor, el resto en un tono
// suave del mismo color. Un solo color por gráfico, que es el de lo que
// mide: verde de la marca lo que es gente conectada, rojo los clientes
// nuevos, azul el tráfico, gris lo que no tiene internet. Las proporciones van
// en medidores, no en anillos. Cada gráfico tiene "Ver los números" con la
// tabla exacta: el globo al pasar el mouse ayuda, pero no es la única forma
// de leer un valor.

type Modo = "todo" | "dia" | "mes" | "anio" | "rango";

const MODOS: Array<{ id: Modo; etiqueta: string }> = [
    { id: "todo", etiqueta: "Todo" },
    { id: "dia", etiqueta: "Por día" },
    { id: "mes", etiqueta: "Por mes" },
    { id: "anio", etiqueta: "Por año" },
    { id: "rango", etiqueta: "Rango de fechas" },
];

const COLOR = {
    gente: "var(--portal-verde)",
    nuevos: "var(--portal-rojo)",
    trafico: "var(--accent)",
    sinInternet: "var(--text-muted)",
    total: "var(--text)",
};

// ---------------------------------------------------------------------
// Formato
// ---------------------------------------------------------------------
// En español: 1.376 y 70,06. Antes salía 70.06, que acá se lee como setenta
// mil.
function num(n: number, decimales = 0): string {
    return n.toLocaleString("es-VE", { maximumFractionDigits: decimales, minimumFractionDigits: 0 });
}

// Gente y equipos se cuentan enteros: "6,7 teléfonos" no existe. Los
// promedios de personas o equipos se redondean al mostrarlos; los decimales
// quedan solo para lo que sí se puede partir (minutos, GB, porcentajes).
const entero = (v: number): number => Math.round(v);

function hhmm(hora: number): string {
    return `${String(hora).padStart(2, "0")}h`;
}

function diaCorto(iso: string): string {
    // Viene como YYYY-MM-DD (día local, resuelto por el servidor). A mediodía
    // para que la zona no lo corra al día anterior.
    return new Date(`${iso}T12:00:00`).toLocaleDateString("es-VE", { day: "numeric", month: "short" });
}

function fechaHora(iso: string): string {
    const d = new Date(iso);
    return `${d.toLocaleDateString("es-VE", { day: "numeric", month: "short" })} a las ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

// Duración de un corte: "40 segundos", "5 minutos", "1 h 20 min".
function minutosLegibles(min: number): string {
    if (min < 1) return `${Math.max(1, Math.round(min * 60))} segundos`;
    const m = Math.round(min);
    if (m < 60) return `${m} ${m === 1 ? "minuto" : "minutos"}`;
    const h = Math.floor(m / 60);
    return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}

function dosCifras(n: number): string {
    return String(n).padStart(2, "0");
}

// Un techo "redondo" para el eje: 0, 10, 20, 50, 100… Con el máximo crudo el
// eje decía 37 o 113 y no se leía de un vistazo.
function techoRedondo(maximo: number): number {
    if (maximo <= 0) return 1;
    const potencia = 10 ** Math.floor(Math.log10(maximo));
    for (const paso of [1, 2, 2.5, 5, 10]) {
        if (paso * potencia >= maximo) return paso * potencia;
    }
    return 10 * potencia;
}

// En pantallas angostas los rótulos de fecha se pisaban ("5 sept9 sept13 sept"):
// se rotulan menos.
function useAngosto(): boolean {
    const consulta = "(max-width: 700px)";
    const [angosto, setAngosto] = useState(() => typeof window !== "undefined" && window.matchMedia(consulta).matches);
    useEffect(() => {
        const m = window.matchMedia(consulta);
        const alCambiar = (): void => setAngosto(m.matches);
        m.addEventListener("change", alCambiar);
        return () => m.removeEventListener("change", alCambiar);
    }, []);
    return angosto;
}

// ---------------------------------------------------------------------
// Comparación con el período anterior
// ---------------------------------------------------------------------
interface Variacion {
    texto: string;
    tono: "bueno" | "malo" | "neutro";
    flecha: "▲" | "▼" | "=";
}

function variacion(actual: number, anterior: number | undefined, subirEsBueno = true): Variacion | null {
    if (anterior === undefined || anterior <= 0) return null;
    const pct = ((actual - anterior) / anterior) * 100;
    if (Math.abs(pct) < 1) return { texto: "igual", tono: "neutro", flecha: "=" };
    const sube = pct > 0;
    return {
        texto: `${num(Math.abs(pct), Math.abs(pct) < 10 ? 1 : 0)} %`,
        tono: sube === subirEsBueno ? "bueno" : "malo",
        flecha: sube ? "▲" : "▼",
    };
}

// ---------------------------------------------------------------------
// Piezas
// ---------------------------------------------------------------------

// Una cifra de la fila de arriba: qué es, el número, contra el período
// anterior, y una línea de contexto.
function Cifra(props: {
    etiqueta: string;
    valor: string;
    contexto: ReactNode;
    variacion?: Variacion | null;
    contra?: string;
    enVivo?: boolean;
}) {
    return (
        <div className="est-cifra">
            <span className="est-cifra-etiqueta">
                {props.enVivo && <span className="est-vivo" aria-hidden="true" />}
                {props.etiqueta}
            </span>
            <span className="est-cifra-valor">{props.valor}</span>
            {props.variacion && (
                <span className={`est-variacion est-variacion--${props.variacion.tono}`}>
                    <span aria-hidden="true">{props.variacion.flecha}</span> {props.variacion.texto}
                    <span className="est-variacion-contra"> {props.contra}</span>
                </span>
            )}
            <span className="est-cifra-contexto">{props.contexto}</span>
        </div>
    );
}

// La tabla exacta de cada gráfico, plegada. Es lo que se lee cuando hace falta
// el número justo (y lo que lee un lector de pantalla).
function VerNumeros({ filas, columnas }: { filas: Array<[string, string]>; columnas: [string, string] }) {
    return (
        <details className="est-numeros">
            <summary>Ver los números</summary>
            <table>
                <thead>
                    <tr>
                        <th scope="col">{columnas[0]}</th>
                        <th scope="col">{columnas[1]}</th>
                    </tr>
                </thead>
                <tbody>
                    {filas.map(([a, b]) => (
                        <tr key={a}>
                            <td>{a}</td>
                            <td>{b}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </details>
    );
}

interface Globo {
    x: number;
    y: number;
    texto: string;
}
const MITAD_DEL_GLOBO = 60;

// Columnas con énfasis. La columna más alta va en el color pleno y con su
// valor encima; las demás, en un tono suave del mismo color. Así el ojo cae
// primero en lo que importa (cuándo es el pico) y la forma del resto queda
// de contexto.
//
// El globo es uno solo por gráfico y en position:fixed: un globo dentro de
// cada columna lo tapaban las vecinas (ver el historial de este archivo).
function Columnas(props: {
    datos: Array<{ clave: string | number; valor: number; rotulo: string }>;
    color: string;
    formato: (v: number) => string;
    rotular: (i: number) => boolean;
    vacio?: string;
}) {
    const { datos, color, formato, rotular } = props;
    const maximo = Math.max(...datos.map((d) => d.valor), 0);
    const techo = techoRedondo(maximo);
    const iPico = maximo > 0 ? datos.findIndex((d) => d.valor === maximo) : -1;
    const [globo, setGlobo] = useState<Globo | null>(null);

    useEffect(() => {
        if (!globo) return;
        const esconder = (): void => setGlobo(null);
        window.addEventListener("scroll", esconder, true);
        window.addEventListener("resize", esconder);
        return () => {
            window.removeEventListener("scroll", esconder, true);
            window.removeEventListener("resize", esconder);
        };
    }, [globo]);

    if (maximo === 0) {
        return <p className="est-vacio">{props.vacio ?? "Todavía no hay datos en este período."}</p>;
    }

    function mostrar(e: MouseEvent<HTMLDivElement>, texto: string): void {
        const barra = e.currentTarget.querySelector<HTMLElement>(".est-col-barra");
        const caja = (barra ?? e.currentTarget).getBoundingClientRect();
        const centro = caja.left + caja.width / 2;
        setGlobo({
            x: Math.min(Math.max(centro, MITAD_DEL_GLOBO), window.innerWidth - MITAD_DEL_GLOBO),
            y: caja.top,
            texto,
        });
    }

    const guias = [techo, techo / 2, 0];

    return (
        <div
            className={`est-columnas ${globo ? "est-columnas--con-globo" : ""}`}
            role="img"
            aria-label={`Gráfico de columnas. Máximo: ${formato(maximo)}.`}
        >
            <div className="est-columnas-eje" aria-hidden="true">
                {guias.map((g) => (
                    <span key={g}>{num(g, g < 10 && g % 1 !== 0 ? 1 : 0)}</span>
                ))}
            </div>
            <div className="est-columnas-area" onMouseLeave={() => setGlobo(null)}>
                <div className="est-columnas-guias" aria-hidden="true">
                    {guias.map((g) => (
                        <span key={g} />
                    ))}
                </div>
                <div className="est-columnas-barras">
                    {datos.map((d, i) => {
                        const alto = (d.valor / techo) * 100;
                        const esPico = i === iPico;
                        return (
                            <div
                                key={d.clave}
                                className="est-col"
                                onMouseEnter={(e) => mostrar(e, `${d.rotulo}: ${formato(d.valor)}`)}
                            >
                                <div className="est-col-pista">
                                    {esPico && (
                                        <span className="est-col-valor" style={{ bottom: `calc(${alto}% + 4px)` }}>
                                            {formato(d.valor)}
                                        </span>
                                    )}
                                    <div
                                        className="est-col-barra"
                                        style={{
                                            height: d.valor > 0 ? `max(2px, ${alto}%)` : "0",
                                            background: esPico ? color : `color-mix(in srgb, ${color} var(--est-suave), var(--surface))`,
                                        }}
                                    />
                                </div>
                                <span className="est-col-rotulo">{rotular(i) ? d.rotulo : ""}</span>
                            </div>
                        );
                    })}
                </div>
                {globo && (
                    <span className="kpi-globo" style={{ left: globo.x, top: globo.y }}>
                        {globo.texto}
                    </span>
                )}
            </div>
        </div>
    );
}

// Barras horizontales finas, con el valor en la punta.
function Filas(props: { datos: Array<{ nombre: string; valor: number }>; color: string }) {
    const maximo = Math.max(...props.datos.map((d) => d.valor), 0);
    if (maximo === 0) return <p className="est-vacio">Todavía no hay sesiones terminadas.</p>;
    return (
        <ul className="est-filas">
            {props.datos.map((d) => (
                <li key={d.nombre}>
                    <span className="est-filas-nombre">{d.nombre}</span>
                    <span className="est-filas-pista">
                        <span
                            className="est-filas-barra"
                            style={{ width: `${(d.valor / maximo) * 100}%`, background: props.color }}
                        />
                        <span className="est-filas-valor">{num(d.valor)}</span>
                    </span>
                </li>
            ))}
        </ul>
    );
}

// ---------------------------------------------------------------------
// Período
// ---------------------------------------------------------------------
function consultaDelModo(
    modo: Modo,
    valor: ValorCalendario | null
): { todo: true } | { desde: string; hasta: string } {
    if (modo === "todo" || !valor) return { todo: true };
    switch (valor.modo) {
        case "dia":
            return { desde: valor.dia, hasta: valor.dia };
        case "mes": {
            // Día 0 del mes siguiente = último día de este mes.
            const ultimo = new Date(valor.anio, valor.mes + 1, 0).getDate();
            return {
                desde: `${valor.anio}-${dosCifras(valor.mes + 1)}-01`,
                hasta: `${valor.anio}-${dosCifras(valor.mes + 1)}-${dosCifras(ultimo)}`,
            };
        }
        case "anio":
            return { desde: `${valor.anio}-01-01`, hasta: `${valor.anio}-12-31` };
        case "rango":
            return { desde: valor.desde, hasta: valor.hasta };
    }
}

type Serie = "con" | "sin" | "todos";
const SERIES: Array<{ id: Serie; etiqueta: string; color: string; frase: string }> = [
    { id: "con", etiqueta: "Con sesión", color: COLOR.gente, frase: "equipos con sesión" },
    { id: "sin", etiqueta: "Sin sesión", color: COLOR.sinInternet, frase: "equipos sin sesión" },
    { id: "todos", etiqueta: "Todos", color: COLOR.total, frase: "equipos conectados" },
];

// ---------------------------------------------------------------------
// La pantalla
// ---------------------------------------------------------------------
export function EstadisticasPage() {
    const [modo, setModo] = useState<Modo>("todo");
    const [anclaCalendario, setAnclaCalendario] = useState<HTMLElement | null>(null);
    const pestañas = useRef(new Map<Modo, HTMLButtonElement>());
    const [valor, setValor] = useState<ValorCalendario | null>(null);
    const [datos, setDatos] = useState<Estadisticas | null>(null);
    const [serie, setSerie] = useState<Serie>("con");
    const [cargando, setCargando] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [anioMinimo, setAnioMinimo] = useState(() => new Date().getFullYear());

    const cerrarCalendario = useCallback(() => setAnclaCalendario(null), []);

    const cargar = useCallback(async (): Promise<void> => {
        setCargando(true);
        setError(null);
        try {
            const consulta = consultaDelModo(modo, valor);
            const respuesta = await api.estadisticas(consulta);
            setDatos(respuesta);
            if ("todo" in consulta) setAnioMinimo(Number(respuesta.desdeDia.slice(0, 4)));
        } catch (err) {
            setError(err instanceof ApiError ? err.message : "No se pudieron cargar las estadísticas");
        } finally {
            setCargando(false);
        }
    }, [modo, valor]);

    // No entra en el refresco de 2 segundos del panel: recorre todas las
    // sesiones del período y no cambia de un segundo al otro.
    useEffect(() => {
        void cargar();
    }, [cargar]);

    const periodo = datos
        ? datos.dias === 1
            ? `El ${diaCorto(datos.desdeDia)}`
            : `Del ${diaCorto(datos.desdeDia)} al ${diaCorto(datos.hastaDia)}, ${datos.dias} días`
        : "";

    return (
        <section className="panel">
            <header className="panel-header">
                <div>
                    <h2>Estadísticas</h2>
                    <p className="panel-sub">{cargando && !datos ? "Calculando…" : datos ? periodo : "Sin datos"}</p>
                </div>

                {/* La pestaña ES el botón del calendario: así la barra no cambia
                    de ancho nunca y el período elegido se lee en el subtítulo. */}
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
                    <button type="button" className="btn-mini" onClick={() => void cargar()} disabled={cargando}>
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

            <div className={`est-cuerpo ${cargando && datos ? "est-cuerpo--actualizando" : ""}`}>
                {error && <p className="kpi-error">{error}</p>}
                {!datos && !error && <p className="est-vacio">Calculando los indicadores…</p>}
                {datos && <Contenido datos={datos} serie={serie} onSerie={setSerie} />}
            </div>
        </section>
    );
}

function Contenido({ datos, serie, onSerie }: { datos: Estadisticas; serie: Serie; onSerie: (s: Serie) => void }) {
    const c = datos.comparacion;
    const contra = c ? `vs. ${diaCorto(c.desdeDia)}–${diaCorto(c.hastaDia)}` : "";
    const personas = datos.navegaron.conectadas;
    const varPersonas = c ? variacion(personas, c.personas) : null;

    // --- Cuándo: la hora más llena, según las sesiones ---
    const horas = datos.concurrencia.porHoraDelDia;
    const horaLlena = horas.reduce<{ hora: number; promedio: number } | null>(
        (mejor, h) => (h.promedio > (mejor?.promedio ?? 0) ? { hora: h.hora, promedio: h.promedio } : mejor),
        null
    );

    // --- Cómo: el tiempo ---
    const t = datos.tiempoDeNavegacion;
    const r = datos.reconexiones;
    const alLimite = r.sesiones > 0 ? (r.expulsados / r.sesiones) * 100 : 0;

    // --- Hora pico con selector ---
    const actual = SERIES.find((x) => x.id === serie) ?? SERIES[0];
    const pico = datos.horaPico.horaPico[serie];
    const filaPico = pico === null ? null : datos.horaPico.porHora[pico];
    const midePocoTiempo =
        datos.horaPico.medidoDesde !== null &&
        new Date(datos.horaPico.medidoDesde).getTime() > new Date(datos.desde).getTime();

    const p = datos.publicidad;
    const angosto = useAngosto();
    const cadaCuantasFechas = Math.max(1, Math.ceil(datos.registros.porDia.length / (angosto ? 4 : 7)));
    const cadaCuantasHoras = angosto ? 6 : 3;

    return (
        <>
            {/* ============================== RESUMEN ============================== */}
            <section className="est-resumen">
                <div className="est-titular">
                    <span className="est-titular-valor">{num(personas)}</span>
                    <span className="est-titular-texto">
                        {personas === 1 ? "persona se conectó" : "personas se conectaron"} al WiFi
                    </span>
                    {varPersonas && (
                        <span className={`est-variacion est-variacion--${varPersonas.tono}`}>
                            <span aria-hidden="true">{varPersonas.flecha}</span> {varPersonas.texto}
                            <span className="est-variacion-contra"> {contra}</span>
                        </span>
                    )}
                </div>
                <ul className="est-desglose">
                    <li>
                        <span className="est-punto" style={{ background: COLOR.nuevos }} aria-hidden="true" />
                        <span>
                            <strong>{num(datos.registros.total)}</strong> vinieron por primera vez
                        </span>
                    </li>
                    <li>
                        <span className="est-punto" style={{ background: COLOR.gente }} aria-hidden="true" />
                        <span>
                            <strong>{num(datos.recurrentes.recurrentes)}</strong> ya habían venido otro día (
                            {num(datos.recurrentes.porcentaje, 1)} %)
                        </span>
                    </li>
                    <li>
                        <span className="est-punto" style={{ background: COLOR.trafico }} aria-hidden="true" />
                        <span>
                            <strong>{num(datos.navegaron.porcentaje, 1)} %</strong> navegó de verdad, y se consumieron{" "}
                            <strong>{num(datos.consumo.totalGb, 1)} GB</strong>
                        </span>
                    </li>
                </ul>
            </section>

            <div className="est-cifras">
                <Cifra
                    enVivo
                    etiqueta="Navegando ahora"
                    valor={num(datos.concurrencia.ahora)}
                    contexto={`Con sesión. Pico del período: ${num(datos.concurrencia.pico)} a la vez`}
                />
                <Cifra
                    etiqueta="Clientes nuevos"
                    valor={num(datos.registros.total)}
                    variacion={variacion(datos.registros.total, c?.nuevos)}
                    contra={contra}
                    contexto={`Cédulas que nunca se habían registrado: unas ${num(entero(datos.registros.promedioDiario))} por día`}
                />
                <Cifra
                    etiqueta="Clientes recurrentes"
                    valor={num(datos.recurrentes.recurrentes)}
                    variacion={variacion(datos.recurrentes.recurrentes, c?.recurrentes)}
                    contra={contra}
                    contexto={`${num(datos.recurrentes.porcentaje, 1)} % de los que vinieron ya habían venido otro día`}
                />
                <Cifra
                    etiqueta="Clientes que navegaron"
                    valor={num(datos.navegaron.personas)}
                    variacion={variacion(datos.navegaron.personas, c?.navegaron)}
                    contra={contra}
                    contexto={`${num(datos.navegaron.porcentaje, 1)} % de las ${num(personas)} personas conectadas`}
                />
                <Cifra
                    etiqueta="GB consumidos"
                    valor={num(datos.consumo.totalGb, 1)}
                    variacion={variacion(datos.consumo.totalGb, c?.totalGb)}
                    contra={contra}
                    contexto={`${num(datos.consumo.promedioPorSesionMb, 1)} MB por sesión`}
                />
            </div>

            {/* ============================ QUIÉNES ============================= */}
            <Seccion
                titulo="¿Quiénes vienen?"
                lectura={
                    <>
                        De cada 100 personas que se conectaron,{" "}
                        <strong>{num(Math.round(100 - datos.recurrentes.porcentaje))}</strong> vinieron por primera vez
                        y <strong>{num(Math.round(datos.recurrentes.porcentaje))}</strong> volvieron.{" "}
                        {datos.friccion.porcentaje > 10
                            ? `El ${num(datos.friccion.porcentaje, 1)} % se conectó y no llegó a navegar: el portal puede estar costando de pasar.`
                            : `Casi todos los que se conectan navegan: solo el ${num(datos.friccion.porcentaje, 1)} % no lo hace.`}
                    </>
                }
            >
                <div className="est-fila est-fila--2-1">
                    <Tarjeta
                        titulo="Clientes nuevos por día"
                        bajada="Cédulas que se registraron por primera vez. Quien ya se había registrado no cuenta, aunque lo hayan borrado y vuelto a entrar."
                    >
                        <Columnas
                            datos={datos.registros.porDia.map((d) => ({ clave: d.dia, valor: d.nuevos, rotulo: diaCorto(d.dia) }))}
                            color={COLOR.nuevos}
                            formato={(v) => `${num(v)} nuevos`}
                            rotular={(i) => i % cadaCuantasFechas === 0}
                        />
                        <VerNumeros
                            columnas={["Día", "Clientes nuevos"]}
                            filas={datos.registros.porDia.map((d) => [diaCorto(d.dia), num(d.nuevos)])}
                        />
                    </Tarjeta>

                    <Tarjeta titulo="Vuelven, y navegan" bajada="Sobre las personas que se conectaron en el período.">
                        <div className="est-medidores">
                            <Medidor
                                porcentaje={datos.recurrentes.porcentaje}
                                color={COLOR.gente}
                                etiqueta={`${num(datos.recurrentes.recurrentes)} de ${num(datos.recurrentes.personas)} ya habían venido otro día`}
                            />
                            <Medidor
                                porcentaje={datos.navegaron.porcentaje}
                                color={COLOR.trafico}
                                etiqueta={`${num(datos.navegaron.personas)} navegaron de verdad`}
                            />
                            <Medidor
                                porcentaje={datos.friccion.porcentaje}
                                color={COLOR.sinInternet}
                                etiqueta={`${num(datos.friccion.sinNavegar)} se conectaron y no navegaron (menos de 512 KB)`}
                            />
                        </div>
                        <p className="est-nota">Si sube mucho el último, suele ser señal de que el portal cuesta de pasar.</p>
                    </Tarjeta>
                </div>
            </Seccion>

            {/* ============================ CUÁNDO ============================== */}
            <Seccion
                titulo="¿Cuándo vienen?"
                lectura={
                    horaLlena ? (
                        <>
                            El momento más lleno es a las <strong>{hhmm(horaLlena.hora)}</strong>, con{" "}
                            unas {num(entero(horaLlena.promedio))} personas navegando a la vez. El pico del período
                            fue de <strong>{num(datos.concurrencia.pico)}</strong>
                            {datos.concurrencia.picoCuando ? `, el ${fechaHora(datos.concurrencia.picoCuando)}` : ""}.
                        </>
                    ) : (
                        "Todavía no hay sesiones en este período."
                    )
                }
            >
                <div className="est-fila est-fila--1-1">
                    <Tarjeta titulo="Gente navegando a la vez" bajada="Un día promedio, hora por hora, según las sesiones.">
                        <Columnas
                            datos={horas.map((h) => ({ clave: h.hora, valor: entero(h.promedio), rotulo: hhmm(h.hora) }))}
                            color={COLOR.gente}
                            formato={(v) => `${num(v)} ${v === 1 ? "persona" : "personas"}`}
                            rotular={(i) => i % cadaCuantasHoras === 0}
                        />
                        <VerNumeros
                            columnas={["Hora", "Lo habitual a la vez (pico)"]}
                            filas={horas.map((h) => [hhmm(h.hora), `${num(entero(h.promedio))} (${num(h.pico)})`])}
                        />
                    </Tarjeta>

                    <Tarjeta
                        titulo="Hora pico de conexiones"
                        bajada={
                            filaPico ? (
                                <>
                                    La hora con más {actual.frase} es las <strong>{hhmm(filaPico.hora)}</strong>:{" "}
                                    unos {num(entero(filaPico.promedio[serie]))} por lo general, y hasta {num(filaPico.pico[serie])} a la vez.
                                </>
                            ) : (
                                "Todavía no hay muestras de la red en este período."
                            )
                        }
                        accion={
                            <div className="kpi-selector" role="group" aria-label="Qué equipos mostrar">
                                {SERIES.map((x) => (
                                    <button
                                        key={x.id}
                                        type="button"
                                        className={`kpi-selector-opcion ${serie === x.id ? "activo" : ""}`}
                                        aria-pressed={serie === x.id}
                                        onClick={() => onSerie(x.id)}
                                    >
                                        <span className="kpi-selector-punto" style={{ background: x.color }} aria-hidden="true" />
                                        {x.etiqueta}
                                    </button>
                                ))}
                            </div>
                        }
                    >
                        <Columnas
                            datos={datos.horaPico.porHora.map((h) => ({ clave: h.hora, valor: entero(h.promedio[serie]), rotulo: hhmm(h.hora) }))}
                            color={actual.color}
                            formato={(v) => `${num(v)} ${v === 1 ? "equipo" : "equipos"}`}
                            rotular={(i) => i % cadaCuantasHoras === 0}
                            vacio="Todavía no hay muestras de la red en este período."
                        />
                        <p className="est-nota">
                            Lo que había en el WiFi en cada hora, medido cada 5 minutos.
                            {datos.horaPico.medidoDesde
                                ? midePocoTiempo
                                    ? ` Se mide desde el ${fechaHora(datos.horaPico.medidoDesde)}: antes no se guardaba quién estaba sin sesión.`
                                    : ""
                                : " Empieza a medirse con esta versión."}
                        </p>
                        <VerNumeros
                            columnas={["Hora", `${actual.etiqueta}: lo habitual (pico)`]}
                            filas={datos.horaPico.porHora.map((h) => [
                                hhmm(h.hora),
                                `${num(entero(h.promedio[serie]))} (${num(h.pico[serie])})`,
                            ])}
                        />
                    </Tarjeta>
                </div>
            </Seccion>

            {/* ============================== CÓMO ============================== */}
            <Seccion
                titulo="¿Cómo usan el WiFi?"
                lectura={
                    <>
                        El <strong>{num(alLimite, alLimite < 10 ? 1 : 0)} %</strong> de las sesiones se corta al cumplir los{" "}
                        {t.otorgadoMin} minutos
                        {alLimite >= 80
                            ? ": la gente usa el tiempo entero. Si se quiere que se quede más, el tiempo de sesión es la palanca."
                            : ": a buena parte le sobra tiempo."}{" "}
                        Cada persona suma {num(t.promedioDiarioMin, 1)} minutos por día.
                    </>
                }
            >
                <div className="est-fila est-fila--2-1">
                    <Tarjeta
                        titulo={`¿Alcanzan los ${t.otorgadoMin} minutos?`}
                        bajada={`${num(r.expulsados)} de ${num(r.sesiones)} sesiones llegaron al límite. Cada 10 personas suman ${num(Math.round(r.promedioPorPersona * 10))} entradas en el período.`}
                    >
                        <Medidor
                            porcentaje={alLimite}
                            color={COLOR.gente}
                            etiqueta="de las sesiones se usan hasta el último minuto"
                        />
                        <div className="est-dos">
                            <div>
                                <p className="est-subtitulo">Cuántas veces entra una persona en un día</p>
                                <Filas color={COLOR.gente} datos={t.porTramo.map((x) => ({ nombre: x.tramo, valor: x.dias }))} />
                                <p className="est-nota">
                                    {num(t.diasPersona)} días de una persona en total.
                                    {t.sinLimite > 0 && ` Aparte, ${num(t.sinLimite)} sesiones sin límite.`}
                                </p>
                            </div>
                            <div>
                                <p className="est-subtitulo">Los que más vuelven a entrar</p>
                                {r.top.length === 0 ? (
                                    <p className="est-vacio">Nadie se reconectó más de una vez.</p>
                                ) : (
                                    <ol className="est-ranking">
                                        {r.top.map((x) => (
                                            <li key={x.cedula}>
                                                <span className="est-ranking-nombre">
                                                    {x.nombre ?? x.cedula}
                                                    <span>{x.cedula}</span>
                                                </span>
                                                <strong>{num(x.veces)}</strong>
                                            </li>
                                        ))}
                                    </ol>
                                )}
                            </div>
                        </div>
                    </Tarjeta>

                    <Tarjeta
                        titulo="Tráfico por hora"
                        bajada={
                            datos.consumo.horaPico !== null ? (
                                <>
                                    La hora con más consumo es las <strong>{hhmm(datos.consumo.horaPico)}</strong>, contada
                                    por la hora en que empezó cada sesión.
                                </>
                            ) : (
                                "Todavía no hay consumo registrado."
                            )
                        }
                    >
                        <Columnas
                            datos={datos.consumo.porHoraDelDia.map((h) => ({ clave: h.hora, valor: h.gb, rotulo: hhmm(h.hora) }))}
                            color={COLOR.trafico}
                            formato={(v) => `${num(v, 2)} GB`}
                            rotular={(i) => i % 6 === 0}
                        />
                        <VerNumeros
                            columnas={["Hora", "GB"]}
                            filas={datos.consumo.porHoraDelDia.map((h) => [hhmm(h.hora), num(h.gb, 2)])}
                        />
                    </Tarjeta>
                </div>
            </Seccion>

            {/* ===================== PUBLICIDAD Y SISTEMA ======================= */}
            <Seccion
                titulo="Publicidad y sistema"
                lectura={
                    p.mostradas > 0 ? (
                        <>
                            La publicidad se mostró <strong>{num(p.mostradas)}</strong> veces y{" "}
                            <strong>{num(Math.round(p.porcentajeCompletas / 10))} de cada 10</strong> se vieron hasta el
                            final. Las copias de seguridad cubren {num(datos.respaldos.diasConRespaldo)} de{" "}
                            {num(datos.respaldos.diasEsperados)} días.
                        </>
                    ) : (
                        <>
                            Todavía no hay vistas de publicidad registradas en este período. Las copias de seguridad
                            cubren {num(datos.respaldos.diasConRespaldo)} de {num(datos.respaldos.diasEsperados)} días.
                        </>
                    )
                }
            >
                <div className="est-fila est-fila--1-1">
                    <Tarjeta titulo="Publicidad vista" bajada="Veces que el portal mostró la publicidad, y cuántas se vieron hasta el final.">
                        {p.mostradas === 0 ? (
                            <p className="est-vacio">
                                {p.medidoDesde
                                    ? "No se mostró publicidad en este período."
                                    : "Todavía no se registró ninguna. Se mide cada vez que alguien se registra con una publicidad activa."}
                            </p>
                        ) : (
                            <>
                                <Medidor
                                    porcentaje={p.porcentajeCompletas}
                                    color={COLOR.nuevos}
                                    etiqueta={`${num(p.completas)} de ${num(p.mostradas)} completas, en ${num(p.personas)} ${p.personas === 1 ? "equipo" : "equipos"}`}
                                />
                                <p className="est-nota">Se ve {num(p.segundosPromedio, 1)} segundos en promedio.</p>
                                {p.archivos.length > 1 && (
                                    <ul className="est-lista">
                                        {p.archivos.map((a) => (
                                            <li key={a.archivo}>
                                                <span>
                                                    {a.tipo === "video" ? "Video" : a.tipo === "gif" ? "GIF" : "Imagen"}
                                                    {a.vigente ? " (la actual)" : ""}
                                                </span>
                                                <strong>
                                                    {num(a.completas)} / {num(a.mostradas)}
                                                </strong>
                                            </li>
                                        ))}
                                    </ul>
                                )}
                            </>
                        )}
                        {p.medidoDesde && new Date(p.medidoDesde).getTime() > new Date(datos.desde).getTime() && (
                            <p className="est-nota">Se mide desde el {fechaHora(p.medidoDesde)}.</p>
                        )}
                    </Tarjeta>

                    <Tarjeta titulo="Copias de seguridad" bajada="Días del período que quedaron respaldados.">
                        <Medidor
                            porcentaje={datos.respaldos.porcentaje}
                            color={
                                datos.respaldos.porcentaje >= 100
                                    ? "var(--success)"
                                    : datos.respaldos.porcentaje >= 80
                                      ? "var(--warning)"
                                      : "var(--danger)"
                            }
                            etiqueta={`${num(datos.respaldos.diasConRespaldo)} de ${num(datos.respaldos.diasEsperados)} días`}
                        />
                        <p className="est-nota">
                            {datos.respaldos.ultimo
                                ? `Última: ${new Date(datos.respaldos.ultimo).toLocaleString("es-VE")}.`
                                : "Todavía no se generó ninguna."}
                            {datos.respaldos.fallos > 0 &&
                                ` ${num(datos.respaldos.fallos)} ${datos.respaldos.fallos === 1 ? "fallo" : "fallos"} en el período.`}
                        </p>
                    </Tarjeta>
                </div>

                <div className="est-fila">
                    <Tarjeta
                        titulo="Cortes del proveedor de internet"
                        bajada="Veces que el MikroTik se quedó sin internet del proveedor. Mientras dura, nadie en el WiFi navega: sirve para reclamarle con fechas."
                    >
                        {datos.proveedor.cantidad === 0 ? (
                            <p className="est-vacio">Sin cortes del proveedor en este período.</p>
                        ) : (
                            <>
                                <p className="est-cortes-resumen">
                                    <strong>{num(datos.proveedor.cantidad)}</strong>{" "}
                                    {datos.proveedor.cantidad === 1 ? "corte" : "cortes"}, en total{" "}
                                    <strong>{minutosLegibles(datos.proveedor.minutos)}</strong> sin internet. El más largo:{" "}
                                    {minutosLegibles(datos.proveedor.masLargoMin)}.
                                    {datos.proveedor.enCurso && (
                                        <span className="est-cortes-ahora"> Hay un corte en curso.</span>
                                    )}
                                </p>
                                <ul className="est-lista">
                                    {datos.proveedor.ultimos.map((c) => (
                                        <li key={c.inicio}>
                                            <span>
                                                {fechaHora(c.inicio)}
                                                {" · "}
                                                {c.motivo === "enlace" ? "se cayó el enlace" : "sin salida a internet"}
                                            </span>
                                            <strong>{c.fin ? minutosLegibles(c.minutos) : "en curso"}</strong>
                                        </li>
                                    ))}
                                </ul>
                                {datos.proveedor.cantidad > datos.proveedor.ultimos.length && (
                                    <p className="est-nota">Se muestran los {datos.proveedor.ultimos.length} más recientes.</p>
                                )}
                            </>
                        )}
                        <p className="est-nota">Se vigila cada 30 segundos desde el 05-10-2026 (versión 1.13.0).</p>
                    </Tarjeta>
                </div>
            </Seccion>
        </>
    );
}
