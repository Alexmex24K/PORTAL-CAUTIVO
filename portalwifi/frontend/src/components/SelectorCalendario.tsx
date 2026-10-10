import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";

// Calendario para elegir un día, un mes, un año o un rango. Lo usan
// Estadísticas e Histórico de conexiones, para que las dos pantallas elijan
// fechas de la misma forma.
//
// NO TRAE BOTÓN PROPIO: lo abre la pestaña del período, que llega en "ancla".
// Antes tenía uno al lado de las pestañas, pero su texto cambiaba con lo
// elegido —"2026" medía 76px y "septiembre 2026" 146px— y en "Todo"
// desaparecía, así que la barra se corría de lugar en cada clic. Con la
// pestaña de disparador, la barra son etiquetas de texto fijo y no se mueve.
//
// POR QUÉ UN CALENDARIO PROPIO Y NO <input type="date"|"month">
//
// El nativo obliga a abrir dos calendarios distintos para un rango, sin ver
// nunca las dos puntas a la vez ni lo que queda en medio. Y cada navegador lo
// dibuja a su manera, así que al lado de las pestañas quedaban dos cajas de
// otra altura y otro estilo. Acá los tres selectores comparten aspecto.
//
// El panel va en position: fixed porque vive dentro de contenedores con
// overflow oculto (.panel, .logs-cuerpo) que lo recortarían. Se cierra al
// elegir, al tocar fuera, con Escape y al desplazar o redimensionar.

export type ValorCalendario =
    | { modo: "dia"; dia: string }
    // mes va de 0 a 11, como en Date.
    | { modo: "mes"; anio: number; mes: number }
    | { modo: "anio"; anio: number }
    | { modo: "rango"; desde: string; hasta: string };

interface Props {
    modo: ValorCalendario["modo"];
    valor: ValorCalendario | null;
    // La pestaña que abrió el panel: se usa para colocarlo debajo y para no
    // cerrarlo cuando el clic cae sobre ella.
    ancla: HTMLElement | null;
    onElegir: (valor: ValorCalendario) => void;
    onCerrar: () => void;
    // Desde qué año ofrecer. Sin esto se muestran los últimos cinco, que es lo
    // razonable cuando la pantalla no sabe desde cuándo hay datos.
    anioMinimo?: number;
}

const DIAS_SEMANA = ["L", "M", "M", "J", "V", "S", "D"];
const ANCHO_PANEL = 286;
const AÑOS_POR_DEFECTO = 5;

function clave(fecha: Date): string {
    const m = String(fecha.getMonth() + 1).padStart(2, "0");
    const d = String(fecha.getDate()).padStart(2, "0");
    return `${fecha.getFullYear()}-${m}-${d}`;
}

function desdeClave(texto: string): Date {
    const [y, m, d] = texto.split("-").map(Number);
    return new Date(y, m - 1, d);
}

function corto(texto: string): string {
    return desdeClave(texto).toLocaleDateString([], { day: "numeric", month: "short" });
}

function nombreMes(mes: number, largo = false): string {
    return new Date(2000, mes, 1).toLocaleDateString([], { month: largo ? "long" : "short" });
}

export function textoDelValor(valor: ValorCalendario): string {
    switch (valor.modo) {
        case "dia":
            return desdeClave(valor.dia).toLocaleDateString([], { day: "numeric", month: "short" });
        case "mes":
            return `${nombreMes(valor.mes, true)} ${valor.anio}`;
        case "anio":
            return String(valor.anio);
        case "rango":
            return `${corto(valor.desde)} – ${corto(valor.hasta)}`;
    }
}

// Las celdas del mes, con huecos al principio para que el día 1 caiga en su
// columna. getDay() cuenta el domingo como 0 y acá la semana arranca en lunes.
function celdasDelMes(ancla: Date): Array<Date | null> {
    const primero = new Date(ancla.getFullYear(), ancla.getMonth(), 1);
    const ultimo = new Date(ancla.getFullYear(), ancla.getMonth() + 1, 0);
    const hueco = (primero.getDay() + 6) % 7;

    const celdas: Array<Date | null> = Array(hueco).fill(null);
    for (let d = 1; d <= ultimo.getDate(); d++) {
        celdas.push(new Date(ancla.getFullYear(), ancla.getMonth(), d));
    }
    return celdas;
}

