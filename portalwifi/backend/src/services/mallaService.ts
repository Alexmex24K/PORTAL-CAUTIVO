import { pool } from "../db/pool";
import { logger } from "../config/logger";
import { recordAudit } from "./auditService";
import { crearNotificacion, resolverNotificaciones } from "./notificacionesService";
import { getSetting, setSetting } from "./settingsService";
import {
    asegurarDireccionDeReporteAps,
    controladorEsLocal,
    pedirAlSitioUnifi,
    pedirAlSitioUnifiV2,
    unifiConfigurado,
} from "./unifiService";

// PUNTOS DE ACCESO Y MALLA DESDE EL PANEL (1.14.0)
//
// Hasta acá, sumar un AP era trabajo de consola: entrar al controlador, a veces
// SSH al AP con ubnt/ubnt para decirle a dónde reportarse, esperar el firmware
// y recién ahí ponerle nombre (MANUAL, punto 8). Esto lo hace el panel:
//
//   1. Asegura que el controlador les indique a los AP la dirección buena
//      (192.168.88.254). Sin eso el AP queda en "Adoptando" para siempre
//      (02-10-2026, el U7 Pro).
//   2. Si el AP llega POR AIRE, asegura que la malla del sitio esté prendida.
//   3. Lo adopta.
//   4. Lo sigue (seguirAltas, cada 15 s) mientras el controlador le actualiza
//      el firmware y lo aprovisiona. Cuando queda en línea le pone el nombre y
//      lo suma al grupo de todos los AP, para que emita la red de invitados.
//   5. Avisa en la campanita: listo, o alerta grave si a los 20 minutos no
//      terminó.
//
// El rol no se elige, se deduce: un AP que el controlador ve con IP llegó por
// cable y es PRINCIPAL; uno sin IP llegó por aire y es ESCLAVO de malla. Así
// no se puede configurar al revés de cómo está enchufado.
//
// A qué AP se cuelga cada esclavo lo decide UniFi (el de mejor señal), que es
// lo que recomienda Ubiquiti con pocos AP.
//
// Los equipos ignorados (setting aps_ignorados) no se ofrecen ni se dejan
// adoptar, aunque alguien llame a la API a mano. Arranca con el U6 LR de la
// oficina, que el usuario pidió no adoptar.

const ESTADOS: Record<number, { clave: EstadoAp; texto: string }> = {
    0: { clave: "sin_conexion", texto: "Sin conexión" },
    1: { clave: "en_linea", texto: "En línea" },
    2: { clave: "esperando", texto: "Esperando para sumarse" },
    4: { clave: "actualizando", texto: "Actualizando firmware" },
    5: { clave: "configurando", texto: "Recibiendo la configuración" },
    6: { clave: "sin_conexion", texto: "No responde" },
    7: { clave: "adoptando", texto: "Sumándose" },
    9: { clave: "fallo", texto: "Falló la adopción" },
    10: { clave: "fallo", texto: "Falló la adopción" },
    11: { clave: "aislado", texto: "Aislado: sin camino al controlador" },
};

const MODELOS: Record<string, string> = {
    U7PRO: "U7 Pro",
    U7PROMAX: "U7 Pro Max",
    U7PIW: "U7 Pro Wall",
    U7LR: "U7 Long-Range",
    U7LT: "U7 Lite",
    UALR6v2: "U6 Long-Range",
    UALR6v3: "U6 Long-Range",
    UALR6: "U6 Long-Range",
    UAL6: "U6 Lite",
    UAP6MP: "U6 Pro",
    UAPL6: "U6+",
    U6M: "U6 Mesh",
    U6EXT: "U6 Extender",
    U6IW: "U6 In-Wall",
    UAE6: "U6 Enterprise",
};

const MINUTOS_PARA_RENDIRSE = 20;
const CANALES_5_SIN_RADAR = [36, 40, 44, 48, 149, 153, 157, 161, 165];

export type EstadoAp =
    | "en_linea"
    | "esperando"
    | "actualizando"
    | "configurando"
    | "adoptando"
    | "sin_conexion"
    | "fallo"
    | "aislado";

