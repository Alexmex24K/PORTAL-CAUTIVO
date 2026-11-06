import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { api, ApiError } from "../api/client";
import type { ConsumoRed, PruebaRed, ResultadoVelocidad, ResumenRed, SaltoTracert } from "../api/types";
import { Seccion, Tarjeta } from "./informe";
import { NombreCliente } from "./NombreCliente";
import { useOrdenTabla, TituloOrdenable } from "../hooks/useOrdenTabla";
import { FilasEsqueleto } from "./Esqueleto";

// MONITOREO DE RED (1.40.0)
//
// Consumo de cada cliente en vivo, test de velocidad y tracert hechos desde el
// MikroTik. Nada de esto se consulta fuera de esta pantalla: los relojes se
// apagan al salir y mientras la pestaña del navegador está oculta.

const num = (n: number, decimales = 0): string =>
    n.toLocaleString("es-VE", { maximumFractionDigits: decimales, minimumFractionDigits: 0 });

function velocidad(kbps: number): string {
    return kbps < 1000 ? `${num(kbps)} kbps` : `${num(kbps / 1000, 1)} Mbps`;
}

function fechaHora(iso: string): string {
    return new Date(iso).toLocaleString("es-VE", {
        day: "2-digit",
        month: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
    });
}

function mensaje(err: unknown, porDefecto: string): string {
    return err instanceof ApiError ? err.message : porDefecto;
}

// Llama a `fn` ahora y cada `ms` mientras `activo`, solo con la pestaña visible.
function useCadaTanto(fn: () => Promise<void>, ms: number, activo = true): void {
    useEffect(() => {
        if (!activo) return;
        const tick = (): void => {
            if (document.visibilityState === "visible") void fn();
        };
        tick();
        const reloj = setInterval(tick, ms);
        document.addEventListener("visibilitychange", tick);
        return () => {
            clearInterval(reloj);
            document.removeEventListener("visibilitychange", tick);
        };
    }, [fn, ms, activo]);
}

function Cifra(props: { etiqueta: string; valor: string; contexto: ReactNode; enVivo?: boolean }) {
    return (
        <div className="est-cifra">
            <span className="est-cifra-etiqueta">
                {props.enVivo && <span className="est-vivo" aria-hidden="true" />}
                {props.etiqueta}
            </span>
            <span className="est-cifra-valor">{props.valor}</span>
            <span className="est-cifra-contexto">{props.contexto}</span>
        </div>
    );
}

function Diagnostico({ frases }: { frases: string[] }) {
    if (frases.length === 0) return null;
    return (
        <ul className="red-diagnostico">
            {frases.map((f) => (
                <li key={f}>{f}</li>
            ))}
        </ul>
    );
}

const TEXTO_INTERNET: Record<ResumenRed["internet"]["estado"], string> = {
    bien: "Bien",
    dudoso: "Dudoso",
    corte: "Corte",
    sin_datos: "Sin datos",
};

