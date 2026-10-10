import { useEffect, useRef, useState } from "react";
import { Bell } from "lucide-react";
import type { CampanaDatos, Notificacion } from "../api/types";
import { api, ApiError } from "../api/client";
import { NOMBRE_CATEGORIA, NOMBRE_NIVEL, haceCuanto, luzDe, textoEstado } from "./notificacionesUi";

interface Props {
    datos: CampanaDatos | null;
    // Algo cambió (se vieron, se solucionó una): el padre vuelve a pedir la lista.
    onCambio: () => void;
    onVerTodas: () => void;
}

// CAMPANITA DE LA BARRA SUPERIOR (1.18.0)
//
// Muestra siempre los últimos 5 avisos, se hayan visto o no; las alertas
// graves abiertas van arriba aunque sean más viejas. El número sobre la
// campanita cuenta sólo lo que falta atender: avisos sin ver + graves
// abiertas. Al abrirla, los avisos nuevos se dan por vistos: se apaga el
// número, pero los avisos SIGUEN en la lista (antes desaparecían). Una grave
// sigue contando hasta que se soluciona sola o se la marca como solucionada.
// Todo el historial está en el menú lateral → Notificaciones.
export function CampanaNotificaciones({ datos, onCambio, onVerTodas }: Props) {
    const [abierto, setAbierto] = useState(false);
    const [cerrando, setCerrando] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const contenedor = useRef<HTMLDivElement>(null);
    const vioAlgo = useRef(false);

    function cerrar(): void {
        setAbierto(false);
        setError(null);
        if (vioAlgo.current) {
            vioAlgo.current = false;
            onCambio();
        }
    }

    function abrir(): void {
        setAbierto(true);
        const nuevas = (datos?.notificaciones ?? []).filter((n) => n.estado === "nueva").map((n) => n.id);
        if (nuevas.length > 0) {
            // Si falla, no pasa nada: siguen como nuevas la próxima vez.
            api.marcarNotificacionesVistas(nuevas)
                .then(() => {
                    vioAlgo.current = true;
                })
                .catch(() => undefined);
        }
    }

    useEffect(() => {
        if (!abierto) return;
        function alClickearAfuera(e: MouseEvent): void {
            if (contenedor.current && !contenedor.current.contains(e.target as Node)) cerrar();
        }
        function alPresionarTecla(e: KeyboardEvent): void {
            if (e.key === "Escape") cerrar();
        }
        document.addEventListener("mousedown", alClickearAfuera);
        document.addEventListener("keydown", alPresionarTecla);
        return () => {
            document.removeEventListener("mousedown", alClickearAfuera);
            document.removeEventListener("keydown", alPresionarTecla);
        };
        // cerrar() lee refs y props actuales; no hace falta re-suscribirse.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [abierto]);

    function marcarSolucionada(n: Notificacion): void {
        setCerrando(n.id);
        setError(null);
        api.marcarAlertaSolucionada(n.id)
            .then(() => onCambio())
            .catch((err) => setError(err instanceof ApiError ? err.message : "No se pudo marcar como solucionada."))
            .finally(() => setCerrando(null));
    }

    const lista = datos?.notificaciones ?? [];
    const pendientes = (datos?.sinVer ?? 0) + (datos?.abiertas ?? 0);
    const graves = datos?.abiertas ?? 0;
    const etiqueta =
        pendientes === 0
            ? "Notificaciones: nada pendiente"
            : graves > 0
              ? `${graves} ${graves === 1 ? "alerta grave abierta" : "alertas graves abiertas"}`
              : `${pendientes} ${pendientes === 1 ? "aviso sin ver" : "avisos sin ver"}`;

    return (
        <div className="campana" ref={contenedor}>
            <button
                type="button"
                className="icon-btn campana-boton"
                onClick={() => (abierto ? cerrar() : abrir())}
                aria-label={etiqueta}
                aria-haspopup="dialog"
                aria-expanded={abierto}
                title={etiqueta}
            >
                <Bell size={17} strokeWidth={1.9} aria-hidden="true" />
                {pendientes > 0 && (
                    // El número toma el color de lo más grave que falta atender.
                    <span
                        className={`campana-conteo ${
                            graves > 0 ? "campana-conteo-grave" : datos?.nivelPendiente === "atencion" ? "campana-conteo-atencion" : ""
                        }`}
                    >
                        {pendientes}
                    </span>
                )}
            </button>

            {abierto && (
                <div className="campana-panel cam" role="dialog" aria-label="Notificaciones">
                    <div className="cam-cabeza">
                        <strong>Notificaciones</strong>
                        <span className="cam-cabeza-nota">
                            {graves > 0
                                ? `${graves} ${graves === 1 ? "alerta abierta" : "alertas abiertas"}`
                                : datos && datos.sinVer > 0
                                  ? `${datos.sinVer} sin ver`
                                  : "Nada pendiente"}
                        </span>
                    </div>

                    {error && <p className="campana-error">{error}</p>}
                    {lista.length === 0 && <p className="campana-vacio">Todavía no hay ninguna notificación.</p>}

                    <ul className="cam-lista">
                        {lista.map((n) => (
                            <li key={n.id} className={`cam-item cam-item--${n.estado} niv niv--${n.nivel}`}>
                                <span className={`barra-punto barra-punto--${luzDe(n)}`} aria-hidden="true" />
                                <div className="cam-item-cuerpo">
                                    <p className="cam-item-titulo">
                                        <span className={`niv-etiqueta niv-etiqueta--${n.nivel}`}>{NOMBRE_NIVEL[n.nivel]}</span>
                                        {n.estado === "nueva" && <span className="niv-nueva">Nueva</span>}
                                        <span>{n.titulo}</span>
                                    </p>
                                    <p className="cam-item-mensaje">{n.mensaje}</p>
                                    <p className="cam-item-pie">
                                        <span>{haceCuanto(n.created_at)}</span>
                                        <span>{NOMBRE_CATEGORIA[n.categoria]}</span>
                                        {n.estado !== "nueva" && <span className={`cam-estado cam-estado--${n.estado}`}>{textoEstado(n)}</span>}
                                    </p>
                                    {n.estado === "abierta" && (
                                        <button
                                            type="button"
                                            className="btn-mini cam-solucionar"
                                            disabled={cerrando === n.id}
                                            onClick={() => marcarSolucionada(n)}
                                        >
                                            {cerrando === n.id ? "Marcando…" : "Marcar como solucionada"}
                                        </button>
                                    )}
                                </div>
                            </li>
                        ))}
                    </ul>

                    <button
                        type="button"
                        className="cam-ver-todas"
                        onClick={() => {
                            cerrar();
                            onVerTodas();
                        }}
                    >
                        Ver todas las notificaciones →
                    </button>
                </div>
            )}
        </div>
    );
}