export interface ApMalla {
    mac: string;
    nombre: string;
    modelo: string;
    estado: EstadoAp;
    estadoTexto: string;
    rol: "principal" | "esclavo";
    padreMac: string | null;
    padreNombre: string | null;
    senalDbm: number | null;
    calidad: "buena" | "regular" | "debil" | null;
    clientes: number;
    encendidoSeg: number | null;
    ip: string | null;
    firmware: string | null;
    canal5: { canal: number | null; fijo: boolean } | null;
    ubicando: boolean;
}

export interface Alta {
    id: string;
    mac: string;
    nombre: string;
    rol: "principal" | "esclavo";
    estado: "en_curso" | "listo" | "fallido";
    detalle: string | null;
    iniciadoAt: string;
    terminadoAt: string | null;
    // 0 dirección · 1 adopción · 2 firmware · 3 configuración · 4 dando servicio
    paso: number;
}

export interface PendienteMalla {
    mac: string;
    modelo: string;
    llegaPor: "cable" | "aire";
    ip: string | null;
    firmware: string | null;
    alta: Alta | null;
}

export interface EstadoMalla {
    disponible: boolean;
    aps: ApMalla[];
    pendientes: PendienteMalla[];
    ignorados: Array<{ mac: string; modelo: string | null; presente: boolean }>;
    altas: Alta[];
    salud: {
        mallaActiva: boolean | null;
        direccionReporte: "bien" | "mal" | "no_aplica";
        canal5Principal: { mac: string; nombre: string; canal: number | null; fijo: boolean; sinRadar: boolean } | null;
        esclavosConSenalDebil: number;
    };
}

// ---------------------------------------------------------------------------
// Lectura
// ---------------------------------------------------------------------------

function modeloLegible(d: any): string {
    return MODELOS[d.model] ?? d.model_name ?? d.model ?? "AP";
}

function senalDe(d: any): number | null {
    const u = d.uplink ?? {};
    if (typeof u.signal === "number") return u.signal;
    if (typeof u.rssi === "number") return u.rssi > 0 ? u.rssi - 95 : u.rssi;
    return null;
}

function calidadDe(dbm: number | null): ApMalla["calidad"] {
    if (dbm === null) return null;
    if (dbm >= -65) return "buena";
    if (dbm >= -75) return "regular";
    return "debil";
}

function llegaPorAire(d: any): boolean {
    if (d.adopted) return d.uplink?.type === "wireless" || d.last_uplink?.type === "wireless";
    return !d.ip;
}

function canal5De(d: any): ApMalla["canal5"] {
    const conf = (d.radio_table ?? []).find((r: any) => r.radio === "na");
    if (!conf) return null;
    const enUso = (d.radio_table_stats ?? []).find((r: any) => r.radio === "na");
    const canal = Number(enUso?.channel ?? (conf.channel === "auto" ? NaN : conf.channel));
    return { canal: Number.isFinite(canal) && canal > 0 ? canal : null, fijo: conf.channel !== "auto" && conf.channel !== undefined };
}

async function ignorados(): Promise<string[]> {
    try {
        const lista = JSON.parse(await getSetting("aps_ignorados", "[]"));
        return Array.isArray(lista) ? lista.map((m) => String(m).toLowerCase()) : [];
    } catch {
        return [];
    }
}

async function dispositivos(): Promise<any[]> {
    return (await pedirAlSitioUnifi("GET", "stat/device")).filter((d) => d.type === "uap");
}

function pasoDe(alta: { estado: string }, d: any | undefined): number {
    if (alta.estado === "listo") return 4;
    if (!d) return 1;
    switch (d.state) {
        case 2:
        case 7:
            return 1;
        case 4:
            return 2;
        case 5:
            return 3;
        case 1:
            return d.adopted ? 3 : 1;
        default:
            return 1;
    }
}

function altaDeFila(r: any, d: any | undefined): Alta {
    return {
        id: String(r.id),
        mac: r.mac,
        nombre: r.nombre,
        rol: r.rol,
        estado: r.estado,
        detalle: r.detalle,
        iniciadoAt: new Date(r.iniciado_at).toISOString(),
        terminadoAt: r.terminado_at ? new Date(r.terminado_at).toISOString() : null,
        paso: pasoDe(r, d),
    };
}