export function SelectorCalendario({ modo, valor, ancla, onElegir, onCerrar, anioMinimo }: Props) {
    const [mesVisible, setMesVisible] = useState(() => new Date());
    const [anioVisible, setAnioVisible] = useState(() => new Date().getFullYear());
    // La primera punta del rango mientras se está marcando.
    const [inicio, setInicio] = useState<string | null>(null);
    const [encima, setEncima] = useState<string | null>(null);
    const [posicion, setPosicion] = useState<{ top: number; left: number } | null>(null);

    const panel = useRef<HTMLDivElement>(null);

    const hoy = clave(new Date());
    const anioActual = new Date().getFullYear();
    const mesActual = new Date().getMonth();
    // Sólo cuenta el valor que corresponde al modo actual: al cambiar de
    // pestaña, lo elegido en la anterior no debe quedar pintado.
    const vigente = valor && valor.modo === modo ? valor : null;

    useLayoutEffect(() => {
        if (!ancla) return;

        if (vigente?.modo === "dia") setMesVisible(desdeClave(vigente.dia));
        else if (vigente?.modo === "rango") setMesVisible(desdeClave(vigente.desde));
        else if (vigente?.modo === "mes") setAnioVisible(vigente.anio);
        setInicio(null);
        setEncima(null);

        const caja = ancla.getBoundingClientRect();
        const alto = modo === "mes" ? 280 : modo === "anio" ? 240 : 330;
        const cabeAbajo = caja.bottom + alto < window.innerHeight;

        setPosicion({
            top: cabeAbajo ? caja.bottom + 6 : Math.max(8, caja.top - alto - 6),
            // Centrado bajo la pestaña que lo abrió, sin salirse de la ventana.
            left: Math.max(
                8,
                Math.min(caja.left + caja.width / 2 - ANCHO_PANEL / 2, window.innerWidth - ANCHO_PANEL - 8)
            ),
        });
        // Se calcula una sola vez al abrir: cambiar el valor con el panel
        // abierto no debe mover el mes bajo los dedos de quien está eligiendo.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [ancla, modo]);

    useEffect(() => {
        function alTocarFuera(e: MouseEvent): void {
            const destino = e.target as Node;
            // La pestaña que lo abrió se ignora: ella misma alterna el panel, y
            // si acá también se cerrara, el clic lo abriría y cerraría a la vez.
            if (ancla?.contains(destino) || panel.current?.contains(destino)) return;
            onCerrar();
        }
        function alTeclear(e: KeyboardEvent): void {
            if (e.key === "Escape") onCerrar();
        }

        document.addEventListener("mousedown", alTocarFuera);
        document.addEventListener("keydown", alTeclear);
        window.addEventListener("scroll", onCerrar, true);
        window.addEventListener("resize", onCerrar);
        return () => {
            document.removeEventListener("mousedown", alTocarFuera);
            document.removeEventListener("keydown", alTeclear);
            window.removeEventListener("scroll", onCerrar, true);
            window.removeEventListener("resize", onCerrar);
        };
    }, [ancla, onCerrar]);

    function elegir(nuevo: ValorCalendario): void {
        onElegir(nuevo);
        onCerrar();
    }

    // --- Rango: primer clic marca el comienzo, el segundo lo cierra ---
    function alElegirDiaDelRango(dia: string): void {
        if (inicio === null || dia < inicio) {
            setInicio(dia);
            setEncima(null);
            return;
        }
        elegir({ modo: "rango", desde: inicio, hasta: dia });
    }

    const marcaInicio = inicio ?? (vigente?.modo === "rango" ? vigente.desde : null);
    const marcaFin =
        inicio !== null
            ? encima && encima >= inicio
                ? encima
                : inicio
            : vigente?.modo === "rango"
              ? vigente.hasta
              : null;

    function claseDia(dia: string): string {
        const clases = ["cal-dia"];
        if (dia === hoy) clases.push("hoy");

        if (modo === "dia") {
            if (vigente?.modo === "dia" && dia === vigente.dia) clases.push("extremo");
        } else if (marcaInicio && marcaFin) {
            if (dia === marcaInicio || dia === marcaFin) clases.push("extremo");
            else if (dia > marcaInicio && dia < marcaFin) clases.push("dentro");
        }
        return clases.join(" ");
    }

    return (
        <>
            {posicion && (
                <div
                    ref={panel}
                    className="cal-panel"
                    role="dialog"
                    aria-label="Elegir fechas"
                    style={{ top: posicion.top, left: posicion.left, width: ANCHO_PANEL }}
                >
                    {modo === "anio" ? (
                        <div className="cal-anios">
                            {Array.from(
                                {
                                    length: Math.max(
                                        1,
                                        anioActual - (anioMinimo ?? anioActual - (AÑOS_POR_DEFECTO - 1)) + 1
                                    ),
                                },
                                (_, i) => anioActual - i
                            ).map((a) => (
                                <button
                                    key={a}
                                    type="button"
                                    className={`cal-celda ${
                                        vigente?.modo === "anio" && vigente.anio === a ? "extremo" : ""
                                    }`}
                                    onClick={() => elegir({ modo: "anio", anio: a })}
                                >
                                    {a}
                                </button>
                            ))}
                        </div>
                    ) : modo === "mes" ? (
                        <>
                            <header className="cal-cabecera">
                                <button
                                    type="button"
                                    className="cal-nav"
                                    aria-label="Año anterior"
                                    onClick={() => setAnioVisible(anioVisible - 1)}
                                >
                                    <ChevronLeft size={16} aria-hidden="true" />
                                </button>
                                <span className="cal-mes">{anioVisible}</span>
                                <button
                                    type="button"
                                    className="cal-nav"
                                    aria-label="Año siguiente"
                                    disabled={anioVisible >= anioActual}
                                    onClick={() => setAnioVisible(anioVisible + 1)}
                                >
                                    <ChevronRight size={16} aria-hidden="true" />
                                </button>
                            </header>

                            <div className="cal-meses">
                                {Array.from({ length: 12 }, (_, m) => (
                                    <button
                                        key={m}
                                        type="button"
                                        className={`cal-celda ${
                                            vigente?.modo === "mes" &&
                                            vigente.anio === anioVisible &&
                                            vigente.mes === m
                                                ? "extremo"
                                                : ""
                                        }`}
                                        disabled={anioVisible === anioActual && m > mesActual}
                                        onClick={() => elegir({ modo: "mes", anio: anioVisible, mes: m })}
                                    >
                                        {nombreMes(m)}
                                    </button>
                                ))}
                            </div>
                        </>
                    ) : (
                        <>
                            <header className="cal-cabecera">
                                <button
                                    type="button"
                                    className="cal-nav"
                                    aria-label="Mes anterior"
                                    onClick={() =>
                                        setMesVisible(
                                            new Date(mesVisible.getFullYear(), mesVisible.getMonth() - 1, 1)
                                        )
                                    }
                                >
                                    <ChevronLeft size={16} aria-hidden="true" />
                                </button>
                                <span className="cal-mes">
                                    {mesVisible.toLocaleDateString([], { month: "long", year: "numeric" })}
                                </span>
                                <button
                                    type="button"
                                    className="cal-nav"
                                    aria-label="Mes siguiente"
                                    disabled={
                                        mesVisible.getFullYear() === anioActual &&
                                        mesVisible.getMonth() === mesActual
                                    }
                                    onClick={() =>
                                        setMesVisible(
                                            new Date(mesVisible.getFullYear(), mesVisible.getMonth() + 1, 1)
                                        )
                                    }
                                >
                                    <ChevronRight size={16} aria-hidden="true" />
                                </button>
                            </header>

                            <div className="cal-semana">
                                {DIAS_SEMANA.map((d, i) => (
                                    <span key={i}>{d}</span>
                                ))}
                            </div>

                            <div className="cal-grilla" onMouseLeave={() => setEncima(null)}>
                                {celdasDelMes(mesVisible).map((fecha, i) =>
                                    fecha === null ? (
                                        <span key={`hueco-${i}`} />
                                    ) : (
                                        <button
                                            key={clave(fecha)}
                                            type="button"
                                            className={claseDia(clave(fecha))}
                                            disabled={clave(fecha) > hoy}
                                            onMouseEnter={() => setEncima(clave(fecha))}
                                            onClick={() =>
                                                modo === "dia"
                                                    ? elegir({ modo: "dia", dia: clave(fecha) })
                                                    : alElegirDiaDelRango(clave(fecha))
                                            }
                                        >
                                            {fecha.getDate()}
                                        </button>
                                    )
                                )}
                            </div>
                        </>
                    )}

                    <footer className="cal-pie">
                        <span className="cal-ayuda">
                            {modo === "dia"
                                ? "Elegí un día"
                                : modo === "mes"
                                  ? `Elegí un mes de ${anioVisible}`
                                  : modo === "anio"
                                    ? "Elegí un año"
                                    : inicio !== null
                                      ? `Desde el ${corto(inicio)} · elegí hasta cuándo`
                                      : "Marcá el primer día del rango"}
                        </span>
                    </footer>
                </div>
            )}
        </>
    );
}
