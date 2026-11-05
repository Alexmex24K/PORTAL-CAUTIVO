import { logger } from "../config/logger";
import { env } from "../config/env";

// Colas de velocidad en el router MikroTik.
//
// POR QUÉ EXISTE ESTE ARCHIVO
// ---------------------------
// El límite de velocidad de los invitados lo aplica el ROUTER, no el punto de
// acceso. Medido el 04-09-2026 con tráfico real de clientes: el AP recibe el
// límite —el controlador UniFi calcula el grupo correcto y reporta
// `qos_policy_applied: true`— pero no lo cumple en ningún sentido. Un invitado
// con tope de 7 Mbps alcanzó 14,10 de bajada y 10,21 de subida. Se probó además
// asignándole el grupo explícitamente a cada cliente en vez de heredarlo de la
// red, y siguió igual. El AP ya está en su última versión de firmware.
//
// Las colas del router sí se cumplen, porque TODO el tráfico de invitados pasa
// por él.
//
// CÓMO ESTÁ ARMADO
// ----------------
// Dos capas, y el orden entre ellas es lo que hace que funcione: en RouterOS
// gana la PRIMERA cola que coincide, y el tráfico ya no pasa por las
// siguientes.
//
//   1. Cola BASE, siempre la última. Cubre toda la red de invitados con dos
//      colas PCQ (una por sentido) que le dan a CADA dirección IP su propio
//      tope. Es la velocidad normal, y no necesita saber quién está conectado:
//      un invitado nuevo queda limitado sin que nadie haga nada.
//
//   2. Colas por CLIENTE, antes de la base. Solo para quien tiene velocidad
//      propia asignada desde el panel. Como van primero, ganan.
//
// EL CERCO DE SEGURIDAD
// ---------------------
// Este servicio corre sin supervisión y le escribe al router del local, así que
// se pone dos límites a sí mismo:
//
//   - Solo toca colas cuyo comentario empieza con `PORTALWIFI:`. Cualquier cola
//     que haya creado una persona a mano es invisible para este código.
//   - Solo acepta destinos DENTRO de la red de invitados. Un error de cálculo
//     no puede generar una cola sobre 0.0.0.0/0 y dejar sin internet a la
//     oficina: la creación se rechaza antes de salir.

const MARCA = "PORTALWIFI:";
const MARCA_BASE = `${MARCA}base`;
const NOMBRE_TIPO_SUBIDA = "portalwifi-subida";
const NOMBRE_TIPO_BAJADA = "portalwifi-bajada";
const NOMBRE_COLA_BASE = "PORTALWIFI invitados";

const TIEMPO_LIMITE_MS = 6000;

export function mikrotikConfigurado(): boolean {
    return Boolean(env.mikrotikUrl && env.mikrotikUsername);
}

function encabezados(): Record<string, string> {
    const credencial = Buffer.from(`${env.mikrotikUsername}:${env.mikrotikPassword}`).toString("base64");
    return { Authorization: `Basic ${credencial}`, "Content-Type": "application/json" };
}

export interface RespuestaRouter {
    ok: boolean;
    status: number;
    body: any;
}

// limiteMs: el test de velocidad y el tracert del módulo Red (1.40.0) tardan
// más que los 6 s de todo lo demás.
export async function pedir(metodo: string, ruta: string, cuerpo?: unknown, limiteMs = TIEMPO_LIMITE_MS): Promise<RespuestaRouter> {
    const control = new AbortController();
    const reloj = setTimeout(() => control.abort(), limiteMs);
    try {
        const res = await fetch(`${env.mikrotikUrl}/rest/${ruta}`, {
            method: metodo,
            headers: encabezados(),
            body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
            signal: control.signal,
        });
        const texto = await res.text();
        let body: any = null;
        try {
            body = texto ? JSON.parse(texto) : null;
        } catch {
            body = texto;
        }
        return { ok: res.ok, status: res.status, body };
    } catch (err) {
        // Router apagado, cable desconectado, credenciales cambiadas: nunca se
        // lanza hacia arriba. El resto del sistema tiene que seguir andando.
        return { ok: false, status: 0, body: (err as Error).message };
    } finally {
        clearTimeout(reloj);
    }
}

// ---------------------------------------------------------------------------
// El cerco: nada sale de acá sin pasar por estas dos comprobaciones.
// ---------------------------------------------------------------------------

function aEntero(ip: string): number | null {
    const partes = ip.split(".");
    if (partes.length !== 4) return null;
    let valor = 0;
    for (const p of partes) {
        const n = Number(p);
        if (!Number.isInteger(n) || n < 0 || n > 255) return null;
        valor = valor * 256 + n;
    }
    return valor;
}