export async function estadoMalla(): Promise<EstadoMalla> {
    const vacio: EstadoMalla = {
        disponible: false,
        aps: [],
        pendientes: [],
        ignorados: [],
        altas: [],
        salud: { mallaActiva: null, direccionReporte: "no_aplica", canal5Principal: null, esclavosConSenalDebil: 0 },
    };
    if (!unifiConfigurado()) return vacio;

    const [lista, ignorar, ajustes, filasAltas] = await Promise.all([
        dispositivos(),
        ignorados(),
        pedirAlSitioUnifi("GET", "get/setting"),
        pool.query(
            `SELECT * FROM aps_altas
              WHERE estado = 'en_curso' OR terminado_at > now() - interval '24 hours'
              ORDER BY iniciado_at DESC`
        ),
    ]);

    const porMac = new Map(lista.map((d) => [String(d.mac).toLowerCase(), d]));
    const nombrePorMac = (mac: string | null): string | null => (mac ? (porMac.get(mac.toLowerCase())?.name ?? null) : null);
    const altas = filasAltas.rows.map((r) => altaDeFila(r, porMac.get(r.mac)));
    const altaEnCurso = (mac: string) => altas.find((a) => a.mac === mac && a.estado === "en_curso") ?? null;

    const aps: ApMalla[] = lista
        .filter((d) => d.adopted)
        .map((d) => {
            const aire = llegaPorAire(d);
            const padreMac = aire ? (d.uplink?.ap_mac ?? d.uplink?.uplink_remote_mac ?? d.uplink_ap_mac ?? null) : null;
            const senal = aire ? senalDe(d) : null;
            const est = ESTADOS[d.state] ?? { clave: "sin_conexion" as EstadoAp, texto: `Estado ${d.state}` };
            return {
                mac: d.mac,
                nombre: d.name ?? d.mac,
                modelo: modeloLegible(d),
                estado: est.clave,
                estadoTexto: est.texto,
                rol: aire ? "esclavo" : "principal",
                padreMac,
                padreNombre: nombrePorMac(padreMac),
                senalDbm: senal,
                calidad: calidadDe(senal),
                clientes: typeof d.num_sta === "number" ? d.num_sta : 0,
                encendidoSeg: typeof d.uptime === "number" ? d.uptime : null,
                ip: d.ip ?? null,
                firmware: d.version ?? null,
                canal5: canal5De(d),
                ubicando: d.locating === true,
            } satisfies ApMalla;
        })
        // Principales primero; cada esclavo detrás de los principales.
        .sort((a, b) => (a.rol === b.rol ? a.nombre.localeCompare(b.nombre) : a.rol === "principal" ? -1 : 1));

    const pendientes: PendienteMalla[] = lista
        .filter((d) => !d.adopted && !ignorar.includes(String(d.mac).toLowerCase()))
        .map((d) => ({
            mac: d.mac,
            modelo: modeloLegible(d),
            llegaPor: llegaPorAire(d) ? "aire" : "cable",
            ip: d.ip ?? null,
            firmware: d.version ?? null,
            alta: altaEnCurso(d.mac),
        }));

    const conectividad = ajustes.find((s) => s.key === "connectivity");
    const principal = aps.find((a) => a.rol === "principal" && a.canal5);
    const identidad = ajustes.find((s) => s.key === "super_identity");
    const gestion = ajustes.find((s) => s.key === "super_mgmt");
    const portal = ajustes.find((s) => s.key === "guest_access");

    return {
        disponible: true,
        aps,
        pendientes,
        ignorados: ignorar.map((mac) => {
            const d = porMac.get(mac);
            return { mac, modelo: d ? modeloLegible(d) : null, presente: Boolean(d) };
        }),
        altas,
        salud: {
            mallaActiva: conectividad ? conectividad.enabled === true : null,
            direccionReporte: !controladorEsLocal()
                ? "no_aplica"
                : identidad?.hostname && identidad.hostname === portal?.custom_ip && gestion?.override_inform_host === true
                  ? "bien"
                  : "mal",
            canal5Principal: principal?.canal5
                ? {
                      mac: principal.mac,
                      nombre: principal.nombre,
                      canal: principal.canal5.canal,
                      fijo: principal.canal5.fijo,
                      sinRadar: principal.canal5.canal !== null && CANALES_5_SIN_RADAR.includes(principal.canal5.canal),
                  }
                : null,
            esclavosConSenalDebil: aps.filter((a) => a.rol === "esclavo" && a.calidad === "debil").length,
        },
    };
}