export function RedPage() {
    const [resumen, setResumen] = useState<ResumenRed | null>(null);
    const [consumo, setConsumo] = useState<ConsumoRed | null>(null);
    const [pruebas, setPruebas] = useState<PruebaRed[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [aviso, setAviso] = useState<string | null>(null);
    const [destino, setDestino] = useState("8.8.8.8");

    const cargarConsumo = useCallback(async () => {
        try {
            setConsumo(await api.consumoRed());
            setError(null);
        } catch (err) {
            setError(mensaje(err, "No se pudo leer el consumo de los clientes"));
        }
    }, []);
    const cargarResumen = useCallback(async () => {
        try {
            setResumen(await api.resumenRed());
        } catch {
            // El resumen es secundario: si falla, queda el último que se leyó.
        }
    }, []);
    const cargarPruebas = useCallback(async () => {
        try {
            setPruebas((await api.pruebasRed()).pruebas);
        } catch (err) {
            setAviso(mensaje(err, "No se pudo leer el historial de pruebas"));
        }
    }, []);

    const enCurso = pruebas?.find((p) => p.estado === "en_curso") ?? null;
    useCadaTanto(cargarConsumo, 5000);
    useCadaTanto(cargarResumen, 30_000);
    useEffect(() => {
        void cargarPruebas();
    }, [cargarPruebas]);
    useCadaTanto(cargarPruebas, 2000, enCurso !== null);

    async function iniciar(fn: () => Promise<PruebaRed>): Promise<void> {
        setAviso(null);
        try {
            const nueva = await fn();
            setPruebas((antes) => [nueva, ...(antes ?? [])]);
        } catch (err) {
            setAviso(mensaje(err, "No se pudo iniciar la prueba"));
        }
    }

    const velocidades = (pruebas ?? []).filter((p) => p.tipo === "velocidad");
    const tracerts = (pruebas ?? []).filter((p) => p.tipo === "tracert");
    const ultimaVelocidad = velocidades.find((p) => p.estado === "listo");
    const medida = ultimaVelocidad?.resultado as ResultadoVelocidad | undefined;

    const internet = resumen?.internet.estado ?? "sin_datos";
    const cortes = resumen?.cortes;

    return (
        <section className="panel">
            <header className="panel-header">
                <div>
                    <h2>Monitoreo de red</h2>
                    <p className="panel-sub">Consumo en vivo, velocidad del internet y recorrido hasta internet.</p>
                </div>
            </header>

            <div className="est-cuerpo">
                {aviso && <p className="kpi-error">{aviso}</p>}

                {/* ========================== CONEXIÓN ========================== */}
                <Seccion
                    titulo="¿Cómo está la conexión?"
                    lectura={
                        internet === "bien"
                            ? "El proveedor responde bien en este momento."
                            : internet === "corte"
                              ? "Hay un corte del proveedor en curso: nadie navega."
                              : internet === "dudoso"
                                ? "El proveedor falló en la última revisión: puede ser un corte que empieza."
                                : "Todavía no hay datos del proveedor."
                    }
                >
                    <div className="est-cifras">
                        <Cifra
                            enVivo
                            etiqueta="Internet"
                            valor={TEXTO_INTERNET[internet]}
                            contexto={resumen?.internet.interfaz ? `Enlace ${resumen.internet.interfaz}` : "Revisado cada 15 s"}
                        />
                        <Cifra
                            etiqueta="Cortes en 24 h"
                            valor={cortes ? num(cortes.cantidad) : "—"}
                            contexto={cortes && cortes.cantidad > 0 ? `${num(cortes.minutos)} min sin internet` : "Sin cortes"}
                        />
                        <Cifra
                            etiqueta="Última velocidad"
                            valor={medida ? `${num(medida.bajadaMbps, 1)} Mbps` : "—"}
                            contexto={ultimaVelocidad ? fechaHora(ultimaVelocidad.creadoEn) : "Todavía no se midió"}
                        />
                        <Cifra
                            etiqueta="Latencia"
                            valor={medida?.latenciaMs != null ? `${num(medida.latenciaMs)} ms` : "—"}
                            contexto={medida?.perdidaPct != null ? `${num(medida.perdidaPct)} % de pérdida` : "Se mide con la velocidad"}
                        />
                    </div>
                    {cortes && cortes.ultimos.length > 0 && (
                        <Tarjeta titulo="Últimos cortes del proveedor">
                            <ul className="est-lista">
                                {cortes.ultimos.map((c) => (
                                    <li key={c.inicio}>
                                        <span>
                                            {fechaHora(c.inicio)} · {c.motivo === "enlace" ? "se cayó el enlace" : "sin salida a internet"}
                                        </span>
                                        <strong>{c.fin ? `${num(c.minutos)} min` : "en curso"}</strong>
                                    </li>
                                ))}
                            </ul>
                        </Tarjeta>
                    )}
                </Seccion>

                {/* ========================== CONSUMO ========================== */}
                <Consumo consumo={consumo} error={error} />

                {/* ========================== VELOCIDAD ========================== */}
                <Seccion
                    titulo="Velocidad del internet"
                    lectura="La mide el MikroTik, por la misma salida que usan los clientes del WiFi."
                >
                    <Tarjeta
                        titulo="Test de velocidad"
                        bajada="Dura unos 25 segundos; mientras tanto los clientes pueden notar el internet más lento."
                        accion={
                            <button
                                type="button"
                                className="btn-primary"
                                disabled={enCurso !== null}
                                onClick={() => void iniciar(api.testVelocidad)}
                            >
                                {enCurso?.tipo === "velocidad" ? (
                                    <>
                                        <span className="red-girador red-girador--boton" aria-hidden="true" />
                                        Midiendo…
                                    </>
                                ) : (
                                    "Medir velocidad"
                                )}
                            </button>
                        }
                    >
                        <ResultadoPrueba prueba={velocidades[0]}>
                            {(p) => {
                                const r = p.resultado as ResultadoVelocidad;
                                return (
                                    <div className="est-cifras red-cifras">
                                        <Cifra etiqueta="Bajada" valor={`${num(r.bajadaMbps, 1)} Mbps`} contexto={`${num(r.megasDescargados)} MB descargados`} />
                                        <Cifra etiqueta="Latencia" valor={r.latenciaMs != null ? `${num(r.latenciaMs)} ms` : "—"} contexto="Ping a 1.1.1.1" />
                                        <Cifra etiqueta="Pérdida" valor={r.perdidaPct != null ? `${num(r.perdidaPct)} %` : "—"} contexto="De 10 paquetes" />
                                    </div>
                                );
                            }}
                        </ResultadoPrueba>
                        <Historial
                            pruebas={velocidades}
                            columnas={["Bajada", "Latencia"]}
                            celdas={(p) => {
                                const r = p.resultado as ResultadoVelocidad | null;
                                return [
                                    r ? `${num(r.bajadaMbps, 1)} Mbps` : "—",
                                    r?.latenciaMs != null ? `${num(r.latenciaMs)} ms` : "—",
                                ];
                            }}
                        />
                    </Tarjeta>
                </Seccion>

                {/* ========================== TRACERT ========================== */}
                <Seccion
                    titulo="Recorrido hasta internet (tracert)"
                    lectura="Muestra cada equipo por el que pasa la conexión y dice en qué tramo está la falla."
                >
                    <Tarjeta
                        titulo="Tracert"
                        bajada="El salto 1 es el equipo del proveedor. Tarda unos segundos."
                        accion={
                            <form
                                className="red-tracert-form"
                                onSubmit={(e) => {
                                    e.preventDefault();
                                    void iniciar(() => api.tracert(destino.trim() || "8.8.8.8"));
                                }}
                            >
                                <input
                                    className="input-ajuste mono"
                                    value={destino}
                                    onChange={(e) => setDestino(e.target.value)}
                                    aria-label="Destino del tracert"
                                    placeholder="8.8.8.8"
                                    maxLength={253}
                                />
                                <button type="submit" className="btn-primary" disabled={enCurso !== null}>
                                    {enCurso?.tipo === "tracert" ? (
                                        <>
                                            <span className="red-girador red-girador--boton" aria-hidden="true" />
                                            Trazando…
                                        </>
                                    ) : (
                                        "Hacer tracert"
                                    )}
                                </button>
                            </form>
                        }
                    >
                        <ResultadoPrueba prueba={tracerts[0]}>
                            {(p) => <TablaSaltos saltos={(p.resultado as { saltos: SaltoTracert[] }).saltos} />}
                        </ResultadoPrueba>
                        <Historial
                            pruebas={tracerts}
                            columnas={["Destino", "Resultado"]}
                            celdas={(p) => [p.destino ?? "—", p.diagnostico[0] ?? "—"]}
                        />
                    </Tarjeta>
                </Seccion>
            </div>
        </section>
    );
}

// La última prueba de un tipo: en curso, fallida (con el motivo) o terminada
// (con su resultado y el análisis).
function ResultadoPrueba(props: { prueba: PruebaRed | undefined; children: (p: PruebaRed) => ReactNode }) {
    const p = props.prueba;
    if (!p) return <p className="est-vacio">Todavía no se hizo ninguna.</p>;
    if (p.estado === "en_curso") return <EnCurso prueba={p} />;
    return (
        <div className="red-resultado">
            <p className="est-nota">
                {p.estado === "fallo" ? "Falló" : "Hecha"} el {fechaHora(p.creadoEn)}
                {p.creadoPor ? ` por ${p.creadoPor}` : ""}
                {p.destino ? ` · destino ${p.destino}` : ""}
            </p>
            {p.estado === "listo" && p.resultado && props.children(p)}
            <Diagnostico frases={p.diagnostico} />
        </div>
    );
}

const FASES_VELOCIDAD = [
    ["latencia", "Latencia"],
    ["muestra", "Muestra de 1 MB"],
    ["descarga", "Descarga de prueba"],
] as const;

// Espera de una prueba: los pasos reales del test de velocidad (el backend anota
// en cuál va) y, para el tracert, filas vacías donde van a aparecer los saltos:
// el router los devuelve todos juntos al terminar.
function EnCurso({ prueba }: { prueba: PruebaRed }) {
    const [ahora, setAhora] = useState(() => Date.now());
    useEffect(() => {
        const reloj = setInterval(() => setAhora(Date.now()), 1000);
        return () => clearInterval(reloj);
    }, []);
    const segundos = Math.max(0, Math.round((ahora - new Date(prueba.creadoEn).getTime()) / 1000));
    const velocidad = prueba.tipo === "velocidad";
    const enFase = prueba.resultado && "fase" in prueba.resultado ? prueba.resultado.fase : "latencia";
    const actual = Math.max(0, FASES_VELOCIDAD.findIndex(([id]) => id === enFase));

    return (
        <div className="red-espera" role="status" aria-live="polite">
            <div className="red-espera-cabeza">
                <span className="red-girador" aria-hidden="true" />
                <strong>{velocidad ? "Midiendo la velocidad…" : `Trazando el camino hasta ${prueba.destino ?? "8.8.8.8"}…`}</strong>
                <span className="red-espera-tiempo">{segundos} s</span>
            </div>
            <div className="red-espera-barra" aria-hidden="true">
                <span />
            </div>
            {velocidad ? (
                <ol className="red-fases">
                    {FASES_VELOCIDAD.map(([id, texto], i) => (
                        <li key={id} className={i < actual ? "hecha" : i === actual ? "actual" : undefined}>
                            {texto}
                        </li>
                    ))}
                </ol>
            ) : (
                <div className="red-esqueleto" aria-hidden="true">
                    {[1, 2, 3, 4, 5].map((n) => (
                        <div key={n} className="red-esqueleto-fila">
                            <span>{n}</span>
                            <i />
                            <i />
                        </div>
                    ))}
                </div>
            )}
            <p className="est-nota">
                {velocidad
                    ? "Suele tardar unos 25 segundos. Podés seguir usando el panel."
                    : "Suele tardar unos segundos; los saltos aparecen todos juntos al terminar."}
            </p>
        </div>
    );
}

function Historial(props: { pruebas: PruebaRed[]; columnas: [string, string]; celdas: (p: PruebaRed) => [string, string] }) {
    const anteriores = props.pruebas.slice(1);
    if (anteriores.length === 0) return null;
    return (
        <details className="est-numeros">
            <summary>Pruebas anteriores ({anteriores.length})</summary>
            <table>
                <thead>
                    <tr>
                        <th>Fecha</th>
                        <th>Quién</th>
                        <th>{props.columnas[0]}</th>
                        <th>{props.columnas[1]}</th>
                    </tr>
                </thead>
                <tbody>
                    {anteriores.map((p) => {
                        const [a, b] = p.estado === "fallo" ? ["Falló", p.diagnostico[0] ?? "—"] : props.celdas(p);
                        return (
                            <tr key={p.id}>
                                <td>{fechaHora(p.creadoEn)}</td>
                                <td>{p.creadoPor ?? "—"}</td>
                                <td>{p.tipo === "tracert" && p.estado === "fallo" ? (p.destino ?? "—") : a}</td>
                                <td>{b}</td>
                            </tr>
                        );
                    })}
                </tbody>
            </table>
        </details>
    );
}

const TEXTO_TONO: Record<SaltoTracert["tono"], string> = { verde: "Bien", naranja: "Atención", rojo: "Falla" };

// Nombre del país en castellano a partir del código (VE → Venezuela).
const nombreDePais = (() => {
    try {
        const d = new Intl.DisplayNames(["es"], { type: "region" });
        return (codigo: string): string => (codigo ? (d.of(codigo) ?? codigo) : "");
    } catch {
        return (codigo: string): string => codigo;
    }
})();

// Quién es el equipo de un salto, para ponerlo al lado de su IP.
function DuenoDelSalto({ salto }: { salto: SaltoTracert }) {
    if (salto.privada) return <span className="red-salto-dueno">Red interna del proveedor</span>;
    if (!salto.dueno) return null;
    const pais = nombreDePais(salto.dueno.pais);
    return (
        <span className="red-salto-dueno" title={`AS${salto.dueno.asn}`}>
            {salto.dueno.empresa}
            {pais && ` · ${pais}`}
        </span>
    );
}

function TablaSaltos({ saltos }: { saltos: SaltoTracert[] }) {
    const ms = (v: number | null): string => (v === null ? "—" : `${num(v, 1)} ms`);
    return (
        <div className="table-wrap cli-tabla red-saltos">
            <table>
                <thead>
                    <tr>
                        <th>#</th>
                        <th>Equipo</th>
                        <th>Pérdida</th>
                        <th>Promedio</th>
                        <th>Mejor / peor</th>
                    </tr>
                </thead>
                <tbody>
                    {saltos.map((s) => (
                        <tr key={s.n}>
                            <td>
                                <span className={`red-tono red-tono--${s.tono}`} title={TEXTO_TONO[s.tono]} aria-label={TEXTO_TONO[s.tono]} />
                                {s.n}
                            </td>
                            <td>
                                <div className="red-salto-equipo">
                                    <span className="mono">{s.direccion ?? "no responde"}</span>
                                    <DuenoDelSalto salto={s} />
                                </div>
                                {s.nombre && <div className="celda-secundaria mono">{s.nombre}</div>}
                            </td>
                            <td>{num(s.perdida)} %</td>
                            <td>{ms(s.promedio)}</td>
                            <td>
                                {ms(s.mejor)} / {ms(s.peor)}
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

// Filas a la vista en la lista de clientes; el resto se ve con el scroll del cuadro.
const CLIENTES_VISIBLES = 10;

function Consumo({ consumo, error }: { consumo: ConsumoRed | null; error: string | null }) {
    const [busqueda, setBusqueda] = useState("");
    const cajaRef = useRef<HTMLDivElement>(null);
    // El alto se mide en cada pintada (un nombre puede ocupar dos líneas): llega
    // justo hasta el borde de arriba de la fila 11. Con 10 o menos, sin límite.
    useLayoutEffect(() => {
        const caja = cajaRef.current;
        if (!caja) return;
        const fila = caja.querySelectorAll("tbody tr")[CLIENTES_VISIBLES];
        caja.style.maxHeight = fila
            ? `${fila.getBoundingClientRect().top - caja.getBoundingClientRect().top + caja.scrollTop}px`
            : "none";
    });
    const clientes = consumo?.clientes ?? [];
    const t = busqueda.trim().toLowerCase();
    const filtrados = t
        ? clientes.filter(
              (c) =>
                  (c.nombre ?? "").toLowerCase().includes(t) ||
                  (c.cedula ?? "").includes(t) ||
                  c.dispositivo.toLowerCase().includes(t) ||
                  (c.ip ?? "").includes(t) ||
                  c.mac.includes(t)
          )
        : clientes;
    const { filas, orden, alTocarTitulo } = useOrdenTabla(filtrados, {
        cliente: (c) => c.nombre ?? c.cedula,
        ap: (c) => c.ap,
        señal: (c) => c.señal,
        bajada: (c) => c.bajadaKbps,
        subida: (c) => c.subidaKbps,
        sesion: (c) => c.sesionMb,
    });
    const tot = consumo?.totales;

    return (
        <Seccion
            titulo="¿Quién está usando la red?"
            lectura={
                !consumo
                    ? "Consultando a los puntos de acceso…"
                    : tot && tot.equipos > 0
                      ? `${num(tot.equipos)} ${tot.equipos === 1 ? "equipo conectado" : "equipos conectados"}; arriba, los que más usan ahora. Se actualiza cada 5 segundos.${tot.equipos > CLIENTES_VISIBLES ? " Desplazá dentro del cuadro para ver el resto." : ""}`
                      : "No hay equipos conectados."
            }
        >
            {error && <p className="kpi-error">{error}</p>}
            <div className="est-cifras">
                <Cifra enVivo etiqueta="Equipos conectados" valor={tot ? num(tot.equipos) : "—"} contexto="En todos los puntos de acceso" />
                <Cifra enVivo etiqueta="Bajada ahora" valor={tot ? velocidad(tot.bajadaKbps) : "—"} contexto="Suma de todos los clientes" />
                <Cifra enVivo etiqueta="Subida ahora" valor={tot ? velocidad(tot.subidaKbps) : "—"} contexto="Suma de todos los clientes" />
            </div>
            <div className="cli-caja">
                <div className="cli-barra">
                    <input
                        className="buscador hist-buscar"
                        type="search"
                        placeholder="Buscar por nombre, cédula, dispositivo o IP"
                        value={busqueda}
                        onChange={(e) => setBusqueda(e.target.value)}
                    />
                </div>
                <div className="table-wrap cli-tabla red-clientes" ref={cajaRef}>
                    <table>
                        <thead>
                            <tr>
                                <TituloOrdenable campo="cliente" orden={orden} alTocar={alTocarTitulo}>
                                    Cliente
                                </TituloOrdenable>
                                <TituloOrdenable campo="ap" orden={orden} alTocar={alTocarTitulo}>
                                    Punto de acceso
                                </TituloOrdenable>
                                <TituloOrdenable campo="señal" orden={orden} alTocar={alTocarTitulo}>
                                    Señal
                                </TituloOrdenable>
                                <TituloOrdenable campo="bajada" orden={orden} alTocar={alTocarTitulo}>
                                    Bajada ahora
                                </TituloOrdenable>
                                <TituloOrdenable campo="subida" orden={orden} alTocar={alTocarTitulo}>
                                    Subida ahora
                                </TituloOrdenable>
                                <TituloOrdenable campo="sesion" orden={orden} alTocar={alTocarTitulo}>
                                    Consumo de la sesión
                                </TituloOrdenable>
                            </tr>
                        </thead>
                        <tbody>
                            {!consumo && <FilasEsqueleto columnas={["cliente", "texto", "corto", "corto", "corto", "corto"]} />}
                            {consumo && filas.length === 0 && (
                                <tr>
                                    <td colSpan={6} className="est-vacio">
                                        Nada para mostrar.
                                    </td>
                                </tr>
                            )}
                            {filas.map((c) => (
                                <tr key={c.mac}>
                                    <td>
                                        <div className="celda-principal">
                                            {c.nombre ? (
                                                <NombreCliente nombre={c.nombre} porCliente={c.nombrePorCliente} />
                                            ) : (
                                                (c.cedula ?? "Sin registrar")
                                            )}
                                        </div>
                                        <div className="celda-secundaria mono">
                                            {c.dispositivo} · {c.ip ?? c.mac}
                                        </div>
                                    </td>
                                    <td>{c.ap ?? "—"}</td>
                                    <td>{c.señal !== null ? `${c.señal} dBm` : "—"}</td>
                                    <td className="celda-valor">{velocidad(c.bajadaKbps)}</td>
                                    <td className="celda-valor">{velocidad(c.subidaKbps)}</td>
                                    <td className="celda-valor">{num(c.sesionMb, 1)} MB</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </div>
        </Seccion>
    );
}
