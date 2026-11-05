import type {
    EstadoRespaldos,
    ArchivoDeLogs,
    AuditLogEntry,
    AuthUser,
    Notificacion,
    CampanaDatos,
    HistorialNotificaciones,
    ClienteBloqueado,
    ClienteConectado,
    ClienteExclusivo,
    ClienteHistorial,
    ClientSessionEntry,
    EntradaLog,
    Estadisticas,
    EstadoMalla,
    EstadoCedulaApi,
    PruebaCedula,
    AltaAp,
    ParametroPendiente,
    PersonaRegistrada,
    ConsumoRed,
    ResumenRed,
    PruebaRed,
    CarruselResponse,
    ResumenCliente,
    RespaldoGenerado,
    ResultadoRestauracion,
    SettingsResponse,
    StatusResponse,
    TipoLog,
} from "./types";

export type FormatoDescarga = "excel" | "pdf" | "txt";

const EXTENSIONES: Record<FormatoDescarga, string> = { excel: "xlsx", pdf: "pdf", txt: "txt" };

const TOKEN_STORAGE_KEY = "wifi_dashboard_jwt";

export function getStoredToken(): string | null {
    return localStorage.getItem(TOKEN_STORAGE_KEY);
}

export function setStoredToken(token: string | null): void {
    if (token) {
        localStorage.setItem(TOKEN_STORAGE_KEY, token);
    } else {
        localStorage.removeItem(TOKEN_STORAGE_KEY);
    }
}

export class ApiError extends Error {
    status: number;
    // El cuerpo completo de la respuesta de error. Algunos endpoints mandan más
    // que un mensaje —el respaldo devuelve cuál de sus comprobaciones falló— y
    // sin esto esa información se perdía en el camino.
    detalles: Record<string, unknown> | null;

    constructor(message: string, status: number, detalles: Record<string, unknown> | null = null) {
        super(message);
        this.status = status;
        this.detalles = detalles;
    }
}

// Aviso de "se venció la sesión", para que la aplicación vuelva al login.
//
// Antes acá solo se borraba el token guardado, pero nadie le avisaba a React:
// el estado seguía diciendo que había un usuario, el panel seguía en pantalla
// y sus consultas periódicas seguían saliendo. Cada una devolvía 401 y
// aparecía otro cartel de error, en bucle, sin forma de volver al login salvo
// recargando a mano.
type ManejadorSesionVencida = () => void;
let alVencerSesion: ManejadorSesionVencida | null = null;

export function registrarSesionVencida(manejador: ManejadorSesionVencida | null): void {
    alVencerSesion = manejador;
}

// Un 401 en el propio login es "usuario o contraseña incorrectos", no una
// sesión vencida: ahí no hay nada que cerrar.
function manejarNoAutorizado(path: string): void {
    if (path.startsWith("/auth/login")) return;
    setStoredToken(null);
    alVencerSesion?.();
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
    const token = getStoredToken();
    const headers: Record<string, string> = {
        "Content-Type": "application/json",
        ...(options.headers as Record<string, string> | undefined),
    };
    if (token) {
        headers.Authorization = `Bearer ${token}`;
    }

    // no-store: el panel siempre quiere el dato de ahora, y además evita que el
    // navegador mande If-None-Match. Cuando lo mandaba, la respuesta podía
    // volver como 304 sin cuerpo y acá abajo se tomaba por error ("Error 304").
    const res = await fetch(`/api${path}`, { ...options, headers, cache: "no-store" });

    if (!res.ok) {
        let message = `Error ${res.status}`;
        let detalles: Record<string, unknown> | null = null;
        try {
            const body = await res.json();
            message = body.error ?? message;
            detalles = body;
        } catch {
            // el cuerpo no era JSON, se usa el mensaje genérico
        }
        if (res.status === 401) {
            manejarNoAutorizado(path);
        }
        throw new ApiError(message, res.status, detalles);
    }

    if (res.status === 204) {
        return undefined as T;
    }
    return res.json() as Promise<T>;
}