// ---------------------------------------------------------------------------
// Sumar un AP
// ---------------------------------------------------------------------------

async function buscar(mac: string): Promise<any> {
    const d = (await dispositivos()).find((x) => String(x.mac).toLowerCase() === mac.toLowerCase());
    if (!d) throw new ErrorMalla("Ese equipo ya no aparece en el controlador.", 404);
    return d;
}

export class ErrorMalla extends Error {
    constructor(
        mensaje: string,
        public status = 400
    ) {
        super(mensaje);
    }
}

export async function activarMallaDelSitio(): Promise<boolean> {
    const conectividad = (await pedirAlSitioUnifi("GET", "get/setting")).find((s) => s.key === "connectivity");
    if (!conectividad) throw new ErrorMalla("El controlador no tiene el ajuste de malla.", 502);
    if (conectividad.enabled === true) return false;
    await pedirAlSitioUnifi("PUT", `set/setting/connectivity/${conectividad._id}`, { ...conectividad, enabled: true });
    return true;
}

export async function agregarAp(mac: string, nombre: string, actor: string | null): Promise<Alta> {
    mac = mac.toLowerCase();
    if ((await ignorados()).includes(mac)) {
        throw new ErrorMalla("Ese equipo está en la lista de ignorados: no se suma.");
    }
    const d = await buscar(mac);
    if (d.adopted) throw new ErrorMalla("Ese AP ya está sumado.");
    const enCurso = await pool.query("SELECT 1 FROM aps_altas WHERE mac = $1 AND estado = 'en_curso'", [mac]);
    if (enCurso.rowCount) throw new ErrorMalla("Ya se está sumando ese AP.");

    const rol = llegaPorAire(d) ? "esclavo" : "principal";

    // 1. A dónde se reporta. Si no se puede asegurar, se sigue igual: puede que
    //    ya esté bien y sólo haya fallado la lectura.
    try {
        await asegurarDireccionDeReporteAps();
    } catch (err) {
        logger.warn({ err }, "Alta de AP: no se pudo revisar la dirección de reporte; se sigue");
    }

    // 2. Un esclavo necesita la malla prendida en el sitio.
    if (rol === "esclavo") await activarMallaDelSitio();

    // 3. Adoptar. Un esclavo no habla con el controlador: lo adopta un AP ya
    //    sumado que lo escucha por aire ("adoptador"). Si ninguno lo escucha
    //    con fuerza suficiente, UniFi contesta E_NoQualifyAdopter. Pasó el
    //    05-10-2026 con el primer esclavo: el principal lo oía con RSSI 3-4 y
    //    UniFi pide 5 o más ("doesn't meet rssi requirement 4 < 5" en el log).
    try {
        await pedirAlSitioUnifi("POST", "cmd/devmgr", { cmd: "adopt", mac });
    } catch (err) {
        if (err instanceof Error && /NoQualifyAdopter/i.test(err.message)) {
            throw new ErrorMalla(
                "Ningún AP lo escucha con fuerza suficiente para sumarlo por aire: está demasiado lejos. " +
                    "Acercalo al AP principal (en la misma sala), sumalo, y después llevalo a su lugar, " +
                    "a mitad de camino entre el principal y la zona sin señal. Tarda 1 o 2 minutos en volver a aparecer."
            );
        }
        throw err;
    }

    const { rows } = await pool.query(
        "INSERT INTO aps_altas (mac, nombre, rol, pedido_por) VALUES ($1, $2, $3, $4) RETURNING *",
        [mac, nombre, rol, actor]
    );
    logger.info({ mac, nombre, rol }, "Alta de AP iniciada");
    programarSeguimiento(5_000);
    return altaDeFila(rows[0], d);
}

