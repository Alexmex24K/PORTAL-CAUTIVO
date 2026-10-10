import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, LogOut, Moon, RefreshCw, Sun } from "lucide-react";
import { useTheme } from "../context/ThemeContext";
import type { AuthUser, CampanaDatos, EstadoServicios, Luz } from "../api/types";
import { CampanaNotificaciones } from "./CampanaNotificaciones";

// LA BARRA SUPERIOR (rediseño 1.15.0)
//
// Mismas normas que Configuración y Estadísticas: se lee de un vistazo y cada
// cosa dice qué es. A la izquierda, dónde estoy. En el medio, cuatro luces que
// responden "¿anda todo?": Portal · APs · Internet · Panel. Cada luz se toca y
// cuenta el detalle en criollo; la de APs lista cada uno, para saber CUÁL
// falla. A la derecha, Actualizar (refresca esta pantalla sin moverse de
// ella), la campanita, el tema y la sesión.
//
// Colores fijos: verde funciona · naranja trabajando o aviso · rojo falla ·
// gris sin datos. El rojo late, para que se vea aunque no se esté mirando.

type IdLuz = "portal" | "aps" | "internet" | "panel";

interface Props {
    user: AuthUser | null;
    onLogout: () => void;
    wsConnected: boolean;
    servicios?: EstadoServicios;
    titulo: string;
    actualizando: boolean;
    actualizadoEn: number | null;
    onActualizar: () => void;
    onIrAPuntosDeAcceso: () => void;
    campana: CampanaDatos | null;
    onCambioNotificaciones: () => void;
    onVerNotificaciones: () => void;
}

const TEXTO_LUZ: Record<Luz, string> = { verde: "Bien", naranja: "Atención", rojo: "Falla", gris: "Sin datos" };

function haceCuanto(iso: string | null, ahora: number): string {
    if (!iso) return "todavía no se revisó";
    const s = Math.max(0, Math.round((ahora - new Date(iso).getTime()) / 1000));
    if (s < 5) return "revisado recién";
    if (s < 60) return `revisado hace ${s} s`;
    return `revisado hace ${Math.round(s / 60)} min`;
}

