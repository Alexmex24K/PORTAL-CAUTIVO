import https from "https";
import { env } from "../config/env";
import { logger } from "../config/logger";

// Implementa el flujo "External Portal" documentado por Ubiquiti para el
// UniFi Network Controller/Application: login -> cookie de sesión (+ CSRF
// token en UniFi OS/UDM) -> autorizar/desautorizar cliente por MAC vía
// /cmd/stamgr. Referencia: Ubiquiti Help Center, "External Hotspot API for
// Authorization Clients"; UniFi-API-client (Art of WiFi), método
// authorize_guest/unauthorize_guest.
//
// SIN VERIFICAR CONTRA HARDWARE REAL: escrito a partir de documentación
// pública y de la librería de referencia de la comunidad, no probado contra
// un AP UniFi ni un controlador real todavía.

interface AutorizarClienteParams {
    clientMac: string;
    apMac?: string;
    sessionMinutes: number;
}

interface DesautorizarClienteParams {
    clientMac: string;
}

interface RespuestaHttp {
    status: number;
    body: any;
    headers: Record<string, string | string[] | undefined>;
}

// Señal interna: la cookie cacheada venció (401), hay que renovar sesión y
// reintentar. No es un error real de la operación en sí, por eso es su
// propia clase — así conSesionUnifi la distingue de un fallo genuino.
class SesionUnifiVencidaError extends Error {}

function postJson(
    urlString: string,
    body: unknown,
    headers: Record<string, string> = {}
): Promise<RespuestaHttp> {
    return enviarConCuerpo("POST", urlString, body, headers);
}

function enviarConCuerpo(
    metodo: "POST" | "PUT",
    urlString: string,
    body: unknown,
    headers: Record<string, string> = {}
): Promise<RespuestaHttp> {
    return new Promise((resolve, reject) => {
        const url = new URL(urlString);
        const payload = JSON.stringify(body);

        const options: https.RequestOptions = {
            hostname: url.hostname,
            port: url.port || 443,
            path: url.pathname + url.search,
            method: metodo,
            headers: {
                "Content-Type": "application/json",
                "Content-Length": Buffer.byteLength(payload),
                ...headers,
            },
            rejectUnauthorized: !env.unifiAllowSelfSigned,
            // La configuración del WLAN es un objeto grande; UniFi a veces
            // tarda más que en los comandos simples.
            timeout: 10_000,
        };

        const req = https.request(options, (res) => {
            let data = "";
            res.on("data", (chunk) => (data += chunk));
            res.on("end", () => {
                let parsed: any = null;
                try {
                    parsed = data ? JSON.parse(data) : null;
                } catch {
                    parsed = data;
                }
                resolve({ status: res.statusCode ?? 0, body: parsed, headers: res.headers });
            });
        });

        req.on("timeout", () => req.destroy(new Error("Timeout hablando con el controlador de UniFi")));
        req.on("error", reject);
        req.write(payload);
        req.end();
    });
}

// La API de UniFi usa PUT para actualizar objetos de configuración
// (rest/wlanconf, rest/usergroup, etc.).
function putJson(
    urlString: string,
    body: unknown,
    headers: Record<string, string> = {}
): Promise<RespuestaHttp> {
    return enviarConCuerpo("PUT", urlString, body, headers);
}

function getJson(urlString: string, headers: Record<string, string> = {}): Promise<RespuestaHttp> {
    return new Promise((resolve, reject) => {
        const url = new URL(urlString);

        const options: https.RequestOptions = {
            hostname: url.hostname,
            port: url.port || 443,
            path: url.pathname + url.search,
            method: "GET",
            headers,
            rejectUnauthorized: !env.unifiAllowSelfSigned,
            timeout: 5000,
        };

        const req = https.request(options, (res) => {
            let data = "";
            res.on("data", (chunk) => (data += chunk));
            res.on("end", () => {
                let parsed: any = null;
                try {
                    parsed = data ? JSON.parse(data) : null;
                } catch {
                    parsed = data;
                }
                resolve({ status: res.statusCode ?? 0, body: parsed, headers: res.headers });
            });
        });

        req.on("timeout", () => req.destroy(new Error("Timeout hablando con el controlador de UniFi")));
        req.on("error", reject);
        req.end();
    });
}

export function unifiConfigurado(): boolean {
    return Boolean(env.unifiControllerUrl && env.unifiUsername && env.unifiPassword);
}

function apiUrl(path: string): string {
    // UNIFI_API_PREFIX queda vacío para un controlador clásico self-hosted
    // (puerto 8443) y en "/proxy/network" para una UniFi OS Console (UDM/UDM
    // Pro/Cloud Key Gen2+) — ver docs/unifi-setup.md.
    return `${env.unifiControllerUrl}${env.unifiApiPrefix}${path}`;
}

interface SesionUnifi {
    cookie: string;
    csrfToken: string | null;
}

// Sesión reutilizada entre llamadas. UniFi limita los intentos de login
// ("You've reached the login attempt limit"), así que abrir una sesión nueva
// por cada operación no es viable: el dashboard consulta los conectados cada
// 10 segundos y una sola acción de ancho de banda encadena varias llamadas.
let sesionCacheada: SesionUnifi | null = null;
let sesionExpiraEn = 0;

// Margen conservador: la sesión real dura bastante más, pero renovarla cada
// 20 minutos evita quedarse con una cookie recién vencida.
const DURACION_SESION_MS = 20 * 60 * 1000;

function invalidarSesion(): void {
    sesionCacheada = null;
    sesionExpiraEn = 0;
}