// Lo suma al grupo "All APs": la red de invitados va a ese grupo. Algunas
// versiones del controlador lo hacen solas; si ya está, no se toca nada.
async function sumarAlGrupoDeTodos(mac: string): Promise<void> {
    const grupos = await pedirAlSitioUnifiV2("GET", "apgroups");
    if (!Array.isArray(grupos)) return;
    const todos = grupos.find((g: any) => g.attr_hidden_id === "default");
    if (!todos || (todos.device_macs ?? []).includes(mac)) return;
    await pedirAlSitioUnifiV2("PUT", `apgroups/${todos._id}`, { ...todos, device_macs: [...(todos.device_macs ?? []), mac] });
}

async function terminarAlta(alta: any, d: any): Promise<void> {
    // Nombre: si falla no se da el alta por perdida, el AP ya da servicio.
    const problemas: string[] = [];
    try {
        if (alta.nombre && d.name !== alta.nombre) {
            await pedirAlSitioUnifi("PUT", `rest/device/${d._id}`, { name: alta.nombre });
        }
    } catch (err) {
        problemas.push("no se le pudo poner el nombre");
        logger.warn({ err, mac: alta.mac }, "Alta de AP: no se pudo poner el nombre");
    }
    try {
        await sumarAlGrupoDeTodos(alta.mac);
    } catch (err) {
        problemas.push("no se pudo confirmar que emita la red de invitados");
        logger.warn({ err, mac: alta.mac }, "Alta de AP: no se pudo revisar el grupo de AP");
    }

    const detalle = problemas.length ? `Sumado, pero ${problemas.join(" y ")}.` : null;
    await pool.query("UPDATE aps_altas SET estado = 'listo', terminado_at = now(), detalle = $2 WHERE id = $1", [
        alta.id,
        detalle,
    ]);
    await resolverNotificaciones("ap_alta_fallida");
    await crearNotificacion({
        tipo: "ap_sumado",
        titulo: `Se sumó el AP ${alta.nombre}`,
        mensaje:
            alta.rol === "esclavo"
                ? `Quedó como esclavo de la malla y ya da WiFi.${detalle ? ` ${detalle}` : ""} Revisá su señal en Configuración → Puntos de acceso.`
                : `Quedó como principal (por cable) y ya da WiFi.${detalle ? ` ${detalle}` : ""}`,
    });
    await recordAudit({
        action: "ap_sumado",
        actor: "system",
        metadata: { mac: alta.mac, nombre: alta.nombre, rol: alta.rol, pedido_por: alta.pedido_por },
    });
    logger.info({ mac: alta.mac }, "Alta de AP terminada");
}

async function fallarAlta(alta: any, motivo: string): Promise<void> {
    await pool.query("UPDATE aps_altas SET estado = 'fallido', terminado_at = now(), detalle = $2 WHERE id = $1", [
        alta.id,
        motivo,
    ]);
    await crearNotificacion({
        tipo: "ap_alta_fallida",
        gravedad: "grave",
        titulo: `No se pudo sumar el AP ${alta.nombre}`,
        mensaje: `${motivo} Probá "Reintentar" en Configuración → Puntos de acceso; si sigue, el paso a paso está en el MANUAL, punto 8.`,
    });
    await recordAudit({ action: "ap_alta_fallida", actor: "system", metadata: { mac: alta.mac, nombre: alta.nombre, motivo } });
    logger.warn({ mac: alta.mac, motivo }, "Alta de AP fallida");
}

let reloj: ReturnType<typeof setTimeout> | null = null;
let siguiendo = false;

