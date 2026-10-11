import { useEffect, useState } from "react";
import type { EstadoCedulaApi, PruebaCedula } from "../api/types";
import { api, ApiError } from "../api/client";
import { Seccion, Tarjeta } from "./informe";
import { PasswordConfirmDialog } from "./PasswordConfirmDialog";
import type { CambioPendiente } from "./ConfirmDialog";
import type { MensajeToast } from "./Toast";

// PESTAÑA "API DE CÉDULAS" (1.28.0)
//
// El servicio que completa el nombre de cada cliente a partir de su cédula.
// Misma forma que el resto de Configuración: una pregunta, una frase que dice
// cómo está, y dos tarjetas. A la izquierda el estado y "Comprobar ahora"; a la
// derecha las credenciales, que se guardan con su propio botón (no con la
// barra de cambios) porque antes de guardarlas se prueban contra la API.
//
// El token completo nunca llega al panel: se ven sus últimos 4 caracteres.

interface Props {
    estado: EstadoCedulaApi | null;
    onEstado: (e: EstadoCedulaApi) => void;
    onMensaje: (m: MensajeToast) => void;
}

const TEXTO_RESULTADO: Record<PruebaCedula["resultado"], string> = {
    funciona: "Funciona",
    credenciales_invalidas: "Credenciales rechazadas",
    no_responde: "No respondió",
    error: "Error",
};