async function obtenerSesion(forzarNueva = false): Promise<SesionUnifi | null> {
    if (!forzarNueva && sesionCacheada && Date.now() < sesionExpiraEn) {
        return sesionCacheada;
    }

    const nueva = await loginUnifi();
    if (nueva) {
        sesionCacheada = nueva;
        sesionExpiraEn = Date.now() + DURACION_SESION_MS;
    } else {
        invalidarSesion();
    }
    return nueva;
}

async function loginUnifi(): Promise<{ cookie: string; csrfToken: string | null } | null> {
    // El login NUNCA lleva UNIFI_API_PREFIX, ni en UniFi OS ni en clásico —
    // solo las llamadas a la API de Network (stat/cmd) lo llevan. Confirmado
    // contra un controlador real (UniFi OS Server): con prefijo configurado
    // usa /api/auth/login; sin prefijo (controlador clásico) usa /api/login.
    const loginPath = env.unifiApiPrefix ? "/api/auth/login" : "/api/login";
    const loginUrl = `${env.unifiControllerUrl}${loginPath}`;

    const res = await postJson(loginUrl, {
        username: env.unifiUsername,
        password: env.unifiPassword,
    });

    if (res.status < 200 || res.status >= 300) {
        logger.error({ status: res.status, respuesta: res.body }, "Login en el controlador de UniFi falló");
        return null;
    }

    const setCookie = res.headers["set-cookie"];
    const cookie = Array.isArray(setCookie) ? setCookie.map((c) => c.split(";")[0]).join("; ") : null;

    if (!cookie) {
        logger.error({ respuesta: res.body }, "UniFi no devolvió cookie de sesión");
        return null;
    }

    // Solo lo exige UniFi OS Console (UDM/UDM Pro/Cloud Key Gen2+); un
    // controlador clásico self-hosted no lo usa.
    const csrfHeader = res.headers["x-csrf-token"];
    const csrfToken = Array.isArray(csrfHeader) ? csrfHeader[0] : csrfHeader ?? null;

    return { cookie, csrfToken };
}

async function ejecutarComandoStamgr(body: Record<string, unknown>): Promise<boolean> {
    if (!unifiConfigurado()) {
        logger.warn(
            "UNIFI_CONTROLLER_URL/USERNAME/PASSWORD no configurados: la sesión se maneja igual en la base de " +
                "datos, pero no se autoriza/expulsa nada en un controlador real todavía."
        );
        return true;
    }

    try {
        const cmdUrl = apiUrl(`/api/s/${env.unifiSiteName}/cmd/stamgr`);

        // Un 401 significa cookie vencida: se renueva la sesión y se reintenta
        // una sola vez, en vez de loguearse siempre de entrada.
        let sesion = await obtenerSesion();
        if (!sesion) return false;

        let res = await postJson(cmdUrl, body, cabecerasDe(sesion));

        if (res.status === 401) {
            invalidarSesion();
            sesion = await obtenerSesion(true);
            if (!sesion) return false;
            res = await postJson(cmdUrl, body, cabecerasDe(sesion));
        }

        if (res.status < 200 || res.status >= 300) {
            logger.error({ respuesta: res.body, status: res.status, body }, "Comando stamgr de UniFi falló");
            return false;
        }

        // Autorizar, desautorizar y expulsar cambian quién está conectado: el
        // caché de la lista queda viejo justo en el momento en que alguien
        // está mirando el panel para ver el efecto de lo que acaba de hacer.
        invalidarCacheDeConectados();
        return true;
    } catch (err) {
        logger.error({ err }, "Error de red hablando con el controlador de UniFi");
        return false;
    }
}

function cabecerasDe(sesion: SesionUnifi): Record<string, string> {
    const headers: Record<string, string> = { Cookie: sesion.cookie };
    if (sesion.csrfToken) {
        headers["X-CSRF-Token"] = sesion.csrfToken;
    }
    return headers;
}

// Autoriza al cliente en el controlador para que tenga internet por
// `sessionMinutes`. No se le pone cuota de datos: el consumo es libre y el
// control es por velocidad (ver aplicarVelocidadPorDefecto). Si UNIFI_* no
// está configurado, no bloquea el flujo: la sesión ya se creó en la base de
// datos, solo no hay nada real que autorizar todavía.
export async function autorizarClienteUnifi(params: AutorizarClienteParams): Promise<boolean> {
    return ejecutarComandoStamgr({
        cmd: "authorize-guest",
        mac: params.clientMac.toLowerCase(),
        minutes: params.sessionMinutes,
        ...(params.apMac ? { ap_mac: params.apMac.toLowerCase() } : {}),
    });
}

// Expulsa al cliente del WiFi cuando se le agotan los 30 minutos de sesión,
// para liberar el cupo y que otros clientes puedan conectarse.
export async function desautorizarClienteUnifi(params: DesautorizarClienteParams): Promise<boolean> {
    return ejecutarComandoStamgr({
        cmd: "unauthorize-guest",
        mac: params.clientMac.toLowerCase(),
    });
}

export interface DispositivoUnifi {
    mac: string;
    name: string;
    model: string;
    type: string;
    // state=1 es "online" en la API de UniFi; cualquier otro valor (0, 4, 5,
    // 10...) es desconectado/adoptando/etc.
    online: boolean;
    // Un equipo recién enchufado aparece acá SIN adoptar (state=2). No forma
    // parte de la red todavía, así que no cuenta ni para bien ni para mal.
    adoptado: boolean;
    // Esclavo de malla: llega al resto de la red por aire, a través de otro AP.
    porAire: boolean;
    // Segundos que lleva encendido. Es lo que prueba que un reinicio se hizo
    // de verdad: el controlador acepta la orden aunque el AP no la cumpla.
    uptime: number | null;
}

