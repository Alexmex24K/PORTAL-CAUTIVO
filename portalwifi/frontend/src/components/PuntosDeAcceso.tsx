import { useCallback, useEffect, useRef, useState } from "react";
import type { AltaAp, ApMalla, EstadoMalla, PendienteMalla } from "../api/types";
import { api, ApiError } from "../api/client";
import { ConfirmDialog, type CambioPendiente } from "./ConfirmDialog";
import { Toast, type MensajeToast } from "./Toast";
import { Seccion, Tarjeta } from "./informe";

// CONFIGURACIÓN → PUNTOS DE ACCESO (1.14.0)
//
// Sumar APs a la malla sin consola: el panel muestra los que esperan, deduce
// el rol por cómo llegan (cable = principal, aire = esclavo) y sigue el alta
// paso a paso. Ver backend/src/services/mallaService.ts.
//
// Se refresca solo: cada 5 s mientras hay un alta en curso (es lo que la
// persona está mirando), cada 20 s el resto del tiempo, y nada con la pestaña
// del navegador oculta.

const PASOS = ["Preparación", "Adopción", "Firmware", "Configuración", "Dando WiFi"];

const num = (n: number): string => n.toLocaleString("es-VE");

function hace(seg: number | null): string {
    if (seg === null) return "—";
    if (seg < 3600) return `${Math.max(1, Math.round(seg / 60))} min`;
    if (seg < 86400) return `${Math.round(seg / 3600)} h`;
    const d = Math.round(seg / 86400);
    return `${d} ${d === 1 ? "día" : "días"}`;
}

function minutosDesde(iso: string): number {
    return Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
}

const TEXTO_CALIDAD = { buena: "Buena", regular: "Regular", debil: "Débil" } as const;

// La barra va de −90 dBm (nada) a −40 dBm (excelente).
function porcentajeSenal(dbm: number): number {
    return Math.max(4, Math.min(100, ((dbm + 90) / 50) * 100));
}

type Dialogo =
    | { tipo: "sumar"; p: PendienteMalla; nombre: string }
    | { tipo: "reiniciar"; ap: ApMalla }
    | { tipo: "quitar"; ap: ApMalla }
    | { tipo: "canal"; mac: string; nombre: string; canal: number | null; sinRadar: boolean }
    | { tipo: "ignorar"; mac: string; modelo: string }
    | { tipo: "dejarDeIgnorar"; mac: string }
    | { tipo: "malla" }
    | null;