async function seguirAltas(): Promise<void> {
    if (siguiendo) return;
    siguiendo = true;
    let quedan = 0;
    try {
        const { rows } = await pool.query("SELECT * FROM aps_altas WHERE estado = 'en_curso'");
        if (rows.length === 0) return;
        const lista = await dispositivos();
        for (const alta of rows) {
            const d = lista.find((x) => String(x.mac).toLowerCase() === alta.mac);
            const minutos = (Date.now() - new Date(alta.iniciado_at).getTime()) / 60_000;
            if (d?.adopted && d.state === 1) {
                await terminarAlta(alta, d);
            } else if (d && (d.state === 9 || d.state === 10)) {
                await fallarAlta(alta, "El controlador dice que la adopción falló.");
            } else if (minutos > MINUTOS_PARA_RENDIRSE) {
                await fallarAlta(
                    alta,
                    d
                        ? `A los ${MINUTOS_PARA_RENDIRSE} minutos seguía en "${ESTADOS[d.state]?.texto ?? d.state}".`
                        : `A los ${MINUTOS_PARA_RENDIRSE} minutos el equipo ya no aparecía en el controlador.`
                );
            } else {
                quedan++;
            }
        }
    } catch (err) {
        quedan++;
        logger.warn({ err }, "No se pudo seguir el alta de AP (se reintenta)");
    } finally {
        siguiendo = false;
        if (quedan > 0) programarSeguimiento(15_000);
    }
}

function programarSeguimiento(ms: number): void {
    if (reloj) clearTimeout(reloj);
    reloj = setTimeout(() => {
        reloj = null;
        void seguirAltas();
    }, ms);
}

// Al arrancar: retoma las altas que quedaron a medias.
export function iniciarSeguimientoDeAltas(): void {
    if (unifiConfigurado()) programarSeguimiento(30_000);
}

export function detenerSeguimientoDeAltas(): void {
    if (reloj) clearTimeout(reloj);
    reloj = null;
}

export async function reintentarAlta(mac: string, actor: string | null): Promise<{ alta: Alta | null; aviso: string | null }> {
    mac = mac.toLowerCase();
    const { rows } = await pool.query(
        "SELECT nombre FROM aps_altas WHERE mac = $1 AND estado = 'fallido' ORDER BY iniciado_at DESC LIMIT 1",
        [mac]
    );
    const d = await buscar(mac);
    // Si quedó adoptado a medias, el controlador no deja volver a adoptarlo:
    // se lo olvida primero (vuelve a "esperando") y se adopta de nuevo.
    if (d.adopted && d.state !== 1) {
        await pedirAlSitioUnifi("POST", "cmd/sitemgr", { cmd: "delete-device", mac });
        return {
            alta: null,
            aviso: "Se lo quitó del controlador para empezar de cero. En 1 o 2 minutos vuelve a aparecer como esperando: ahí tocá Sumar otra vez. Si no aparece, hay que resetearlo de fábrica (botón de reset 10 segundos).",
        };
    }
    return { alta: await agregarAp(mac, rows[0]?.nombre ?? d.name ?? "AP", actor), aviso: null };
}

// ---------------------------------------------------------------------------
// Operaciones sobre un AP sumado
// ---------------------------------------------------------------------------

export async function renombrarAp(mac: string, nombre: string): Promise<{ antes: string }> {
    const d = await buscar(mac);
    if (!d.adopted) throw new ErrorMalla("Primero hay que sumarlo.");
    await pedirAlSitioUnifi("PUT", `rest/device/${d._id}`, { name: nombre });
    return { antes: d.name ?? d.mac };
}

const apagarUbicacion = new Map<string, ReturnType<typeof setTimeout>>();

// Hace parpadear la luz del AP para encontrarlo en el local. Se apaga sola a
// los 3 minutos: nadie se acuerda de apagarla.
export async function ubicarAp(mac: string, encender: boolean): Promise<void> {
    mac = mac.toLowerCase();
    await pedirAlSitioUnifi("POST", "cmd/devmgr", { cmd: encender ? "set-locate" : "unset-locate", mac });
    const previo = apagarUbicacion.get(mac);
    if (previo) clearTimeout(previo);
    apagarUbicacion.delete(mac);
    if (encender) {
        apagarUbicacion.set(
            mac,
            setTimeout(() => {
                apagarUbicacion.delete(mac);
                void pedirAlSitioUnifi("POST", "cmd/devmgr", { cmd: "unset-locate", mac }).catch(() => undefined);
            }, 3 * 60_000)
        );
    }
}

export async function reiniciarAp(mac: string): Promise<string> {
    const d = await buscar(mac);
    if (!d.adopted) throw new ErrorMalla("Primero hay que sumarlo.");
    await pedirAlSitioUnifi("POST", "cmd/devmgr", { cmd: "restart", mac: d.mac });
    return d.name ?? d.mac;
}

