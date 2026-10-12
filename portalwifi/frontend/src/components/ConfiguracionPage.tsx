import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { EstadoCedulaApi, EstadoRespaldos, SettingsResponse } from "../api/types";
import { api, ApiError } from "../api/client";
import { ConfirmDialog, type CambioPendiente } from "./ConfirmDialog";
import { Toast, type MensajeToast } from "./Toast";
import { Seccion, Tarjeta } from "./informe";
import { QrRed } from "./QrRed";
import { PuntosDeAcceso } from "./PuntosDeAcceso";
import { AdminActions } from "./AdminActions";
import { ApiCedulas } from "./ApiCedulas";

// CONFIGURACIÓN (rediseño 1.14.0)
//
// Mismas normas que Estadísticas: se lee como un informe. Un menú de pestañas
// arriba (como los períodos de Estadísticas) separa los temas, cada pestaña es
// una sección que responde una pregunta y abre con una frase que dice cómo
// está, y adentro van tarjetas con título y una bajada en criollo.
//
// Los ajustes se editan en cualquier pestaña y se guardan juntos: abajo
// aparece una barra con lo que cambió, y la pestaña que tiene cambios sin
// guardar lleva un punto. Lo que se hace al instante (sumar un AP, reiniciar,
// respaldos) no pasa por esa barra: tiene su propia confirmación.

type IdPestaña = "red" | "invitados" | "aps" | "cedulas" | "mantenimiento" | "acciones";

const PESTAÑAS: Array<{ id: IdPestaña; etiqueta: string }> = [
    { id: "red", etiqueta: "Red WiFi" },
    { id: "invitados", etiqueta: "Invitados" },
    { id: "aps", etiqueta: "Puntos de acceso" },
    { id: "cedulas", etiqueta: "API de cédulas" },
    { id: "mantenimiento", etiqueta: "Mantenimiento" },
    { id: "acciones", etiqueta: "Acciones" },
];

const CLAVE_PESTAÑA = "portalwifi.configuracion.pestana";

function pestañaGuardada(): IdPestaña {
    try {
        const v = localStorage.getItem(CLAVE_PESTAÑA);
        if (v && PESTAÑAS.some((p) => p.id === v)) return v as IdPestaña;
    } catch {
        /* sin almacenamiento: se arranca en la primera */
    }
    return "red";
}

interface Props {
    settings: SettingsResponse | null;
    onSave: (next: Partial<SettingsResponse>) => Promise<void>;
    onReinicioConfirmado?: () => void;
    onRespaldoRestaurado?: () => void;
}

function Interruptor(props: { encendido: boolean; etiqueta: string; onCambiar: () => void; deshabilitado?: boolean }) {
    return (
        <button
            type="button"
            role="switch"
            aria-checked={props.encendido}
            aria-label={props.etiqueta}
            className={`toggle-switch ${props.encendido ? "activo" : ""}`}
            onClick={props.onCambiar}
            disabled={props.deshabilitado}
        >
            <span className="toggle-switch-perilla" />
        </button>
    );
}

// Un ajuste dentro de una tarjeta: qué es y qué hace a la izquierda, el
// control a la derecha (debajo, en el teléfono).
function Campo(props: { titulo: string; ayuda?: ReactNode; children: ReactNode; cambiado?: boolean }) {
    return (
        <div className={`conf-campo ${props.cambiado ? "conf-campo--cambiado" : ""}`}>
            <div className="conf-campo-info">
                <p className="conf-campo-titulo">{props.titulo}</p>
                {props.ayuda && <div className="conf-campo-ayuda">{props.ayuda}</div>}
            </div>
            <div className="conf-campo-control">{props.children}</div>
        </div>
    );
}