export function PuntosDeAcceso({ onResumen }: { onResumen?: (pendientes: number) => void }) {
    const [datos, setDatos] = useState<EstadoMalla | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [mensaje, setMensaje] = useState<MensajeToast | null>(null);
    const [dialogo, setDialogo] = useState<Dialogo>(null);
    const [ocupado, setOcupado] = useState<string | null>(null);
    const [nombres, setNombres] = useState<Record<string, string>>({});
    const [renombrando, setRenombrando] = useState<{ mac: string; nombre: string } | null>(null);
    const [menuAbierto, setMenuAbierto] = useState<string | null>(null);

    const cargar = useCallback(async () => {
        try {
            const d = await api.malla();
            setDatos(d);
            setError(null);
            onResumen?.(d.pendientes.filter((p) => !p.alta).length);
        } catch (err) {
            setError(err instanceof ApiError ? err.message : "No se pudo consultar el controlador de UniFi.");
        }
    }, [onResumen]);

    const hayAltaEnCurso = Boolean(datos?.altas.some((a) => a.estado === "en_curso"));
    const cargarRef = useRef(cargar);
    cargarRef.current = cargar;

    useEffect(() => {
        void cargarRef.current();
    }, []);

    useEffect(() => {
        const cada = hayAltaEnCurso ? 5000 : 20000;
        const id = window.setInterval(() => {
            if (document.visibilityState === "visible") void cargarRef.current();
        }, cada);
        return () => window.clearInterval(id);
    }, [hayAltaEnCurso]);

    // El menú "⋯" se cierra al tocar afuera o con Escape.
    useEffect(() => {
        if (!menuAbierto) return;
        const cerrar = (e: Event) => {
            if (e instanceof KeyboardEvent && e.key !== "Escape") return;
            if (e instanceof MouseEvent && (e.target as HTMLElement).closest(".ap-menu")) return;
            setMenuAbierto(null);
        };
        document.addEventListener("mousedown", cerrar);
        document.addEventListener("keydown", cerrar);
        return () => {
            document.removeEventListener("mousedown", cerrar);
            document.removeEventListener("keydown", cerrar);
        };
    }, [menuAbierto]);

    async function hacer(clave: string, fn: () => Promise<unknown>, exito: string): Promise<void> {
        setOcupado(clave);
        setDialogo(null);
        setMenuAbierto(null);
        try {
            await fn();
            setMensaje({ texto: exito, tipo: "ok" });
        } catch (err) {
            setMensaje({ texto: err instanceof ApiError ? err.message : "No se pudo completar la acción.", tipo: "error" });
        } finally {
            setOcupado(null);
            void cargar();
        }
    }

    if (error && !datos) return <p className="kpi-error">{error}</p>;
    if (!datos) return <p className="est-vacio">Consultando los puntos de acceso…</p>;
    if (!datos.disponible) {
        return <p className="est-vacio">El controlador de UniFi no está configurado en este servidor.</p>;
    }

    const aps = datos.aps;
    const principales = aps.filter((a) => a.rol === "principal");
    const esclavos = aps.filter((a) => a.rol === "esclavo");
    const enLinea = aps.filter((a) => a.estado === "en_linea").length;
    const clientes = aps.reduce((s, a) => s + a.clientes, 0);
    const esperando = datos.pendientes.filter((p) => !p.alta);
    const altasVisibles = datos.altas.filter((a) => a.estado !== "listo" || minutosDesde(a.terminadoAt ?? a.iniciadoAt) < 30);
    const s = datos.salud;
    // El canal importa en cuanto hay (o está por haber) un esclavo.
    const hayMalla = esclavos.length > 0 || datos.pendientes.some((p) => p.llegaPor === "aire");
    const problemas =
        (s.mallaActiva === false ? 1 : 0) +
        (s.direccionReporte === "mal" ? 1 : 0) +
        (s.canal5Principal && !s.canal5Principal.fijo && hayMalla ? 1 : 0) +
        (s.esclavosConSenalDebil > 0 ? 1 : 0);

    // Los esclavos cuelgan de su principal; si no se sabe de quién, van al final.
    const hijosDe = (mac: string) => esclavos.filter((e) => e.padreMac?.toLowerCase() === mac.toLowerCase());
    const sinPadre = esclavos.filter((e) => !e.padreMac || !aps.some((a) => a.mac.toLowerCase() === e.padreMac?.toLowerCase()));

    const lectura = (
        <>
            {aps.length === 0 ? (
                <>Todavía no hay ningún punto de acceso sumado.</>
            ) : (
                <>
                    <strong>{num(enLinea)}</strong> de {num(aps.length)} {aps.length === 1 ? "punto de acceso da" : "puntos de acceso dan"}{" "}
                    WiFi ahora: {num(principales.length)} por cable
                    {esclavos.length > 0 && <> y {num(esclavos.length)} por malla</>}, con{" "}
                    <strong>{num(clientes)}</strong> {clientes === 1 ? "equipo conectado" : "equipos conectados"}.
                </>
            )}{" "}
            {esperando.length > 0 && (
                <>
                    Hay <strong>{num(esperando.length)}</strong> esperando para sumarse.
                </>
            )}
        </>
    );

    function filaAp(ap: ApMalla, esHijo: boolean) {
        const tono =
            ap.estado === "en_linea" ? "bien" : ap.estado === "actualizando" || ap.estado === "configurando" ? "trabajando" : "mal";
        const editando = renombrando?.mac === ap.mac;
        return (
            <li key={ap.mac} className={`ap-fila ${esHijo ? "ap-fila--hijo" : ""}`}>
                <span className={`ap-estado ap-estado--${tono}`} title={ap.estadoTexto} aria-hidden="true" />
                <div className="ap-fila-cuerpo">
                    <div className="ap-fila-titulo">
                        {editando ? (
                            <form
                                className="ap-renombrar"
                                onSubmit={(e) => {
                                    e.preventDefault();
                                    const nuevo = renombrando.nombre.trim();
                                    if (!nuevo || nuevo === ap.nombre) return setRenombrando(null);
                                    void hacer(`nombre-${ap.mac}`, () => api.renombrarAp(ap.mac, nuevo), `Ahora se llama ${nuevo}.`).then(
                                        () => setRenombrando(null)
                                    );
                                }}
                            >
                                <input
                                    className="input-ajuste"
                                    autoFocus
                                    maxLength={40}
                                    value={renombrando.nombre}
                                    aria-label="Nombre nuevo"
                                    onChange={(e) => setRenombrando({ mac: ap.mac, nombre: e.target.value })}
                                    onKeyDown={(e) => e.key === "Escape" && setRenombrando(null)}
                                />
                                <button type="submit" className="btn-mini">
                                    Guardar
                                </button>
                                <button type="button" className="btn-mini btn-mini--suave" onClick={() => setRenombrando(null)}>
                                    Cancelar
                                </button>
                            </form>
                        ) : (
                            <strong>{ap.nombre}</strong>
                        )}
                        <span className={`ap-rol ap-rol--${ap.rol}`}>{ap.rol === "principal" ? "Principal · cable" : "Esclavo · malla"}</span>
                    </div>
                    <p className="ap-fila-datos">
                        <span>{ap.estado === "en_linea" ? "En línea" : ap.estadoTexto}</span>
                        <span>{ap.modelo}</span>
                        <span>
                            {num(ap.clientes)} {ap.clientes === 1 ? "equipo" : "equipos"}
                        </span>
                        {ap.encendidoSeg !== null && <span>Encendido hace {hace(ap.encendidoSeg)}</span>}
                        {ap.rol === "esclavo" && ap.padreNombre && <span>Colgado de {ap.padreNombre}</span>}
                    </p>
                    {ap.rol === "esclavo" && ap.senalDbm !== null && ap.calidad && (
                        <div className={`ap-senal ap-senal--${ap.calidad}`}>
                            <span className="ap-senal-etiqueta">Señal hacia el principal</span>
                            <span className="ap-senal-pista" role="img" aria-label={`${ap.senalDbm} dBm, ${TEXTO_CALIDAD[ap.calidad]}`}>
                                <span className="ap-senal-relleno" style={{ width: `${porcentajeSenal(ap.senalDbm)}%` }} />
                            </span>
                            <span className="ap-senal-valor">
                                {TEXTO_CALIDAD[ap.calidad]} · {ap.senalDbm} dBm
                            </span>
                        </div>
                    )}
                </div>
                <div className="ap-fila-acciones">
                    <button
                        type="button"
                        className={`btn-mini ${ap.ubicando ? "btn-mini--activo" : ""}`}
                        disabled={ocupado !== null}
                        title="Hace parpadear la luz del AP durante 3 minutos, para encontrarlo en el local"
                        onClick={() =>
                            void hacer(
                                `ubicar-${ap.mac}`,
                                () => api.ubicarAp(ap.mac, !ap.ubicando),
                                ap.ubicando ? "Se apagó el parpadeo." : `La luz de ${ap.nombre} parpadea durante 3 minutos.`
                            )
                        }
                    >
                        {ap.ubicando ? "Parpadeando…" : "Ubicar"}
                    </button>
                    <div className="ap-menu">
                        <button
                            type="button"
                            className="btn-mini ap-menu-boton"
                            aria-haspopup="menu"
                            aria-expanded={menuAbierto === ap.mac}
                            aria-label={`Más acciones para ${ap.nombre}`}
                            onClick={() => setMenuAbierto(menuAbierto === ap.mac ? null : ap.mac)}
                        >
                            ⋯
                        </button>
                        {menuAbierto === ap.mac && (
                            <ul className="ap-menu-lista" role="menu">
                                <li role="none">
                                    <button
                                        type="button"
                                        role="menuitem"
                                        onClick={() => {
                                            setMenuAbierto(null);
                                            setRenombrando({ mac: ap.mac, nombre: ap.nombre });
                                        }}
                                    >
                                        Cambiar el nombre
                                    </button>
                                </li>
                                <li role="none">
                                    <button type="button" role="menuitem" onClick={() => setDialogo({ tipo: "reiniciar", ap })}>
                                        Reiniciar este AP
                                    </button>
                                </li>
                                <li role="none">
                                    <button
                                        type="button"
                                        role="menuitem"
                                        className="ap-menu-riesgo"
                                        onClick={() => setDialogo({ tipo: "quitar", ap })}
                                    >
                                        Quitarlo del controlador
                                    </button>
                                </li>
                            </ul>
                        )}
                    </div>
                </div>
            </li>
        );
    }

    function pasos(alta: AltaAp) {
        return (
            <ol className="ap-pasos" aria-label="Avance del alta">
                {PASOS.map((p, i) => (
                    <li
                        key={p}
                        className={`ap-paso ${i < alta.paso || alta.estado === "listo" ? "ap-paso--hecho" : ""} ${
                            i === alta.paso && alta.estado === "en_curso" ? "ap-paso--actual" : ""
                        } ${i === alta.paso && alta.estado === "fallido" ? "ap-paso--fallo" : ""}`}
                        aria-current={i === alta.paso && alta.estado === "en_curso" ? "step" : undefined}
                    >
                        <span className="ap-paso-marca" aria-hidden="true" />
                        <span className="ap-paso-texto">{p}</span>
                    </li>
                ))}
            </ol>
        );
    }

    function leyenda(alta: AltaAp) {
        if (alta.estado === "listo") return null;
        return (
            <p className="ap-pasos-leyenda">
                Paso {alta.paso + 1} de {PASOS.length}: {PASOS[alta.paso]}
            </p>
        );
    }

    // ------------------------------------------------------------------
    // Diálogos
    // ------------------------------------------------------------------
    let confirmacion: {
        titulo: string;
        descripcion: string;
        cambios: CambioPendiente[];
        boton: string;
        accion: () => void;
    } | null = null;
    if (dialogo?.tipo === "sumar") {
        const p = dialogo.p;
        const nombre = dialogo.nombre;
        confirmacion = {
            titulo: `Se va a sumar el ${p.modelo} a la red.`,
            descripcion:
                p.llegaPor === "aire"
                    ? "Va a quedar como esclavo de malla: toma internet por aire del AP que tenga mejor señal. Tarda entre 3 y 8 minutos (casi siempre le actualiza el firmware). Mientras tanto, los demás AP siguen dando WiFi normalmente."
                    : "Va a quedar como principal, conectado por cable. Tarda entre 3 y 8 minutos (casi siempre le actualiza el firmware). Mientras tanto, los demás AP siguen dando WiFi normalmente.",
            cambios: [
                { etiqueta: "Equipo", antes: "Esperando", despues: `${p.modelo} (${p.mac})` },
                { etiqueta: "Nombre", antes: "—", despues: nombre },
                { etiqueta: "Rol", antes: "—", despues: p.llegaPor === "aire" ? "Esclavo · malla" : "Principal · cable" },
            ],
            boton: "Sí, sumarlo",
            accion: () =>
                void hacer(`sumar-${p.mac}`, () => api.sumarAp(p.mac, nombre), `Empezó el alta de ${nombre}. Seguí el avance acá mismo.`),
        };
    } else if (dialogo?.tipo === "reiniciar") {
        const ap = dialogo.ap;
        confirmacion = {
            titulo: `Se va a reiniciar ${ap.nombre}.`,
            descripcion:
                ap.rol === "principal" && esclavos.length > 0
                    ? "Durante unos 2 minutos no da WiFi, y los esclavos colgados de él tampoco hasta que vuelva."
                    : "Durante unos 2 minutos no da WiFi; los equipos conectados a él se pasan a otro AP si lo alcanzan.",
            cambios: [{ etiqueta: "Punto de acceso", antes: "Encendido", despues: "Reiniciar ahora" }],
            boton: "Sí, reiniciar",
            accion: () => void hacer(`reiniciar-${ap.mac}`, () => api.reiniciarAp(ap.mac), `${ap.nombre} se está reiniciando.`),
        };
    } else if (dialogo?.tipo === "quitar") {
        const ap = dialogo.ap;
        confirmacion = {
            titulo: `Se va a quitar ${ap.nombre} del controlador.`,
            descripcion:
                "Deja de dar WiFi y vuelve a su configuración de fábrica. Para usarlo otra vez hay que sumarlo de nuevo. Sirve cuando se reemplaza o se retira un AP.",
            cambios: [{ etiqueta: ap.nombre, antes: ap.rol === "principal" ? "Principal" : "Esclavo", despues: "Quitado" }],
            boton: "Sí, quitarlo",
            accion: () => void hacer(`quitar-${ap.mac}`, () => api.quitarAp(ap.mac), `${ap.nombre} se quitó del controlador.`),
        };
    } else if (dialogo?.tipo === "canal") {
        const d = dialogo;
        confirmacion = {
            titulo: `Se va a fijar el canal de 5 GHz de ${d.nombre}.`,
            descripcion: d.sinRadar
                ? `Queda fijo en el canal que ya usa (${d.canal}): nadie nota el cambio. Así no salta de canal solo y los esclavos no pierden la malla.`
                : `Hoy usa el canal ${d.canal ?? "automático"}, que comparte con radares y puede obligarlo a saltar. Se fija en el 36: los equipos conectados por 5 GHz se reconectan en unos segundos.`,
            cambios: [{ etiqueta: "Canal de 5 GHz", antes: "Automático", despues: d.sinRadar ? `Fijo en ${d.canal}` : "Fijo en 36" }],
            boton: "Sí, fijarlo",
            accion: () =>
                void hacer(`canal-${d.mac}`, () => api.fijarCanalAp(d.mac), "Canal de 5 GHz fijado."),
        };
    } else if (dialogo?.tipo === "ignorar") {
        const d = dialogo;
        confirmacion = {
            titulo: `Se va a ignorar el ${d.modelo}.`,
            descripcion: "Deja de aparecer para sumar. Se puede deshacer más abajo, en Equipos ignorados.",
            cambios: [{ etiqueta: d.mac, antes: "Esperando", despues: "Ignorado" }],
            boton: "Sí, ignorarlo",
            accion: () => void hacer(`ignorar-${d.mac}`, () => api.ignorarAp(d.mac, true), "Equipo ignorado."),
        };
    } else if (dialogo?.tipo === "dejarDeIgnorar") {
        const d = dialogo;
        confirmacion = {
            titulo: "Este equipo va a volver a aparecer para sumar.",
            descripcion:
                d.mac === "60:22:32:fb:99:05"
                    ? "Es el U6 LR de la oficina, que se dejó afuera a propósito: no es de PORTALWIFI."
                    : "No se suma solo: sólo vuelve a aparecer en la lista.",
            cambios: [{ etiqueta: d.mac, antes: "Ignorado", despues: "Se puede sumar" }],
            boton: "Sí, mostrarlo",
            accion: () => void hacer(`ignorar-${d.mac}`, () => api.ignorarAp(d.mac, false), "Ya no se ignora."),
        };
    } else if (dialogo?.tipo === "malla") {
        confirmacion = {
            titulo: "Se va a activar la malla inalámbrica.",
            descripcion: "Permite que un AP sin cable tome internet por aire de otro. No corta el WiFi de nadie.",
            cambios: [{ etiqueta: "Malla inalámbrica", antes: "Apagada", despues: "Activada" }],
            boton: "Sí, activarla",
            accion: () => void hacer("malla", () => api.activarMalla(), "Malla activada."),
        };
    }

    // Si hay algo esperando o en marcha, eso es lo que se vino a hacer: va arriba.
    const primeroSumar = esperando.length > 0 || altasVisibles.some((a) => a.estado !== "listo");

    const seccionQuien = (
            <Seccion titulo="¿Quién da el WiFi?" lectura={lectura}>
                <section className="est-resumen">
                    <div className="est-titular">
                        <span className="est-titular-valor">{num(enLinea)}</span>
                        <span className="est-titular-texto">
                            {enLinea === 1 ? "punto de acceso dando WiFi" : "puntos de acceso dando WiFi"}
                        </span>
                    </div>
                    <ul className="est-desglose">
                        <li>
                            <span className="est-punto" style={{ background: "var(--portal-verde)" }} aria-hidden="true" />
                            <span>
                                <strong>{num(principales.length)}</strong> {principales.length === 1 ? "principal" : "principales"} por cable
                            </span>
                        </li>
                        <li>
                            <span className="est-punto" style={{ background: "var(--accent)" }} aria-hidden="true" />
                            <span>
                                <strong>{num(esclavos.length)}</strong> {esclavos.length === 1 ? "esclavo" : "esclavos"} por malla
                            </span>
                        </li>
                        <li>
                            <span
                                className="est-punto"
                                style={{ background: esperando.length ? "var(--portal-rojo)" : "var(--text-muted)" }}
                                aria-hidden="true"
                            />
                            <span>
                                <strong>{num(esperando.length)}</strong> esperando para sumarse
                            </span>
                        </li>
                    </ul>
                </section>

                <div className="est-fila est-fila--2-1">
                    <Tarjeta
                        titulo="La malla"
                        bajada="Cada esclavo aparece debajo del principal del que toma internet por aire."
                        accion={
                            <button type="button" className="btn-mini" onClick={() => void cargar()}>
                                Actualizar
                            </button>
                        }
                    >
                        {aps.length === 0 ? (
                            <p className="est-vacio">Todavía no hay ningún punto de acceso sumado.</p>
                        ) : (
                            <ul className="ap-lista">
                                {principales.map((p) => [filaAp(p, false), ...hijosDe(p.mac).map((h) => filaAp(h, true))])}
                                {sinPadre.map((h) => filaAp(h, true))}
                            </ul>
                        )}
                    </Tarjeta>

                    <Tarjeta
                        titulo="Salud de la malla"
                        bajada={problemas === 0 ? "Todo en orden." : `${problemas} ${problemas === 1 ? "cosa para revisar" : "cosas para revisar"}.`}
                    >
                        <ul className="ap-salud">
                            <li className={s.mallaActiva ? "ap-salud--bien" : "ap-salud--mal"}>
                                <span className="ap-salud-marca" aria-hidden="true" />
                                <div>
                                    <p className="ap-salud-titulo">Malla inalámbrica</p>
                                    <p className="ap-salud-ayuda">
                                        {s.mallaActiva
                                            ? "Activada: un AP sin cable puede tomar internet por aire."
                                            : "Apagada: un AP sin cable no puede sumarse."}
                                    </p>
                                </div>
                                {s.mallaActiva === false && (
                                    <button type="button" className="btn-mini" onClick={() => setDialogo({ tipo: "malla" })}>
                                        Activar
                                    </button>
                                )}
                            </li>
                            {s.direccionReporte !== "no_aplica" && (
                                <li className={s.direccionReporte === "bien" ? "ap-salud--bien" : "ap-salud--aviso"}>
                                    <span className="ap-salud-marca" aria-hidden="true" />
                                    <div>
                                        <p className="ap-salud-titulo">Dirección del controlador</p>
                                        <p className="ap-salud-ayuda">
                                            {s.direccionReporte === "bien"
                                                ? "Los AP nuevos saben a dónde reportarse."
                                                : "Mal configurada: un AP nuevo quedaría en «Sumándose». El sistema la corrige solo en unos minutos, y también al sumar."}
                                        </p>
                                    </div>
                                </li>
                            )}
                            {s.canal5Principal && (
                                <li
                                    className={
                                        s.canal5Principal.fijo ? "ap-salud--bien" : hayMalla ? "ap-salud--aviso" : "ap-salud--neutro"
                                    }
                                >
                                    <span className="ap-salud-marca" aria-hidden="true" />
                                    <div>
                                        <p className="ap-salud-titulo">Canal de 5 GHz del principal</p>
                                        <p className="ap-salud-ayuda">
                                            {s.canal5Principal.fijo
                                                ? `Fijo en el ${s.canal5Principal.canal ?? "—"}: los esclavos no pierden la malla por un salto de canal.`
                                                : `En automático (hoy el ${s.canal5Principal.canal ?? "—"}). La malla viaja por 5 GHz: si el principal cambia de canal, los esclavos se desconectan un rato.${
                                                      esclavos.length === 0 ? " Conviene fijarlo antes de sumar el primer esclavo." : ""
                                                  }`}
                                        </p>
                                    </div>
                                    {!s.canal5Principal.fijo && (
                                        <button
                                            type="button"
                                            className="btn-mini"
                                            onClick={() =>
                                                setDialogo({
                                                    tipo: "canal",
                                                    mac: s.canal5Principal!.mac,
                                                    nombre: s.canal5Principal!.nombre,
                                                    canal: s.canal5Principal!.canal,
                                                    sinRadar: s.canal5Principal!.sinRadar,
                                                })
                                            }
                                        >
                                            Fijar
                                        </button>
                                    )}
                                </li>
                            )}
                            <li
                                className={
                                    esclavos.length === 0 ? "ap-salud--neutro" : s.esclavosConSenalDebil ? "ap-salud--aviso" : "ap-salud--bien"
                                }
                            >
                                <span className="ap-salud-marca" aria-hidden="true" />
                                <div>
                                    <p className="ap-salud-titulo">Señal de los esclavos</p>
                                    <p className="ap-salud-ayuda">
                                        {esclavos.length === 0
                                            ? "Todavía no hay esclavos."
                                            : s.esclavosConSenalDebil
                                              ? `${num(s.esclavosConSenalDebil)} con señal débil: acercalo al principal o sacá obstáculos entre los dos (paredes, estanterías metálicas).`
                                              : "Todos llegan bien a su principal."}
                                    </p>
                                </div>
                            </li>
                        </ul>
                    </Tarjeta>
                </div>
            </Seccion>
    );

    const seccionSumar = (
            <Seccion
                titulo="Sumar un punto de acceso"
                lectura={
                    esperando.length || altasVisibles.length ? (
                        <>
                            El rol sale solo de cómo llega: <strong>por cable</strong> queda como principal, <strong>por aire</strong>{" "}
                            como esclavo de la malla.
                        </>
                    ) : (
                        <>
                            Enchufá el AP nuevo a la corriente: si va a ser esclavo, a no más de una o dos habitaciones de uno que
                            ya funcione; si va a ser principal, con cable al MikroTik. En 1 a 3 minutos aparece acá.
                        </>
                    )
                }
            >
                {altasVisibles.length > 0 && (
                    <Tarjeta titulo="En marcha" bajada="Suele tardar entre 3 y 8 minutos. Se puede salir de esta pantalla: sigue solo.">
                        <ul className="ap-altas">
                            {altasVisibles.map((a) => (
                                <li key={a.id} className={`ap-alta ap-alta--${a.estado}`}>
                                    <div className="ap-alta-cabeza">
                                        <strong>{a.nombre}</strong>
                                        <span className={`ap-rol ap-rol--${a.rol}`}>
                                            {a.rol === "principal" ? "Principal · cable" : "Esclavo · malla"}
                                        </span>
                                        <span className="ap-alta-tiempo">
                                            {a.estado === "en_curso"
                                                ? `Lleva ${minutosDesde(a.iniciadoAt)} min`
                                                : a.estado === "listo"
                                                  ? "Listo"
                                                  : "No se pudo"}
                                        </span>
                                    </div>
                                    {pasos(a)}
                                    {leyenda(a)}
                                    {a.detalle && <p className="ap-alta-detalle">{a.detalle}</p>}
                                    {a.estado === "fallido" && (
                                        <button
                                            type="button"
                                            className="btn-mini"
                                            disabled={ocupado !== null}
                                            onClick={() =>
                                                void (async () => {
                                                    setOcupado(`reintentar-${a.mac}`);
                                                    try {
                                                        const r = await api.reintentarAp(a.mac);
                                                        setMensaje({ texto: r.aviso ?? "Se volvió a empezar el alta.", tipo: "ok" });
                                                    } catch (err) {
                                                        setMensaje({
                                                            texto: err instanceof ApiError ? err.message : "No se pudo reintentar.",
                                                            tipo: "error",
                                                        });
                                                    } finally {
                                                        setOcupado(null);
                                                        void cargar();
                                                    }
                                                })()
                                            }
                                        >
                                            Reintentar
                                        </button>
                                    )}
                                </li>
                            ))}
                        </ul>
                    </Tarjeta>
                )}

                <Tarjeta
                    titulo="Esperando para sumarse"
                    bajada="Equipos que el controlador ve pero que todavía no dan WiFi."
                >
                    {esperando.length === 0 ? (
                        <p className="est-nota">No hay ningún AP esperando.</p>
                    ) : (
                        <ul className="ap-pendientes">
                            {esperando.map((p) => {
                                const sugerido = `PORTALWIFI-${aps.length + 1 + esperando.indexOf(p)}`;
                                const nombre = nombres[p.mac] ?? sugerido;
                                return (
                                    <li key={p.mac} className="ap-pendiente">
                                        <div className="ap-pendiente-info">
                                            <strong>{p.modelo}</strong>
                                            <span className="ap-mac">{p.mac}</span>
                                            <span className={`ap-llega ap-llega--${p.llegaPor}`}>
                                                {p.llegaPor === "aire" ? "Llega por aire → será esclavo" : `Llega por cable (${p.ip}) → será principal`}
                                            </span>
                                        </div>
                                        <form
                                            className="ap-pendiente-form"
                                            onSubmit={(e) => {
                                                e.preventDefault();
                                                if (nombre.trim()) setDialogo({ tipo: "sumar", p, nombre: nombre.trim() });
                                            }}
                                        >
                                            <label className="ap-pendiente-nombre">
                                                <span>Nombre</span>
                                                <input
                                                    className="input-ajuste"
                                                    maxLength={40}
                                                    value={nombre}
                                                    onChange={(e) => setNombres({ ...nombres, [p.mac]: e.target.value })}
                                                    placeholder="Ej.: PORTALWIFI-Pasillo"
                                                    required
                                                />
                                            </label>
                                            <button type="submit" className="portal-btn" disabled={ocupado !== null}>
                                                Sumar
                                            </button>
                                            <button
                                                type="button"
                                                className="btn-mini btn-mini--suave"
                                                onClick={() => setDialogo({ tipo: "ignorar", mac: p.mac, modelo: p.modelo })}
                                            >
                                                Ignorar
                                            </button>
                                        </form>
                                    </li>
                                );
                            })}
                        </ul>
                    )}

                    {datos.ignorados.length > 0 && (
                        <details className="est-numeros ap-ignorados">
                            <summary>
                                Equipos ignorados ({num(datos.ignorados.length)}): no se ofrecen para sumar
                            </summary>
                            <ul className="est-lista">
                                {datos.ignorados.map((i) => (
                                    <li key={i.mac}>
                                        <span>
                                            {i.modelo ?? "Equipo"} <span className="ap-mac">{i.mac}</span>
                                            {i.mac === "60:22:32:fb:99:05" && " · U6 LR de la oficina, no es de PORTALWIFI"}
                                            {!i.presente && " · no está a la vista ahora"}
                                        </span>
                                        <button
                                            type="button"
                                            className="btn-mini btn-mini--suave"
                                            onClick={() => setDialogo({ tipo: "dejarDeIgnorar", mac: i.mac })}
                                        >
                                            Dejar de ignorar
                                        </button>
                                    </li>
                                ))}
                            </ul>
                        </details>
                    )}
                </Tarjeta>
            </Seccion>
    );

    return (
        <>
            {primeroSumar ? (
                <>
                    {seccionSumar}
                    {seccionQuien}
                </>
            ) : (
                <>
                    {seccionQuien}
                    {seccionSumar}
                </>
            )}

            <Toast mensaje={mensaje} onCerrar={() => setMensaje(null)} />

            <ConfirmDialog
                abierto={confirmacion !== null}
                titulo={confirmacion?.titulo ?? ""}
                descripcion={confirmacion?.descripcion}
                cambios={confirmacion?.cambios ?? []}
                textoConfirmar={confirmacion?.boton}
                onConfirmar={() => confirmacion?.accion()}
                onCancelar={() => setDialogo(null)}
            />
        </>
    );
}
