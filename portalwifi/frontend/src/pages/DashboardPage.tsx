import { useCallback, useEffect, useState } from "react";
import { useAuth } from "../context/AuthContext";
import { useSessionSocket } from "../hooks/useSessionSocket";
import { api, ApiError } from "../api/client";
import type {
    ClienteBloqueado,
    ClienteConectado,
    ClienteExclusivo,
    ClienteHistorial,
    EquipoRecordado,
    CampanaDatos,
    ParametroPendiente,
    SettingsResponse,
    StatusResponse,
} from "../api/types";
import { Header } from "../components/Header";
import { Sidebar, esVista, etiquetaDeVista, type VistaId } from "../components/Sidebar";
import { StatsGrid } from "../components/StatsGrid";
import { ConnectedDevices, tieneSesion } from "../components/ConnectedDevices";
import type { VistaRed } from "../components/TarjetaRed";
import { ConnectionHistory } from "../components/ConnectionHistory";
import { BlockedClients } from "../components/BlockedClients";
import { ExclusiveClients } from "../components/ExclusiveClients";
import { ConfiguracionPage } from "../components/ConfiguracionPage";
import { LogsPage } from "../components/LogsPage";
import { EstadisticasPage } from "../components/EstadisticasPage";
import { PromoPage } from "../components/PromoPage";
import { NotificacionesPage } from "../components/NotificacionesPage";
import { RegisteredClients } from "../components/RegisteredClients";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { PromptDialog, type CampoNumerico, type OpcionSelector } from "../components/PromptDialog";
import { etiquetaEquipo } from "../utils/equipos";
import { textoAnchoDeBanda } from "../utils/velocidad";
import { Toast, type MensajeToast } from "../components/Toast";

const REFRESH_INTERVAL_MS = 2_000;

// Estado de la ventana emergente que esté abierta en cada momento. "mac" +
// "etiqueta" alcanzan para bloquear/ancho de banda sin importar si el
// cliente viene de "Conectados" o de "Historial" — ambas vistas alimentan
// estos mismos diálogos.
type Dialogo =
    | { tipo: "ninguno" }
    // `equipos` son todos los que se le recuerdan a esa persona, del más
    // reciente al más viejo. Con más de uno, el diálogo deja elegir cuál se
    // bloquea: bloquear siempre el último dejaría entrar a quien tiene otro.
    // `mac` es el que viene marcado por defecto (el de la última conexión).
    | {
          tipo: "bloquear";
          mac: string;
          equipos: EquipoRecordado[];
          etiqueta: string;
          minutosActuales: number;
      }
    | { tipo: "liberar"; cliente: ClienteBloqueado }
    // mac null = la persona todavía no tiene ningún equipo. El mismo diálogo
    // sirve para los dos casos: con equipo se aplica ahora, sin equipo queda
    // preparado por cédula y se aplica solo en su próxima conexión.
    | {
          tipo: "ancho";
          mac: string | null;
          cedula: string;
          etiqueta: string;
          hostname: string | null;
          down: number;
          up: number;
      }
    | { tipo: "restablecerAncho"; cliente: ClienteExclusivo }
    | { tipo: "restablecerTiempo"; cliente: ClienteExclusivo }
    | {
          tipo: "sesion";
          // null cuando no hay una sesión activa sobre la que actuar: ahí el
          // tiempo queda preparado por cédula, igual que el ancho de banda.
          mac: string | null;
          cedula: string;
          etiqueta: string;
          minutosActuales: number;
          tiempoFijo: boolean;
      };