// Huella SHA-256 de un texto, igual que la que calcula el servidor.
//
// crypto.subtle sólo existe en contextos seguros: el panel va por HTTPS, así
// que está. Si algún día no estuviera, se devuelve null y quien llama decide
// —mejor eso que romper la descarga por no poder comprobarla—.
export async function huellaDe(texto: string): Promise<string | null> {
    if (!globalThis.crypto?.subtle) return null;
    const datos = new TextEncoder().encode(texto);
    const resumen = await globalThis.crypto.subtle.digest("SHA-256", datos);
    return Array.from(new Uint8Array(resumen))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
}

// Guarda un texto como archivo, sin pasar por el servidor. Se usa para el
// respaldo, que llega como texto dentro de la respuesta ya comprobada.
export function guardarComoArchivo(nombre: string, contenido: string): void {
    const blob = new Blob([contenido], { type: "application/json" });
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = nombre;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(objectUrl);
}

// Descarga autenticada: no se puede usar un <a href> directo porque el
// endpoint exige el Bearer token, así que se pide como blob y se dispara la
// descarga a mano.
async function descargar(url: string, nombrePorDefecto: string): Promise<void> {
    const token = getStoredToken();
    // Igual que en request(): sin cache, para que una descarga nunca devuelva
    // un archivo viejo ni un 304 sin cuerpo.
    const res = await fetch(url, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        cache: "no-store",
    });
    if (!res.ok) {
        // Las descargas van por su propio camino, pero un 401 acá significa lo
        // mismo que en cualquier otra llamada.
        if (res.status === 401) manejarNoAutorizado(url.replace(/^\/api/, ""));
        throw new ApiError(`Error ${res.status} descargando el archivo`, res.status);
    }

    const disposition = res.headers.get("Content-Disposition") ?? "";
    const match = /filename="(.+)"/.exec(disposition);
    const filename = match?.[1] ?? nombrePorDefecto;

    const blob = await res.blob();
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(objectUrl);
}

// Subida de archivo: no se puede pasar por request() porque esa siempre fija
// Content-Type: application/json — para FormData hay que dejar que el propio
// navegador ponga el boundary del multipart.
async function subirArchivo<T>(path: string, formData: FormData): Promise<T> {
    const token = getStoredToken();
    const res = await fetch(`/api${path}`, {
        method: "POST",
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: formData,
    });

    if (!res.ok) {
        // El 413 lo contesta NGINX, no el backend, y lo manda como página HTML.
        // Sin este caso el `catch` de abajo dejaba el mensaje en "Error 413",
        // que no le dice nada a nadie: pasó el 07-09-2026 con un GIF de 1,48 MB
        // y parecía que el archivo estaba dañado cuando sólo pesaba de más.
        let message =
            res.status === 413
                ? "El archivo es demasiado grande para subirlo."
                : `Error ${res.status}`;
        try {
            const body = await res.json();
            message = body.error ?? message;
        } catch {
            // el cuerpo no era JSON, se usa el mensaje genérico
        }
        if (res.status === 401) manejarNoAutorizado(path);
        throw new ApiError(message, res.status);
    }

    return res.json() as Promise<T>;
}