function horaCorta(iso: string): string {
    const d = new Date(iso);
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function Punto({ luz }: { luz: Luz }) {
    return <span className={`barra-punto barra-punto--${luz}`} aria-hidden="true" />;
}

// Reloj que avanza solo, para los "revisado hace X s" del desplegable.
function useAhora(activo: boolean): number {
    const [ahora, setAhora] = useState(() => Date.now());
    useEffect(() => {
        if (!activo) return;
        const id = window.setInterval(() => setAhora(Date.now()), 1000);
        return () => window.clearInterval(id);
    }, [activo]);
    return ahora;
}

export function Header(props: Props) {
    const { theme, toggleTheme } = useTheme();
    const [abierta, setAbierta] = useState<IdLuz | null>(null);
    const grupo = useRef<HTMLDivElement>(null);
    const ahora = useAhora(abierta !== null || props.actualizadoEn !== null);
    const s = props.servicios;

    useEffect(() => {
        if (!abierta) return;
        const cerrar = (e: Event) => {
            if (e instanceof KeyboardEvent) {
                if (e.key === "Escape") setAbierta(null);
                return;
            }
            if (grupo.current && !grupo.current.contains(e.target as Node)) setAbierta(null);
        };
        document.addEventListener("mousedown", cerrar);
        document.addEventListener("keydown", cerrar);
        return () => {
            document.removeEventListener("mousedown", cerrar);
            document.removeEventListener("keydown", cerrar);
        };
    }, [abierta]);

    const luces: Array<{ id: IdLuz; etiqueta: string; luz: Luz; texto: string; desplegable?: boolean }> = [
        { id: "portal", etiqueta: "Portal", luz: s?.portal.luz ?? "gris", texto: s?.portal.texto ?? "Revisando…" },
        { id: "aps", etiqueta: "APs", luz: s?.aps.luz ?? "gris", texto: s?.aps.texto ?? "Revisando…", desplegable: true },
        { id: "internet", etiqueta: "Internet", luz: s?.internet.luz ?? "gris", texto: s?.internet.texto ?? "Revisando…" },
        {
            id: "panel",
            etiqueta: "Panel",
            luz: props.wsConnected ? "verde" : "rojo",
            texto: props.wsConnected ? "En vivo" : "Reconectando…",
        },
    ];

    function detalle(id: IdLuz): ReactNode {
        if (id === "panel") {
            return (
                <>
                    <p className="barra-pop-lectura">
                        {props.wsConnected
                            ? "Esta pantalla está conectada al servidor y recibe los cambios al momento."
                            : "Se cortó la conexión en vivo con el servidor. Se reconecta sola; mientras tanto los datos pueden estar atrasados."}
                    </p>
                    {props.actualizadoEn && (
                        <p className="barra-pop-pie">
                            Datos de la pantalla: {haceCuanto(new Date(props.actualizadoEn).toISOString(), ahora)}.
                        </p>
                    )}
                </>
            );
        }
        if (!s) return <p className="barra-pop-lectura">Todavía no llegó el primer estado del servidor.</p>;

        if (id === "portal") {
            return (
                <>
                    <p className="barra-pop-lectura">
                        {s.portal.luz === "verde"
                            ? "Los teléfonos ven el formulario y se pueden registrar."
                            : s.portal.luz === "gris"
                              ? "Todavía no se pudo revisar."
                              : "Hay invitados que no van a poder registrarse."}
                    </p>
                    {s.portal.detalle.length > 0 && (
                        <ul className="barra-pop-lista">
                            {s.portal.detalle.map((d) => (
                                <li key={d}>{d}</li>
                            ))}
                        </ul>
                    )}
                    <p className="barra-pop-pie">Se revisa cada 10 segundos · {haceCuanto(s.portal.revisado, ahora)}.</p>
                </>
            );
        }

        if (id === "internet") {
            const d = s.internet.detalle;
            return (
                <>
                    <p className="barra-pop-lectura">
                        {d.estado === "bien" && "El proveedor da internet: los invitados pueden navegar."}
                        {d.estado === "dudoso" &&
                            "El router no llegó a internet en la última revisión. Si se repite, se da por corte."}
                        {d.estado === "corte" &&
                            (d.motivo === "enlace"
                                ? `Se cayó el cable o el módem del proveedor (${d.interfaz ?? "ether1"} del MikroTik). Nadie en el WiFi navega.`
                                : "El enlace está arriba pero no hay salida a internet: es del lado del proveedor. Nadie en el WiFi navega.")}
                        {d.estado === "sin_datos" && "No se pudo preguntar al MikroTik. No se sabe si hay internet."}
                    </p>
                    {d.desde && d.estado !== "bien" && <p className="barra-pop-dato">Desde las {horaCorta(d.desde)}.</p>}
                    <p className="barra-pop-pie">
                        Se revisa cada 15 segundos desde el router · {haceCuanto(d.revisado, ahora)}. Los cortes quedan en
                        Estadísticas.
                    </p>
                </>
            );
        }

        // APs
        const lista = s.aps.aps;
        return (
            <>
                <p className="barra-pop-lectura">
                    {lista.length === 0
                        ? "No hay ningún punto de acceso sumado."
                        : `${lista.filter((a) => a.estado === "en_linea").length} de ${lista.length} dando WiFi.`}
                    {s.aps.esperando > 0 &&
                        ` ${s.aps.esperando} ${s.aps.esperando === 1 ? "espera" : "esperan"} para sumarse.`}
                </p>
                {lista.length > 0 && (
                    <ul className="barra-aps">
                        {lista.map((a) => {
                            const luz: Luz =
                                a.estado === "en_linea"
                                    ? a.rol === "esclavo" && a.calidad === "debil"
                                        ? "naranja"
                                        : "verde"
                                    : ["actualizando", "configurando", "adoptando"].includes(a.estado)
                                      ? "naranja"
                                      : "rojo";
                            return (
                                <li key={a.mac} className={`barra-ap ${a.rol === "esclavo" ? "barra-ap--esclavo" : ""}`}>
                                    <Punto luz={luz} />
                                    <span className="barra-ap-nombre">
                                        <strong>{a.nombre}</strong>
                                        <span>
                                            {a.rol === "principal" ? "Principal · cable" : "Esclavo · malla"} · {a.modelo}
                                        </span>
                                    </span>
                                    <span className={`barra-ap-estado barra-ap-estado--${luz}`}>
                                        {a.estado === "en_linea"
                                            ? a.rol === "esclavo" && a.calidad
                                                ? `Señal ${a.calidad === "debil" ? "débil" : a.calidad}`
                                                : "En línea"
                                            : a.estadoTexto}
                                        <span className="barra-ap-clientes">
                                            {a.clientes} {a.clientes === 1 ? "equipo" : "equipos"}
                                        </span>
                                    </span>
                                </li>
                            );
                        })}
                    </ul>
                )}
                <div className="barra-pop-acciones">
                    <span className="barra-pop-pie">Cada 5 s · {haceCuanto(s.aps.revisado, ahora)}</span>
                    <button
                        type="button"
                        className="btn-mini"
                        onClick={() => {
                            setAbierta(null);
                            props.onIrAPuntosDeAcceso();
                        }}
                    >
                        Ver la malla
                    </button>
                </div>
                <p className="barra-pop-pie">
                    Si un AP se apaga, UniFi tarda entre 30 y 60 segundos en darlo por caído.
                </p>
            </>
        );
    }

    return (
        <header className="app-header barra">
            <div className="barra-titulo">
                <span className="barra-marca">Panel de WiFi</span>
                <h1>{props.titulo}</h1>
            </div>

            <div className="barra-luces" role="group" aria-label="Estado del sistema" ref={grupo}>
                {luces.map((l) => (
                    <div key={l.id} className="barra-luz-envoltura">
                        <button
                            type="button"
                            className={`barra-luz ${abierta === l.id ? "barra-luz--abierta" : ""}`}
                            aria-haspopup="dialog"
                            aria-expanded={abierta === l.id}
                            aria-label={`${l.etiqueta}: ${l.texto}`}
                            title={`${l.etiqueta}: ${l.texto}`}
                            onClick={() => setAbierta(abierta === l.id ? null : l.id)}
                        >
                            <Punto luz={l.luz} />
                            <span className="barra-luz-etiqueta">{l.etiqueta}</span>
                            <span className={`barra-luz-texto barra-luz-texto--${l.luz}`}>{l.texto}</span>
                            {l.desplegable && <ChevronDown size={14} aria-hidden="true" className="barra-luz-flecha" />}
                        </button>
                        {abierta === l.id && (
                            <div className={`barra-pop ${l.id === "aps" ? "barra-pop--ancho" : ""}`} role="dialog" aria-label={l.etiqueta}>
                                <div className="barra-pop-cabeza">
                                    <Punto luz={l.luz} />
                                    <strong>{l.etiqueta}</strong>
                                    <span className={`barra-pop-estado barra-luz-texto--${l.luz}`}>
                                        {l.luz === "verde" ? l.texto : `${TEXTO_LUZ[l.luz]} · ${l.texto}`}
                                    </span>
                                </div>
                                {detalle(l.id)}
                            </div>
                        )}
                    </div>
                ))}
            </div>

            <div className="barra-acciones">
                <button
                    type="button"
                    className={`barra-actualizar ${props.actualizando ? "barra-actualizar--girando" : ""}`}
                    onClick={props.onActualizar}
                    disabled={props.actualizando}
                    title="Vuelve a cargar los datos de esta pantalla, sin salir de ella"
                >
                    <RefreshCw size={15} aria-hidden="true" />
                    <span>{props.actualizando ? "Actualizando…" : "Actualizar"}</span>
                </button>
                <CampanaNotificaciones
                    datos={props.campana}
                    onCambio={props.onCambioNotificaciones}
                    onVerTodas={props.onVerNotificaciones}
                />
                <button className="icon-btn" onClick={toggleTheme} aria-label="Cambiar tema" title="Cambiar tema" type="button">
                    {theme === "dark" ? <Sun size={16} aria-hidden="true" /> : <Moon size={16} aria-hidden="true" />}
                </button>
                {props.user && (
                    <span className="barra-usuario" title="Sesión iniciada">
                        <span className="barra-usuario-inicial" aria-hidden="true">
                            {props.user.username.slice(0, 1).toUpperCase()}
                        </span>
                        <span className="barra-usuario-nombre">{props.user.username}</span>
                    </span>
                )}
                <button className="barra-salir" onClick={props.onLogout} type="button" title="Cerrar la sesión">
                    <LogOut size={15} aria-hidden="true" />
                    <span>Salir</span>
                </button>
            </div>
        </header>
    );
}