export function DashboardPage() {
    const { user, logout } = useAuth();
    const socket = useSessionSocket();

    // La pantalla actual va en la dirección (#configuracion, #estadisticas…):
    // así F5 deja al administrador donde estaba, y el botón Atrás del
    // navegador vuelve a la pantalla anterior (1.15.0). Antes F5 lo devolvía
    // siempre a Dispositivos conectados.
    const [vista, setVistaEstado] = useState<VistaId>(() => {
        const h = window.location.hash.slice(1);
        return esVista(h) ? h : "conectados";
    });
    const setVista = useCallback((v: VistaId): void => {
        setVistaEstado(v);
        if (window.location.hash.slice(1) !== v) window.location.hash = v;
    }, []);
    useEffect(() => {
        const alCambiar = (): void => {
            const h = window.location.hash.slice(1);
            if (esVista(h)) setVistaEstado(h);
        };
        window.addEventListener("hashchange", alCambiar);
        return () => window.removeEventListener("hashchange", alCambiar);
    }, []);

    // "Actualizar" de la barra: vuelve a pedir los datos generales y, con la
    // clave, vuelve a montar la pantalla actual para que pida los suyos. No
    // cambia de pantalla (para eso existía el F5, que sacaba de ella).
    const [recarga, setRecarga] = useState(0);
    const [actualizando, setActualizando] = useState(false);
    const [actualizadoEn, setActualizadoEn] = useState<number | null>(null);
    const [dialogo, setDialogo] = useState<Dialogo>({ tipo: "ninguno" });
    const [mensaje, setMensaje] = useState<MensajeToast | null>(null);

    const [status, setStatus] = useState<StatusResponse | null>(null);
    const [settings, setSettings] = useState<SettingsResponse | null>(null);
    const [conectados, setConectados] = useState<ClienteConectado[]>([]);
    // Qué se mira en la tarjeta de la red (y en la tabla de conectados). Se
    // recuerda en el navegador: es una preferencia de quien usa el panel.
    const [vistaRed, setVistaRed] = useState<VistaRed>(() => {
        try {
            const v = localStorage.getItem("portalwifi.vistaRed");
            return v === "conectados" || v === "sin_sesion" || v === "navegando" ? v : "navegando";
        } catch {
            return "navegando";
        }
    });
    const cambiarVistaRed = (v: VistaRed): void => {
        setVistaRed(v);
        try {
            localStorage.setItem("portalwifi.vistaRed", v);
        } catch {
            /* sin almacenamiento: se recuerda solo mientras la página esté abierta */
        }
    };
    const [historial, setHistorial] = useState<ClienteHistorial[]>([]);
    const [bloqueados, setBloqueados] = useState<ClienteBloqueado[]>([]);
    const [exclusivos, setExclusivos] = useState<ClienteExclusivo[]>([]);
    const [pendientes, setPendientes] = useState<Map<string, ParametroPendiente>>(new Map());
    const [campana, setCampana] = useState<CampanaDatos | null>(null);
    const [cargando, setCargando] = useState(true);

    // allSettled y no all: si una sola consulta falla (por ejemplo UniFi caído),
    // el resto de la pantalla tiene que seguir mostrando datos en vez de
    // quedarse vacía.
    const refresh = useCallback(async (ahora = false): Promise<void> => {
        const [statusRes, conectadosRes, historialRes, bloqueadosRes, exclusivosRes, pendientesRes] =
            await Promise.allSettled([
                api.status(ahora),
                api.connected(),
                api.history(),
                api.blocked(),
                api.exclusive(),
                api.pending(),
            ]);

        if (statusRes.status === "fulfilled") setStatus(statusRes.value);
        if (conectadosRes.status === "fulfilled") setConectados(conectadosRes.value.clientes);
        if (historialRes.status === "fulfilled") setHistorial(historialRes.value.clientes);
        if (bloqueadosRes.status === "fulfilled") setBloqueados(bloqueadosRes.value.bloqueados);
        if (exclusivosRes.status === "fulfilled") setExclusivos(exclusivosRes.value.exclusivos);
        if (pendientesRes.status === "fulfilled") {
            setPendientes(new Map(pendientesRes.value.pendientes.map((p) => [p.cedula, p])));
        }

        const fallos = [statusRes, conectadosRes, historialRes, bloqueadosRes, exclusivosRes, pendientesRes].filter(
            (r) => r.status === "rejected"
        );
        if (fallos.length > 0) {
            const primero = fallos[0] as PromiseRejectedResult;
            setMensaje({
                texto:
                    primero.reason instanceof ApiError
                        ? primero.reason.message
                        : "Parte de la información no se pudo actualizar",
                tipo: "error",
            });
        }

        setCargando(false);
        setActualizadoEn(Date.now());
    }, []);

    async function actualizarTodo(): Promise<void> {
        setActualizando(true);
        try {
            await Promise.all([
                refresh(true),
                api.notifications()
                    .then(setCampana)
                    .catch(() => undefined),
                api.getSettings()
                    .then(setSettings)
                    .catch(() => undefined),
            ]);
            setRecarga((n) => n + 1);
        } finally {
            setActualizando(false);
        }
    }

    // Los avisos de la campanita no entran en el refresco de 2 segundos: se
    // miran cada 20 segundos (antes, cada minuto). Una alerta grave tiene que
    // verse pronto, pero no hace falta pedirla 30 veces por minuto.
    const cargarNotificaciones = useCallback((): void => {
        api.notifications()
            .then(setCampana)
            .catch(() => undefined);
    }, []);
    useEffect(() => {
        cargarNotificaciones();
        const interval = setInterval(cargarNotificaciones, 20_000);
        return () => clearInterval(interval);
    }, [cargarNotificaciones]);

    useEffect(() => {
        api.getSettings().then(setSettings).catch(() => setSettings(null));
        void refresh();
        const interval = setInterval(() => void refresh(), REFRESH_INTERVAL_MS);
        return () => clearInterval(interval);
    }, [refresh]);

    useEffect(() => {
        if (socket.activeSessions !== null) void refresh();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [socket.activeSessions]);

    async function ejecutar(accion: () => Promise<string>): Promise<void> {
        setDialogo({ tipo: "ninguno" });
        setMensaje(null);
        try {
            setMensaje({ texto: await accion(), tipo: "ok" });
            await refresh();
        } catch (err) {
            setMensaje({ texto: err instanceof ApiError ? err.message : "La acción falló", tipo: "error" });
        }
    }

    async function handleSaveSettings(next: Partial<SettingsResponse>): Promise<void> {
        setSettings(await api.updateSettings(next));
    }

    const velocidadPredeterminada = {
        down: settings?.default_down_mbps ?? 0,
        up: settings?.default_up_mbps ?? 0,
    };

    function etiquetaDe(c: ClienteConectado): string {
        return c.nombre ?? c.cedula ?? c.dispositivo;
    }

    function etiquetaDeHistorial(c: ClienteHistorial): string {
        return c.nombre ?? c.cedula;
    }

    const minutosPorDefecto = Math.round((settings?.session_duration_seconds ?? 1800) / 60);

    // Lo que UniFi ve conectado ahora, para que las otras listas puedan decir
    // "Conectado" en vez de mostrar la fecha de la última conexión.
    const macsConectadas = new Set(conectados.map((c) => c.mac));
    const macsBloqueadas = new Set(bloqueados.map((b) => b.mac_address));

    // Con qué número arranca el diálogo de "Tiempo de sesión": el valor
    // ESTABLECIDO, no el que va quedando. Si el administrador nunca lo tocó,
    // el establecido es la duración por defecto del sistema.
    function minutosDeSesion(c: { minutosAsignados: number | null }): number {
        return c.minutosAsignados ?? minutosPorDefecto;
    }

    // --- Campos de los diálogos según lo que se esté pidiendo ---
    const camposBloqueo: CampoNumerico[] =
        dialogo.tipo === "bloquear"
            ? [
                  {
                      clave: "minutos",
                      etiqueta: "Minutos de bloqueo",
                      ayuda: "Dejá 0 para bloquear de por vida.",
                      valorInicial: dialogo.minutosActuales,
                      min: 0,
                      max: 525600,
                  },
              ]
            : [];

    // Con varios equipos recordados hay que decir cuál se bloquea. Viene
    // marcado el de la última conexión, que es el caso corriente.
    const selectorEquipo: OpcionSelector | undefined =
        dialogo.tipo === "bloquear"
            ? {
                  etiqueta: "Equipo a bloquear",
                  ayuda: "El bloqueo es de ese equipo. Si tiene otro recordado, con ese puede seguir entrando.",
                  opciones: dialogo.equipos.map((e) => ({ valor: e.mac, texto: etiquetaEquipo(e) })),
                  valorInicial: dialogo.mac,
              }
            : undefined;

    const camposAncho: CampoNumerico[] =
        dialogo.tipo === "ancho"
            ? [
                  {
                      clave: "down",
                      etiqueta: "Bajada (Mbps)",
                      ayuda: "0 = sin límite",
                      valorInicial: dialogo.down,
                      min: 0,
                      max: 10000,
                      vacioInicial: true,
                  },
                  {
                      clave: "up",
                      etiqueta: "Subida (Mbps)",
                      ayuda: "0 = sin límite",
                      valorInicial: dialogo.up,
                      min: 0,
                      max: 10000,
                      vacioInicial: true,
                  },
              ]
            : [];

    const camposSesion: CampoNumerico[] =
        dialogo.tipo === "sesion"
            ? [
                  {
                      clave: "minutos",
                      etiqueta: "Minutos hasta que venza",
                      ayuda: "Contados desde ahora (no desde que se conectó). Dejá 0 para que no venza nunca.",
                      valorInicial: dialogo.minutosActuales,
                      min: 0,
                      max: 525600,
                  },
              ]
            : [];

    return (
        <div className="app-shell">
            <Sidebar
                vista={vista}
                onCambiarVista={setVista}
                conteos={{
                    conectados: conectados.length,
                    bloqueados: bloqueados.length,
                    exclusivos: exclusivos.length,
                    notificaciones: campana ? campana.sinVer + campana.abiertas : 0,
                    graves: campana?.abiertas ?? 0,
                }}
            />

            <div className="app-main">
                <Header
                    user={user}
                    onLogout={logout}
                    wsConnected={socket.connected}
                    servicios={status?.servicios}
                    titulo={etiquetaDeVista(vista)}
                    actualizando={actualizando}
                    actualizadoEn={actualizadoEn}
                    onActualizar={() => void actualizarTodo()}
                    onIrAPuntosDeAcceso={() => {
                        try {
                            localStorage.setItem("portalwifi.configuracion.pestana", "aps");
                        } catch {
                            /* sin almacenamiento: abre en la última pestaña */
                        }
                        setVista("configuracion");
                        setRecarga((n) => n + 1);
                    }}
                    campana={campana}
                    onCambioNotificaciones={cargarNotificaciones}
                    onVerNotificaciones={() => setVista("notificaciones")}
                />

                <main className="contenido" key={recarga}>
                    {status?.cedula_api?.caida && (
                        <div className="alerta-banner">
                            <strong>Servicio de nombres caído.</strong> La API de cédulas no responde desde hace{" "}
                            {status.cedula_api.fallosConsecutivos} intentos. Los clientes se siguen conectando
                            normalmente; sus nombres se completarán solos cuando el servicio vuelva.{" "}
                            <button
                                type="button"
                                className="enlace-boton"
                                onClick={() => {
                                    try {
                                        localStorage.setItem("portalwifi.configuracion.pestana", "cedulas");
                                    } catch {
                                        /* sin almacenamiento: abre en la última pestaña */
                                    }
                                    setVista("configuracion");
                                    setRecarga((n) => n + 1);
                                }}
                            >
                                Comprobar ahora
                            </button>
                        </div>
                    )}

                    <Toast mensaje={mensaje} onCerrar={() => setMensaje(null)} />

                    {vista === "conectados" && (
                        <StatsGrid
                            // Manda el sondeo (status), no el WebSocket: status se refresca cada
                            // 2s contra UniFi, mientras que el WebSocket solo avisa al registrarse,
                            // reconectarse o vencer una sesión — nunca cuando un cliente
                            // simplemente se va de la red, así que el número se quedaba pegado.
                            // El WebSocket igual sirve: dispara un refresh inmediato (ver arriba),
                            // así que registrarse sigue actualizando la barra al instante.
                            // Los tres números salen de la misma lista que la tabla de abajo,
                            // que llega en el mismo sondeo que status: así nunca se contradicen.
                            // Antes de la primera respuesta, no hay datos (se muestra "–").
                            red={
                                status || conectados.length > 0
                                    ? {
                                          conectados: conectados.length,
                                          navegando: conectados.filter(tieneSesion).length,
                                          sinSesion: conectados.filter((c) => !tieneSesion(c)).length,
                                      }
                                    : null
                            }
                            vistaRed={vistaRed}
                            onVistaRed={cambiarVistaRed}
                            totalRegisteredClients={status?.total_registered_clients ?? 0}
                            uptimeSeconds={status?.uptime_seconds ?? 0}
                        />
                    )}

                    {vista === "conectados" && (
                        <ConnectedDevices
                            clientes={conectados}
                            vista={vistaRed}
                            onVerTodos={() => cambiarVistaRed("conectados")}
                            cargando={cargando}
                            velocidadPredeterminada={velocidadPredeterminada}
                            macsBloqueadas={macsBloqueadas}
                            onBloquear={(c) =>
                                setDialogo({
                                    tipo: "bloquear",
                                    mac: c.mac,
                                    equipos: [{ mac: c.mac, dispositivo: c.dispositivo }],
                                    etiqueta: etiquetaDe(c),
                                    minutosActuales: 60,
                                })
                            }
                            // Acá siempre hay equipo (es la lista de conectados),
                            // así que el diálogo va a aplicar en el momento. La
                            // cédula puede venir vacía si UniFi ve un equipo que
                            // nunca pasó por el portal.
                            onAnchoDeBanda={(c) =>
                                setDialogo({
                                    tipo: "ancho",
                                    mac: c.mac,
                                    cedula: c.cedula ?? "",
                                    etiqueta: etiquetaDe(c),
                                    hostname: c.dispositivo,
                                    down: c.anchoDeBanda?.down ?? 0,
                                    up: c.anchoDeBanda?.up ?? 0,
                                })
                            }
                            onExtenderSesion={(c) =>
                                setDialogo({
                                    tipo: "sesion",
                                    mac: c.mac,
                                    cedula: c.cedula ?? "",
                                    etiqueta: etiquetaDe(c),
                                    minutosActuales: minutosDeSesion(c),
                                    tiempoFijo: c.minutosPersistentes !== null,
                                })
                            }
                        />
                    )}

                    {vista === "historial" && (
                        <ConnectionHistory
                            clientes={historial}
                            cargando={cargando}
                            velocidadPredeterminada={velocidadPredeterminada}
                            minutosPorDefecto={minutosPorDefecto}
                            macsConectadas={macsConectadas}
                            pendientes={pendientes}
                            // Las tres acciones son sobre un DISPOSITIVO: bloquearlo,
                            // ponerle velocidad, extenderle la sesión. Quien está
                            // registrado pero nunca se conectó todavía no tiene
                            // ninguno, así que no hay nada sobre lo que actuar. La
                            // fila igual se muestra, con los botones apagados.
                            onBloquear={(c) =>
                                c.mac &&
                                setDialogo({
                                    tipo: "bloquear",
                                    mac: c.mac,
                                    // Si la lista viniera vacía (historial viejo),
                                    // queda al menos el equipo de la última conexión.
                                    equipos:
                                        c.macs.length > 0
                                            ? c.macs
                                            : [{ mac: c.mac, dispositivo: null }],
                                    etiqueta: etiquetaDeHistorial(c),
                                    minutosActuales: 60,
                                })
                            }
                            // Sin equipo NO se apagan: el mismo diálogo sirve
                            // para los dos casos, y al confirmar se decide si
                            // se aplica ahora o queda preparado por cédula.
                            onAnchoDeBanda={(c) => {
                                const previo = pendientes.get(c.cedula);
                                setDialogo({
                                    tipo: "ancho",
                                    mac: c.mac,
                                    cedula: c.cedula,
                                    etiqueta: etiquetaDeHistorial(c),
                                    hostname: null,
                                    down: c.anchoDeBanda?.down ?? previo?.down_mbps ?? 0,
                                    up: c.anchoDeBanda?.up ?? previo?.up_mbps ?? 0,
                                });
                            }}
                            onExtenderSesion={(c) => {
                                const previo = pendientes.get(c.cedula);
                                // El endpoint de sesión sólo puede actuar sobre
                                // una sesión activa; si no la hay, va por el
                                // camino de "preparado".
                                const conSesion = c.mac !== null && c.estado === "active";
                                setDialogo({
                                    tipo: "sesion",
                                    mac: conSesion ? c.mac : null,
                                    cedula: c.cedula,
                                    etiqueta: etiquetaDeHistorial(c),
                                    minutosActuales:
                                        c.minutosAsignados ?? previo?.minutos ?? minutosPorDefecto,
                                    tiempoFijo: c.minutosPersistentes !== null,
                                });
                            }}
                            onQuitarPendienteAncho={(cedula) =>
                                void ejecutar(async () => {
                                    await api.removePendingBandwidth(cedula);
                                    return "Se quitó la velocidad pendiente.";
                                })
                            }
                            onQuitarPendienteTiempo={(cedula) =>
                                void ejecutar(async () => {
                                    await api.removePendingSession(cedula);
                                    return "Se quitó el tiempo pendiente.";
                                })
                            }
                            onRecargar={() => void refresh()}
                        />
                    )}

                    {vista === "clientes" && <RegisteredClients macsConectadas={macsConectadas} />}

                    {vista === "bloqueados" && (
                        <BlockedClients
                            bloqueados={bloqueados}
                            onCambiarTiempo={(b) =>
                                setDialogo({
                                    tipo: "bloquear",
                                    mac: b.mac_address,
                                    // Acá se está cambiando el tiempo de un bloqueo
                                    // que ya existe, sobre un equipo concreto: no
                                    // hay nada que elegir.
                                    equipos: [{ mac: b.mac_address, dispositivo: b.hostname }],
                                    etiqueta: b.nombre_completo ?? b.cedula ?? b.mac_address,
                                    minutosActuales: b.blocked_until
                                        ? Math.max(1, Math.ceil((new Date(b.blocked_until).getTime() - Date.now()) / 60000))
                                        : 0,
                                })
                            }
                            onLiberar={(b) => setDialogo({ tipo: "liberar", cliente: b })}
                        />
                    )}

                    {vista === "exclusivos" && (
                        <ExclusiveClients
                            exclusivos={exclusivos}
                            velocidadPredeterminada={velocidadPredeterminada}
                            minutosPorDefecto={minutosPorDefecto}
                            macsBloqueadas={macsBloqueadas}
                            macsConectadas={macsConectadas}
                            pendientes={Array.from(pendientes.values())}
                            onRestablecer={(e) => setDialogo({ tipo: "restablecerAncho", cliente: e })}
                            onRestablecerTiempo={(e) => setDialogo({ tipo: "restablecerTiempo", cliente: e })}
                        />
                    )}

                    {vista === "estadisticas" && <EstadisticasPage />}

                    {vista === "logs" && <LogsPage />}

                    {vista === "publicidad" && <PromoPage />}

                    {vista === "notificaciones" && <NotificacionesPage onCambio={cargarNotificaciones} />}

                    {vista === "configuracion" && (
                        <ConfiguracionPage
                            settings={settings}
                            onSave={handleSaveSettings}
                            onReinicioConfirmado={() => setConectados([])}
                            onRespaldoRestaurado={() => {
                                void api.getSettings().then(setSettings).catch(() => undefined);
                            }}
                        />
                    )}
                </main>
            </div>

            <ConfirmDialog
                abierto={dialogo.tipo === "liberar"}
                titulo="Se va a liberar este cliente."
                descripcion="Va a poder conectarse al WiFi de nuevo inmediatamente."
                cambios={
                    dialogo.tipo === "liberar"
                        ? [
                              {
                                  etiqueta: dialogo.cliente.nombre_completo ?? dialogo.cliente.mac_address,
                                  antes: "Bloqueado",
                                  despues: "Liberado",
                              },
                          ]
                        : []
                }
                textoConfirmar="Sí, liberar"
                onConfirmar={() =>
                    dialogo.tipo === "liberar" &&
                    void ejecutar(async () => {
                        await api.unblock(dialogo.cliente.mac_address);
                        return "Cliente liberado.";
                    })
                }
                onCancelar={() => setDialogo({ tipo: "ninguno" })}
            />

            <ConfirmDialog
                abierto={dialogo.tipo === "restablecerAncho"}
                titulo="Se va a restablecer la velocidad predeterminada."
                descripcion="El cliente sale de la lista de exclusivos y vuelve a la velocidad normal del resto."
                cambios={
                    dialogo.tipo === "restablecerAncho"
                        ? [
                              {
                                  etiqueta: dialogo.cliente.nombre_completo ?? dialogo.cliente.mac_address,
                                  antes: `${dialogo.cliente.down_mbps ?? 0}/${dialogo.cliente.up_mbps ?? 0} Mbps`,
                                  despues: "Velocidad predeterminada",
                              },
                          ]
                        : []
                }
                textoConfirmar="Sí, restablecer"
                onConfirmar={() =>
                    dialogo.tipo === "restablecerAncho" &&
                    void ejecutar(async () => {
                        await api.removeBandwidth(dialogo.cliente.mac_address);
                        return "El cliente volvió a la velocidad predeterminada.";
                    })
                }
                onCancelar={() => setDialogo({ tipo: "ninguno" })}
            />

            <ConfirmDialog
                abierto={dialogo.tipo === "restablecerTiempo"}
                titulo="Se va a restablecer el tiempo de sesión predeterminado."
                descripcion="El cliente sale de la lista de exclusivos por tiempo y su sesión vuelve a durar lo que dura la de todos, contada desde ahora."
                cambios={
                    dialogo.tipo === "restablecerTiempo"
                        ? [
                              {
                                  etiqueta: dialogo.cliente.nombre_completo ?? dialogo.cliente.mac_address,
                                  antes:
                                      dialogo.cliente.minutos_asignados === 0
                                          ? "Sin límite"
                                          : `${dialogo.cliente.minutos_asignados} min`,
                                  despues: `${minutosPorDefecto} min`,
                              },
                          ]
                        : []
                }
                textoConfirmar="Sí, restablecer"
                onConfirmar={() =>
                    dialogo.tipo === "restablecerTiempo" &&
                    void ejecutar(async () => {
                        await api.resetSession(dialogo.cliente.mac_address);
                        return "El cliente volvió al tiempo de sesión predeterminado.";
                    })
                }
                onCancelar={() => setDialogo({ tipo: "ninguno" })}
            />

            <PromptDialog
                abierto={dialogo.tipo === "bloquear"}
                titulo={dialogo.tipo === "bloquear" ? `Bloquear a ${dialogo.etiqueta}` : ""}
                descripcion="Mientras esté bloqueado puede seguir viendo la red WiFi, pero el portal le va a mostrar que está bloqueado y nunca le va a dar acceso a internet."
                campos={camposBloqueo}
                selector={selectorEquipo}
                textoConfirmar="Bloquear"
                onConfirmar={(v, _interruptor, elegido) =>
                    dialogo.tipo === "bloquear" &&
                    void ejecutar(async () => {
                        const minutos = v.minutos ?? 0;
                        // El equipo elegido en el desplegable; con uno solo, ese.
                        const mac = elegido || dialogo.mac;
                        const equipo = dialogo.equipos.find((e) => e.mac === mac);
                        const yaBloqueado = bloqueados.some((b) => b.mac_address === mac);
                        if (yaBloqueado) {
                            await api.changeBlockTime(mac, minutos);
                        } else {
                            await api.block(mac, minutos, equipo?.dispositivo ?? undefined);
                        }
                        const quien =
                            dialogo.equipos.length > 1
                                ? `${dialogo.etiqueta} (${etiquetaEquipo(equipo ?? { mac, dispositivo: null })})`
                                : dialogo.etiqueta;
                        return minutos === 0
                            ? `${quien} quedó bloqueado de por vida.`
                            : `${quien} quedó bloqueado por ${minutos} minutos.`;
                    })
                }
                onCancelar={() => setDialogo({ tipo: "ninguno" })}
            />

            <PromptDialog
                abierto={dialogo.tipo === "ancho"}
                titulo={dialogo.tipo === "ancho" ? `Ancho de banda de ${dialogo.etiqueta}` : ""}
                descripcion={
                    dialogo.tipo === "ancho" && !dialogo.mac
                        ? "Todavía no tiene ningún equipo: queda preparado y se le aplica solo en cuanto se conecte, con el equipo que sea."
                        : "Al asignar una velocidad propia, el cliente pasa a la lista de exclusivos."
                }
                campos={camposAncho}
                textoConfirmar={dialogo.tipo === "ancho" && !dialogo.mac ? "Dejar preparado" : "Aplicar velocidad"}
                onConfirmar={(v) =>
                    dialogo.tipo === "ancho" &&
                    void ejecutar(async () => {
                        const texto = textoAnchoDeBanda(v.down, v.up);
                        // Con equipo se aplica ahora; sin equipo queda guardado
                        // contra la cédula y lo recoge su próxima conexión.
                        if (dialogo.mac) {
                            await api.setBandwidth(dialogo.mac, v.down ?? 0, v.up ?? 0, dialogo.hostname ?? undefined);
                            return `${dialogo.etiqueta} ahora tiene ${texto}.`;
                        }
                        await api.setPendingBandwidth(dialogo.cedula, v.down ?? 0, v.up ?? 0);
                        return `Cuando ${dialogo.etiqueta} se conecte, va a tener ${texto}.`;
                    })
                }
                onCancelar={() => setDialogo({ tipo: "ninguno" })}
            />

            <PromptDialog
                abierto={dialogo.tipo === "sesion"}
                titulo={dialogo.tipo === "sesion" ? `Tiempo de sesión de ${dialogo.etiqueta}` : ""}
                descripcion={
                    dialogo.tipo === "sesion" && !dialogo.mac
                        ? "No tiene una sesión activa ahora: queda preparado y se le aplica solo en su próxima conexión."
                        : "El tiempo se cuenta desde este momento, no desde que se conectó originalmente."
                }
                campos={camposSesion}
                interruptor={{
                    etiqueta: "Mantener este tiempo en cada conexión",
                    // Con 0 es donde más hace falta: la sesión sin vencimiento
                    // se cierra cuando la persona se va de la red, así que sin
                    // esto volvería con los minutos normales y habría que
                    // devolverle el acceso ilimitado cada vez que sale.
                    ayuda: "Cada vez que este dispositivo se conecte va a recibir estos minutos en vez de la duración normal, y queda fijo en la lista de exclusivos. Con 0, recupera su acceso sin vencimiento cada vez que vuelve.",
                    valorInicial: dialogo.tipo === "sesion" ? dialogo.tiempoFijo : false,
                }}
                textoConfirmar="Aplicar"
                onConfirmar={(v, tiempoFijo) =>
                    dialogo.tipo === "sesion" &&
                    void ejecutar(async () => {
                        const minutos = v.minutos ?? 0;

                        // Sin sesión activa no hay nada que extender: se deja
                        // preparado contra la cédula, igual que el ancho de
                        // banda, y su próxima conexión lo recoge.
                        if (!dialogo.mac) {
                            await api.setPendingSession(dialogo.cedula, minutos);
                            return minutos === 0
                                ? `Cuando ${dialogo.etiqueta} se conecte, su sesión no va a vencer.`
                                : `Cuando ${dialogo.etiqueta} se conecte, va a tener ${minutos} minutos.`;
                        }

                        await api.extendSession(dialogo.mac, minutos, tiempoFijo);
                        if (minutos === 0) {
                            return tiempoFijo
                                ? `${dialogo.etiqueta} queda sin límite en cada conexión.`
                                : `La sesión de ${dialogo.etiqueta} ya no vence.`;
                        }
                        return tiempoFijo
                            ? `${dialogo.etiqueta} va a recibir ${minutos} minutos en cada conexión.`
                            : `A ${dialogo.etiqueta} le quedan ${minutos} minutos de sesión.`;
                    })
                }
                onCancelar={() => setDialogo({ tipo: "ninguno" })}
            />

        </div>
    );
}
