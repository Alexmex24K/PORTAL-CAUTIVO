import { useEffect, useRef, useState } from "react";
import { api, ApiError, guardarComoArchivo, huellaDe } from "../api/client";
import type { Comprobacion, ResultadoRestauracion } from "../api/types";

interface Props {
    abierto: boolean;
    onCerrar: () => void;
    // Para refrescar la pantalla de configuración cuando la restauración cambió
    // los valores que se están mostrando.
    onRestaurado: () => void;
}

// El orden importa: es el que se muestra, y cuenta la historia de cuándo se
// revisó cada cosa.
const ETAPAS: Array<["antes" | "durante" | "despues", string]> = [
    ["antes", "Antes de crearlo"],
    ["durante", "Mientras se crea"],
    ["despues", "Ya creado"],
];

type Paso = "elegir" | "exportar" | "comprobando" | "importar" | "listo";

// Respaldo de la configuración y de los clientes.
//
// La ventana arranca preguntando qué se quiere hacer, porque exportar e
// importar son cosas muy distintas y una de ellas modifica la base: conviene
// que haya que elegir a propósito, no que estén las dos a un clic de distancia.

export function RespaldoDialog({ abierto, onCerrar, onRestaurado }: Props) {
    const [paso, setPaso] = useState<Paso>("elegir");
    const [trabajando, setTrabajando] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [archivo, setArchivo] = useState<File | null>(null);
    const [resultado, setResultado] = useState<ResultadoRestauracion | null>(null);
    const [comprobaciones, setComprobaciones] = useState<Comprobacion[]>([]);
    const inputArchivo = useRef<HTMLInputElement>(null);

    // Cada vez que se abre, vuelve a empezar: si la última vez terminó en la
    // pantalla de "listo", abrirla de nuevo y encontrarse ahí sería confuso.
    useEffect(() => {
        if (!abierto) return;
        setPaso("elegir");
        setError(null);
        setArchivo(null);
        setResultado(null);
        setComprobaciones([]);
        setTrabajando(false);
    }, [abierto]);

    useEffect(() => {
        if (!abierto) return;
        function onKey(e: KeyboardEvent): void {
            // Mientras se está restaurando no se cierra: la operación ya salió
            // hacia el servidor y cerrar sólo escondería lo que está pasando.
            if (e.key === "Escape" && !trabajando) onCerrar();
        }
        document.addEventListener("keydown", onKey);
        return () => document.removeEventListener("keydown", onKey);
    }, [abierto, trabajando, onCerrar]);

    if (!abierto) return null;

    // El archivo se revisa antes de entregarlo, y las comprobaciones quedan a la
    // vista. Un respaldo que no sirve es peor que no tener respaldo: da
    // tranquilidad sin darla, y eso sólo se descubre el día que hace falta.
    async function exportar(): Promise<void> {
        setTrabajando(true);
        setError(null);
        setComprobaciones([]);
        setPaso("comprobando");
        try {
            const r = await api.generarRespaldo();

            // SEXTA COMPROBACIÓN, y esta se hace acá y no en el servidor.
            //
            // Las cinco de antes dicen que el archivo salió bien de allá. Esta
            // dice que llegó bien hasta acá: se recalcula su huella sobre lo
            // recibido y se compara con la que mandó el servidor.
            //
            // Va ANTES de guardar a propósito. Un navegador no puede borrar un
            // archivo que ya escribió, así que la única forma de que no quede
            // uno dañado en la carpeta de descargas es no escribirlo nunca.
            const huella = await huellaDe(r.contenido);
            const llegoEntero = huella === null || huella === r.huellaArchivo;

            setComprobaciones([
                ...r.comprobaciones,
                {
                    etapa: "despues",
                    nombre: "El archivo llegó entero",
                    ok: llegoEntero,
                    detalle:
                        huella === null
                            ? "Este navegador no permite comprobar la huella; se guardó igual."
                            : llegoEntero
                              ? `Su huella coincide con la del servidor (${r.huellaArchivo.slice(0, 12)}…).`
                              : "Lo que llegó no coincide con lo que generó el servidor: NO se guardó el archivo.",
                },
            ]);

            if (!llegoEntero) {
                setError(
                    "El archivo se dañó en el camino y no se guardó. Volvé a intentar; si sigue pasando, avisá a soporte."
                );
                return;
            }

            guardarComoArchivo(r.nombre, r.contenido);
        } catch (e) {
            setError(e instanceof ApiError ? e.message : "No se pudo generar el archivo.");
            if (e instanceof ApiError && Array.isArray(e.detalles?.comprobaciones)) {
                setComprobaciones(e.detalles.comprobaciones as Comprobacion[]);
            }
        } finally {
            setTrabajando(false);
        }
    }

    async function restaurar(): Promise<void> {
        if (!archivo) return;
        setTrabajando(true);
        setError(null);
        try {
            const contenido = await archivo.text();
            const r = await api.restaurarRespaldo(contenido);
            setResultado(r);
            setPaso("listo");
            onRestaurado();
        } catch (e) {
            setError(e instanceof ApiError ? e.message : "No se pudo restaurar el archivo.");
        } finally {
            setTrabajando(false);
        }
    }

    return (
        <div className="modal-overlay" role="presentation">
            <div
                className="modal-card modal-respaldo"
                role="dialog"
                aria-modal="true"
                aria-labelledby="respaldo-titulo"
            >
                <h3 id="respaldo-titulo">Respaldo</h3>

                {paso === "elegir" && (
                    <>
                        <p className="modal-subtitulo">¿Qué querés hacer?</p>
                        <div className="respaldo-opciones">
                            <button
                                type="button"
                                className="respaldo-opcion"
                                onClick={() => setPaso("exportar")}
                            >
                                <span className="respaldo-opcion-icono" aria-hidden="true">↓</span>
                                <span className="respaldo-opcion-titulo">Exportar</span>
                                <span className="respaldo-opcion-ayuda">
                                    Descargar un archivo con la configuración y los clientes, para
                                    poder volver a este punto más adelante.
                                </span>
                            </button>

                            <button
                                type="button"
                                className="respaldo-opcion"
                                onClick={() => setPaso("importar")}
                            >
                                <span className="respaldo-opcion-icono" aria-hidden="true">↑</span>
                                <span className="respaldo-opcion-titulo">Importar</span>
                                <span className="respaldo-opcion-ayuda">
                                    Restaurar un archivo guardado antes. Se combina con lo que ya
                                    hay: no borra clientes.
                                </span>
                            </button>
                        </div>

                        <div className="modal-acciones">
                            <button className="btn-secondary" type="button" onClick={onCerrar}>
                                Cancelar
                            </button>
                        </div>
                    </>
                )}

                {paso === "exportar" && (
                    <div className="respaldo-paso">
                        <p className="modal-subtitulo">Se va a descargar un archivo con:</p>
                        <ul className="respaldo-lista">
                            <li>La configuración: duración de sesión, espera y velocidad predeterminada.</li>
                            <li>Los clientes registrados: cédula, nombre y teléfonos.</li>
                            <li>La velocidad propia de los equipos que tengan una distinta.</li>
                        </ul>
                        <p className="respaldo-nota">
                            No incluye el historial de conexiones ni los registros: eso se descarga
                            desde su propia pantalla.
                        </p>
                        <p className="respaldo-aviso">
                            El archivo lleva cédulas y teléfonos de clientes reales. Guardalo en el
                            servidor: no lo mandes por correo ni lo subas a ningún lado.
                        </p>

                        {error && <p className="error-text">{error}</p>}

                        <div className="modal-acciones">
                            <button
                                className="btn-secondary"
                                type="button"
                                onClick={() => setPaso("elegir")}
                                disabled={trabajando}
                            >
                                Volver
                            </button>
                            <button
                                className="portal-btn"
                                type="button"
                                onClick={() => void exportar()}
                                disabled={trabajando}
                            >
                                {trabajando ? "Generando..." : "Descargar"}
                            </button>
                        </div>
                    </div>
                )}

                {paso === "comprobando" && (
                    <div className="respaldo-paso">
                        <p className="modal-subtitulo">
                            {trabajando
                                ? "Revisando el respaldo..."
                                : error
                                  ? "El respaldo no se entregó"
                                  : "Respaldo comprobado y descargado"}
                        </p>

                        <ul className="respaldo-chequeos">
                            {ETAPAS.map(([etapa, titulo]) => {
                                const deEsta = comprobaciones.filter((c) => c.etapa === etapa);
                                if (deEsta.length === 0) return null;
                                return (
                                    <li key={etapa} className="respaldo-chequeo-grupo">
                                        <span className="respaldo-chequeo-etapa">{titulo}</span>
                                        {deEsta.map((c) => (
                                            <span
                                                key={c.nombre}
                                                className={`respaldo-chequeo ${c.ok ? "ok" : "mal"}`}
                                            >
                                                <span className="respaldo-chequeo-marca" aria-hidden="true">
                                                    {c.ok ? "✓" : "✕"}
                                                </span>
                                                <span>
                                                    <strong>{c.nombre}</strong>
                                                    <em>{c.detalle}</em>
                                                </span>
                                            </span>
                                        ))}
                                    </li>
                                );
                            })}
                        </ul>

                        {trabajando && <p className="respaldo-nota">Comprobando...</p>}
                        {error && <p className="error-text">{error}</p>}

                        <div className="modal-acciones">
                            <button
                                className="btn-secondary"
                                type="button"
                                onClick={() => setPaso("elegir")}
                                disabled={trabajando}
                            >
                                Volver
                            </button>
                            <button
                                className="portal-btn"
                                type="button"
                                onClick={onCerrar}
                                disabled={trabajando}
                            >
                                Listo
                            </button>
                        </div>
                    </div>
                )}

                {paso === "importar" && (
                    <div className="respaldo-paso">
                        <p className="modal-subtitulo">Elegí el archivo de respaldo</p>

                        <input
                            ref={inputArchivo}
                            type="file"
                            accept="application/json,.json"
                            className="respaldo-archivo-input"
                            onChange={(e) => {
                                setArchivo(e.target.files?.[0] ?? null);
                                setError(null);
                            }}
                        />
                        <button
                            type="button"
                            className="respaldo-selector"
                            onClick={() => inputArchivo.current?.click()}
                            disabled={trabajando}
                        >
                            {archivo ? archivo.name : "Buscar archivo..."}
                        </button>

                        <p className="respaldo-nota">
                            Lo que esté en el archivo se agrega o se actualiza. Lo que no esté se
                            deja como está, así que restaurar un respaldo viejo no hace desaparecer
                            a nadie que se haya registrado después.
                        </p>

                        {error && <p className="error-text">{error}</p>}

                        <div className="modal-acciones">
                            <button
                                className="btn-secondary"
                                type="button"
                                onClick={() => setPaso("elegir")}
                                disabled={trabajando}
                            >
                                Volver
                            </button>
                            <button
                                className="portal-btn"
                                type="button"
                                onClick={() => void restaurar()}
                                disabled={trabajando || !archivo}
                            >
                                {trabajando ? "Restaurando..." : "Restaurar"}
                            </button>
                        </div>
                    </div>
                )}

                {paso === "listo" && resultado && (
                    <div className="respaldo-paso">
                        <p className="modal-subtitulo">Respaldo restaurado</p>
                        <ul className="modal-cambios">
                            <li>
                                <span className="modal-cambio-label">Clientes</span>
                                <span className="modal-cambio-valores">{resultado.clientes}</span>
                            </li>
                            <li>
                                <span className="modal-cambio-label">Teléfonos nuevos</span>
                                <span className="modal-cambio-valores">{resultado.telefonos}</span>
                            </li>
                            <li>
                                <span className="modal-cambio-label">Velocidades propias</span>
                                <span className="modal-cambio-valores">{resultado.anchoDeBanda}</span>
                            </li>
                            <li>
                                <span className="modal-cambio-label">Ajustes</span>
                                <span className="modal-cambio-valores">{resultado.configuracion}</span>
                            </li>
                        </ul>

                        {resultado.velocidadesPendientes > 0 && (
                            <p className="respaldo-nota">
                                {resultado.velocidadesPendientes === 1
                                    ? "Un equipo con velocidad propia no está conectado ahora, así que su límite se le aplicará cuando vuelva."
                                    : `${resultado.velocidadesPendientes} equipos con velocidad propia no están conectados ahora, así que su límite se les aplicará cuando vuelvan.`}
                            </p>
                        )}

                        <div className="modal-acciones">
                            <button className="portal-btn" type="button" onClick={onCerrar}>
                                Listo
                            </button>
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
}