// Cliente conectado tal como lo ve UniFi. `hostname` es en la práctica el
// mejor identificador de dispositivo disponible: los teléfonos modernos usan
// MAC aleatoria, así que `oui` (fabricante) y el fingerprint de UniFi suelen
// venir vacíos, pero el equipo igual reporta su nombre ("Redmi-9T", etc.).
export interface ClienteConectadoUnifi {
    userId: string;
    mac: string;
    ip: string | null;
    hostname: string | null;
    dispositivo: string | null;
    fabricante: string | null;
    sistemaOperativo: string | null;
    essid: string | null;
    authorized: boolean;
    signal: number | null;
    rxBytes: number;
    txBytes: number;
    uptime: number;
    usergroupId: string | null;
    // Velocidad de este momento en bytes/s, vista desde el cliente (1.40.0).
    // UniFi la da desde el AP: lo que el AP transmite es la bajada del cliente.
    bajadaBps: number;
    subidaBps: number;
    ap: string | null;
}

function textoONull(valor: unknown): string | null {
    return typeof valor === "string" && valor.trim().length > 0 ? valor.trim() : null;
}

// Lista los clientes asociados al WiFi en este momento. Nunca lanza: si el
// controlador no responde devuelve lista vacía, porque el dashboard consulta
// esto cada 10 segundos y una caída de UniFi no debe romper toda la pantalla.
// ---------------------------------------------------------------------------
// Registro de fallos de los chequeos de fondo
//
// Los chequeos periódicos (clientes conectados, estado del AP) corren cada
// pocos segundos. Cuando UniFi está arrancando —tarda 1 o 2 minutos en frío—
// fallan todos, y registrarlos como error llenaba el log de líneas idénticas
// que tapaban cualquier problema real.
//
// El corte es por TIEMPO y no por cantidad de fallos, justamente porque la
// cantidad depende de cuántas pantallas del panel estén abiertas: mientras el
// fallo lleve menos de unos minutos se trata como algo transitorio (aviso), y
// solo si persiste se registra UN error. Se avisa también cuando se recupera.
//
// Mismo criterio que ya se usa para la API de cédulas.
// ---------------------------------------------------------------------------
const MS_PARA_ESCALAR_A_ERROR = 3 * 60_000;
const MS_ENTRE_AVISOS = 30_000;

let primerFalloUnifi: number | null = null;
let ultimoAvisoUnifi = 0;
let unifiReportadoCaido = false;

function registrarFalloUnifi(datos: Record<string, unknown>, mensaje: string): void {
    const ahora = Date.now();
    if (primerFalloUnifi === null) primerFalloUnifi = ahora;

    const llevaSinResponder = ahora - primerFalloUnifi;

    if (llevaSinResponder >= MS_PARA_ESCALAR_A_ERROR) {
        // Una sola línea de error por caída, no una por intento.
        if (!unifiReportadoCaido) {
            unifiReportadoCaido = true;
            logger.error(
                { ...datos, minutosSinResponder: Math.round(llevaSinResponder / 60_000) },
                `${mensaje} — el controlador lleva varios minutos sin responder`
            );
        }
        return;
    }

    if (ahora - ultimoAvisoUnifi < MS_ENTRE_AVISOS) return;
    ultimoAvisoUnifi = ahora;
    logger.warn(datos, mensaje);
}

function registrarExitoUnifi(): void {
    if (primerFalloUnifi === null) return;
    if (unifiReportadoCaido) {
        logger.info("El controlador de UniFi volvió a responder");
    }
    primerFalloUnifi = null;
    ultimoAvisoUnifi = 0;
    unifiReportadoCaido = false;
}

// POR QUÉ ESTA LISTA SE CACHEA
//
// Pedirle a UniFi los clientes conectados trae la lista ENTERA, y se pedía una
// vez por cada registro de invitado —el portal esperaba esa respuesta antes de
// contestarle al teléfono— más una vez cada dos segundos por cada panel
// abierto. Medido con la red vacía: un registro tardaba 136 ms contra 4 ms de
// una consulta que no toca UniFi.
//
// Con 500 conectados la lista trae 500 entradas y se pedía una vez por cada
// uno que se registrara. En la apertura de la tienda, que es justo cuando
// todos se registran a la vez, el portal se ponía lento cuando más se usa.
//
// Dos cosas, no una:
//
//   1. La respuesta se guarda unos segundos. El panel refresca cada dos, así
//      que la mayoría de sus consultas ya no salen a la red.
//
//   2. Las llamadas que llegan MIENTRAS una está en curso comparten esa misma
//      —no arrancan otra. Sin esto, cien registros simultáneos siguen siendo
//      cien pedidos a UniFi: todos ven el caché vacío al mismo tiempo. Es lo
//      que de verdad sostiene el momento de la avalancha.
//
// Cinco segundos de retraso no se notan en el panel, y las acciones que
// cambian quién está conectado invalidan el caché para que se vea al toque.
const MS_CACHE_CONECTADOS = 5_000;

let conectadosCacheados: { lista: ClienteConectadoUnifi[]; momento: number } | null = null;
let consultaEnCurso: Promise<ClienteConectadoUnifi[]> | null = null;

// Se llama después de autorizar o desconectar a alguien: sin esto el panel
// mostraría hasta cinco segundos la lista vieja y parecería que la acción no
// tuvo efecto.
export function invalidarCacheDeConectados(): void {
    conectadosCacheados = null;
}