export async function quitarAp(mac: string): Promise<string> {
    const d = await buscar(mac);
    if (!d.adopted) throw new ErrorMalla("Ese equipo no está sumado.");
    const adoptados = (await dispositivos()).filter((x) => x.adopted);
    if (adoptados.length === 1) {
        throw new ErrorMalla("Es el único AP: si se quita, nadie tiene WiFi. Sumá el reemplazo primero.");
    }
    await pedirAlSitioUnifi("POST", "cmd/sitemgr", { cmd: "delete-device", mac: d.mac });
    return d.name ?? d.mac;
}

// Fija el canal de 5 GHz de un AP principal. En automático, el AP puede
// cambiar de canal solo y en ese momento los esclavos pierden la malla hasta
// encontrarlo. Se fija EN EL CANAL QUE YA USA, así nadie nota el cambio; si
// ese canal es de los que comparten con radares (DFS, 52 a 144), se usa el 36,
// porque ahí el AP está obligado a abandonar el canal si detecta un radar.
export async function fijarCanal5(mac: string): Promise<{ canal: number; seMovio: boolean }> {
    const d = await buscar(mac);
    const conf = (d.radio_table ?? []).find((r: any) => r.radio === "na");
    if (!conf) throw new ErrorMalla("Ese AP no tiene radio de 5 GHz.");
    const actual = canal5De(d)?.canal ?? null;
    const canal = actual !== null && CANALES_5_SIN_RADAR.includes(actual) ? actual : 36;
    // Como NÚMERO, igual que lo guarda la pantalla de UniFi (channel:
    // Number(...)). En la 1.14.x se mandaba como texto ("40") y la pantalla de
    // dispositivos del controlador dejó de abrir ("UniFi está teniendo
    // problemas con esta dirección", 05-10-2026).
    const radioTable = d.radio_table.map((r: any) => (r.radio === "na" ? { ...r, channel: canal } : r));
    await pedirAlSitioUnifi("PUT", `rest/device/${d._id}`, { radio_table: radioTable });
    return { canal, seMovio: canal !== actual };
}

export async function ignorarEquipo(mac: string, ignorar: boolean, usuarioId: string | null): Promise<void> {
    mac = mac.toLowerCase();
    const lista = new Set(await ignorados());
    if (ignorar) lista.add(mac);
    else lista.delete(mac);
    await setSetting("aps_ignorados", JSON.stringify([...lista]), usuarioId);
}

// ---------------------------------------------------------------------------
// Resumen liviano para la luz "APs" de la barra superior (1.15.0): una sola
// consulta al controlador, sin ajustes ni base de datos.
// ---------------------------------------------------------------------------

export interface ApResumen {
    mac: string;
    nombre: string;
    modelo: string;
    rol: "principal" | "esclavo";
    estado: EstadoAp;
    estadoTexto: string;
    clientes: number;
    calidad: ApMalla["calidad"];
    senalDbm: number | null;
}

export async function resumenAps(): Promise<{ aps: ApResumen[]; esperando: number }> {
    const [lista, ignorar] = await Promise.all([dispositivos(), ignorados()]);
    const aps = lista
        .filter((d) => d.adopted)
        .map((d) => {
            const aire = llegaPorAire(d);
            const senal = aire ? senalDe(d) : null;
            const est = ESTADOS[d.state] ?? { clave: "sin_conexion" as EstadoAp, texto: `Estado ${d.state}` };
            return {
                mac: d.mac,
                nombre: d.name ?? d.mac,
                modelo: modeloLegible(d),
                rol: aire ? "esclavo" : "principal",
                estado: est.clave,
                estadoTexto: est.texto,
                clientes: typeof d.num_sta === "number" ? d.num_sta : 0,
                calidad: calidadDe(senal),
                senalDbm: senal,
            } satisfies ApResumen;
        })
        .sort((a, b) => (a.rol === b.rol ? a.nombre.localeCompare(b.nombre) : a.rol === "principal" ? -1 : 1));
    const esperando = lista.filter((d) => !d.adopted && !ignorar.includes(String(d.mac).toLowerCase())).length;
    return { aps, esperando };
}