export const api = {
    login: (username: string, password: string) =>
        request<{ token: string; user: AuthUser }>("/auth/login", {
            method: "POST",
            body: JSON.stringify({ username, password }),
        }),

    me: () => request<{ user: AuthUser }>("/auth/me"),

    verifyPassword: (password: string) =>
        request<{ ok: boolean }>("/auth/verify-password", {
            method: "POST",
            body: JSON.stringify({ password }),
        }),

    // ahora=true: el servidor revisa las luces en el momento (botón Actualizar).
    status: (ahora = false) => request<StatusResponse>(ahora ? "/status?ahora=1" : "/status"),

    sessions: (limit = 20) => request<{ sessions: ClientSessionEntry[] }>(`/clients/sessions?limit=${limit}`),

    getSettings: () => request<SettingsResponse>("/settings"),

    updateSettings: (data: Partial<SettingsResponse>) =>
        request<SettingsResponse>("/settings", { method: "PUT", body: JSON.stringify(data) }),

    // Respaldo de la configuración y de los clientes.
    //
    // El servidor devuelve el archivo YA SERIALIZADO junto con el resultado de
    // sus comprobaciones, y el guardado se hace acá. Así lo que se revisó es
    // exactamente lo que termina en el disco: si el servidor lo generara dos
    // veces, una para revisar y otra para bajar, se estaría revisando un
    // archivo distinto al que queda guardado.
    generarRespaldo: () => request<RespaldoGenerado>("/settings/respaldo"),

    // Restaurar manda el contenido del archivo tal cual lo eligió la persona.
    // No se valida acá a propósito: quien decide si un archivo sirve es el
    // servidor, que es el que conoce el formato, y así hay una sola verdad.
    restaurarRespaldo: (contenido: string) =>
        request<ResultadoRestauracion>("/settings/respaldo", { method: "POST", body: contenido }),

    auditLogs: (limit = 20) => request<{ logs: AuditLogEntry[] }>(`/audit?limit=${limit}`),

    restartAp: () =>
        request<{ ok: boolean; reiniciados: string[]; fallidos: string[] }>("/unifi/restart-ap", {
            method: "POST",
        }),

    abrirPanelUnifi: (password: string) =>
        request<{ ok: boolean; host?: string | null; puerto?: string; ruta?: string }>("/unifi/abrir-panel", {
            method: "POST",
            body: JSON.stringify({ password }),
        }),

    getSsid: () => request<{ nombre: string | null; oculta: boolean }>("/unifi/ssid"),

    // Los dos campos son opcionales; se manda solo lo que cambió.
    setSsid: (cambios: { nombre?: string; oculta?: boolean }) =>
        request<{ ok: boolean; nombre: string | null; oculta: boolean }>("/unifi/ssid", {
            method: "PUT",
            body: JSON.stringify(cambios),
        }),

    // ---- Edición de una persona registrada ----
    // La cédula lleva guion (V-12345678), así que va codificada en la URL.
    getPersona: (cedula: string) => request<PersonaRegistrada>(`/clients/persona/${encodeURIComponent(cedula)}`),

    setCedula: (cedula: string, nueva: string) =>
        request<PersonaRegistrada>(`/clients/persona/${encodeURIComponent(cedula)}/cedula`, {
            method: "PUT",
            body: JSON.stringify({ cedula: nueva }),
        }),

    setTelefono: (cedula: string, telefono: string) =>
        request<PersonaRegistrada>(`/clients/persona/${encodeURIComponent(cedula)}/telefono`, {
            method: "PUT",
            body: JSON.stringify({ telefono }),
        }),

    // Sólo funciona con documentos que no son de personas: el servidor rechaza
    // las cédulas V y E, porque su nombre lo trae la consulta al registro civil.
    setNombre: (cedula: string, nombre: string) =>
        request<PersonaRegistrada>(`/clients/persona/${encodeURIComponent(cedula)}/nombre`, {
            method: "PUT",
            body: JSON.stringify({ nombre }),
        }),

    // Borra a la persona completa: sus datos, teléfonos e historial.
    borrarPersona: (cedula: string) =>
        request<{ cedula: string; nombre: string | null; sesiones: number; telefonos: number; macs: string[] }>(
            `/clients/persona/${encodeURIComponent(cedula)}`,
            { method: "DELETE" }
        ),

    borrarTelefono: (cedula: string, telefono: string) =>
        request<PersonaRegistrada>(
            `/clients/persona/${encodeURIComponent(cedula)}/telefono/${encodeURIComponent(telefono)}`,
            { method: "DELETE" }
        ),

    // Desvincula un equipo: deja de estar asociado a esa persona y la próxima
    // vez que se conecte el portal le pide los datos otra vez.
    borrarEquipo: (cedula: string, mac: string) =>
        request<PersonaRegistrada>(
            `/clients/persona/${encodeURIComponent(cedula)}/equipo/${encodeURIComponent(mac)}`,
            { method: "DELETE" }
        ),

    // TEMPORAL (solo para pruebas): borra todos los clientes registrados.

    // ---- Dispositivos conectados y su control ----
    connected: () => request<{ clientes: ClienteConectado[] }>("/control/connected"),

    // minutos = 0 -> bloqueo de por vida
    block: (mac: string, minutos: number, hostname?: string) =>
        request<{ bloqueo: ClienteBloqueado }>(`/control/${encodeURIComponent(mac)}/block`, {
            method: "POST",
            body: JSON.stringify({ minutos, hostname }),
        }),

    changeBlockTime: (mac: string, minutos: number) =>
        request<{ bloqueo: ClienteBloqueado }>(`/control/${encodeURIComponent(mac)}/block`, {
            method: "PUT",
            body: JSON.stringify({ minutos }),
        }),

    unblock: (mac: string) =>
        request<{ ok: boolean }>(`/control/${encodeURIComponent(mac)}/block`, { method: "DELETE" }),

    // minutos = 0 -> no vence nunca. Solo tiene efecto si el cliente tiene
    // una sesión activa en este momento.
    // persistente = el tiempo se le vuelve a aplicar en cada conexión, no solo
    // a la sesión actual.
    extendSession: (mac: string, minutos: number, persistente = false) =>
        request<{ mac: string; expiresAt: string; segundosRestantes: number; sesionSinVencimiento: boolean }>(
            `/control/${encodeURIComponent(mac)}/session`,
            { method: "PUT", body: JSON.stringify({ minutos, persistente }) }
        ),

    // Devuelve la sesión a la duración por defecto del sistema y saca al
    // cliente de la lista de exclusivos por tiempo.
    resetSession: (mac: string) =>
        request<{ mac: string; expiresAt: string; segundosRestantes: number }>(
            `/control/${encodeURIComponent(mac)}/session`,
            { method: "DELETE" }
        ),

    blocked: () => request<{ bloqueados: ClienteBloqueado[] }>("/control/blocked"),

    setBandwidth: (mac: string, downMbps: number, upMbps: number, hostname?: string) =>
        request<{ exclusivo: ClienteExclusivo }>(`/control/${encodeURIComponent(mac)}/bandwidth`, {
            method: "PUT",
            body: JSON.stringify({ down_mbps: downMbps, up_mbps: upMbps, hostname }),
        }),

    removeBandwidth: (mac: string) =>
        request<{ ok: boolean }>(`/control/${encodeURIComponent(mac)}/bandwidth`, { method: "DELETE" }),

    exclusive: () => request<{ exclusivos: ClienteExclusivo[] }>("/control/exclusive"),

    // ---- Parámetros pendientes: por cédula, para quien todavía no tiene
    // ningún dispositivo utilizable. Se aplican solos en su próxima conexión.
    pending: () => request<{ pendientes: ParametroPendiente[] }>("/control/pending"),

    setPendingBandwidth: (cedula: string, downMbps: number, upMbps: number) =>
        request<{ pendiente: ParametroPendiente }>(`/control/pending/${encodeURIComponent(cedula)}/bandwidth`, {
            method: "PUT",
            body: JSON.stringify({ down_mbps: downMbps, up_mbps: upMbps }),
        }),

    removePendingBandwidth: (cedula: string) =>
        request<{ ok: boolean }>(`/control/pending/${encodeURIComponent(cedula)}/bandwidth`, { method: "DELETE" }),

    setPendingSession: (cedula: string, minutos: number) =>
        request<{ pendiente: ParametroPendiente }>(`/control/pending/${encodeURIComponent(cedula)}/session`, {
            method: "PUT",
            body: JSON.stringify({ minutos }),
        }),

    removePendingSession: (cedula: string) =>
        request<{ ok: boolean }>(`/control/pending/${encodeURIComponent(cedula)}/session`, { method: "DELETE" }),

    // ---- Historial de usuarios que se conectaron con éxito ----
    history: () => request<{ clientes: ClienteHistorial[] }>("/control/history"),

    // Reporte por persona: cuántas veces se conectó y cuántas navegó.
    registeredClients: (desde?: string | null, hasta?: string | null) => {
        const p = new URLSearchParams();
        if (desde) p.set("desde", desde);
        if (hasta) p.set("hasta", hasta);
        const query = p.toString();
        return request<{ clientes: ResumenCliente[] }>(`/clients/registered${query ? `?${query}` : ""}`);
    },

    // ---- Logs ----
    logs: (tipo: TipoLog, desde?: string | null, hasta?: string | null) => {
        const p = new URLSearchParams({ tipo });
        if (desde) p.set("desde", desde);
        if (hasta) p.set("hasta", hasta);
        return request<{ logs: EntradaLog[] }>(`/logs?${p.toString()}`);
    },

    // Descarga los logs con los MISMOS filtros que se están viendo en pantalla.
    downloadLogs: async (
        format: FormatoDescarga,
        tipo: TipoLog,
        desde?: string | null,
        hasta?: string | null
    ): Promise<void> => {
        const p = new URLSearchParams({ format, tipo });
        if (desde) p.set("desde", desde);
        if (hasta) p.set("hasta", hasta);
        await descargar(`/api/logs/export?${p.toString()}`, `logs.${EXTENSIONES[format]}`);
    },

    downloadExport: (format: FormatoDescarga) =>
        descargar(`/api/clients/export?format=${format}`, `clientes-wifi.${EXTENSIONES[format]}`),

    // Descarga el histórico con el MISMO rango de fechas que se está viendo.
    downloadRegisteredClients: async (
        format: FormatoDescarga,
        desde?: string | null,
        hasta?: string | null
    ): Promise<void> => {
        const p = new URLSearchParams({ format });
        if (desde) p.set("desde", desde);
        if (hasta) p.set("hasta", hasta);
        await descargar(
            `/api/clients/registered/export?${p.toString()}`,
            `historico-conexiones.${EXTENSIONES[format]}`
        );
    },

    // ---- Notificaciones del sistema (campanita) ----
    notifications: () => request<CampanaDatos & { total: number }>("/notifications"),
    // La pantalla Notificaciones (1.18.0): todo, con filtros y de a 50.
    historialNotificaciones: (f: {
        estado?: "todas" | "sin_ver" | "graves" | "abiertas";
        categoria?: Notificacion["categoria"] | null;
        nivel?: Notificacion["nivel"] | null;
        q?: string;
        antesDe?: string;
        limite?: number;
    }) => {
        const p = new URLSearchParams();
        if (f.estado && f.estado !== "todas") p.set("estado", f.estado);
        if (f.categoria) p.set("categoria", f.categoria);
        if (f.nivel) p.set("nivel", f.nivel);
        if (f.q) p.set("q", f.q);
        if (f.antesDe) p.set("antesDe", f.antesDe);
        if (f.limite) p.set("limite", String(f.limite));
        const qs = p.toString();
        return request<HistorialNotificaciones>(`/notifications/historial${qs ? `?${qs}` : ""}`);
    },
    marcarTodasNotificacionesVistas: () =>
        request<{ vistas: number }>("/notifications/vistas/todas", { method: "POST", body: JSON.stringify({}) }),
    // Se abrió la campanita: los avisos normales que se vieron dejan de mostrarse.
    marcarNotificacionesVistas: (ids: string[]) =>
        request<{ vistas: number }>("/notifications/vistas", { method: "POST", body: JSON.stringify({ ids }) }),
    // "Ya lo arreglé": cierra una alerta grave.
    marcarAlertaSolucionada: (id: string) =>
        request<{ ok: boolean }>(`/notifications/${id}/solucionada`, { method: "POST", body: JSON.stringify({}) }),

    // ---- Depuración de logs ----
    logArchives: () =>
        request<{ archivos: ArchivoDeLogs[]; proxima: { desde: string; hasta: string } }>("/logs/archives"),

    // Fuerza la depuración del período en curso sin esperar los 2 años.
    purgeLogs: () =>
        request<{ archivo: ArchivoDeLogs }>("/logs/archives", { method: "POST", body: JSON.stringify({}) }),

    // ---- Publicidad (pantalla que se muestra al conectarse) ----
    getPromo: () => request<CarruselResponse>("/promo"),

    uploadPromo: (archivo: File) => {
        const formData = new FormData();
        formData.append("archivo", archivo);
        return subirArchivo<CarruselResponse>("/promo", formData);
    },

    setPromoActivo: (activo: boolean) =>
        request<CarruselResponse>("/promo", { method: "PATCH", body: JSON.stringify({ activo }) }),

    setPromoArchivoActivo: (id: string, activo: boolean) =>
        request<CarruselResponse>(`/promo/archivos/${id}`, { method: "PATCH", body: JSON.stringify({ activo }) }),

    ordenarPromo: (ids: string[]) =>
        request<CarruselResponse>("/promo/orden", { method: "PUT", body: JSON.stringify({ ids }) }),

    deletePromo: (id: string) => request<CarruselResponse>(`/promo/archivos/${id}`, { method: "DELETE" }),
    // Vuelve al archivo tal como se subió, sin optimizar (1.16.0).
    usarPromoOriginal: (id: string) => request<CarruselResponse>(`/promo/archivos/${id}/original`, { method: "POST" }),

    // Cómo viene andando la copia de seguridad automática.
    estadoRespaldos(): Promise<EstadoRespaldos> {
        return request<EstadoRespaldos>("/settings/respaldos");
    },

    // Genera una AHORA, sin esperar las 4 horas: sirve para comprobar que la
    // carpeta elegida funciona de verdad.
    generarRespaldoAhora(): Promise<{ archivo: string; rutaVisible: string; intentos: number }> {
        return request("/settings/respaldos/generar", { method: "POST" });
    },

    // Los ocho indicadores de la pantalla de Estadísticas. El período se pide
    // de una de las dos formas: los últimos N días, o un rango de fechas con
    // las dos puntas incluidas (AAAA-MM-DD). Quien valida es el servidor —él
    // conoce los topes— y devuelve 400 con el motivo si el rango no sirve.
    estadisticas: (rango: { todo: true } | { dias: number } | { desde: string; hasta: string }) => {
        if ("todo" in rango) return request<Estadisticas>("/estadisticas?todo=1");
        if ("dias" in rango) return request<Estadisticas>(`/estadisticas?dias=${rango.dias}`);
        return request<Estadisticas>(
            `/estadisticas?desde=${encodeURIComponent(rango.desde)}&hasta=${encodeURIComponent(rango.hasta)}`
        );
    },

    // ---- Puntos de acceso y malla (Configuración → Puntos de acceso) ----
    // API de cédulas (1.28.0)
    cedulaApi: () => request<EstadoCedulaApi>("/cedula-api"),
    comprobarCedulaApi: () =>
        request<{ prueba: PruebaCedula; estado: EstadoCedulaApi }>("/cedula-api/comprobar", { method: "POST" }),
    guardarCredencialesCedula: (datos: { appId: string; token?: string; forzar?: boolean }) =>
        request<{ prueba: PruebaCedula; estado: EstadoCedulaApi }>("/cedula-api/credenciales", {
            method: "PUT",
            body: JSON.stringify(datos),
        }),

    malla: () => request<EstadoMalla>("/aps"),
    sumarAp: (mac: string, nombre: string) =>
        request<AltaAp>(`/aps/${encodeURIComponent(mac)}/sumar`, { method: "POST", body: JSON.stringify({ nombre }) }),
    reintentarAp: (mac: string) =>
        request<{ alta: AltaAp | null; aviso: string | null }>(`/aps/${encodeURIComponent(mac)}/reintentar`, { method: "POST" }),
    renombrarAp: (mac: string, nombre: string) =>
        request<{ ok: boolean }>(`/aps/${encodeURIComponent(mac)}/nombre`, { method: "PUT", body: JSON.stringify({ nombre }) }),
    ubicarAp: (mac: string, encender: boolean) =>
        request<{ ok: boolean }>(`/aps/${encodeURIComponent(mac)}/ubicar`, { method: "POST", body: JSON.stringify({ encender }) }),
    reiniciarAp: (mac: string) => request<{ ok: boolean }>(`/aps/${encodeURIComponent(mac)}/reiniciar`, { method: "POST" }),
    quitarAp: (mac: string) => request<{ ok: boolean }>(`/aps/${encodeURIComponent(mac)}`, { method: "DELETE" }),
    fijarCanalAp: (mac: string) =>
        request<{ canal: number; seMovio: boolean }>(`/aps/${encodeURIComponent(mac)}/fijar-canal`, { method: "POST" }),
    ignorarAp: (mac: string, ignorar: boolean) =>
        request<{ ok: boolean }>(`/aps/${encodeURIComponent(mac)}/ignorar`, { method: "POST", body: JSON.stringify({ ignorar }) }),
    activarMalla: () => request<{ ok: boolean; cambio: boolean }>("/aps/malla/activar", { method: "POST" }),

    // ---- Módulo Red (1.40.0) ----
    resumenRed: () => request<ResumenRed>("/monitor-red/resumen"),
    consumoRed: () => request<ConsumoRed>("/monitor-red/consumo"),
    pruebasRed: () => request<{ pruebas: PruebaRed[] }>("/monitor-red/pruebas"),
    testVelocidad: () => request<PruebaRed>("/monitor-red/velocidad", { method: "POST" }),
    tracert: (destino: string) =>
        request<PruebaRed>("/monitor-red/tracert", { method: "POST", body: JSON.stringify({ destino }) }),
};