export async function listarClientesConectadosUnifi(): Promise<ClienteConectadoUnifi[]> {
    if (!unifiConfigurado()) {
        return [];
    }

    const ahora = Date.now();
    if (conectadosCacheados && ahora - conectadosCacheados.momento < MS_CACHE_CONECTADOS) {
        return conectadosCacheados.lista;
    }

    // Ya hay una consulta en vuelo: esperamos esa en vez de abrir otra.
    if (consultaEnCurso) return consultaEnCurso;

    consultaEnCurso = (async () => {
        try {
            const clientes = await listarClientesConectadosInterno();
            registrarExitoUnifi();
            conectadosCacheados = { lista: clientes, momento: Date.now() };
            return clientes;
        } catch (err) {
            registrarFalloUnifi({ err }, "No se pudieron listar los clientes conectados; se devuelve lista vacía");
            // Un fallo no se cachea: el próximo que pregunte vuelve a intentar.
            return [];
        } finally {
            consultaEnCurso = null;
        }
    })();

    return consultaEnCurso;
}

async function listarClientesConectadosInterno(): Promise<ClienteConectadoUnifi[]> {
    return conSesionUnifi(async (sesion) => {
        const headers: Record<string, string> = { Cookie: sesion.cookie };
        if (sesion.csrfToken) headers["X-CSRF-Token"] = sesion.csrfToken;

        const res = await getJson(apiUrl(`/api/s/${env.unifiSiteName}/stat/sta`), headers);
        if (res.status === 401) throw new SesionUnifiVencidaError();
        if (res.status < 200 || res.status >= 300 || !Array.isArray(res.body?.data)) {
            // Típico mientras UniFi arranca: responde 503 hasta que la
            // aplicación de red termina de levantar adentro del contenedor.
            registrarFalloUnifi({ status: res.status }, "No se pudo listar clientes conectados de UniFi");
            return [];
        }

        return (res.body.data as any[]).map((c) => ({
            userId: String(c.user_id ?? c._id ?? ""),
            mac: String(c.mac ?? "").toLowerCase(),
            ip: textoONull(c.ip),
            hostname: textoONull(c.hostname) ?? textoONull(c.name),
            // dev_family/dev_cat solo llegan cuando UniFi logra identificar el
            // equipo; con MAC aleatoria casi nunca pasa.
            dispositivo: textoONull(c.dev_family) ?? textoONull(c.dev_cat),
            fabricante: textoONull(c.oui),
            sistemaOperativo: textoONull(c.os_name),
            essid: textoONull(c.essid),
            authorized: Boolean(c.authorized),
            signal: typeof c.signal === "number" ? c.signal : null,
            rxBytes: Number(c.rx_bytes ?? 0),
            txBytes: Number(c.tx_bytes ?? 0),
            uptime: Number(c.uptime ?? 0),
            usergroupId: textoONull(c.usergroup_id),
            bajadaBps: Number(c["tx_bytes-r"] ?? 0),
            subidaBps: Number(c["rx_bytes-r"] ?? 0),
            ap: textoONull(c.last_uplink_name) ?? textoONull(c.ap_mac),
        }));
    });
}

// Saca al cliente del WiFi ahora mismo. No le impide volver a asociarse: el
// bloqueo real se maneja en el portal (ver clientControlService.estaBloqueado),
// no acá — bloquear a nivel de radio (block-sta) le impedía asociarse a la
// red por completo, así que ni siquiera llegaba a ver el portal cautivo para
// enterarse de que estaba bloqueado; con esto puede conectarse a la red igual,
// pero el portal le muestra "Usuario bloqueado" y nunca lo autoriza.
export async function desconectarClienteUnifi(mac: string): Promise<boolean> {
    return ejecutarComandoStamgr({ cmd: "kick-sta", mac: mac.toLowerCase() });
}

// Nombre (SSID) de la red de invitados. Se identifica por is_guest=true en
// vez de por nombre fijo, porque el nombre es justo lo que se puede cambiar.
async function obtenerWlanInvitados(headers: Record<string, string>): Promise<any | null> {
    const res = await getJson(apiUrl(`/api/s/${env.unifiSiteName}/rest/wlanconf`), headers);
    if (res.status === 401) throw new SesionUnifiVencidaError();
    if (!Array.isArray(res.body?.data)) return null;
    const wlans = res.body.data as any[];
    return wlans.find((w) => w.is_guest) ?? wlans[0] ?? null;
}

export interface RedWifi {
    nombre: string | null;
    // true = el AP no anuncia el SSID; hay que escribirlo a mano para conectarse.
    oculta: boolean;
}

export async function obtenerRedWifi(): Promise<RedWifi> {
    if (!unifiConfigurado()) return { nombre: null, oculta: false };
    return conSesionUnifi(async (sesion) => {
        const wlan = await obtenerWlanInvitados(cabecerasDe(sesion));
        return {
            nombre: wlan?.name ?? null,
            // Comparación estricta porque UniFi omite el campo cuando está en
            // false, y un `undefined` suelto se leería como "oculta".
            oculta: wlan?.hide_ssid === true,
        };
    });
}

