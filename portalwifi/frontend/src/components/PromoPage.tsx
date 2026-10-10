import { useEffect, useRef, useState, type DragEvent } from "react";
import { api, ApiError } from "../api/client";
import type { Estadisticas, PromoResponse, TipoPromo } from "../api/types";
import { ConfirmDialog } from "./ConfirmDialog";
import { Toast, type MensajeToast } from "./Toast";
import { Medidor, Seccion, Tarjeta } from "./informe";

// PUBLICIDAD (rediseño 1.17.0)
//
// Misma línea que la barra, Configuración y Estadísticas: se lee como un
// informe. Tres preguntas:
//   1. ¿Qué ven los clientes al conectarse?  la publicidad en un teléfono, si
//      está en el aire, cuánto pesa y los datos del archivo.
//   2. Cambiar la publicidad                  subir (arrastrando o eligiendo) y
//      quitar, con los requisitos a la vista.
//   3. ¿La están viendo?                      los últimos 7 días, con los
//      mismos números que Estadísticas.
//
// Se muestra en el portal justo después de que un cliente se registra, en vez
// de "Conectado", mientras haya una cargada Y activa. Un solo archivo a la vez.

const DURACION_MAXIMA_VIDEO_SEGUNDOS = 10;
const TAMANIO_MAXIMO_BYTES = 35 * 1024 * 1024;
// Sin GIF desde la 1.16.2 (decisión del usuario).
const TIPOS_ACEPTADOS = "image/jpeg,image/png,image/webp,video/mp4,video/webm,video/quicktime";

const PROMO_VACIA: PromoResponse = { activo: false, tipo: null, url: null, actualizadoEn: null };

interface ArchivoPendiente {
    archivo: File;
    url: string;
    tipo: TipoPromo;
}

// Lista blanca real (no solo el atributo "accept" del input, que en algunos
// sistemas deja igual elegir "Todos los archivos").
const MIME_A_TIPO: Record<string, TipoPromo> = {
    "image/jpeg": "imagen",
    "image/png": "imagen",
    "image/webp": "imagen",
    "video/mp4": "video",
    "video/webm": "video",
    "video/quicktime": "video",
};

const num = (n: number, decimales = 0): string =>
    n.toLocaleString("es-VE", { maximumFractionDigits: decimales, minimumFractionDigits: 0 });

function megas(bytes: number): string {
    const mb = bytes / (1024 * 1024);
    return mb >= 1
        ? `${mb.toLocaleString("es-VE", { maximumFractionDigits: mb >= 10 ? 0 : 1 })} MB`
        : `${Math.max(1, Math.round(bytes / 1024)).toLocaleString("es-VE")} KB`;
}