// ¿Esta dirección cae dentro de la red de invitados? Se usa antes de crear
// cualquier cola por cliente.
export function dentroDeLaRedDeInvitados(ip: string): boolean {
    const [red, bitsTexto] = env.mikrotikRedInvitados.split("/");
    const bits = Number(bitsTexto);
    const redNum = aEntero(red);
    const ipNum = aEntero(ip.split("/")[0]);
    if (redNum === null || ipNum === null || !Number.isInteger(bits) || bits < 1 || bits > 32) return false;
    const mascara = bits === 32 ? 0xffffffff : (0xffffffff << (32 - bits)) >>> 0;
    return (redNum & mascara) === (ipNum & mascara);
}

// Mbps -> lo que entiende RouterOS. 0 = sin límite, en los dos mundos.
function tasa(mbps: number): string {
    return mbps > 0 ? `${Math.round(mbps)}M` : "0";
}

// ---------------------------------------------------------------------------
// Tipos de cola PCQ: le dan a cada IP su propio tope dentro de una sola cola.
// ---------------------------------------------------------------------------

async function asegurarTipoPcq(nombre: string, clasificador: string, mbps: number): Promise<boolean> {
    const listado = await pedir("GET", "queue/type");
    if (!listado.ok || !Array.isArray(listado.body)) {
        logger.error({ status: listado.status, respuesta: listado.body }, "MikroTik: no se pudo listar los tipos de cola");
        return false;
    }

    const existente = listado.body.find((t: any) => t.name === nombre);
    const deseado = {
        name: nombre,
        kind: "pcq",
        "pcq-classifier": clasificador,
        "pcq-rate": tasa(mbps),
        "pcq-limit": "50",
    };

    if (!existente) {
        const creado = await pedir("PUT", "queue/type", deseado);
        if (!creado.ok) {
            logger.error({ status: creado.status, respuesta: creado.body, nombre }, "MikroTik: no se pudo crear el tipo de cola");
            return false;
        }
        return true;
    }

    if (existente["pcq-rate"] === deseado["pcq-rate"] && existente["pcq-classifier"] === clasificador) {
        return true;
    }

    const actualizado = await pedir("PATCH", `queue/type/${encodeURIComponent(existente[".id"])}`, {
        "pcq-rate": deseado["pcq-rate"],
        "pcq-classifier": clasificador,
    });
    if (!actualizado.ok) {
        logger.error({ status: actualizado.status, respuesta: actualizado.body, nombre }, "MikroTik: no se pudo actualizar el tipo de cola");
        return false;
    }
    return true;
}

async function colasNuestras(): Promise<any[] | null> {
    const listado = await pedir("GET", "queue/simple");
    if (!listado.ok || !Array.isArray(listado.body)) {
        logger.error({ status: listado.status, respuesta: listado.body }, "MikroTik: no se pudo listar las colas");
        return null;
    }
    return listado.body.filter((q: any) => String(q.comment ?? "").startsWith(MARCA));
}

// La cola base va SIEMPRE al final: si quedara antes que las de cliente, se
// llevaría todo el tráfico y las velocidades propias no se aplicarían nunca.
// Por eso se borra y se vuelve a crear cada vez que cambia algo, en vez de
// depender del orden en que se fueron agregando.
async function rehacerColaBase(downMbps: number, upMbps: number): Promise<boolean> {
    const nuestras = await colasNuestras();
    if (nuestras === null) return false;

    for (const q of nuestras.filter((x) => String(x.comment) === MARCA_BASE)) {
        await pedir("DELETE", `queue/simple/${encodeURIComponent(q[".id"])}`);
    }

    const creada = await pedir("PUT", "queue/simple", {
        name: NOMBRE_COLA_BASE,
        target: env.mikrotikRedInvitados,
        queue: `${NOMBRE_TIPO_SUBIDA}/${NOMBRE_TIPO_BAJADA}`,
        // El tope real lo pone el PCQ, por dirección IP. Acá va el total de la
        // red: sin un valor, RouterOS no reparte nada.
        "max-limit": "1000M/1000M",
        comment: MARCA_BASE,
    });

    if (!creada.ok) {
        logger.error({ status: creada.status, respuesta: creada.body, downMbps, upMbps }, "MikroTik: no se pudo crear la cola base");
        return false;
    }
    return true;
}

// Sincroniza la velocidad normal de los invitados. Se llama al arrancar y cada
// vez que el administrador la cambia desde el panel.
export async function sincronizarTopePorDefecto(downMbps: number, upMbps: number): Promise<boolean> {
    if (!mikrotikConfigurado()) return true;

    const subida = await asegurarTipoPcq(NOMBRE_TIPO_SUBIDA, "src-address", upMbps);
    const bajada = await asegurarTipoPcq(NOMBRE_TIPO_BAJADA, "dst-address", downMbps);
    if (!subida || !bajada) return false;

    const ok = await rehacerColaBase(downMbps, upMbps);
    if (ok) {
        logger.info({ downMbps, upMbps }, "MikroTik: tope de invitados aplicado en el router");
    }
    return ok;
}