// Igual que aplicarVelocidadPorDefecto: UniFi rechaza actualizaciones
// parciales del WLAN, así que se manda el objeto completo con solo los
// campos cambiados encima.
//
// Nombre y visibilidad se aplican juntos a propósito: si se cambian los dos a
// la vez, van en un único PUT. Mandar dos seguidos hace que el AP reinicie la
// radio dos veces, y entre medio el WLAN queda con el nombre nuevo pero la
// visibilidad vieja.
export async function actualizarRedWifi(cambios: { nombre?: string; oculta?: boolean }): Promise<boolean> {
    if (!unifiConfigurado()) return false;
    if (cambios.nombre === undefined && cambios.oculta === undefined) return true;

    return conSesionUnifi(async (sesion) => {
        const headers = cabecerasDe(sesion);
        const wlan = await obtenerWlanInvitados(headers);
        if (!wlan) return false;

        const actualizado = { ...wlan };
        if (cambios.nombre !== undefined) actualizado.name = cambios.nombre;
        if (cambios.oculta !== undefined) actualizado.hide_ssid = cambios.oculta;

        const res = await putJson(apiUrl(`/api/s/${env.unifiSiteName}/rest/wlanconf/${wlan._id}`), actualizado, headers);
        if (res.status === 401) throw new SesionUnifiVencidaError();
        return res.status >= 200 && res.status < 300;
    });
}

// ---------------------------------------------------------------------------
// Velocidad por cliente (grupos de usuario de UniFi)
//
// UniFi no acepta una velocidad "suelta" por cliente: hay que crear un grupo
// de usuario con esa velocidad y asignarle el cliente. Para no llenar el
// controlador de grupos, se reutiliza uno por cada combinación de bajada/subida
// (ej. "EW 10/5"). Las velocidades van en Kbps y -1 significa sin límite.
// ---------------------------------------------------------------------------

const GRUPO_PREFIJO = "EW";

function mbpsAKbps(mbps: number): number {
    // 0 Mbps = el usuario no quiere límite en ese sentido.
    return mbps > 0 ? Math.round(mbps * 1000) : -1;
}

function nombreGrupo(downMbps: number, upMbps: number): string {
    const d = downMbps > 0 ? `${downMbps}` : "sin límite";
    const u = upMbps > 0 ? `${upMbps}` : "sin límite";
    return `${GRUPO_PREFIJO} ${d}/${u} Mbps`;
}

// Devuelve el _id de un grupo con esas velocidades, creándolo si no existe.
export async function obtenerOCrearGrupoVelocidad(downMbps: number, upMbps: number): Promise<string | null> {
    if (!unifiConfigurado()) return null;

    return conSesionUnifi(async (sesion) => {
        const headers: Record<string, string> = { Cookie: sesion.cookie };
        if (sesion.csrfToken) headers["X-CSRF-Token"] = sesion.csrfToken;

        const down = mbpsAKbps(downMbps);
        const up = mbpsAKbps(upMbps);

        const listado = await getJson(apiUrl(`/api/s/${env.unifiSiteName}/rest/usergroup`), headers);
        if (listado.status === 401) throw new SesionUnifiVencidaError();
        if (Array.isArray(listado.body?.data)) {
            const existente = (listado.body.data as any[]).find(
                (g) => g.qos_rate_max_down === down && g.qos_rate_max_up === up
            );
            if (existente?._id) {
                return String(existente._id);
            }
        }

        const creado = await postJson(
            apiUrl(`/api/s/${env.unifiSiteName}/rest/usergroup`),
            { name: nombreGrupo(downMbps, upMbps), qos_rate_max_down: down, qos_rate_max_up: up },
            headers
        );

        if (creado.status === 401) throw new SesionUnifiVencidaError();
        if (creado.status < 200 || creado.status >= 300) {
            logger.error({ status: creado.status, respuesta: creado.body }, "No se pudo crear el grupo de velocidad");
            return null;
        }

        const nuevoId = creado.body?.data?.[0]?._id;
        return nuevoId ? String(nuevoId) : null;
    });
}

// Asigna un grupo a un cliente. Con usergroupId vacío vuelve al grupo por
// defecto (es decir, a la velocidad normal del resto).
export async function asignarGrupoVelocidad(userId: string, usergroupId: string): Promise<boolean> {
    if (!unifiConfigurado()) return true;
    if (!userId) {
        logger.warn("No se puede asignar velocidad: falta el id de usuario de UniFi");
        return false;
    }

    return conSesionUnifi(async (sesion) => {
        const headers: Record<string, string> = { Cookie: sesion.cookie };
        if (sesion.csrfToken) headers["X-CSRF-Token"] = sesion.csrfToken;

        const res = await postJson(
            apiUrl(`/api/s/${env.unifiSiteName}/upd/user/${userId}`),
            { usergroup_id: usergroupId },
            headers
        );

        if (res.status === 401) throw new SesionUnifiVencidaError();
        if (res.status < 200 || res.status >= 300) {
            logger.error({ status: res.status, respuesta: res.body, userId }, "No se pudo asignar el grupo de velocidad");
            return false;
        }
        return true;
    });
}