function fecha(iso: string | null): string {
    if (!iso) return "—";
    return new Date(iso).toLocaleString("es-VE", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

function enmascarar(final: string): string {
    return final ? `••••${final}` : "sin token";
}

export function ApiCedulas({ estado, onEstado, onMensaje }: Props) {
    const [comprobando, setComprobando] = useState(false);
    const [appId, setAppId] = useState("");
    const [token, setToken] = useState("");
    const [confirmar, setConfirmar] = useState(false);
    const [guardando, setGuardando] = useState(false);
    // La API no contestó al probar las credenciales nuevas: se ofrece guardarlas igual.
    const [sinRespuesta, setSinRespuesta] = useState<string | null>(null);

    useEffect(() => {
        if (estado) setAppId(estado.appId);
    }, [estado?.appId]); // eslint-disable-line react-hooks/exhaustive-deps

    const cambioAppId = estado !== null && appId.trim() !== estado.appId;
    const cambioToken = token.trim().length > 0;
    const hayCambios = (cambioAppId || cambioToken) && appId.trim().length > 0;

    function comprobar(): void {
        setComprobando(true);
        api.comprobarCedulaApi()
            .then(({ prueba, estado: nuevo }) => {
                onEstado(nuevo);
                onMensaje(
                    prueba.resultado === "funciona"
                        ? { texto: `La API de cédulas funciona (respondió en ${prueba.ms} ms).`, tipo: "ok" }
                        : {
                              texto: `La API de cédulas no anda: ${TEXTO_RESULTADO[prueba.resultado].toLowerCase()}${
                                  prueba.motivo ? ` (${prueba.motivo})` : ""
                              }.`,
                              tipo: "error",
                          }
                );
            })
            .catch((err) =>
                onMensaje({ texto: err instanceof ApiError ? err.message : "No se pudo comprobar", tipo: "error" })
            )
            .finally(() => setComprobando(false));
    }

    function guardar(forzar: boolean): void {
        setGuardando(true);
        setSinRespuesta(null);
        api.guardarCredencialesCedula({ appId: appId.trim(), token: token.trim() || undefined, forzar })
            .then(({ prueba, estado: nuevo }) => {
                onEstado(nuevo);
                setToken("");
                onMensaje({
                    texto:
                        prueba.resultado === "funciona"
                            ? "Credenciales guardadas y comprobadas: la API responde."
                            : "Credenciales guardadas sin comprobar: la API no contestó.",
                    tipo: "ok",
                });
            })
            .catch((err) => {
                if (err instanceof ApiError && err.detalles?.puedeForzar) {
                    setSinRespuesta(err.message);
                    return;
                }
                onMensaje({ texto: err instanceof ApiError ? err.message : "No se pudieron guardar", tipo: "error" });
            })
            .finally(() => setGuardando(false));
    }

    const cambios: CambioPendiente[] = [];
    if (estado && cambioAppId) cambios.push({ etiqueta: "App ID", antes: estado.appId || "—", despues: appId.trim() });
    if (estado && cambioToken)
        cambios.push({ etiqueta: "Token", antes: enmascarar(estado.tokenFinal), despues: enmascarar(token.trim().slice(-4)) });

    let pastilla = <span className="niv-etiqueta niv-etiqueta--rutina">Consultando…</span>;
    let lectura = <>Consultando el estado del servicio…</>;
    if (estado) {
        if (!estado.configurada) {
            pastilla = <span className="niv-etiqueta niv-etiqueta--rutina">Sin configurar</span>;
            lectura = <>Faltan el App ID y el token: sin ellos, los nombres no se completan solos.</>;
        } else if (estado.caida) {
            pastilla = <span className="niv-etiqueta niv-etiqueta--grave">Caída</span>;
            lectura = (
                <>
                    La API <strong>no está respondiendo</strong>. Los clientes se conectan igual; sus nombres se
                    completan cuando vuelva.
                </>
            );
        } else {
            pastilla = <span className="niv-etiqueta niv-etiqueta--bien">Funcionando</span>;
            lectura = (
                <>
                    La API <strong>funciona</strong>.{" "}
                    {estado.pendientes > 0 ? (
                        <>
                            Hay <strong>{estado.pendientes}</strong> {estado.pendientes === 1 ? "nombre" : "nombres"} por
                            completar
                        </>
                    ) : (
                        <>No hay nombres por completar</>
                    )}
                    {estado.pidenNombre > 0 && (
                        <>
                            {" "}
                            y <strong>{estado.pidenNombre}</strong>{" "}
                            {estado.pidenNombre === 1 ? "cliente escribe" : "clientes escriben"} el suyo en el portal
                        </>
                    )}
                    .
                </>
            );
        }
    }

    return (
        <Seccion titulo="¿Se están completando los nombres?" lectura={lectura}>
            <div className="est-fila est-fila--1-1">
                <Tarjeta
                    titulo="Estado del servicio"
                    bajada="Completa los nombres cada 30 minutos."
                    accion={pastilla}
                >
                    <ul className="est-lista">
                        <li>
                            <span>Última comprobación</span>
                            <strong>
                                {estado?.ultimaComprobacion
                                    ? `${fecha(estado.ultimaComprobacion.at)} · ${TEXTO_RESULTADO[estado.ultimaComprobacion.resultado]}${
                                          estado.ultimaComprobacion.resultado === "funciona"
                                              ? ` (${estado.ultimaComprobacion.ms} ms)`
                                              : ""
                                      }`
                                    : "Todavía ninguna"}
                            </strong>
                        </li>
                        <li>
                            <span>Último ciclo automático</span>
                            <strong>{fecha(estado?.ultimaEjecucion ?? null)}</strong>
                        </li>
                        <li>
                            <span>Último fallo</span>
                            <strong>{estado?.ultimoMotivoFallo ?? "Ninguno"}</strong>
                        </li>
                        <li>
                            <span>Nombres por completar</span>
                            <strong>{estado ? estado.pendientes.toLocaleString("es-VE") : "—"}</strong>
                        </li>
                        <li>
                            <span>Escriben su nombre en el portal</span>
                            <strong>{estado ? estado.pidenNombre.toLocaleString("es-VE") : "—"}</strong>
                        </li>
                    </ul>
                    <div className="cedula-acciones">
                        <button
                            type="button"
                            className="btn-mini"
                            disabled={comprobando || !estado?.configurada}
                            title={estado?.configurada ? "Prueba la API en este momento" : "Cargá primero las credenciales"}
                            onClick={comprobar}
                        >
                            {comprobando ? "Comprobando…" : "Comprobar ahora"}
                        </button>
                    </div>
                    <p className="est-nota">
                        Cada cédula se consulta 2 veces como máximo. Si no aparece, el portal le pide el nombre al cliente y
                        no se vuelve a consultar.
                    </p>
                </Tarjeta>

                <Tarjeta titulo="Credenciales" bajada="Las de la cuenta de la empresa en cedula.com.ve.">
                    <div className="conf-campo">
                        <div className="conf-campo-info">
                            <p className="conf-campo-titulo">App ID</p>
                        </div>
                        <div className="conf-campo-control">
                            <input
                                className={`input-ajuste conf-input-ancho ${cambioAppId ? "conf-input--cambiado" : ""}`}
                                type="text"
                                inputMode="numeric"
                                maxLength={64}
                                value={appId}
                                onChange={(e) => setAppId(e.target.value)}
                                aria-label="App ID"
                            />
                        </div>
                    </div>
                    <div className="conf-campo">
                        <div className="conf-campo-info">
                            <p className="conf-campo-titulo">Token</p>
                            <div className="conf-campo-ayuda">Vacío: se queda el actual.</div>
                        </div>
                        <div className="conf-campo-control">
                            <input
                                className={`input-ajuste conf-input-ancho ${cambioToken ? "conf-input--cambiado" : ""}`}
                                type="password"
                                autoComplete="new-password"
                                maxLength={256}
                                value={token}
                                placeholder={estado ? enmascarar(estado.tokenFinal) : ""}
                                onChange={(e) => setToken(e.target.value)}
                                aria-label="Token"
                            />
                        </div>
                    </div>
                    <p className="est-nota">
                        {estado?.origen === "panel"
                            ? "Guardadas desde el panel."
                            : "Tomadas del archivo .env del servidor. Al guardarlas acá, mandan las del panel."}{" "}
                        Antes de guardarlas se prueban: si la API las rechaza, no se guardan.
                    </p>
                    {sinRespuesta && (
                        <p className="conf-aviso">
                            {sinRespuesta}{" "}
                            <button type="button" className="enlace-boton" onClick={() => guardar(true)} disabled={guardando}>
                                Guardar igual
                            </button>
                        </p>
                    )}
                    <div className="cedula-acciones">
                        <button
                            type="button"
                            className="portal-btn"
                            disabled={!hayCambios || guardando}
                            onClick={() => setConfirmar(true)}
                        >
                            {guardando ? "Probando…" : "Guardar credenciales"}
                        </button>
                    </div>
                </Tarjeta>
            </div>

            <PasswordConfirmDialog
                abierto={confirmar}
                titulo="Se van a cambiar las credenciales de la API de cédulas"
                descripcion="Antes de guardarlas se prueban contra la API. Confirmá con tu contraseña."
                cambios={cambios}
                textoConfirmar="Probar y guardar"
                onConfirmar={() => {
                    setConfirmar(false);
                    guardar(false);
                }}
                onCancelar={() => setConfirmar(false)}
            />
        </Seccion>
    );
}