function fechaHora(iso: string): string {
    const d = new Date(iso);
    return `${d.toLocaleDateString("es-VE", { day: "numeric", month: "short" })} a las ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

// El navegador lee la duración real de un video sin subirlo: se avisa antes de
// mandarlo si se pasa del máximo.
function duracionDeVideo(archivo: File): Promise<number> {
    return new Promise((resolve, reject) => {
        const video = document.createElement("video");
        video.preload = "metadata";
        video.onloadedmetadata = () => {
            URL.revokeObjectURL(video.src);
            resolve(video.duration);
        };
        video.onerror = () => {
            URL.revokeObjectURL(video.src);
            reject(new Error("No se pudo leer el video"));
        };
        video.src = URL.createObjectURL(archivo);
    });
}

interface Medidas {
    ancho: number;
    alto: number;
    segundos: number | null;
}

export function PromoPage() {
    const [promo, setPromo] = useState<PromoResponse>(PROMO_VACIA);
    const [cargando, setCargando] = useState(true);
    const [subiendo, setSubiendo] = useState(false);
    const [cambiandoActivo, setCambiandoActivo] = useState(false);
    const [borrando, setBorrando] = useState(false);
    const [volviendo, setVolviendo] = useState(false);
    const [confirmBorrado, setConfirmBorrado] = useState(false);
    const [pendiente, setPendiente] = useState<ArchivoPendiente | null>(null);
    const [mensaje, setMensaje] = useState<MensajeToast | null>(null);
    const [arrastrando, setArrastrando] = useState(false);
    const [medidas, setMedidas] = useState<Medidas | null>(null);
    const [vistas, setVistas] = useState<Estadisticas["publicidad"] | null>(null);
    const [vistasError, setVistasError] = useState(false);
    const inputRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        api.getPromo()
            .then(setPromo)
            .catch(() => setPromo(PROMO_VACIA))
            .finally(() => setCargando(false));
        // Los mismos números de Estadísticas → Publicidad vista, últimos 7 días.
        api.estadisticas({ dias: 7 })
            .then((e) => {
                setVistas(e.publicidad);
                setVistasError(false);
            })
            .catch(() => setVistasError(true));
    }, []);

    // Mientras el servidor la optimiza, se pregunta cada 3 segundos.
    const optimizando = promo.optimizacion?.estado === "optimizando";
    useEffect(() => {
        if (!optimizando) return;
        const id = window.setInterval(() => {
            api.getPromo().then(setPromo).catch(() => undefined);
        }, 3000);
        return () => window.clearInterval(id);
    }, [optimizando]);

    useEffect(() => setMedidas(null), [promo.url]);

    async function manejarArchivoSeleccionado(archivo: File): Promise<void> {
        setMensaje(null);
        if (archivo.type === "image/gif") {
            setMensaje({ texto: "Los GIF no se admiten. Subí un video corto (MP4) o una imagen (JPG/PNG/WEBP).", tipo: "error" });
            return;
        }
        const tipo = MIME_A_TIPO[archivo.type];
        if (!tipo) {
            setMensaje({ texto: "Formato no admitido. Usá una imagen (JPG/PNG/WEBP) o un video (MP4/WEBM/MOV).", tipo: "error" });
            return;
        }
        if (archivo.size > TAMANIO_MAXIMO_BYTES) {
            setMensaje({ texto: "El archivo pesa demasiado (máximo 35 MB).", tipo: "error" });
            return;
        }
        if (tipo === "video") {
            try {
                const duracion = await duracionDeVideo(archivo);
                if (duracion > DURACION_MAXIMA_VIDEO_SEGUNDOS + 0.5) {
                    setMensaje({
                        texto: `Ese video dura ${num(duracion, 1)} s. Tiene que ser de máximo ${DURACION_MAXIMA_VIDEO_SEGUNDOS} segundos.`,
                        tipo: "error",
                    });
                    return;
                }
            } catch {
                setMensaje({ texto: "No se pudo leer ese video, probá con otro archivo.", tipo: "error" });
                return;
            }
        }
        setPendiente({ archivo, url: URL.createObjectURL(archivo), tipo });
    }

    function cancelarPendiente(): void {
        if (subiendo || !pendiente) return;
        URL.revokeObjectURL(pendiente.url);
        setPendiente(null);
    }

    async function confirmarPendiente(): Promise<void> {
        if (!pendiente) return;
        setSubiendo(true);
        setMensaje(null);
        try {
            setPromo(await api.uploadPromo(pendiente.archivo));
            setMensaje({ texto: "Publicidad subida. Ya se muestra; la versión liviana llega en un momento.", tipo: "ok" });
            URL.revokeObjectURL(pendiente.url);
            setPendiente(null);
        } catch (err) {
            setMensaje({ texto: err instanceof ApiError ? err.message : "No se pudo subir el archivo", tipo: "error" });
        } finally {
            setSubiendo(false);
        }
    }

    async function alternarActivo(): Promise<void> {
        if (!promo.tipo || cambiandoActivo) return;
        setCambiandoActivo(true);
        setMensaje(null);
        try {
            setPromo(await api.setPromoActivo(!promo.activo));
        } catch (err) {
            setMensaje({ texto: err instanceof ApiError ? err.message : "No se pudo cambiar el estado", tipo: "error" });
        } finally {
            setCambiandoActivo(false);
        }
    }

    async function borrarPromo(): Promise<void> {
        setConfirmBorrado(false);
        setBorrando(true);
        setMensaje(null);
        try {
            await api.deletePromo();
            setPromo(PROMO_VACIA);
            setMensaje({ texto: "Publicidad quitada.", tipo: "ok" });
        } catch (err) {
            setMensaje({ texto: err instanceof ApiError ? err.message : "No se pudo quitar", tipo: "error" });
        } finally {
            setBorrando(false);
        }
    }

    async function volverAlOriginal(): Promise<void> {
        setVolviendo(true);
        try {
            setPromo(await api.usarPromoOriginal());
            setMensaje({ texto: "Se volvió al archivo original, tal como se subió.", tipo: "ok" });
        } catch (err) {
            setMensaje({ texto: err instanceof ApiError ? err.message : "No se pudo volver al original", tipo: "error" });
        } finally {
            setVolviendo(false);
        }
    }

    function soltar(e: DragEvent<HTMLDivElement>): void {
        e.preventDefault();
        setArrastrando(false);
        const archivo = e.dataTransfer.files?.[0];
        if (archivo && !subiendo && !pendiente) void manejarArchivoSeleccionado(archivo);
    }

    const hay = Boolean(promo.tipo && promo.url);
    const esVideo = promo.tipo === "video";
    const queEs = esVideo ? "un video" : promo.tipo === "gif" ? "un GIF" : "una imagen";
    const segundos = esVideo ? (medidas?.segundos ? Math.round(medidas.segundos) : null) : promo.tipo === "gif" ? 10 : 5;
    const pesoActual = promo.optimizacion?.bytesFinal ?? promo.optimizacion?.bytesOriginal ?? null;
    const estado: { luz: "verde" | "gris" | "naranja"; texto: string } = !hay
        ? { luz: "gris", texto: "Sin publicidad" }
        : promo.activo
          ? { luz: "verde", texto: "En el aire" }
          : { luz: "naranja", texto: "Apagada" };

    const lecturaQueVen = cargando ? (
        <>Cargando…</>
    ) : !hay ? (
        <>Todavía no hay publicidad: al conectarse, los clientes ven directamente «Conectado».</>
    ) : promo.activo ? (
        <>
            Al conectarse, cada cliente ve <strong>{queEs}</strong>
            {segundos !== null && (
                <>
                    {" "}
                    durante <strong>{segundos} segundos</strong>
                </>
            )}
            {pesoActual !== null && (
                <>
                    . Pesa <strong>{megas(pesoActual)}</strong>
                    {pesoActual < 2 * 1024 * 1024 ? ", así que carga rápido aunque la señal sea floja" : ""}
                </>
            )}
            .
        </>
    ) : (
        <>
            Hay {queEs} cargado pero está <strong>apagado</strong>: los clientes ven directamente «Conectado».
        </>
    );

    // Si hay números, mandan ellos: un error de un pedido repetido no puede
    // decir "no se pudieron leer" al lado de los números.
    const lecturaVistas = !vistas ? (
        vistasError ? <>No se pudieron leer los números de la última semana.</> : <>Contando…</>
    ) : vistas.mostradas === 0 ? (
        <>En los últimos 7 días no se mostró la publicidad a nadie.</>
    ) : (
        <>
            En los últimos 7 días se mostró <strong>{num(vistas.mostradas)}</strong>{" "}
            {vistas.mostradas === 1 ? "vez" : "veces"} y{" "}
            <strong>{num(Math.round(vistas.porcentajeCompletas / 10))} de cada 10</strong> la vieron completa.
        </>
    );

    return (
        <section className="panel promo">
            <header className="panel-header">
                <div>
                    <h2>Publicidad</h2>
                    <p className="panel-sub">Lo que ven los clientes en el portal justo después de registrarse.</p>
                </div>
                <span className={`promo-chip promo-chip--${estado.luz}`}>
                    <span className={`barra-punto barra-punto--${estado.luz}`} aria-hidden="true" />
                    {estado.texto}
                </span>
            </header>

            <div className="est-cuerpo">
                {/* ===================== 1. ¿QUÉ VEN LOS CLIENTES? ===================== */}
                <Seccion titulo="¿Qué ven los clientes al conectarse?" lectura={lecturaQueVen}>
                    <div className="est-fila promo-fila">
                        <Tarjeta titulo="En el teléfono" bajada="Así la ve un cliente en el portal.">
                            <div className={`promo-telefono ${hay && !promo.activo ? "promo-telefono--apagada" : ""}`}>
                                {hay && promo.url ? (
                                    esVideo ? (
                                        <video
                                            key={promo.url}
                                            src={promo.url}
                                            className="promo-telefono-media"
                                            autoPlay
                                            muted
                                            loop
                                            playsInline
                                            onLoadedMetadata={(e) =>
                                                setMedidas({
                                                    ancho: e.currentTarget.videoWidth,
                                                    alto: e.currentTarget.videoHeight,
                                                    segundos: e.currentTarget.duration,
                                                })
                                            }
                                        />
                                    ) : (
                                        <img
                                            key={promo.url}
                                            src={promo.url}
                                            className="promo-telefono-media"
                                            alt="Publicidad cargada"
                                            onLoad={(e) =>
                                                setMedidas({
                                                    ancho: e.currentTarget.naturalWidth,
                                                    alto: e.currentTarget.naturalHeight,
                                                    segundos: null,
                                                })
                                            }
                                        />
                                    )
                                ) : (
                                    <p className="promo-telefono-vacio">{cargando ? "Cargando…" : "Conectado ✓"}</p>
                                )}
                                {hay && !promo.activo && <span className="promo-telefono-sello">Apagada</span>}
                            </div>
                        </Tarjeta>

                        <Tarjeta titulo="Estado" bajada="Si se muestra, cuánto pesa y qué archivo es.">
                            <div className="conf-campo">
                                <div className="conf-campo-info">
                                    <p className="conf-campo-titulo">Mostrar en el portal</p>
                                    <div className="conf-campo-ayuda">
                                        {!hay
                                            ? "Subí un archivo primero para poder mostrarla."
                                            : promo.activo
                                              ? "Encendida: la ven todos los que se registran."
                                              : "Apagada: los clientes ven directamente «Conectado»."}
                                    </div>
                                </div>
                                <div className="conf-campo-control">
                                    <button
                                        type="button"
                                        role="switch"
                                        aria-checked={promo.activo}
                                        aria-label="Mostrar en el portal"
                                        className={`toggle-switch ${promo.activo ? "activo" : ""}`}
                                        onClick={() => void alternarActivo()}
                                        disabled={!hay || cambiandoActivo}
                                    >
                                        <span className="toggle-switch-perilla" />
                                    </button>
                                </div>
                            </div>

                            {hay && promo.optimizacion?.estado && (
                                <div className="conf-campo">
                                    <div className="conf-campo-info">
                                        <p className="conf-campo-titulo">Peso</p>
                                        <PesoPromo o={promo.optimizacion} />
                                    </div>
                                    {promo.optimizacion.hayOriginal && (
                                        <div className="conf-campo-control">
                                            <button
                                                type="button"
                                                className="btn-mini"
                                                onClick={() => void volverAlOriginal()}
                                                disabled={volviendo}
                                                title="Muestra el archivo tal como se subió, sin optimizar"
                                            >
                                                {volviendo ? "Volviendo…" : "Usar la original"}
                                            </button>
                                        </div>
                                    )}
                                </div>
                            )}

                            {hay && (
                                <ul className="est-lista promo-datos">
                                    <li>
                                        <span>Tipo</span>
                                        <strong>{esVideo ? "Video" : promo.tipo === "gif" ? "GIF" : "Imagen"}</strong>
                                    </li>
                                    {medidas && (
                                        <li>
                                            <span>Tamaño</span>
                                            <strong>
                                                {medidas.ancho} × {medidas.alto}
                                                {medidas.alto > medidas.ancho ? " · vertical" : ""}
                                            </strong>
                                        </li>
                                    )}
                                    <li>
                                        <span>En pantalla</span>
                                        <strong>{segundos !== null ? `${segundos} segundos` : "—"}</strong>
                                    </li>
                                    {promo.actualizadoEn && (
                                        <li>
                                            <span>Último cambio</span>
                                            <strong>
                                                {fechaHora(promo.actualizadoEn)}
                                                {promo.actualizadoPor ? ` · ${promo.actualizadoPor}` : ""}
                                            </strong>
                                        </li>
                                    )}
                                </ul>
                            )}
                        </Tarjeta>
                    </div>
                </Seccion>

                {/* ======================== 2. CAMBIAR LA PUBLICIDAD ======================= */}
                <Seccion
                    titulo="Cambiar la publicidad"
                    lectura={
                        <>
                            La nueva reemplaza a la actual y se muestra <strong>al instante</strong>; en unos segundos se
                            achica sola, sin que se note la diferencia.
                        </>
                    }
                >
                    <div className={`est-fila ${hay ? "est-fila--2-1" : ""}`}>
                        <Tarjeta titulo={hay ? "Reemplazar el archivo" : "Subir un archivo"} bajada="Antes de guardar, se ve cómo queda en el teléfono.">
                            <input
                                ref={inputRef}
                                type="file"
                                accept={TIPOS_ACEPTADOS}
                                className="input-archivo-oculto"
                                onChange={(e) => {
                                    const archivo = e.target.files?.[0];
                                    e.target.value = "";
                                    if (archivo) void manejarArchivoSeleccionado(archivo);
                                }}
                            />
                            <div
                                className={`promo-soltar ${arrastrando ? "promo-soltar--encima" : ""}`}
                                role="button"
                                tabIndex={0}
                                aria-disabled={subiendo || pendiente !== null}
                                onClick={() => !subiendo && !pendiente && inputRef.current?.click()}
                                onKeyDown={(e) => {
                                    if ((e.key === "Enter" || e.key === " ") && !subiendo && !pendiente) {
                                        e.preventDefault();
                                        inputRef.current?.click();
                                    }
                                }}
                                onDragOver={(e) => {
                                    e.preventDefault();
                                    setArrastrando(true);
                                }}
                                onDragLeave={() => setArrastrando(false)}
                                onDrop={soltar}
                            >
                                <svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true">
                                    <path
                                        d="M12 16V4m0 0-4.5 4.5M12 4l4.5 4.5M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"
                                        fill="none"
                                        stroke="currentColor"
                                        strokeWidth="1.8"
                                        strokeLinecap="round"
                                        strokeLinejoin="round"
                                    />
                                </svg>
                                <p className="promo-soltar-titulo">
                                    {arrastrando ? "Soltalo acá" : "Arrastrá el archivo acá, o tocá para elegirlo"}
                                </p>
                                <p className="promo-soltar-ayuda">Video o imagen, pensado para un teléfono en vertical.</p>
                            </div>
                            <ul className="promo-requisitos" aria-label="Requisitos">
                                <li>Video MP4, WebM o MOV</li>
                                <li>Imagen JPG, PNG o WebP</li>
                                <li>Hasta {DURACION_MAXIMA_VIDEO_SEGUNDOS} segundos</li>
                                <li>Hasta 35 MB</li>
                                <li className="promo-requisitos--no">Sin GIF</li>
                                <li className="promo-requisitos--si">Se achica sola</li>
                            </ul>
                        </Tarjeta>

                        {hay && (
                            <Tarjeta
                                tono="riesgo"
                                titulo="Quitar la publicidad"
                                bajada="Los clientes vuelven a ver directamente «Conectado». Para dejar de mostrarla un rato, alcanza con apagarla."
                            >
                                <div>
                                    <button
                                        type="button"
                                        className="portal-btn portal-btn-peligro"
                                        onClick={() => setConfirmBorrado(true)}
                                        disabled={borrando}
                                    >
                                        {borrando ? "Quitando…" : "Quitar"}
                                    </button>
                                </div>
                            </Tarjeta>
                        )}
                    </div>
                </Seccion>

                {/* ========================== 3. ¿LA ESTÁN VIENDO? ========================= */}
                <Seccion titulo="¿La están viendo?" lectura={lecturaVistas}>
                    {vistas && vistas.mostradas > 0 && (
                        <>
                            <div className="est-cifras promo-cifras">
                                <div className="est-cifra">
                                    <span className="est-cifra-etiqueta">Veces mostrada</span>
                                    <span className="est-cifra-valor">{num(vistas.mostradas)}</span>
                                    <span className="est-cifra-contexto">últimos 7 días</span>
                                </div>
                                <div className="est-cifra">
                                    <span className="est-cifra-etiqueta">Equipos</span>
                                    <span className="est-cifra-valor">{num(vistas.personas)}</span>
                                    <span className="est-cifra-contexto">distintos que la vieron</span>
                                </div>
                                <div className="est-cifra">
                                    <span className="est-cifra-etiqueta">Completas</span>
                                    <span className="est-cifra-valor">{num(vistas.completas)}</span>
                                    <span className="est-cifra-contexto">la vieron hasta el final</span>
                                </div>
                                <div className="est-cifra">
                                    <span className="est-cifra-etiqueta">Tiempo mirándola</span>
                                    <span className="est-cifra-valor">{num(vistas.segundosPromedio, 1)} s</span>
                                    <span className="est-cifra-contexto">en promedio</span>
                                </div>
                            </div>
                            <div className="est-fila">
                                <Tarjeta
                                    titulo="Vistas completas"
                                    bajada="De cada vez que se mostró, cuántas llegaron hasta el final antes de que el cliente cerrara."
                                    accion={
                                        <button
                                            type="button"
                                            className="btn-mini"
                                            onClick={() => {
                                                window.location.hash = "estadisticas";
                                            }}
                                        >
                                            Ver en Estadísticas
                                        </button>
                                    }
                                >
                                    <Medidor
                                        porcentaje={vistas.porcentajeCompletas}
                                        color="var(--portal-rojo)"
                                        etiqueta={`${num(vistas.completas)} de ${num(vistas.mostradas)} completas`}
                                    />
                                    {vistas.medidoDesde &&
                                        Date.now() - new Date(vistas.medidoDesde).getTime() < 7 * 86_400_000 && (
                                            <p className="est-nota">Se mide desde el {fechaHora(vistas.medidoDesde)}.</p>
                                        )}
                                </Tarjeta>
                            </div>
                        </>
                    )}
                </Seccion>
            </div>

            <Toast mensaje={mensaje} onCerrar={() => setMensaje(null)} />

            <ConfirmDialog
                abierto={confirmBorrado}
                titulo="Se va a quitar la publicidad cargada."
                descripcion="Los clientes van a volver a ver directamente el mensaje de «Conectado»."
                cambios={[{ etiqueta: "Publicidad", antes: "Cargada", despues: "Quitada" }]}
                textoConfirmar="Sí, quitar"
                onConfirmar={() => void borrarPromo()}
                onCancelar={() => setConfirmBorrado(false)}
            />

            {pendiente && (
                // El fondo NO cierra la ventana: un clic afuera descartaría el
                // archivo que se estaba por confirmar.
                <div className="modal-overlay" role="presentation">
                    <div
                        className="modal-card promo-simulacion-card"
                        role="dialog"
                        aria-modal="true"
                        aria-labelledby="promo-simulacion-titulo"
                    >
                        <h3 id="promo-simulacion-titulo">¿Se ve bien?</h3>
                        <p className="modal-subtitulo">
                            Así la va a ver un cliente en el portal, apenas se conecte.
                            {pendiente.archivo.size > 0 && ` Pesa ${megas(pendiente.archivo.size)}; se achica sola al guardarla.`}
                        </p>

                        <div className="promo-telefono promo-telefono--modal">
                            {pendiente.tipo === "video" ? (
                                <video src={pendiente.url} className="promo-telefono-media" autoPlay muted loop playsInline />
                            ) : (
                                <img src={pendiente.url} className="promo-telefono-media" alt="Vista previa" />
                            )}
                        </div>

                        <div className="modal-acciones">
                            <button className="btn-secondary" type="button" onClick={cancelarPendiente} disabled={subiendo}>
                                Cancelar
                            </button>
                            <button className="portal-btn" type="button" onClick={() => void confirmarPendiente()} disabled={subiendo}>
                                {subiendo ? "Subiendo…" : "Confirmar y guardar"}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </section>
    );
}

// Qué pasó con la compresión automática, en una línea.
function PesoPromo({ o }: { o: NonNullable<PromoResponse["optimizacion"]> }) {
    const antes = o.bytesOriginal;
    const despues = o.bytesFinal;
    switch (o.estado) {
        case "optimizando":
            return (
                <p className="conf-campo-ayuda promo-peso promo-peso--trabajando">
                    <span className="promo-peso-giro" aria-hidden="true" />
                    Optimizando… {antes !== null && `(${megas(antes)})`} Mientras tanto se muestra tal como se subió.
                </p>
            );
        case "optimizada":
            return (
                <p className="conf-campo-ayuda promo-peso">
                    {antes !== null && despues !== null ? (
                        <>
                            <span className="promo-peso-antes">{megas(antes)}</span> →{" "}
                            <strong className="promo-peso-despues">{megas(despues)}</strong>
                            <span className="promo-peso-ahorro">{Math.round((1 - despues / antes) * 100)} % menos</span>
                        </>
                    ) : (
                        "Optimizada."
                    )}
                </p>
            );
        case "sin_cambio":
            return (
                <p className="conf-campo-ayuda promo-peso">
                    {antes !== null ? `${megas(antes)}. ` : ""}
                    {o.detalle ?? "Ya era liviana: se dejó tal como se subió."}
                </p>
            );
        case "fallo":
            return (
                <p className="conf-campo-ayuda promo-peso promo-peso--aviso">
                    No se pudo optimizar{antes !== null ? ` (${megas(antes)})` : ""}: se muestra tal como se subió, y
                    funciona igual.
                </p>
            );
        case "original":
            return (
                <p className="conf-campo-ayuda promo-peso">
                    Se usa el archivo original{antes !== null ? ` (${megas(antes)})` : ""}, sin optimizar.
                </p>
            );
        default:
            return null;
    }
}