// Aplica la velocidad tope a TODOS los invitados de una sola vez, poniéndole
// el grupo correspondiente a la red WiFi en UniFi (campo `usergroup_id` del
// WLAN). Así no hace falta tocar cliente por cliente, que no escalaría con
// cientos de conectados.
//
// Los "clientes exclusivos" tienen un grupo asignado a nivel de usuario, que
// en UniFi tiene prioridad sobre el del WLAN — por eso siguen con su velocidad
// propia aunque cambie la de por defecto.
export async function aplicarVelocidadPorDefecto(downMbps: number, upMbps: number): Promise<boolean> {
    if (!unifiConfigurado()) return false;

    const grupoId = await obtenerOCrearGrupoVelocidad(downMbps, upMbps);
    if (!grupoId) {
        logger.error({ downMbps, upMbps }, "No se pudo preparar el grupo de velocidad por defecto");
        return false;
    }

    return conSesionUnifi(async (sesion) => {
        const headers = cabecerasDe(sesion);

        const wlans = await getJson(apiUrl(`/api/s/${env.unifiSiteName}/rest/wlanconf`), headers);
        if (wlans.status === 401) throw new SesionUnifiVencidaError();
        if (!Array.isArray(wlans.body?.data)) {
            logger.error("No se pudo leer la configuración de las redes WiFi de UniFi");
            return false;
        }

        let algunoActualizado = false;

        for (const wlan of wlans.body.data as any[]) {
            if (wlan.usergroup_id === grupoId) {
                algunoActualizado = true; // ya estaba puesto
                continue;
            }

            // Se manda el objeto completo: UniFi rechaza actualizaciones
            // parciales del WLAN.
            const res = await putJson(
                apiUrl(`/api/s/${env.unifiSiteName}/rest/wlanconf/${wlan._id}`),
                { ...wlan, usergroup_id: grupoId },
                headers
            );

            if (res.status === 401) throw new SesionUnifiVencidaError();

            if (res.status >= 200 && res.status < 300) {
                algunoActualizado = true;
                logger.info(
                    { wlan: wlan.name, downMbps, upMbps },
                    "Velocidad por defecto aplicada a la red WiFi"
                );
            } else {
                logger.error(
                    { wlan: wlan.name, status: res.status, respuesta: res.body },
                    "No se pudo aplicar la velocidad por defecto a la red WiFi"
                );
            }
        }

        return algunoActualizado;
    });
}

// Busca el id interno de UniFi para una MAC, incluso si el cliente está
// desconectado (hace falta para asignarle velocidad o quitársela).
export async function obtenerUserIdPorMac(mac: string): Promise<string | null> {
    if (!unifiConfigurado()) return null;

    return conSesionUnifi(async (sesion) => {
        const headers: Record<string, string> = { Cookie: sesion.cookie };
        if (sesion.csrfToken) headers["X-CSRF-Token"] = sesion.csrfToken;

        const res = await getJson(apiUrl(`/api/s/${env.unifiSiteName}/list/user`), headers);
        if (res.status === 401) throw new SesionUnifiVencidaError();
        if (!Array.isArray(res.body?.data)) return null;

        const objetivo = mac.toLowerCase();
        const encontrado = (res.body.data as any[]).find((u) => String(u.mac ?? "").toLowerCase() === objetivo);
        return encontrado?._id ? String(encontrado._id) : null;
    });
}

// Antes esto solo lo manejaba ejecutarComandoStamgr (autorizar/expulsar):
// cualquier otra llamada (listar APs, clientes, velocidades...) con la
// cookie vencida se quedaba devolviendo 401 en silencio hasta que pasaran
// los 20 minutos de caché de la sesión — visible en el dashboard como
// "Parte de la información no se pudo actualizar" apenas UniFi se
// reiniciaba y la cookie vieja dejaba de servir. Ahora cualquier llamada
// que pase por acá se renueva y reintenta sola, una sola vez.
async function conSesionUnifi<T>(fn: (sesion: SesionUnifi) => Promise<T>): Promise<T> {
    let sesion = await obtenerSesion();
    if (!sesion) {
        throw new Error("No se pudo iniciar sesión en el controlador de UniFi");
    }
    try {
        return await fn(sesion);
    } catch (err) {
        if (!(err instanceof SesionUnifiVencidaError)) throw err;

        invalidarSesion();
        sesion = await obtenerSesion(true);
        if (!sesion) {
            throw new Error("No se pudo renovar la sesión en el controlador de UniFi");
        }
        return fn(sesion);
    }
}

// Lista los access points adoptados por el controlador (usado para el botón
// "reiniciar AP" del dashboard — hoy solo hay un U6+, pero esto ya soporta
// varios).
export async function listarApsUnifi(): Promise<DispositivoUnifi[]> {
    if (!unifiConfigurado()) {
        return [];
    }

    return conSesionUnifi(async (sesion) => {
        const headers: Record<string, string> = { Cookie: sesion.cookie };
        if (sesion.csrfToken) headers["X-CSRF-Token"] = sesion.csrfToken;

        const res = await getJson(apiUrl(`/api/s/${env.unifiSiteName}/stat/device`), headers);
        if (res.status === 401) throw new SesionUnifiVencidaError();
        if (res.status < 200 || res.status >= 300 || !Array.isArray(res.body?.data)) {
            registrarFalloUnifi({ status: res.status }, "No se pudo listar dispositivos de UniFi");
            return [];
        }

        return (res.body.data as any[])
            .filter((d) => d.type === "uap")
            .map((d) => ({
                mac: d.mac,
                name: d.name ?? d.mac,
                model: d.model ?? "?",
                type: d.type,
                online: d.state === 1,
                adoptado: d.adopted === true,
                uptime: typeof d.uptime === "number" ? d.uptime : null,
                porAire: d.uplink?.type === "wireless" || d.last_uplink?.type === "wireless",
            }));
    });
}

// Cuándo se mandó el último reinicio de los AP.
//
// Un AP tarda cerca de un minuto en volver, y durante ese rato el controlador
// lo reporta caído. Eso es cierto, pero mostrarlo como una falla en rojo es
// engañoso: no se cayó, lo apagó el administrador a propósito hace diez
// segundos. Con esta marca el panel puede decir "reiniciando" en vez de
// "apagado o desconectado".
// Medido contra el U6+ del entorno de pruebas: tarda cerca de 135 segundos en
// volver a reportarse. Con dos minutos quedaba un destello rojo justo antes de
// que volviera, así que la ventana va con margen. No importa que sobre: en
// cuanto el AP vuelve a estar en línea la ventana se ignora (ver
// obtenerEstadoRedWifi), así que de más solo cubre el caso en que todavía no
// volvió.
const MS_VENTANA_REINICIO = 4 * 60_000;
let ultimoReinicioAps = 0;

