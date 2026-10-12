import { useRef, useState } from "react";
import { api, ApiError } from "../api/client";
import { ConfirmDialog } from "./ConfirmDialog";
import { PasswordConfirmDialog } from "./PasswordConfirmDialog";
import { Toast, type MensajeToast } from "./Toast";
import { RespaldoDialog } from "./RespaldoDialog";
import { Seccion, Tarjeta } from "./informe";

interface Props {
    // Se llama apenas UniFi confirma el reinicio del AP: todos los clientes
    // van a caer de la red en los próximos segundos, así que no tiene sentido
    // seguir mostrándolos como conectados hasta el próximo refresco.
    onReinicioConfirmado?: () => void;
    // Restaurar un respaldo puede cambiar la configuración, que se muestra en la
    // tarjeta de al lado. Quien las tiene a las dos es el padre, así que es él
    // quien la vuelve a leer.
    onRespaldoRestaurado?: () => void;
}

export function AdminActions({ onReinicioConfirmado, onRespaldoRestaurado }: Props) {
    const [restarting, setRestarting] = useState(false);
    const [mensaje, setMensaje] = useState<MensajeToast | null>(null);
    const [confirmReinicio, setConfirmReinicio] = useState(false);
    const [confirmBorrado, setConfirmBorrado] = useState(false);
    const [borrando, setBorrando] = useState(false);
    const [respaldoAbierto, setRespaldoAbierto] = useState(false);
    const [claveUnifi, setClaveUnifi] = useState(false);
    // La dirección que dio el servidor al aceptar la clave. Va en una ref y
    // no en estado: el diálogo llama a onConfirmar enseguida de verificar, sin
    // esperar a que se vuelva a dibujar la pantalla.
    const enlaceUnifi = useRef<string | null>(null);

    async function verificarClaveUnifi(password: string): Promise<boolean> {
        const r = await api.abrirPanelUnifi(password);
        if (!r.ok) return false;
        // Sin host propio (UniFi corre en Docker en este mismo servidor): la
        // misma dirección con la que se entró al panel, con el puerto de UniFi.
        const host = r.host ?? window.location.hostname;
        enlaceUnifi.current = `https://${host}:${r.puerto ?? "8443"}${r.ruta ?? "/manage/default/dashboard"}`;
        return true;
    }

    function abrirUnifi(url: string | null): void {
        setClaveUnifi(false);
        if (!url) return;
        // Se abre a los pocos milisegundos del clic en "Abrir UniFi"; si el
        // navegador igual la frena como ventana emergente, el aviso da la
        // dirección para entrar a mano.
        const ventana = window.open(url, "_blank");
        if (ventana) {
            ventana.opener = null;
            setMensaje({ texto: `UniFi se abrió en otra pestaña: ${url}`, tipo: "ok" });
        } else {
            setMensaje({ texto: `El navegador no dejó abrir la pestaña. Entrá a ${url}`, tipo: "error" });
        }
    }

    async function handleRestart(): Promise<void> {
        setConfirmReinicio(false);
        if (restarting) return;
        setRestarting(true);
        setMensaje(null);
        try {
            const resultado = await api.restartAp();
            if (resultado.reiniciados.length > 0) {
                setMensaje({ texto: `Reiniciado: ${resultado.reiniciados.join(", ")}`, tipo: "ok" });
                onReinicioConfirmado?.();
            } else {
                setMensaje({ texto: "No se pudo reiniciar los puntos de acceso", tipo: "error" });
            }
        } catch (err) {
            setMensaje({ texto: err instanceof ApiError ? err.message : "Error reiniciando los puntos de acceso", tipo: "error" });
        } finally {
            setRestarting(false);
        }
    }

    async function handlePurge(): Promise<void> {
        setConfirmBorrado(false);
        if (borrando) return;
        setBorrando(true);
        setMensaje(null);
        try {
            const r = await api.purgeClients();
            setMensaje({ texto: `Borrados ${r.clientes} cliente(s) y ${r.sesiones} sesión(es).`, tipo: "ok" });
        } catch (err) {
            setMensaje({ texto: err instanceof ApiError ? err.message : "Error borrando los clientes", tipo: "error" });
        } finally {
            setBorrando(false);
        }
    }

    // Desde la 1.14.0 vive en la pestaña Acciones de Configuración, con las
    // mismas piezas de informe que el resto de la pantalla.
    return (
        <Seccion
            titulo="Acciones inmediatas"
            lectura="Se hacen en el momento, sin pasar por «Guardar cambios», y siempre piden confirmación antes."
        >
            <div className="est-fila est-fila--1-1">
                <Tarjeta
                    titulo="Reiniciar todos los puntos de acceso"
                    bajada="Para cuando el WiFi anda raro y no se sabe cuál AP es. Para uno solo, usá Puntos de acceso."
                >
                    <p className="est-nota">Los clientes pierden la conexión unos 2 minutos.</p>
                    <div>
                        <button
                            className="portal-btn"
                            type="button"
                            onClick={() => setConfirmReinicio(true)}
                            disabled={restarting}
                        >
                            {restarting ? "Reiniciando…" : "Reiniciar todos"}
                        </button>
                    </div>
                </Tarjeta>

                {/* Va antes del borrado a propósito: es la red de seguridad de lo
                    que viene abajo. */}
                <Tarjeta
                    titulo="Respaldo a mano"
                    bajada="Guardá la configuración y los clientes en un archivo, o restaurá uno guardado antes."
                >
                    <div>
                        <button className="btn-secondary" type="button" onClick={() => setRespaldoAbierto(true)}>
                            Exportar / Importar
                        </button>
                    </div>
                </Tarjeta>
            </div>

            <div className="est-fila">
                <Tarjeta
                    titulo="Panel de UniFi"
                    bajada="Abre la configuración del controlador UniFi en otra pestaña. Pide la clave de administrador."
                >
                    <p className="est-nota">
                        Solo desde un equipo por cable. UniFi pide después su propio usuario y contraseña, y el
                        navegador avisa que el certificado no es de confianza: es normal, elegí continuar.
                    </p>
                    <div>
                        <button className="btn-secondary" type="button" onClick={() => setClaveUnifi(true)}>
                            Abrir UniFi
                        </button>
                    </div>
                </Tarjeta>
            </div>

            {/* TEMPORAL: pedido solo para poder repetir el registro durante las
                pruebas. Quitar cuando se pida. */}
            <div className="est-fila">
                <Tarjeta
                    tono="riesgo"
                    titulo="Borrar usuarios registrados (temporal)"
                    bajada="Borra cédulas, teléfonos y todo el historial. No se puede deshacer: hacé un respaldo antes."
                >
                    <div>
                        <button
                            className="portal-btn portal-btn-peligro"
                            type="button"
                            onClick={() => setConfirmBorrado(true)}
                            disabled={borrando}
                        >
                            {borrando ? "Borrando…" : "Borrar todo"}
                        </button>
                    </div>
                </Tarjeta>
            </div>

            <Toast mensaje={mensaje} onCerrar={() => setMensaje(null)} />

            <RespaldoDialog
                abierto={respaldoAbierto}
                onCerrar={() => setRespaldoAbierto(false)}
                onRestaurado={() => {
                    setMensaje({ texto: "Respaldo restaurado", tipo: "ok" });
                    onRespaldoRestaurado?.();
                }}
            />

            <ConfirmDialog
                abierto={confirmReinicio}
                titulo="Se van a reiniciar todos los puntos de acceso."
                descripcion="Los clientes conectados van a perder la conexión por aproximadamente un minuto mientras el equipo vuelve a encender."
                cambios={[{ etiqueta: "Puntos de acceso", antes: "Encendidos", despues: "Reiniciar ahora" }]}
                textoConfirmar="Sí, reiniciar"
                onConfirmar={() => void handleRestart()}
                onCancelar={() => setConfirmReinicio(false)}
            />

            <PasswordConfirmDialog
                abierto={claveUnifi}
                encabezado="Abrir el panel de UniFi"
                titulo="Para entrar a la configuración de UniFi hace falta la clave de administrador."
                etiquetaPassword="Clave de administrador"
                textoConfirmar="Abrir UniFi"
                peligro={false}
                verificar={verificarClaveUnifi}
                onConfirmar={() => abrirUnifi(enlaceUnifi.current)}
                onCancelar={() => setClaveUnifi(false)}
            />

            <PasswordConfirmDialog
                abierto={confirmBorrado}
                titulo="Se van a borrar TODOS los usuarios registrados."
                descripcion="Esto elimina las cédulas, teléfonos y todo el historial de conexiones. No se puede deshacer. Si querés conservar los datos, descargá el Excel o PDF antes."
                cambios={[
                    { etiqueta: "Clientes registrados", antes: "Todos", despues: "Ninguno" },
                    { etiqueta: "Historial de sesiones", antes: "Todo", despues: "Vacío" },
                ]}
                textoConfirmar="Sí, borrar todo"
                onConfirmar={() => void handlePurge()}
                onCancelar={() => setConfirmBorrado(false)}
            />
        </Seccion>
    );
}
