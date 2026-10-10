import { logger } from "../config/logger";
import { estadoInternet, type EstadoInternet } from "./proveedorService";
import { resumenAps, type ApResumen } from "./mallaService";
import { hayReinicioEnCurso, pedirAlSitioUnifi, unifiConfigurado } from "./unifiService";

// LAS LUCES DE LA BARRA SUPERIOR (1.15.0)
//
// Portal · APs · Internet (la del Panel la pone el navegador: es su propia
// conexión en vivo). Antes había una sola luz, "Red", que mezclaba el AP con
// internet; el usuario pidió separarlas y poder ver CUÁL AP falla.
//
// Se calcula en segundo plano y se guarda la foto: el panel pide /api/status
// cada 2 segundos, y consultar UniFi y nginx en cada pedido (por cada panel
// abierto) sería cargarlos para nada. Cada parte tiene su ritmo:
//
//   APs       cada 5 s   (una consulta a stat/device). Ojo: UniFi tarda
//                         30-60 s en dar por caído un AP que se apagó; la luz
//                         no puede saberlo antes que el controlador.
//   Portal    cada 10 s  la página y la API del portal a través de nginx,
//                         como las pide un teléfono; cada 60 s, además, que
//                         UniFi siga mandando a los invitados al servidor.
//   Internet  lo que dejó la vigilancia del proveedor (cada 15 s).

export type Luz = "verde" | "naranja" | "rojo" | "gris";

export interface EstadoServicios {
    portal: { luz: Luz; texto: string; detalle: string[]; revisado: string | null };
    aps: { luz: Luz; texto: string; aps: ApResumen[]; esperando: number; revisado: string | null };
    internet: { luz: Luz; texto: string; detalle: EstadoInternet };
}

let portal: EstadoServicios["portal"] = { luz: "gris", texto: "Revisando…", detalle: [], revisado: null };
let aps: EstadoServicios["aps"] = { luz: "gris", texto: "Revisando…", aps: [], esperando: 0, revisado: null };
let unifiPortal: { problemas: string[]; revisado: number } | null = null;

const timers: Array<ReturnType<typeof setInterval>> = [];

async function pedir(url: string): Promise<{ ok: boolean; ms: number }> {
    const t = Date.now();
    const control = new AbortController();
    const reloj = setTimeout(() => control.abort(), 5000);
    try {
        const r = await fetch(url, { signal: control.signal });
        await r.text();
        return { ok: r.ok, ms: Date.now() - t };
    } catch {
        return { ok: false, ms: Date.now() - t };
    } finally {
        clearTimeout(reloj);
    }
}

async function revisarConfiguracionUnifi(): Promise<string[]> {
    if (unifiPortal && Date.now() - unifiPortal.revisado < 60_000) return unifiPortal.problemas;
    const problemas: string[] = [];
    try {
        const [ajustes, redes] = await Promise.all([
            pedirAlSitioUnifi("GET", "get/setting"),
            pedirAlSitioUnifi("GET", "rest/wlanconf"),
        ]);
        const g = ajustes.find((s) => s.key === "guest_access");
        if (!g?.portal_enabled) problemas.push("El portal de invitados está apagado en UniFi.");
        else if (g.auth !== "custom" || !g.custom_ip) problemas.push("UniFi no manda a los invitados a este servidor.");
        const invitados = redes.filter((w) => w.is_guest);
        if (invitados.length === 0) problemas.push("No hay ninguna red de invitados en UniFi.");
        else if (!invitados.some((w) => w.enabled)) problemas.push("La red de invitados está apagada en UniFi.");
        unifiPortal = { problemas, revisado: Date.now() };
    } catch {
        // UniFi no contestó: no se sabe, no se inventa un problema.
        return unifiPortal?.problemas ?? [];
    }
    return problemas;
}

