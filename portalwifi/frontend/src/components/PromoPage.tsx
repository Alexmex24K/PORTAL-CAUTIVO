import { useEffect, useRef, useState, type DragEvent } from "react";
import { api, ApiError } from "../api/client";
import type { CarruselResponse, Estadisticas, OptimizacionPromo, PromoArchivo, TipoPromo } from "../api/types";
import { ConfirmDialog } from "./ConfirmDialog";
import { Toast, type MensajeToast } from "./Toast";
import { Medidor, Seccion, Tarjeta } from "./informe";

// PUBLICIDAD (rediseño 1.17.0; carrusel desde la 1.35.0)
//
// Se lee como un informe. Tres preguntas:
//   1. ¿Qué ven los clientes al conectarse?  la que le toca al próximo cliente,
//      en un teléfono, y el interruptor general.
//   2. Publicidades en el carrusel            la lista en orden: subir, bajar,
//      pausar, quitar y agregar otra.
//   3. ¿La están viendo?                      los últimos 7 días, con los
//      mismos números que Estadísticas.
//
// Turno general: a cada cliente que se registra o se reconecta le toca la
// siguiente de la lista (1, 2, 3, 4, 1…). Las pausadas no entran en el turno.

const DURACION_MAXIMA_VIDEO_SEGUNDOS = 10;
const TAMANIO_MAXIMO_BYTES = 35 * 1024 * 1024;
// Sin GIF desde la 1.16.2 (decisión del usuario).
const TIPOS_ACEPTADOS = "image/jpeg,image/png,image/webp,video/mp4,video/webm,video/quicktime";

const CARRUSEL_VACIO: CarruselResponse = { activo: false, maximo: 10, siguienteId: null, archivos: [] };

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

const nombreTipo = (t: TipoPromo): string => (t === "video" ? "Video" : t === "gif" ? "GIF" : "Imagen");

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

function Medio({ a, clase }: { a: PromoArchivo; clase: string }) {
    return a.tipo === "video" ? (
        <video key={a.url} src={a.url} className={clase} autoPlay muted loop playsInline />
    ) : (
        <img key={a.url} src={a.url} className={clase} alt="" />
    );
}