// ---------------------------------------------------------------------------
// Velocidad propia de un cliente
// ---------------------------------------------------------------------------

function marcaDe(mac: string): string {
    return `${MARCA}mac=${mac.toLowerCase()}`;
}

// La IP que tiene ahora ese teléfono, según el propio router.
//
// Se le pregunta al servidor DHCP del MikroTik y no a UniFi, por dos razones:
// es quien reparte las direcciones (o sea, la fuente), y sigue sabiéndolo
// aunque el controlador esté caído. Devuelve null si el equipo no tiene
// dirección vigente, que es lo normal cuando está apagado o fuera del local.
export async function ipDeCliente(mac: string): Promise<string | null> {
    if (!mikrotikConfigurado()) return null;

    const res = await pedir("GET", "ip/dhcp-server/lease");
    if (!res.ok || !Array.isArray(res.body)) {
        logger.error({ status: res.status, respuesta: res.body }, "MikroTik: no se pudo leer las direcciones asignadas");
        return null;
    }

    const objetivo = mac.toLowerCase();
    const vigentes = res.body.filter(
        (l: any) =>
            String(l["mac-address"] ?? "").toLowerCase() === objetivo &&
            String(l.status ?? "") === "bound" &&
            dentroDeLaRedDeInvitados(String(l.address ?? ""))
    );

    // Un mismo equipo puede tener una dirección vieja sin liberar; se toma la
    // última, que es la que está usando.
    const elegida = vigentes[vigentes.length - 1];
    return elegida ? String(elegida.address) : null;
}

// Le pone (o le cambia) el tope propio a un cliente. Necesita su IP actual
// porque las colas de RouterOS trabajan sobre direcciones, no sobre MAC.
export async function aplicarTopeCliente(
    mac: string,
    ip: string,
    downMbps: number,
    upMbps: number
): Promise<boolean> {
    if (!mikrotikConfigurado()) return true;

    if (!dentroDeLaRedDeInvitados(ip)) {
        // El cerco. Una IP de la oficina acá adentro sería un error de
        // programación, y crear esa cola le pondría tope a quien no debe.
        logger.error({ mac, ip, red: env.mikrotikRedInvitados }, "MikroTik: se rechazó una cola fuera de la red de invitados");
        return false;
    }

    const nuestras = await colasNuestras();
    if (nuestras === null) return false;

    const marca = marcaDe(mac);
    const deseado = {
        name: `PORTALWIFI ${mac.toLowerCase()}`,
        target: `${ip}/32`,
        // En RouterOS es subida/bajada, mirado desde el cliente.
        "max-limit": `${tasa(upMbps)}/${tasa(downMbps)}`,
        comment: marca,
    };

    const previas = nuestras.filter((q) => String(q.comment) === marca);
    for (const q of previas) {
        await pedir("DELETE", `queue/simple/${encodeURIComponent(q[".id"])}`);
    }

    const creada = await pedir("PUT", "queue/simple", deseado);
    if (!creada.ok) {
        logger.error({ status: creada.status, respuesta: creada.body, mac, ip }, "MikroTik: no se pudo aplicar la velocidad del cliente");
        return false;
    }

    // La base tiene que volver al final, detrás de la cola recién creada.
    const baseOk = await reubicarBase();
    if (!baseOk) return false;

    logger.info({ mac, ip, downMbps, upMbps }, "MikroTik: velocidad propia aplicada");
    return true;
}

// Vuelve a poner la cola base al final sin cambiar sus valores: se lee la que
// hay, se borra y se crea igual. Se usa después de agregar una cola de cliente.
async function reubicarBase(): Promise<boolean> {
    const nuestras = await colasNuestras();
    if (nuestras === null) return false;

    const base = nuestras.find((q) => String(q.comment) === MARCA_BASE);
    if (!base) {
        // Todavía no se sincronizó el tope por defecto. No es un error: cuando
        // se sincronice, la base se va a crear al final igual.
        return true;
    }

    const copia = {
        name: base.name,
        target: base.target,
        queue: base.queue,
        "max-limit": base["max-limit"],
        comment: MARCA_BASE,
    };

    const borrada = await pedir("DELETE", `queue/simple/${encodeURIComponent(base[".id"])}`);
    if (!borrada.ok) {
        logger.error({ status: borrada.status, respuesta: borrada.body }, "MikroTik: no se pudo mover la cola base");
        return false;
    }

    const creada = await pedir("PUT", "queue/simple", copia);
    if (!creada.ok) {
        // Quedó sin cola base: los invitados navegan sin tope hasta la próxima
        // sincronización. Es lo peor que puede pasar acá, y no deja a nadie sin
        // internet.
        logger.error({ status: creada.status, respuesta: creada.body }, "MikroTik: la cola base se borró y no se pudo recrear");
        return false;
    }
    return true;
}