async function revisarPortal(): Promise<void> {
    try {
        const [pagina, api] = await Promise.all([pedir("http://nginx/portal/"), pedir("http://nginx/api/portal/promo")]);
        const detalle: string[] = [];
        let luz: Luz = "verde";
        if (!pagina.ok) {
            luz = "rojo";
            detalle.push("La página del portal no carga.");
        }
        if (!api.ok) {
            luz = "rojo";
            detalle.push("El portal no puede registrar a nadie: el sistema no contesta.");
        }
        if (luz === "verde" && Math.max(pagina.ms, api.ms) > 2000) {
            luz = "naranja";
            detalle.push(`Responde lento (${Math.max(pagina.ms, api.ms)} ms).`);
        }
        if (unifiConfigurado()) {
            const problemas = await revisarConfiguracionUnifi();
            if (problemas.length) {
                luz = "rojo";
                detalle.push(...problemas);
            }
        }
        portal = {
            luz,
            texto:
                luz === "verde"
                    ? "Atendiendo"
                    : luz === "naranja"
                      ? "Lento"
                      : "No atiende",
            detalle: luz === "verde" ? [`La página responde en ${pagina.ms} ms y el registro en ${api.ms} ms.`] : detalle,
            revisado: new Date().toISOString(),
        };
    } catch (err) {
        logger.warn({ err }, "No se pudo revisar el portal para la barra superior");
    }
}

async function revisarAps(): Promise<void> {
    if (!unifiConfigurado()) {
        aps = { luz: "gris", texto: "Sin controlador", aps: [], esperando: 0, revisado: null };
        return;
    }
    try {
        const r = await resumenAps();
        const caidos = r.aps.filter((a) => a.estado === "sin_conexion" || a.estado === "fallo" || a.estado === "aislado");
        const trabajando = r.aps.filter((a) => ["actualizando", "configurando", "adoptando"].includes(a.estado));
        const debiles = r.aps.filter((a) => a.rol === "esclavo" && a.calidad === "debil" && a.estado === "en_linea");
        let luz: Luz;
        let texto: string;
        if (r.aps.length === 0) {
            luz = "rojo";
            texto = "Ninguno sumado";
        } else if (caidos.length && !(hayReinicioEnCurso() && caidos.length === r.aps.length)) {
            luz = "rojo";
            texto = caidos.length === 1 ? `${caidos[0].nombre} caído` : `${caidos.length} caídos`;
        } else if (caidos.length || trabajando.length) {
            luz = "naranja";
            texto = caidos.length ? "Reiniciando" : trabajando.length === 1 ? `${trabajando[0].nombre}: ${trabajando[0].estadoTexto.toLowerCase()}` : "Actualizando";
        } else if (debiles.length) {
            luz = "naranja";
            texto = debiles.length === 1 ? `${debiles[0].nombre}: señal débil` : `${debiles.length} con señal débil`;
        } else {
            luz = "verde";
            texto = r.aps.length === 1 ? "1 dando WiFi" : `${r.aps.length} dando WiFi`;
        }
        aps = { luz, texto, aps: r.aps, esperando: r.esperando, revisado: new Date().toISOString() };
    } catch (err) {
        // Si hace más de 30 s que no se puede preguntar, ya no se sabe.
        if (!aps.revisado || Date.now() - new Date(aps.revisado).getTime() > 30_000) {
            aps = { ...aps, luz: "gris", texto: "Sin datos de UniFi" };
        }
        logger.debug({ err }, "No se pudo consultar los AP para la barra superior");
    }
}

function luzInternet(): EstadoServicios["internet"] {
    const e = estadoInternet();
    switch (e.estado) {
        case "bien":
            return { luz: "verde", texto: "Con internet", detalle: e };
        case "dudoso":
            return { luz: "naranja", texto: "Fallando", detalle: e };
        case "corte":
            return { luz: "rojo", texto: e.motivo === "enlace" ? "Cable del proveedor caído" : "Sin internet", detalle: e };
        default:
            return { luz: "gris", texto: "Sin datos", detalle: e };
    }
}

export function estadoServicios(): EstadoServicios {
    return { portal, aps, internet: luzInternet() };
}

// Para "Actualizar" en la barra: revisa ya, sin esperar el próximo turno.
export async function revisarServiciosAhora(): Promise<EstadoServicios> {
    await Promise.all([revisarPortal(), revisarAps()]);
    return estadoServicios();
}

export function iniciarEstadoServicios(): void {
    if (timers.length) return;
    void revisarPortal();
    void revisarAps();
    timers.push(setInterval(() => void revisarAps(), 5_000));
    timers.push(setInterval(() => void revisarPortal(), 10_000));
}

export function detenerEstadoServicios(): void {
    timers.splice(0).forEach(clearInterval);
}