export function PromoPage() {
    const [carrusel, setCarrusel] = useState<CarruselResponse>(CARRUSEL_VACIO);
    const [cargando, setCargando] = useState(true);
    const [subiendo, setSubiendo] = useState(false);
    // Una acción a la vez (cambiar el interruptor, ordenar, pausar, quitar).
    const [ocupado, setOcupado] = useState(false);
    const [porQuitar, setPorQuitar] = useState<PromoArchivo | null>(null);
    const [pendiente, setPendiente] = useState<ArchivoPendiente | null>(null);
    const [mensaje, setMensaje] = useState<MensajeToast | null>(null);
    const [arrastrando, setArrastrando] = useState(false);
    const [vistas, setVistas] = useState<Estadisticas["publicidad"] | null>(null);
    const [vistasError, setVistasError] = useState(false);
    const inputRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        api.getPromo()
            .then(setCarrusel)
            .catch(() => setCarrusel(CARRUSEL_VACIO))
            .finally(() => setCargando(false));
        // Los mismos números de Estadísticas → Publicidad vista, últimos 7 días.
        api.estadisticas({ dias: 7 })
            .then((e) => {
                setVistas(e.publicidad);
                setVistasError(false);
            })
            .catch(() => setVistasError(true));
    }, []);

    // Mientras el servidor optimiza alguna, se pregunta cada 3 segundos.
    const optimizando = carrusel.archivos.some((a) => a.optimizacion.estado === "optimizando");
    useEffect(() => {
        if (!optimizando) return;
        const id = window.setInterval(() => {
            api.getPromo().then(setCarrusel).catch(() => undefined);
        }, 3000);
        return () => window.clearInterval(id);
    }, [optimizando]);

    async function hacer(accion: () => Promise<CarruselResponse>, ok?: string): Promise<void> {
        if (ocupado) return;
        setOcupado(true);
        setMensaje(null);
        try {
            setCarrusel(await accion());
            if (ok) setMensaje({ texto: ok, tipo: "ok" });
        } catch (err) {
            setMensaje({ texto: err instanceof ApiError ? err.message : "No se pudo hacer el cambio", tipo: "error" });
        } finally {
            setOcupado(false);
        }
    }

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
            setCarrusel(await api.uploadPromo(pendiente.archivo));
            setMensaje({ texto: "Publicidad agregada al carrusel.", tipo: "ok" });
            URL.revokeObjectURL(pendiente.url);
            setPendiente(null);
        } catch (err) {
            setMensaje({ texto: err instanceof ApiError ? err.message : "No se pudo subir el archivo", tipo: "error" });
        } finally {
            setSubiendo(false);
        }
    }

    function mover(indice: number, paso: -1 | 1): void {
        const ids = carrusel.archivos.map((a) => a.id);
        const destino = indice + paso;
        if (destino < 0 || destino >= ids.length) return;
        [ids[indice], ids[destino]] = [ids[destino], ids[indice]];
        void hacer(() => api.ordenarPromo(ids));
    }

    function soltar(e: DragEvent<HTMLDivElement>): void {
        e.preventDefault();
        setArrastrando(false);
        const archivo = e.dataTransfer.files?.[0];
        if (archivo && puedeAgregar) void manejarArchivoSeleccionado(archivo);
    }

    const { archivos } = carrusel;
    const encendidas = archivos.filter((a) => a.activo);
    const siguiente = archivos.find((a) => a.id === carrusel.siguienteId) ?? encendidas[0] ?? archivos[0] ?? null;
    const enElAire = carrusel.activo && encendidas.length > 0;
    const lleno = archivos.length >= carrusel.maximo;
    const puedeAgregar = !subiendo && !pendiente && !lleno;
    const vistasDe = (id: string) => vistas?.archivos.find((v) => v.id === id) ?? null;

    const estado: { luz: "verde" | "gris" | "naranja"; texto: string } =
        archivos.length === 0
            ? { luz: "gris", texto: "Sin publicidad" }
            : enElAire
              ? { luz: "verde", texto: `En el aire · ${encendidas.length}` }
              : { luz: "naranja", texto: "Apagada" };

    const lecturaQueVen = cargando ? (
        <>Cargando…</>
    ) : archivos.length === 0 ? (
        <>Sin publicidad: los clientes ven «Conectado».</>
    ) : !carrusel.activo ? (
        <>
            Hay {archivos.length} {archivos.length === 1 ? "cargada" : "cargadas"}, pero el carrusel está <strong>apagado</strong>.
        </>
    ) : encendidas.length === 0 ? (
        <>Todas están pausadas: los clientes ven «Conectado».</>
    ) : encendidas.length === 1 ? (
        <>Todos los clientes ven la misma.</>
    ) : (
        <>
            Van turnándose <strong>{encendidas.length}</strong>: a cada cliente le toca la siguiente.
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
                    <p className="panel-sub">Lo que ven los clientes al registrarse.</p>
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
                        <Tarjeta titulo="Siguiente en el portal">
                            <div className={`promo-telefono ${siguiente && !enElAire ? "promo-telefono--apagada" : ""}`}>
                                {siguiente ? (
                                    <Medio a={siguiente} clase="promo-telefono-media" />
                                ) : (
                                    <p className="promo-telefono-vacio">{cargando ? "Cargando…" : "Conectado ✓"}</p>
                                )}
                                {siguiente && !enElAire && <span className="promo-telefono-sello">Apagada</span>}
                            </div>
                        </Tarjeta>

                        <Tarjeta titulo="Estado">
                            <div className="conf-campo">
                                <div className="conf-campo-info">
                                    <p className="conf-campo-titulo">Mostrar en el portal</p>
                                    {archivos.length === 0 && <div className="conf-campo-ayuda">Agregá una publicidad primero.</div>}
                                </div>
                                <div className="conf-campo-control">
                                    <button
                                        type="button"
                                        role="switch"
                                        aria-checked={carrusel.activo}
                                        aria-label="Mostrar en el portal"
                                        className={`toggle-switch ${carrusel.activo ? "activo" : ""}`}
                                        onClick={() => void hacer(() => api.setPromoActivo(!carrusel.activo))}
                                        disabled={archivos.length === 0 || ocupado}
                                    >
                                        <span className="toggle-switch-perilla" />
                                    </button>
                                </div>
                            </div>
                            <ul className="est-lista promo-datos">
                                <li>
                                    <span>En el carrusel</span>
                                    <strong>
                                        {archivos.length} de {carrusel.maximo}
                                    </strong>
                                </li>
                                <li>
                                    <span>Pausadas</span>
                                    <strong>{archivos.length - encendidas.length}</strong>
                                </li>
                                <li>
                                    <span>Imagen en pantalla</span>
                                    <strong>5 segundos</strong>
                                </li>
                                <li>
                                    <span>Video en pantalla</span>
                                    <strong>lo que dura</strong>
                                </li>
                            </ul>
                        </Tarjeta>
                    </div>
                </Seccion>

                {/* =================== 2. PUBLICIDADES EN EL CARRUSEL =================== */}
                <Seccion titulo="Publicidades en el carrusel" lectura={<>Se muestran en este orden, una por cliente.</>}>
                    {archivos.length > 0 && (
                        <ol className="promo-lista">
                            {archivos.map((a, i) => {
                                const v = vistasDe(a.id);
                                return (
                                    <li key={a.id} className={`promo-item ${a.activo ? "" : "promo-item--pausada"}`}>
                                        <span className="promo-item-num">{i + 1}</span>
                                        <div className="promo-item-mini">
                                            <Medio a={a} clase="promo-item-media" />
                                        </div>
                                        <div className="promo-item-info">
                                            <p className="promo-item-titulo">
                                                {nombreTipo(a.tipo)}
                                                {a.id === carrusel.siguienteId && enElAire && (
                                                    <span className="promo-item-marca">Siguiente</span>
                                                )}
                                                {!a.activo && <span className="promo-item-marca promo-item-marca--pausa">Pausada</span>}
                                            </p>
                                            <PesoPromo o={a.optimizacion} />
                                            <p className="conf-campo-ayuda">
                                                {v ? `${num(v.mostradas)} vistas en 7 días · ${num(v.completas)} completas` : "Sin vistas en 7 días"}
                                                {" · "}
                                                {fechaHora(a.actualizadoEn)}
                                            </p>
                                        </div>
                                        <div className="promo-item-acciones">
                                            <button
                                                type="button"
                                                className="btn-mini"
                                                aria-label="Subir en el orden"
                                                title="Subir"
                                                onClick={() => mover(i, -1)}
                                                disabled={ocupado || i === 0}
                                            >
                                                ↑
                                            </button>
                                            <button
                                                type="button"
                                                className="btn-mini"
                                                aria-label="Bajar en el orden"
                                                title="Bajar"
                                                onClick={() => mover(i, 1)}
                                                disabled={ocupado || i === archivos.length - 1}
                                            >
                                                ↓
                                            </button>
                                            <button
                                                type="button"
                                                role="switch"
                                                aria-checked={a.activo}
                                                aria-label={a.activo ? "Pausar esta publicidad" : "Volver a encender esta publicidad"}
                                                title={a.activo ? "Pausar" : "Encender"}
                                                className={`toggle-switch ${a.activo ? "activo" : ""}`}
                                                onClick={() => void hacer(() => api.setPromoArchivoActivo(a.id, !a.activo))}
                                                disabled={ocupado}
                                            >
                                                <span className="toggle-switch-perilla" />
                                            </button>
                                            {a.optimizacion.hayOriginal && (
                                                <button
                                                    type="button"
                                                    className="btn-mini"
                                                    title="Sin optimizar."
                                                    onClick={() => void hacer(() => api.usarPromoOriginal(a.id), "Se volvió al original.")}
                                                    disabled={ocupado}
                                                >
                                                    Usar la original
                                                </button>
                                            )}
                                            <button
                                                type="button"
                                                className="btn-mini btn-mini--peligro"
                                                onClick={() => setPorQuitar(a)}
                                                disabled={ocupado}
                                            >
                                                Quitar
                                            </button>
                                        </div>
                                    </li>
                                );
                            })}
                        </ol>
                    )}

                    <div className="est-fila">
                        <Tarjeta titulo={archivos.length === 0 ? "Subir una publicidad" : "Agregar otra"}>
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
                            {lleno ? (
                                <p className="est-nota">
                                    Ya hay {carrusel.maximo}, el máximo. Quitá una para agregar otra.
                                </p>
                            ) : (
                                <div
                                    className={`promo-soltar ${arrastrando ? "promo-soltar--encima" : ""}`}
                                    role="button"
                                    tabIndex={0}
                                    aria-disabled={!puedeAgregar}
                                    onClick={() => puedeAgregar && inputRef.current?.click()}
                                    onKeyDown={(e) => {
                                        if ((e.key === "Enter" || e.key === " ") && puedeAgregar) {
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
                                    <p className="promo-soltar-ayuda">Se agrega al final. Mejor en vertical.</p>
                                </div>
                            )}
                            <ul className="promo-requisitos" aria-label="Requisitos">
                                <li>Video MP4, WebM o MOV</li>
                                <li>Imagen JPG, PNG o WebP</li>
                                <li>Hasta {DURACION_MAXIMA_VIDEO_SEGUNDOS} segundos</li>
                                <li>Hasta 35 MB</li>
                                <li className="promo-requisitos--no">Sin GIF</li>
                            </ul>
                        </Tarjeta>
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
                abierto={porQuitar !== null}
                titulo="Se va a quitar esta publicidad del carrusel."
                cambios={[
                    {
                        etiqueta: porQuitar ? `Publicidad ${archivos.findIndex((a) => a.id === porQuitar.id) + 1}` : "Publicidad",
                        antes: "En el carrusel",
                        despues: "Quitada",
                    },
                ]}
                textoConfirmar="Sí, quitar"
                onConfirmar={() => {
                    const a = porQuitar;
                    setPorQuitar(null);
                    if (a) void hacer(() => api.deletePromo(a.id), "Publicidad quitada.");
                }}
                onCancelar={() => setPorQuitar(null)}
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
                            Así la verá un cliente.
                            {pendiente.archivo.size > 0 && ` Pesa ${megas(pendiente.archivo.size)}.`}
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
                                {subiendo ? "Subiendo…" : "Agregar al carrusel"}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </section>
    );
}

// Qué pasó con la compresión automática, en una línea.
function PesoPromo({ o }: { o: OptimizacionPromo }) {
    const antes = o.bytesOriginal;
    const despues = o.bytesFinal;
    switch (o.estado) {
        case "optimizando":
            return (
                <p className="conf-campo-ayuda promo-peso promo-peso--trabajando">
                    <span className="promo-peso-giro" aria-hidden="true" />
                    Optimizando… {antes !== null && `(${megas(antes)})`}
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
                    {o.detalle ?? "Ya era liviana."}
                </p>
            );
        case "fallo":
            return (
                <p className="conf-campo-ayuda promo-peso promo-peso--aviso">
                    No se pudo optimizar{antes !== null ? ` (${megas(antes)})` : ""}; funciona igual.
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