function Numero(props: {
    valor: string;
    onCambiar: (v: string) => void;
    min: number;
    max: number;
    unidad: string;
    etiqueta: string;
}) {
    return (
        <span className="conf-numero">
            <input
                className="input-ajuste"
                type="number"
                inputMode="numeric"
                min={props.min}
                max={props.max}
                value={props.valor}
                aria-label={props.etiqueta}
                onChange={(e) => props.onCambiar(e.target.value)}
                required
            />
            <span className="conf-numero-unidad">{props.unidad}</span>
        </span>
    );
}

export function ConfiguracionPage({ settings, onSave, onReinicioConfirmado, onRespaldoRestaurado }: Props) {
    const [pestaña, setPestaña] = useState<IdPestaña>(pestañaGuardada);
    const [pendientesAps, setPendientesAps] = useState(0);
    const [estadoCedulas, setEstadoCedulas] = useState<EstadoCedulaApi | null>(null);

    const [sessionDuration, setSessionDuration] = useState("");
    const [reconnectCooldown, setReconnectCooldown] = useState("");
    const [downMbps, setDownMbps] = useState("");
    const [upMbps, setUpMbps] = useState("");
    const [pedirSiempre, setPedirSiempre] = useState(false);
    const [ssidActual, setSsidActual] = useState<string | null>(null);
    const [ssidNombre, setSsidNombre] = useState("");
    // "Visible" y no "oculta" para que el interruptor encendido signifique lo
    // que se ve: la red aparece en la lista del teléfono.
    const [ssidVisibleActual, setSsidVisibleActual] = useState(true);
    const [ssidVisible, setSsidVisible] = useState(true);
    const [saving, setSaving] = useState(false);
    const [mensaje, setMensaje] = useState<MensajeToast | null>(null);
    const [confirmAbierto, setConfirmAbierto] = useState(false);
    const [respaldoActivo, setRespaldoActivo] = useState(false);
    const [estadoRespaldos, setEstadoRespaldos] = useState<EstadoRespaldos | null>(null);
    const [generando, setGenerando] = useState(false);
    const [reinicioAp, setReinicioAp] = useState(true);

    const elegir = (id: IdPestaña) => {
        setPestaña(id);
        try {
            localStorage.setItem(CLAVE_PESTAÑA, id);
        } catch {
            /* idem */
        }
    };

    const restablecer = useCallback(() => {
        if (!settings) return;
        // La API habla en segundos (así lo usa el scheduler); acá se edita en
        // minutos, que es como lo piensa un administrador.
        setSessionDuration(String(Math.round(settings.session_duration_seconds / 60)));
        setReconnectCooldown(String(settings.reconnect_cooldown_seconds));
        setDownMbps(String(settings.default_down_mbps));
        setUpMbps(String(settings.default_up_mbps));
        setPedirSiempre(settings.pedir_datos_siempre);
        setRespaldoActivo(settings.respaldo_automatico_activo);
        setReinicioAp(settings.reinicio_ap_nocturno);
    }, [settings]);

    useEffect(() => restablecer(), [restablecer]);

    const cargarRespaldos = useCallback((): void => {
        api.estadoRespaldos()
            .then(setEstadoRespaldos)
            .catch(() => setEstadoRespaldos(null));
    }, []);

    useEffect(() => cargarRespaldos(), [cargarRespaldos]);

    useEffect(() => {
        api.getSsid()
            .then((r) => {
                setSsidActual(r.nombre);
                setSsidNombre(r.nombre ?? "");
                setSsidVisibleActual(!r.oculta);
                setSsidVisible(!r.oculta);
            })
            .catch(() => setSsidActual(null));
    }, []);

    // El aviso de la pestaña Puntos de acceso se mantiene aunque se esté en
    // otra: un AP esperando es lo único de acá que pide atención sola.
    useEffect(() => {
        const consultar = () =>
            api.malla()
                .then((m) => setPendientesAps(m.pendientes.filter((p) => !p.alta).length))
                .catch(() => undefined);
        consultar();
        const id = window.setInterval(() => document.visibilityState === "visible" && consultar(), 60_000);
        return () => window.clearInterval(id);
    }, []);

    // La API de cédulas (1.28.0): su pestaña lleva un aviso cuando está caída,
    // igual que la de Puntos de acceso con un AP esperando.
    useEffect(() => {
        const consultar = () =>
            api.cedulaApi()
                .then(setEstadoCedulas)
                .catch(() => undefined);
        consultar();
        const id = window.setInterval(() => document.visibilityState === "visible" && consultar(), 60_000);
        return () => window.clearInterval(id);
    }, []);

    useEffect(() => {
        if (pestaña === "cedulas") {
            api.cedulaApi()
                .then(setEstadoCedulas)
                .catch(() => undefined);
        }
    }, [pestaña]);

    // Lo que cambió respecto de lo guardado, con la pestaña a la que pertenece.
    function calcularCambios(): Array<CambioPendiente & { pestaña: IdPestaña }> {
        if (!settings) return [];
        const cambios: Array<CambioPendiente & { pestaña: IdPestaña }> = [];
        const duracionActualMin = Math.round(settings.session_duration_seconds / 60);
        const mbps = (v: number) => (v === 0 ? "sin límite" : `${v} Mbps`);

        if (ssidActual !== null && ssidNombre.trim() !== ssidActual) {
            cambios.push({ pestaña: "red", etiqueta: "Nombre de la red WiFi", antes: ssidActual, despues: ssidNombre.trim() });
        }
        if (ssidActual !== null && ssidVisible !== ssidVisibleActual) {
            cambios.push({
                pestaña: "red",
                etiqueta: "Red WiFi visible",
                antes: ssidVisibleActual ? "sí" : "no (oculta)",
                despues: ssidVisible ? "sí" : "no (oculta)",
            });
        }
        if (Number(sessionDuration) !== duracionActualMin) {
            cambios.push({ pestaña: "invitados", etiqueta: "Tiempo de navegación", antes: `${duracionActualMin} min`, despues: `${sessionDuration} min` });
        }
        if (Number(reconnectCooldown) !== settings.reconnect_cooldown_seconds) {
            cambios.push({
                pestaña: "invitados",
                etiqueta: "Espera para volver a entrar",
                antes: `${settings.reconnect_cooldown_seconds} s`,
                despues: `${reconnectCooldown} s`,
            });
        }
        if (Number(downMbps) !== settings.default_down_mbps) {
            cambios.push({ pestaña: "invitados", etiqueta: "Velocidad de bajada", antes: mbps(settings.default_down_mbps), despues: mbps(Number(downMbps)) });
        }
        if (Number(upMbps) !== settings.default_up_mbps) {
            cambios.push({ pestaña: "invitados", etiqueta: "Velocidad de subida", antes: mbps(settings.default_up_mbps), despues: mbps(Number(upMbps)) });
        }
        if (pedirSiempre !== settings.pedir_datos_siempre) {
            cambios.push({
                pestaña: "invitados",
                etiqueta: "Modo prueba",
                antes: settings.pedir_datos_siempre ? "encendido" : "apagado",
                despues: pedirSiempre ? "encendido" : "apagado",
            });
        }
        if (reinicioAp !== settings.reinicio_ap_nocturno) {
            cambios.push({
                pestaña: "mantenimiento",
                etiqueta: "Reinicio nocturno de los AP",
                antes: settings.reinicio_ap_nocturno ? "encendido" : "apagado",
                despues: reinicioAp ? "encendido" : "apagado",
            });
        }
        if (respaldoActivo !== settings.respaldo_automatico_activo) {
            cambios.push({
                pestaña: "mantenimiento",
                etiqueta: "Copia de seguridad automática",
                antes: settings.respaldo_automatico_activo ? "encendida" : "apagada",
                despues: respaldoActivo ? "encendida" : "apagada",
            });
        }
        return cambios;
    }

    const cambios = calcularCambios();
    const cambiado = (etiqueta: string) => cambios.some((c) => c.etiqueta === etiqueta);

    async function aplicarCambios(): Promise<void> {
        setConfirmAbierto(false);
        setSaving(true);
        try {
            await onSave({
                session_duration_seconds: Number(sessionDuration) * 60,
                reconnect_cooldown_seconds: Number(reconnectCooldown),
                default_down_mbps: Number(downMbps),
                default_up_mbps: Number(upMbps),
                pedir_datos_siempre: pedirSiempre,
                respaldo_automatico_activo: respaldoActivo,
                reinicio_ap_nocturno: reinicioAp,
            });
            cargarRespaldos();

            // Nombre y visibilidad viajan en una sola llamada: el backend los
            // aplica en un único PUT para no reiniciar la radio del AP dos veces.
            const nombreLimpio = ssidNombre.trim();
            const cambioNombre = ssidActual !== null && nombreLimpio !== ssidActual;
            const cambioVisibilidad = ssidActual !== null && ssidVisible !== ssidVisibleActual;
            if (cambioNombre || cambioVisibilidad) {
                const r = await api.setSsid({
                    ...(cambioNombre ? { nombre: nombreLimpio } : {}),
                    ...(cambioVisibilidad ? { oculta: !ssidVisible } : {}),
                });
                setSsidActual(r.nombre);
                setSsidVisibleActual(!r.oculta);
                setSsidVisible(!r.oculta);
            }
            setMensaje({ texto: "Configuración guardada.", tipo: "ok" });
        } catch (err) {
            setMensaje({
                texto: err instanceof ApiError ? err.message : "No se pudo guardar todo, revisá e intentá de nuevo.",
                tipo: "error",
            });
        } finally {
            setSaving(false);
        }
    }

    // Antes lo hacía el formulario con "required" y min/max; con las pestañas
    // el campo con error puede estar en otra, así que se dice cuál y se va ahí.
    function validar(): { texto: string; pestaña: IdPestaña } | null {
        const fuera = (v: string, min: number, max: number) => {
            const n = Number(v);
            return v.trim() === "" || !Number.isInteger(n) || n < min || n > max;
        };
        if (ssidActual !== null && !ssidNombre.trim()) return { texto: "La red necesita un nombre.", pestaña: "red" };
        if (fuera(sessionDuration, 1, 1440)) return { texto: "El tiempo de navegación va de 1 a 1440 minutos.", pestaña: "invitados" };
        if (fuera(reconnectCooldown, 1, 300)) return { texto: "La espera va de 1 a 300 segundos.", pestaña: "invitados" };
        if (fuera(downMbps, 0, 10000) || fuera(upMbps, 0, 10000)) {
            return { texto: "La velocidad va de 0 (sin límite) a 10000 Mbps, en números enteros.", pestaña: "invitados" };
        }
        return null;
    }

    function pedirGuardar(): void {
        const error = validar();
        if (error) {
            elegir(error.pestaña);
            setMensaje({ texto: error.texto, tipo: "error" });
            return;
        }
        setConfirmAbierto(true);
    }

    function descartar(): void {
        restablecer();
        setSsidNombre(ssidActual ?? "");
        setSsidVisible(ssidVisibleActual);
    }

    const duracion = Number(sessionDuration) || 0;
    const bajada = Number(downMbps) || 0;
    const subida = Number(upMbps) || 0;

    return (
        <section className="panel conf">
            <header className="panel-header">
                <div>
                    <h2>Configuración</h2>
                    <p className="panel-sub">La red, los invitados, los puntos de acceso y lo que el sistema hace solo.</p>
                </div>
                <nav className="tabs tabs-compacto conf-menu" aria-label="Secciones de la configuración">
                    {PESTAÑAS.map((p) => {
                        const conCambios = cambios.some((c) => c.pestaña === p.id);
                        return (
                            <button
                                key={p.id}
                                type="button"
                                className={`tab ${pestaña === p.id ? "activo" : ""}`}
                                aria-current={pestaña === p.id ? "page" : undefined}
                                onClick={() => elegir(p.id)}
                            >
                                {p.etiqueta}
                                {p.id === "aps" && pendientesAps > 0 && (
                                    <span className="conf-menu-aviso" title={`${pendientesAps} esperando para sumarse`}>
                                        {pendientesAps}
                                    </span>
                                )}
                                {p.id === "cedulas" && estadoCedulas?.caida && (
                                    <span className="conf-menu-aviso" title="La API de cédulas no está respondiendo">
                                        !
                                    </span>
                                )}
                                {conCambios && <span className="conf-menu-cambio" title="Tiene cambios sin guardar" />}
                            </button>
                        );
                    })}
                </nav>
            </header>

            {/* key: cada pestaña entra con su animación (1.27.0). */}
            <div className="est-cuerpo conf-cuerpo" key={pestaña}>
                {/* ============================= RED WIFI ============================= */}
                {pestaña === "red" && (
                    <Seccion
                        titulo="¿Cómo ven la red los invitados?"
                        lectura={
                            ssidActual === null ? (
                                <>No se pudo leer la red desde el controlador de UniFi.</>
                            ) : (
                                <>
                                    La red se llama <strong>{ssidActual}</strong> y{" "}
                                    {ssidVisibleActual
                                        ? "aparece en la lista de WiFi de los teléfonos."
                                        : "está oculta: para entrar hay que escribir el nombre a mano."}
                                </>
                            )
                        }
                    >
                        <div className="est-fila est-fila--1-1">
                            <Tarjeta titulo="Nombre de la red" bajada="Lo que ven los invitados al buscar redes WiFi. Hasta 32 caracteres.">
                                <input
                                    className={`input-ajuste conf-input-ancho ${cambiado("Nombre de la red WiFi") ? "conf-input--cambiado" : ""}`}
                                    type="text"
                                    maxLength={32}
                                    value={ssidNombre}
                                    onChange={(e) => setSsidNombre(e.target.value)}
                                    placeholder={ssidActual === null ? "No disponible" : ""}
                                    disabled={ssidActual === null}
                                    aria-label="Nombre de la red"
                                />
                                <div className="conf-vista-previa" aria-label="Así se ve en el teléfono">
                                    <span className="conf-vista-previa-titulo">Así se ve en el teléfono</span>
                                    <div className="conf-vista-red">
                                        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
                                            <path
                                                d="M12 18.5a1.5 1.5 0 1 0 0 .01M8.5 15a5 5 0 0 1 7 0M5.5 12a9 9 0 0 1 13 0M2.5 9a13 13 0 0 1 19 0"
                                                fill="none"
                                                stroke="currentColor"
                                                strokeWidth="2"
                                                strokeLinecap="round"
                                            />
                                        </svg>
                                        <span className="conf-vista-nombre">
                                            {ssidVisible ? ssidNombre.trim() || "—" : "Red oculta: no aparece"}
                                        </span>
                                        {ssidVisible && <span className="conf-vista-abierta">Abierta</span>}
                                    </div>
                                </div>
                                <p className="est-nota">Al cambiar el nombre, todos los conectados se desconectan unos segundos.</p>
                            </Tarjeta>

                            <Tarjeta titulo="Visible en la lista" bajada="Si la red aparece sola o hay que conocer el nombre.">
                                <Campo
                                    titulo={ssidVisible ? "Visible" : "Oculta"}
                                    cambiado={cambiado("Red WiFi visible")}
                                    ayuda={
                                        ssidVisible
                                            ? "Aparece en la lista de WiFi del teléfono. Es lo normal para un WiFi de clientes."
                                            : "No aparece: para conectarse hay que escribir el nombre a mano. Casi ningún cliente lo va a encontrar."
                                    }
                                >
                                    <Interruptor
                                        encendido={ssidVisible}
                                        etiqueta="Red visible"
                                        onCambiar={() => setSsidVisible((v) => !v)}
                                        deshabilitado={ssidActual === null}
                                    />
                                </Campo>
                            </Tarjeta>
                        </div>

                        <div className="est-fila">
                            <QrRed ssid={ssidActual} oculta={!ssidVisibleActual} />
                        </div>
                    </Seccion>
                )}

                {/* ============================= INVITADOS ============================ */}
                {pestaña === "invitados" && (
                    <Seccion
                        titulo="¿Cuánto y a qué velocidad navega cada invitado?"
                        lectura={
                            <>
                                Cada invitado navega <strong>{duracion} minutos</strong> a{" "}
                                <strong>{bajada === 0 ? "velocidad libre" : `${bajada} Mbps`}</strong> de bajada y{" "}
                                <strong>{subida === 0 ? "libre" : `${subida} Mbps`}</strong> de subida. Cuando se le acaba el tiempo
                                espera <strong>{Number(reconnectCooldown) || 0} segundos</strong> para volver a entrar.
                            </>
                        }
                    >
                        <div className="est-fila est-fila--1-1">
                            <Tarjeta titulo="Tiempo" bajada="Cuánto dura cada entrada al WiFi.">
                                <Campo
                                    titulo="Tiempo de navegación"
                                    ayuda="Al cumplirse, se corta y tiene que volver a entrar por el portal."
                                    cambiado={cambiado("Tiempo de navegación")}
                                >
                                    <Numero valor={sessionDuration} onCambiar={setSessionDuration} min={1} max={1440} unidad="min" etiqueta="Tiempo de navegación en minutos" />
                                </Campo>
                                <Campo
                                    titulo="Espera para volver a entrar"
                                    ayuda="Bloqueo corto después de que se le acaba el tiempo."
                                    cambiado={cambiado("Espera para volver a entrar")}
                                >
                                    <Numero valor={reconnectCooldown} onCambiar={setReconnectCooldown} min={1} max={300} unidad="s" etiqueta="Espera en segundos" />
                                </Campo>
                            </Tarjeta>

                            <Tarjeta
                                titulo="Velocidad"
                                bajada="Para todos los que no tienen una velocidad propia (Clientes exclusivos). 0 = sin límite."
                            >
                                <Campo titulo="Bajada" ayuda="Lo que reciben: videos, páginas, descargas." cambiado={cambiado("Velocidad de bajada")}>
                                    <Numero valor={downMbps} onCambiar={setDownMbps} min={0} max={10000} unidad="Mbps" etiqueta="Velocidad de bajada en Mbps" />
                                </Campo>
                                <Campo titulo="Subida" ayuda="Lo que envían: fotos, videollamadas." cambiado={cambiado("Velocidad de subida")}>
                                    <Numero valor={upMbps} onCambiar={setUpMbps} min={0} max={10000} unidad="Mbps" etiqueta="Velocidad de subida en Mbps" />
                                </Campo>
                            </Tarjeta>
                        </div>

                        <div className="est-fila">
                            <Tarjeta titulo="Modo prueba" bajada="Para probar el portal desde un teléfono que ya se registró.">
                                <Campo
                                    titulo={pedirSiempre ? "Encendido" : "Apagado"}
                                    cambiado={cambiado("Modo prueba")}
                                    ayuda={
                                        <>
                                            <p>
                                                {pedirSiempre
                                                    ? "El portal pide cédula y teléfono en cada conexión, aunque el equipo ya se haya registrado."
                                                    : "Normal: un equipo que se registró en las últimas 24 horas vuelve a entrar con un solo botón."}
                                            </p>
                                            <p className="conf-nota">
                                                No fuerza que se abra la ventana del portal: eso lo decide el teléfono. Para que vuelva a
                                                aparecer hay que olvidar la red en el teléfono y conectarse de nuevo.
                                            </p>
                                            {pedirSiempre && (
                                                <p className="conf-aviso">
                                                    Acordate de apagarlo al terminar de probar, o cada cliente habitual va a tener que
                                                    escribir su cédula en cada visita.
                                                </p>
                                            )}
                                        </>
                                    }
                                >
                                    <Interruptor
                                        encendido={pedirSiempre}
                                        etiqueta="Modo prueba"
                                        onCambiar={() => setPedirSiempre((v) => !v)}
                                        deshabilitado={!settings}
                                    />
                                </Campo>
                            </Tarjeta>
                        </div>
                    </Seccion>
                )}

                {/* ========================== PUNTOS DE ACCESO ========================= */}
                {pestaña === "aps" && <PuntosDeAcceso onResumen={setPendientesAps} />}

                {/* =========================== MANTENIMIENTO ========================== */}
                {pestaña === "mantenimiento" && (
                    <Seccion
                        titulo="¿Qué hace el sistema solo?"
                        lectura={
                            <>
                                {reinicioAp ? (
                                    <>
                                        Cada noche a la <strong>1:00</strong> reinicia los puntos de acceso
                                    </>
                                ) : (
                                    <>Los puntos de acceso no se reinician solos</>
                                )}
                                {respaldoActivo ? (
                                    <>
                                        {" "}
                                        y cada <strong>4 horas</strong> guarda una copia de seguridad.
                                    </>
                                ) : (
                                    <> y la copia de seguridad automática está apagada.</>
                                )}
                            </>
                        }
                    >
                        <div className="est-fila est-fila--1-1">
                            <Tarjeta titulo="Reinicio nocturno de los AP" bajada="Para que arranquen el día frescos.">
                                <Campo
                                    titulo={reinicioAp ? "Encendido" : "Apagado"}
                                    cambiado={cambiado("Reinicio nocturno de los AP")}
                                    ayuda={
                                        reinicioAp ? (
                                            <>
                                                <p>
                                                    A la 1:00 se reinician todos: primero los esclavos y después los principales. Se
                                                    comprueba que vuelvan y queda el aviso en la campanita; si alguno no vuelve, una alerta
                                                    grave.
                                                </p>
                                                <p className="conf-nota">Durante unos 2 minutos no hay WiFi.</p>
                                            </>
                                        ) : (
                                            "No se reinician solos. Si uno se cuelga, se reinicia a mano desde Puntos de acceso."
                                        )
                                    }
                                >
                                    <Interruptor
                                        encendido={reinicioAp}
                                        etiqueta="Reinicio nocturno de los AP"
                                        onCambiar={() => setReinicioAp((v) => !v)}
                                        deshabilitado={!settings}
                                    />
                                </Campo>
                            </Tarjeta>

                            <Tarjeta titulo="Copia de seguridad automática" bajada="Clientes y configuración, sin que nadie tenga que acordarse.">
                                <Campo
                                    titulo={respaldoActivo ? "Encendida" : "Apagada"}
                                    cambiado={cambiado("Copia de seguridad automática")}
                                    ayuda={
                                        <>
                                            <p>
                                                Una copia cada 4 horas. Quedan las 6 del día y la última de cada día anterior; se borran a
                                                las 2 semanas.
                                            </p>
                                            {respaldoActivo && estadoRespaldos?.rutaVisible && (
                                                <p className="conf-nota">
                                                    Se guardan en <strong>{estadoRespaldos.rutaVisible}</strong>. Llevan cédulas y
                                                    teléfonos reales: esa carpeta no debería salir del servidor.
                                                </p>
                                            )}
                                        </>
                                    }
                                >
                                    <Interruptor
                                        encendido={respaldoActivo}
                                        etiqueta="Copia de seguridad automática"
                                        onCambiar={() => setRespaldoActivo((v) => !v)}
                                        deshabilitado={!settings}
                                    />
                                </Campo>

                                {respaldoActivo && estadoRespaldos && (
                                    <div className="conf-respaldo">
                                        {estadoRespaldos.detenido && (
                                            <p className="conf-aviso conf-aviso--grave">
                                                Se detuvo tras 3 intentos fallidos y no va a reintentar sola. {estadoRespaldos.motivo}{" "}
                                                Guardá con el interruptor encendido para volver a habilitarla.
                                            </p>
                                        )}
                                        {estadoRespaldos.ultimo ? (
                                            <ul className="est-lista">
                                                <li>
                                                    <span>Última copia</span>
                                                    <strong>{new Date(estadoRespaldos.ultimo.creado_at).toLocaleString("es-VE")}</strong>
                                                </li>
                                                <li>
                                                    <span>Comprobaciones</span>
                                                    <strong>
                                                        {estadoRespaldos.ultimo.comprobaciones.length} de 5 bien
                                                        {estadoRespaldos.ultimo.intentos > 1 ? ` (intento ${estadoRespaldos.ultimo.intentos})` : ""}
                                                    </strong>
                                                </li>
                                                <li>
                                                    <span>Guardadas</span>
                                                    <strong>
                                                        {estadoRespaldos.copias} {estadoRespaldos.copias === 1 ? "copia" : "copias"} de{" "}
                                                        {estadoRespaldos.dias} {estadoRespaldos.dias === 1 ? "día" : "días"}
                                                    </strong>
                                                </li>
                                            </ul>
                                        ) : (
                                            <p className="est-nota">Todavía no se generó ninguna. La primera sale dentro de 4 horas.</p>
                                        )}
                                        <button
                                            type="button"
                                            className="btn-mini"
                                            disabled={generando || !settings?.respaldo_automatico_activo}
                                            title={
                                                settings?.respaldo_automatico_activo
                                                    ? "Genera una copia ahora para comprobar que la carpeta funciona"
                                                    : "Guardá primero con el interruptor encendido"
                                            }
                                            onClick={() => {
                                                setGenerando(true);
                                                api.generarRespaldoAhora()
                                                    .then((r) => {
                                                        setMensaje({ texto: `Copia guardada: ${r.archivo}`, tipo: "ok" });
                                                        cargarRespaldos();
                                                    })
                                                    .catch((err) =>
                                                        setMensaje({
                                                            texto: err instanceof ApiError ? err.message : "No se pudo generar la copia",
                                                            tipo: "error",
                                                        })
                                                    )
                                                    .finally(() => setGenerando(false));
                                            }}
                                        >
                                            {generando ? "Generando…" : "Generar una copia ahora"}
                                        </button>
                                    </div>
                                )}
                            </Tarjeta>
                        </div>
                    </Seccion>
                )}

                {/* ========================== API DE CÉDULAS ========================== */}
                {pestaña === "cedulas" && (
                    <ApiCedulas estado={estadoCedulas} onEstado={setEstadoCedulas} onMensaje={setMensaje} />
                )}

                {/* ============================== ACCIONES ============================= */}
                {pestaña === "acciones" && (
                    <AdminActions onReinicioConfirmado={onReinicioConfirmado} onRespaldoRestaurado={onRespaldoRestaurado} />
                )}
            </div>

            {cambios.length > 0 && (
                <div className="conf-guardar" role="region" aria-label="Cambios sin guardar">
                    <p>
                        <strong>
                            {cambios.length} {cambios.length === 1 ? "cambio sin guardar" : "cambios sin guardar"}
                        </strong>
                        <span className="conf-guardar-lista">: {cambios.map((c) => c.etiqueta.toLowerCase()).join(", ")}</span>
                    </p>
                    <div className="conf-guardar-botones">
                        <button type="button" className="btn-mini btn-mini--suave" onClick={descartar} disabled={saving}>
                            Descartar
                        </button>
                        <button type="button" className="portal-btn" onClick={pedirGuardar} disabled={saving}>
                            {saving ? "Guardando…" : "Guardar cambios"}
                        </button>
                    </div>
                </div>
            )}

            <Toast mensaje={mensaje} onCerrar={() => setMensaje(null)} />

            <ConfirmDialog
                abierto={confirmAbierto}
                titulo="Se van a aplicar estos cambios a la configuración:"
                cambios={cambios}
                textoConfirmar="Sí, guardar"
                onConfirmar={() => void aplicarCambios()}
                onCancelar={() => setConfirmAbierto(false)}
            />
        </section>
    );
}