// Le saca el tope propio a un cliente: vuelve a la velocidad normal, que se la
// da la cola base.
export async function quitarTopeCliente(mac: string): Promise<boolean> {
    if (!mikrotikConfigurado()) return true;

    const nuestras = await colasNuestras();
    if (nuestras === null) return false;

    const marca = marcaDe(mac);
    let borradas = 0;
    for (const q of nuestras.filter((x) => String(x.comment) === marca)) {
        const res = await pedir("DELETE", `queue/simple/${encodeURIComponent(q[".id"])}`);
        if (res.ok) borradas += 1;
    }

    if (borradas > 0) logger.info({ mac, borradas }, "MikroTik: velocidad propia quitada");
    return true;
}

// ---------------------------------------------------------------------------
// Diagnóstico
// ---------------------------------------------------------------------------

export interface ColaPortalwifi {
    nombre: string;
    destino: string;
    limite: string;
    comentario: string;
}

// Lo que hay puesto en el router ahora mismo. Lo usa el panel para mostrar si
// el tope está realmente aplicado, en vez de darlo por hecho.
export async function listarColas(): Promise<ColaPortalwifi[] | null> {
    if (!mikrotikConfigurado()) return null;

    const nuestras = await colasNuestras();
    if (nuestras === null) return null;

    return nuestras.map((q) => ({
        nombre: String(q.name ?? ""),
        destino: String(q.target ?? ""),
        limite: String(q["max-limit"] ?? ""),
        comentario: String(q.comment ?? ""),
    }));
}

// ¿Contesta el router? Para el semáforo del panel.
export async function routerResponde(): Promise<boolean> {
    if (!mikrotikConfigurado()) return true;
    const res = await pedir("GET", "system/identity");
    return res.ok;
}

// ---------------------------------------------------------------------------
// Enlace del proveedor de internet (lo usa proveedorService.ts). Sólo LEE.
// ---------------------------------------------------------------------------

export interface EnlaceProveedor {
    interfaz: string;
    conectado: boolean; // hay cable/señal del lado del proveedor
    caidas: number; // contador link-downs del router (desde que arrancó)
    ultimaCaida: Date | null;
    ultimaSubida: Date | null;
}

// El router da las fechas en su hora local sin zona ("2026-10-05 13:23:44");
// se les pega la diferencia horaria que él mismo informa.
function fechaDelRouter(texto: unknown, desfase: string): Date | null {
    if (typeof texto !== "string" || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(texto)) return null;
    const d = new Date(`${texto.replace(" ", "T")}${desfase}`);
    return Number.isNaN(d.getTime()) ? null : d;
}

// La interfaz del proveedor es la de la ruta por defecto activa (hoy ether1).
// Se busca cada vez para no depender de una configuración más.
export async function estadoEnlaceProveedor(): Promise<EnlaceProveedor | null> {
    if (!mikrotikConfigurado()) return null;
    const rutas = await pedir("GET", "ip/route?dst-address=0.0.0.0/0");
    if (!rutas.ok || !Array.isArray(rutas.body)) return null;
    const activa = rutas.body.find((r: any) => r.active === "true" && typeof r["immediate-gw"] === "string");
    const interfaz = activa ? String(activa["immediate-gw"]).split("%")[1] || "ether1" : "ether1";

    const [res, reloj] = await Promise.all([
        pedir("GET", `interface?name=${encodeURIComponent(interfaz)}`),
        pedir("GET", "system/clock"),
    ]);
    if (!res.ok || !Array.isArray(res.body) || res.body.length === 0) return null;
    const i = res.body[0];
    const desfase = reloj.ok && typeof reloj.body?.["gmt-offset"] === "string" ? reloj.body["gmt-offset"] : "-04:00";
    return {
        interfaz,
        conectado: i.running === "true" && i.disabled !== "true",
        caidas: Number(i["link-downs"] ?? 0),
        ultimaCaida: fechaDelRouter(i["last-link-down-time"], desfase),
        ultimaSubida: fechaDelRouter(i["last-link-up-time"], desfase),
    };
}

// Ping hecho POR EL ROUTER (no por el servidor, que no sale por el proveedor).
// true = contestó al menos uno; null = no se pudo preguntar al router.
export async function routerLlegaA(ip: string, veces = 2): Promise<boolean | null> {
    if (!mikrotikConfigurado()) return null;
    const res = await pedir("POST", "ping", { address: ip, count: String(veces) });
    if (!res.ok || !Array.isArray(res.body)) return null;
    return res.body.some((r: any) => Number(r.received ?? 0) > 0);
}