export function marcarReinicioDeAps(): void {
    ultimoReinicioAps = Date.now();
}

export function hayReinicioEnCurso(): boolean {
    return ultimoReinicioAps > 0 && Date.now() - ultimoReinicioAps < MS_VENTANA_REINICIO;
}

// Estado del AP para el semáforo del panel.
//
// Devuelve null cuando NO SE PUDO AVERIGUAR, que no es lo mismo que "está
// apagado". Antes las dos cosas devolvían false y cualquier tropiezo del
// controlador —un timeout, la sesión vencida, la API ocupada justo después de
// mandarle un comando— pintaba el AP en rojo como si se hubiera caído. Es
// exactamente el falso positivo que se veía al reiniciar.
export async function apOnlineUnifi(): Promise<boolean | null> {
    if (!unifiConfigurado()) return null;
    try {
        const todos = await listarApsUnifi();

        // SOLO cuentan los adoptados.
        //
        // Un AP recién enchufado aparece en la lista con state=2, "esperando
        // adopción". Antes entraba en el "¿están todos en línea?" y tiraba el
        // resultado a falso: el panel mostraba ROJO, "AP caído", con la red
        // funcionando perfectamente y gente navegando.
        //
        // Pasó el 1 de septiembre de 2026 al conectar un segundo U6+ en la red
        // de la oficina. Un equipo esperando adopción no es un equipo caído: no
        // presta servicio todavía y su ausencia no le quita nada a nadie.
        const aps = todos.filter((ap) => ap.adoptado);

        // Sin ninguno adoptado sí es una respuesta: no hay AP dando servicio.
        if (aps.length === 0) return false;
        return aps.every((ap) => ap.online);
    } catch (err) {
        registrarFalloUnifi({ err }, "No se pudo consultar el estado del AP para el semáforo");
        return null;
    }
}

// Reinicia (todos) los AP adoptados vía cmd/devmgr. Se usa cuando el AP queda
// en un estado raro (offline pero adoptado, guests sin redirect, etc.) y hace
// falta un reinicio remoto sin ir físicamente a desenchufarlo.
export async function reiniciarApsUnifi(): Promise<{ ok: boolean; reiniciados: string[]; fallidos: string[] }> {
    if (!unifiConfigurado()) {
        throw new Error("UniFi no está configurado (UNIFI_CONTROLLER_URL/USERNAME/PASSWORD vacíos)");
    }

    // Solo los adoptados, como dice el comentario de arriba. Sin el filtro, un
    // equipo recién enchufado y todavía sin adoptar entraba en la tanda: el
    // controlador no lo puede reiniciar, así que caía en "fallidos" y la
    // operación se informaba como fallida aunque el AP de verdad se hubiera
    // reiniciado bien.
    const aps = (await listarApsUnifi()).filter((ap) => ap.adoptado);
    if (aps.length === 0) {
        return { ok: false, reiniciados: [], fallidos: [] };
    }

    return conSesionUnifi(async (sesion) => {
        const headers: Record<string, string> = { Cookie: sesion.cookie };
        if (sesion.csrfToken) headers["X-CSRF-Token"] = sesion.csrfToken;

        const reiniciados: string[] = [];
        const fallidos: string[] = [];

        // Con malla, primero los esclavos y después los principales: la orden a
        // un esclavo viaja POR su principal, y si el principal ya se apagó la
        // orden no llega. Se espera unos segundos entre una tanda y la otra.
        const ordenados = [...aps].sort((a, b) => Number(a.porAire === false) - Number(b.porAire === false));
        for (const [i, ap] of ordenados.entries()) {
            if (i > 0 && ap.porAire === false && ordenados[i - 1].porAire === true) {
                await new Promise((r) => setTimeout(r, 5000));
            }
            const res = await postJson(
                apiUrl(`/api/s/${env.unifiSiteName}/cmd/devmgr`),
                { cmd: "restart", mac: ap.mac },
                headers
            );
            if (res.status === 401) throw new SesionUnifiVencidaError();

            if (res.status >= 200 && res.status < 300) {
                reiniciados.push(ap.name);
            } else {
                logger.error({ ap, status: res.status, respuesta: res.body }, "Falló el reinicio del AP");
                fallidos.push(ap.name);
            }
        }

        // Se abre la ventana de "reiniciando" solo si algún AP aceptó el
        // comando: si fallaron todos, nada se está reiniciando y el semáforo
        // tiene que seguir contando lo que realmente pasa.
        if (reiniciados.length > 0) {
            marcarReinicioDeAps();
        }

        return { ok: fallidos.length === 0, reiniciados, fallidos };
    });
}

