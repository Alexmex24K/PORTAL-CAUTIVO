import {
    Wifi,
    History,
    ClipboardList,
    Ban,
    Zap,
    Megaphone,
    Settings,
    Users,
    BarChart3,
    Bell,
    Activity,
    Wifi as WifiMarca,
    type LucideIcon,
} from "lucide-react";

export type VistaId =
    | "conectados"
    | "estadisticas"
    | "red"
    | "historial"
    | "clientes"
    | "bloqueados"
    | "exclusivos"
    | "logs"
    | "publicidad"
    | "notificaciones"
    | "configuracion";

interface ItemMenu {
    id: VistaId;
    etiqueta: string;
    Icono: LucideIcon;
}

interface SeccionMenu {
    titulo: string;
    items: ItemMenu[];
}

// Agrupado por tema, al estilo de la barra lateral de Ajustes de macOS:
// secciones con título tenue en mayúsculas y filas con ícono + etiqueta.
// Los íconos son de Lucide (lucide.dev), trazo fino, MIT — se importan como
// componentes en vez de emojis para que se puedan tintar con CSS y queden
// parejos en cualquier sistema operativo.
const SECCIONES: SeccionMenu[] = [
    {
        titulo: "Red",
        items: [
            { id: "conectados", etiqueta: "Dispositivos conectados", Icono: Wifi },
            // Va acá y no en "Sistema" porque es el paso atrás del renglón de
            // arriba: la misma red, pero mirada a lo largo de dos semanas en vez
            // de en este instante.
            { id: "estadisticas", etiqueta: "Estadísticas", Icono: BarChart3 },
            // 1.40.0: consumo por cliente, test de velocidad y tracert.
            { id: "red", etiqueta: "Monitoreo de red", Icono: Activity },
        ],
    },
    {
        titulo: "Historial",
        items: [
            // Ojo con los ids: "historial" es la lista por DISPOSITIVO y
            // "clientes" el reporte por PERSONA. Los nombres visibles se
            // cambiaron después y quedaron cruzados respecto a los ids.
            { id: "historial", etiqueta: "Clientes Registrados", Icono: Users },
            { id: "clientes", etiqueta: "Histórico De Conexiones", Icono: History },
            { id: "logs", etiqueta: "Logs", Icono: ClipboardList },
        ],
    },
    {
        titulo: "Clientes",
        items: [
            { id: "bloqueados", etiqueta: "Bloqueados", Icono: Ban },
            { id: "exclusivos", etiqueta: "Clientes exclusivos", Icono: Zap },
        ],
    },
    {
        titulo: "Sistema",
        items: [
            { id: "publicidad", etiqueta: "Publicidad", Icono: Megaphone },
            // Desde la 1.18.0: el historial de todo lo que avisó la campanita.
            { id: "notificaciones", etiqueta: "Notificaciones", Icono: Bell },
            { id: "configuracion", etiqueta: "Configuración", Icono: Settings },
        ],
    },
];

interface Props {
    vista: VistaId;
    onCambiarVista: (vista: VistaId) => void;
    conteos: { conectados: number; bloqueados: number; exclusivos: number; notificaciones?: number; graves?: number };
}

export function Sidebar({ vista, onCambiarVista, conteos }: Props) {
    function contarDe(id: VistaId): number | null {
        // "Clientes Registrados" (historial) no lleva contador a propósito: es un
        // registro que solo crece, no un estado que necesite llamar la atención
        // como sí lo hacen los conectados ahora, los bloqueados o los exclusivos.
        if (id === "conectados") return conteos.conectados;
        if (id === "bloqueados") return conteos.bloqueados;
        if (id === "exclusivos") return conteos.exclusivos;
        // Lo que falta atender: avisos sin ver + alertas graves abiertas.
        if (id === "notificaciones") return conteos.notificaciones ?? null;
        return null;
    }

    return (
        <aside className="sidebar">
            {/* La marca (rediseño 1.25.0, sin punto rojo desde la 1.25.1): un sello con el ícono del WiFi y la
                palabra PortalWifi con sus colores de siempre (Portal rojo, Wifi
                verde), y debajo de quién es el panel. */}
            <div className="sidebar-marca">
                <span className="sidebar-sello" aria-hidden="true">
                    <WifiMarca size={20} strokeWidth={2.4} />
                </span>
                <span className="sidebar-marca-texto">
                    <span className="sidebar-marca-nombre">
                        <span className="marca-nombre">Portal</span>
                        <span className="marca-wifi">Wifi</span>
                    </span>
                    <span className="sidebar-marca-bajada">Panel de administración</span>
                </span>
            </div>

            <nav className="sidebar-nav">
                {SECCIONES.map((seccion) => (
                    <div className="sidebar-seccion" key={seccion.titulo}>
                        <p className="sidebar-seccion-titulo">{seccion.titulo}</p>
                        {seccion.items.map((item) => {
                            const conteo = contarDe(item.id);
                            return (
                                <button
                                    key={item.id}
                                    type="button"
                                    className={`sidebar-item ${vista === item.id ? "activo" : ""}`}
                                    onClick={() => onCambiarVista(item.id)}
                                >
                                    <item.Icono className="sidebar-icono" size={17} strokeWidth={1.75} aria-hidden="true" />
                                    <span className="sidebar-etiqueta">{item.etiqueta}</span>
                                    {conteo !== null && conteo > 0 && (
                                        <span
                                            className={`sidebar-conteo ${
                                                item.id === "notificaciones" && (conteos.graves ?? 0) > 0 ? "sidebar-conteo--grave" : ""
                                            }`}
                                        >
                                            {conteo}
                                        </span>
                                    )}
                                </button>
                            );
                        })}
                    </div>
                ))}
            </nav>

            <div className="sidebar-pie">
                <span className="sidebar-pie-punto" aria-hidden="true" />
                Sistema PORTALWIFI · v{__APP_VERSION__}
            </div>
        </aside>
    );
}

// El nombre visible de cada pantalla, para el título de la barra superior.
export function etiquetaDeVista(id: VistaId): string {
    for (const s of SECCIONES) {
        const item = s.items.find((i) => i.id === id);
        if (item) return item.etiqueta;
    }
    return "";
}

export function esVista(valor: string): valor is VistaId {
    return SECCIONES.some((s) => s.items.some((i) => i.id === valor));
}