// ---------------------------------------------------------------------------
// Dirección a la que se reportan los AP ("inform host")
// ---------------------------------------------------------------------------
//
// El controlador corre en Docker. Si nadie le dice otra cosa, a cada AP nuevo
// le indica que se reporte a su nombre de ADENTRO del contenedor
// (a60ca03d815d) o a "unifi", que el AP no encuentra: acepta la adopción,
// nunca vuelve a reportarse y queda trabado en "Adoptando"
// ("two-phase-adoption: timed out"). Pasó el 02-10-2026 al poner el U7 Pro.
// El U6+ viejo andaba solo porque traía la dirección de una copia restaurada.
//
// La dirección buena es la misma a la que UniFi manda a los invitados al
// portal (guest_access.custom_ip, que deja puesta el instalador): es la IP con
// que este servidor da a la red del WiFi, y es donde el AP llega al
// controlador (puerto 8080). Se toma de ahí para no tener que configurarla en
// otro lugar.
//
// Solo se toca el controlador de ESTE servidor (UNIFI_CONTROLLER_URL apunta
// al servicio "unifi" de Docker). Uno externo (UniFi OS, otro equipo) tiene
// su propia dirección y no es asunto nuestro.
export interface ResultadoDireccionDeReporte {
    estado: "bien" | "corregida" | "no_aplica" | "sin_dato";
    direccion: string | null;
    antes: string | null;
}

export function controladorEsLocal(): boolean {
    try {
        return new URL(env.unifiControllerUrl).hostname === "unifi";
    } catch {
        return false;
    }
}

export async function asegurarDireccionDeReporteAps(): Promise<ResultadoDireccionDeReporte> {
    if (!unifiConfigurado() || !controladorEsLocal()) return { estado: "no_aplica", direccion: null, antes: null };

    return conSesionUnifi(async (sesion) => {
        const headers = cabecerasDe(sesion);
        const base = `/api/s/${env.unifiSiteName}`;
        const leer = async (clave: string): Promise<any | null> => {
            const res = await getJson(apiUrl(`${base}/get/setting/${clave}`), headers);
            if (res.status === 401) throw new SesionUnifiVencidaError();
            return Array.isArray(res.body?.data) ? (res.body.data[0] ?? null) : null;
        };

        const portal = await leer("guest_access");
        const direccion = typeof portal?.custom_ip === "string" && portal.custom_ip.trim() ? portal.custom_ip.trim() : null;
        if (!direccion) return { estado: "sin_dato", direccion: null, antes: null };

        const identidad = await leer("super_identity");
        const gestion = await leer("super_mgmt");
        if (!identidad || !gestion) return { estado: "sin_dato", direccion, antes: null };

        const antes = typeof identidad.hostname === "string" ? identidad.hostname : null;
        if (antes === direccion && gestion.override_inform_host === true) {
            return { estado: "bien", direccion, antes };
        }

        const r1 = await putJson(apiUrl(`${base}/set/setting/super_identity/${identidad._id}`), { ...identidad, hostname: direccion }, headers);
        if (r1.status === 401) throw new SesionUnifiVencidaError();
        const r2 = await putJson(
            apiUrl(`${base}/set/setting/super_mgmt/${gestion._id}`),
            { ...gestion, override_inform_host: true },
            headers
        );
        if (r2.status === 401) throw new SesionUnifiVencidaError();
        if (r1.status < 200 || r1.status >= 300 || r2.status < 200 || r2.status >= 300) {
            throw new Error(`El controlador no aceptó la dirección de reporte (${r1.status}/${r2.status})`);
        }
        return { estado: "corregida", direccion, antes };
    });
}

// ---------------------------------------------------------------------------
// Acceso genérico a la API del sitio, para mallaService.ts (1.14.0).
// ---------------------------------------------------------------------------
//
// `ruta` va relativa al sitio: "stat/device", "cmd/devmgr", "rest/device/<id>".
// Maneja la sesión y el 401 como todo lo demás de este archivo. Devuelve el
// `data` de UniFi; si el controlador contesta con error, lanza con su mensaje
// (meta.msg), que es lo único que explica qué no le gustó.
export async function pedirAlSitioUnifi(metodo: "GET" | "POST" | "PUT", ruta: string, cuerpo?: unknown): Promise<any[]> {
    if (!unifiConfigurado()) throw new Error("UniFi no está configurado");
    return conSesionUnifi(async (sesion) => {
        const url = apiUrl(`/api/s/${env.unifiSiteName}/${ruta}`);
        const headers = cabecerasDe(sesion);
        const res =
            metodo === "GET"
                ? await getJson(url, headers)
                : metodo === "PUT"
                  ? await putJson(url, cuerpo ?? {}, headers)
                  : await postJson(url, cuerpo ?? {}, headers);
        if (res.status === 401) throw new SesionUnifiVencidaError();
        if (res.status < 200 || res.status >= 300 || res.body?.meta?.rc === "error") {
            const motivo = res.body?.meta?.msg ?? `HTTP ${res.status}`;
            throw new Error(`UniFi rechazó ${metodo} ${ruta}: ${motivo}`);
        }
        return Array.isArray(res.body?.data) ? res.body.data : [];
    });
}

// Lo mismo para la API "v2" (grupos de AP), que va por otra ruta.
export async function pedirAlSitioUnifiV2(metodo: "GET" | "PUT", ruta: string, cuerpo?: unknown): Promise<any> {
    if (!unifiConfigurado()) throw new Error("UniFi no está configurado");
    return conSesionUnifi(async (sesion) => {
        const url = apiUrl(`/v2/api/site/${env.unifiSiteName}/${ruta}`);
        const headers = cabecerasDe(sesion);
        const res = metodo === "GET" ? await getJson(url, headers) : await putJson(url, cuerpo ?? {}, headers);
        if (res.status === 401) throw new SesionUnifiVencidaError();
        if (res.status < 200 || res.status >= 300) throw new Error(`UniFi rechazó ${metodo} v2/${ruta}: HTTP ${res.status}`);
        return res.body;
    });
}
