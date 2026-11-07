import { promises as dns } from "dns";
import { pool } from "../db/pool";
import { logger } from "../config/logger";
import { listarClientesConectadosUnifi } from "./unifiService";
import { identidadesPorMac } from "./clientControlService";
import { estadoInternet, resumenCortes } from "./proveedorService";
import { pedir, mikrotikConfigurado } from "./mikrotikService";

// MÓDULO "RED" (1.40.0)
//
// Tres cosas para diagnosticar la red sin entrar al router:
//   - consumo de cada cliente en este momento (UniFi; solo se consulta con el
//     módulo abierto);
//   - test de velocidad hecho POR EL MIKROTIK, que es el internet real de los
//     invitados (el servidor sale por la red de la oficina, otra línea);
//   - tracert desde el MikroTik, con un análisis que dice dónde está la falla.
//
// El test necesita "fetch" habilitado en el device-mode del router (viene
// apagado en modo "home"; ver GUIA-DE-REPARACION). Sin eso la prueba falla con
// un mensaje que lo dice, en vez de un número inventado.

const MAXIMO_GUARDADAS = 30;
// Cómo se mide la bajada (1.44.0): como speedtest, varias conexiones a la vez a un
// servidor cercano, sin cifrar. Calibrado el 06-11 contra speedtest.net por cable
// (242 Mbps, Miami): 1 conexión HTTPS a Francia daba 22-56; 1 HTTP a Hetzner
// Virginia, 138; 4 a la vez, 179 (CPU del router 23 %: no es el límite; lo era la
// distancia y la conexión única). Cloudflare le da 403 al router (1.40.1) y Vultr
// Miami entregó 25. Si el primero falla se usa el siguiente.
// 1.44.1: Leaseweb Miami (33 ms, como el speedtest) con 2 conexiones da lo mismo que
// Hetzner con 4 (167 vs 166 Mbps, medidos uno tras otro) con la mitad de datos. Más
// conexiones no suben: el techo es el fetch del router (~150-185 Mbps, un solo núcleo).
const FUENTES_DE_BAJADA = [
    "http://speedtest.mia11.us.leaseweb.net/100mb.bin",
    "http://ash-speed.hetzner.com/100MB.bin",
    "http://proof.ovh.net/files/100Mb.dat",
];
const CONEXIONES = 2;
// Las pruebas sólo se comparan con las hechas igual: las de antes (una conexión a
// Francia) daban la cuarta parte y harían parecer "más rápido que lo normal" cualquier
// resultado nuevo. (1.44.1 mide igual que 1.44.0, por eso sigue el mismo nombre.)
const METODO_DE_BAJADA = "4-conexiones-http-v1";

export class ErrorRed extends Error {
    constructor(
        mensaje: string,
        public status = 400
    ) {
        super(mensaje);
    }
}

const redondear = (n: number, decimales = 0): number => {
    const f = 10 ** decimales;
    return Math.round(n * f) / f;
};

// ---------------------------------------------------------------------------
// Consumo por cliente
// ---------------------------------------------------------------------------

export async function consumoPorCliente() {
    const conectados = await listarClientesConectadosUnifi();
    const identidades = await identidadesPorMac(conectados.map((c) => c.mac));

    const clientes = conectados
        .map((c) => {
            const id = identidades.get(c.mac);
            return {
                mac: c.mac,
                ip: c.ip,
                dispositivo: c.hostname ?? c.dispositivo ?? c.fabricante ?? "Desconocido",
                cedula: id?.cedula ?? null,
                nombre: id?.nombre ?? null,
                nombrePorCliente: id?.nombrePorCliente ?? false,
                ap: c.ap,
                señal: c.signal,
                bajadaKbps: redondear((c.bajadaBps * 8) / 1000),
                subidaKbps: redondear((c.subidaBps * 8) / 1000),
                sesionMb: redondear((c.rxBytes + c.txBytes) / 1048576, 1),
                minutosConectado: Math.round(c.uptime / 60),
            };
        })
        .sort((a, b) => b.bajadaKbps + b.subidaKbps - (a.bajadaKbps + a.subidaKbps));

    return {
        clientes,
        totales: {
            equipos: clientes.length,
            bajadaKbps: clientes.reduce((s, c) => s + c.bajadaKbps, 0),
            subidaKbps: clientes.reduce((s, c) => s + c.subidaKbps, 0),
        },
    };
}

export async function resumenRed() {
    const ahora = new Date();
    return {
        internet: estadoInternet(),
        cortes: await resumenCortes(new Date(ahora.getTime() - 24 * 3600_000), ahora),
    };
}

// ---------------------------------------------------------------------------
// Análisis automático (funciones puras: se prueban sin router)
// ---------------------------------------------------------------------------

export interface MedicionVelocidad {
    bajadaMbps: number;
    latenciaMs: number | null;
    perdidaPct: number | null;
    usoClientesMbps: number;
}

export function analizarVelocidad(
    m: MedicionVelocidad,
    anteriores: number[],
    internet: "bien" | "dudoso" | "corte" | "sin_datos"
): string[] {
    const frases: string[] = [];
    let problemas = 0;

    if (anteriores.length >= 3) {
        const promedio = anteriores.reduce((a, b) => a + b, 0) / anteriores.length;
        if (m.bajadaMbps < promedio * 0.6) {
            problemas++;
            frases.push(
                `Hoy da ${redondear(m.bajadaMbps, 1)} Mbps de bajada; las últimas ${anteriores.length} pruebas daban ${redondear(promedio, 1)} en promedio. Está más lento de lo normal.`
            );
        } else {
            frases.push(`Similar a las pruebas anteriores (${redondear(promedio, 1)} Mbps de bajada en promedio).`);
        }
    } else {
        frases.push("Todavía hay pocas pruebas para comparar: con más mediciones se verá si este valor es el normal.");
    }

    if (m.usoClientesMbps >= 1 && m.usoClientesMbps > m.bajadaMbps * 0.3) {
        frases.push(
            `Durante la prueba los clientes estaban usando ${redondear(m.usoClientesMbps, 1)} Mbps: la línea completa da cerca de ${redondear(m.bajadaMbps + m.usoClientesMbps, 1)} Mbps.`
        );
    }

    if (m.latenciaMs !== null && m.latenciaMs > 100) {
        problemas++;
        frases.push(
            `La latencia es alta (${redondear(m.latenciaMs)} ms): las páginas tardan en empezar a cargar aunque la velocidad sea buena.`
        );
    }
    if (m.perdidaPct !== null && m.perdidaPct > 0) {
        problemas++;
        frases.push(
            `Se perdió el ${redondear(m.perdidaPct)} % de los paquetes: con pérdida las conexiones se traban. Si se repite, reclamar al proveedor.`
        );
    }
    if (internet === "corte" || internet === "dudoso") {
        problemas++;
        frases.push("La vigilancia del proveedor marca problemas en este momento: ver los cortes de arriba.");
    }
    if (problemas === 0) frases.push("La conexión está sana.");
    return frases;
}

export interface Salto {
    n: number;
    direccion: string | null;
    perdida: number;
    mejor: number | null;
    promedio: number | null;
    peor: number | null;
    // verde = bien; naranja = pierde o tarda pero el camino sigue; rojo = ahí se corta.
    tono: "verde" | "naranja" | "rojo";
    // Quién es cada equipo (1.43.0). Opcionales: los tracert viejos no los tienen.
    privada?: boolean; // IP interna del proveedor: no tiene nombre ni dueño público
    nombre?: string | null; // DNS reverso (dns.google, …)
    dueno?: DuenoIp | null;
}

export interface DuenoIp {
    asn: number;
    empresa: string;
    pais: string; // código de dos letras (VE, CO, US)
}

// Cómo se nombra al dueño de un salto dentro de una frase del análisis.
function deQuien(s: Salto): string {
    if (s.privada) return ", red interna del proveedor";
    return s.dueno ? `, ${s.dueno.empresa}` : "";
}

const responde = (s: Pick<Salto, "direccion" | "perdida">): boolean => Boolean(s.direccion) && s.perdida < 100;

// Marca cada salto y devuelve las frases del análisis.
export function analizarTracert(saltos: Salto[], destino: string): string[] {
    if (saltos.length === 0) return ["El router no devolvió ningún salto. Probar de nuevo en un momento."];

    const frases: string[] = [];
    const ultimoQueResponde = saltos.map(responde).lastIndexOf(true);
    const llego = ultimoQueResponde === saltos.length - 1;

    for (let i = 0; i < saltos.length; i++) {
        const s = saltos[i];
        if (i > ultimoQueResponde) s.tono = "rojo";
        else if (!responde(s) || s.perdida > 0) s.tono = "naranja";
        else s.tono = "verde";
    }

    if (!responde(saltos[0])) {
        frases.push(
            `El primer salto (el equipo del proveedor${deQuien(saltos[0])}) no responde: el problema está entre el router y el proveedor. Revisar su cable o equipo, o llamarlo.`
        );
    } else if ((saltos[0].promedio ?? 0) > 20) {
        frases.push(
            `El primer salto, el del proveedor${deQuien(saltos[0])}, ya tarda ${redondear(saltos[0].promedio ?? 0)} ms (lo normal es menos de 10): el enlace con el proveedor está cargado o con problemas.`
        );
    }

    if (!llego && ultimoQueResponde >= 0) {
        const s = saltos[ultimoQueResponde];
        frases.push(
            `El recorrido se corta después del salto ${s.n} (${s.direccion}${deQuien(s)}): de ahí en adelante nadie responde. Es una falla del proveedor o de internet, no del local.`
        );
        if (destino !== "8.8.8.8") {
            frases.push("Algunos sitios no contestan el tracert: probar con 8.8.8.8 para confirmar.");
        }
    }

    // Pérdida en el medio que no sigue: el equipo no prioriza responder.
    const ignorables = saltos.filter((s, i) => i < ultimoQueResponde && s.tono === "naranja").map((s) => s.n);
    // Pérdida que llega hasta el final: esa sí importa.
    let desdePerdida: number | null = null;
    if (llego && saltos[saltos.length - 1].perdida > 0) {
        let i = saltos.length - 1;
        while (i > 0 && saltos[i - 1].perdida > 0) i--;
        desdePerdida = i;
        for (let k = i; k < saltos.length; k++) saltos[k].tono = "rojo";
        frases.push(
            `Hay ${redondear(saltos[saltos.length - 1].perdida)} % de pérdida hasta el destino, a partir del salto ${saltos[i].n} (${saltos[i].direccion}${deQuien(saltos[i])}).`
        );
    }
    const soloEnElMedio = ignorables.filter((n) => desdePerdida === null || n < saltos[desdePerdida].n);
    if (soloEnElMedio.length > 0) {
        frases.push(
            `${soloEnElMedio.length === 1 ? "El salto" : "Los saltos"} ${soloEnElMedio.join(", ")} ${soloEnElMedio.length === 1 ? "pierde" : "pierden"} paquetes pero los siguientes no: es normal, ese equipo no prioriza contestar. No es una falla.`
        );
    }

    // Salto de latencia que se mantiene en los siguientes (si baja enseguida,
    // era un equipo lento para contestar, no el camino).
    const conTiempo = saltos.filter((s) => responde(s) && s.promedio !== null);
    for (let i = 1; i < conTiempo.length; i++) {
        const antes = conTiempo[i - 1].promedio as number;
        const ahora = conTiempo[i].promedio as number;
        const siguientes = conTiempo.slice(i + 1).map((s) => s.promedio as number);
        if (ahora - antes > 80 && siguientes.every((p) => p >= ahora - 20)) {
            if (conTiempo[i].tono === "verde") conTiempo[i].tono = "naranja";
            frases.push(
                `Entre el salto ${conTiempo[i - 1].n} y el ${conTiempo[i].n}${conTiempo[i].dueno ? ` (entrando a ${conTiempo[i].dueno!.empresa})` : ""} la latencia sube de ${redondear(antes)} a ${redondear(ahora)} ms: congestión o un enlace muy largo en ese tramo.`
            );
            break;
        }
    }

    if (llego && frases.length === 0) {
        const fin = saltos[saltos.length - 1];
        frases.push(`El camino hasta ${destino} está sano: ${saltos.length} saltos y ${redondear(fin.promedio ?? 0)} ms en total.`);
    }
    return frases;
}

// ---------------------------------------------------------------------------
// Lectura de lo que devuelve RouterOS
// ---------------------------------------------------------------------------

// "38ms385us", "1s2ms", "850us" -> milisegundos.
export function msDeRouter(texto: unknown): number | null {
    if (typeof texto !== "string" || !texto) return null;
    const m = /^(?:(\d+)s)?(?:(\d+)ms)?(?:(\d+)us)?$/.exec(texto);
    if (!m || (!m[1] && !m[2] && !m[3])) return null;
    return Number(m[1] ?? 0) * 1000 + Number(m[2] ?? 0) + Number(m[3] ?? 0) / 1000;
}

const numeroONull = (v: unknown): number | null => (v === undefined || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null);

// El traceroute por REST devuelve una "sección" por pasada; la última tiene
// los promedios de todas.
export function saltosDeRouter(cuerpo: any[]): Salto[] {
    const ultima = cuerpo.reduce((max, f) => Math.max(max, Number(f[".section"] ?? 0)), 0);
    return cuerpo
        .filter((f) => Number(f[".section"] ?? 0) === ultima)
        .map((f, i) => ({
            n: i + 1,
            direccion: f.address ? String(f.address) : null,
            perdida: Number(f.loss ?? 100),
            mejor: numeroONull(f.best),
            promedio: numeroONull(f.avg),
            peor: numeroONull(f.worst),
            tono: "verde" as const,
        }));
}

function motivoDelRouter(body: unknown): string {
    if (body && typeof body === "object") {
        const b = body as Record<string, unknown>;
        return String(b.detail ?? b.message ?? "error del router");
    }
    return String(body ?? "sin respuesta");
}

// ---------------------------------------------------------------------------
// Pruebas en segundo plano
// ---------------------------------------------------------------------------

export interface PruebaRed {
    id: string;
    tipo: "velocidad" | "tracert";
    estado: "en_curso" | "listo" | "fallo";
    destino: string | null;
    resultado: any;
    diagnostico: string[];
    creadoPor: string | null;
    creadoEn: string;
    terminadoEn: string | null;
}

function aPrueba(r: any): PruebaRed {
    return {
        id: r.id,
        tipo: r.tipo,
        estado: r.estado,
        destino: r.destino,
        resultado: r.resultado,
        diagnostico: r.diagnostico ?? [],
        creadoPor: r.creado_por,
        creadoEn: new Date(r.created_at).toISOString(),
        terminadoEn: r.terminado_at ? new Date(r.terminado_at).toISOString() : null,
    };
}

// Una prueba a la vez: dos descargas juntas se repartirían la línea y las dos
// darían mal.
let ocupado = false;

export async function listarPruebas(): Promise<PruebaRed[]> {
    // Si el backend se reinició en medio de una prueba, quedó "en curso" para
    // siempre: pasados 3 minutos se da por perdida.
    await pool.query(
        `UPDATE pruebas_red SET estado = 'fallo', terminado_at = now(), resultado = NULL,
                diagnostico = ARRAY['Se interrumpió: el sistema se reinició durante la prueba.']
          WHERE estado = 'en_curso' AND created_at < now() - interval '3 minutes'`
    );
    const { rows } = await pool.query(
        `SELECT * FROM pruebas_red ORDER BY created_at DESC LIMIT ${MAXIMO_GUARDADAS}`
    );
    return rows.map(aPrueba);
}

export async function obtenerPrueba(id: string): Promise<PruebaRed | null> {
    const { rows } = await pool.query(`SELECT * FROM pruebas_red WHERE id = $1`, [id]);
    return rows[0] ? aPrueba(rows[0]) : null;
}

async function terminar(id: string, estado: "listo" | "fallo", resultado: unknown, diagnostico: string[]): Promise<void> {
    await pool.query(
        `UPDATE pruebas_red SET estado = $2, resultado = $3, diagnostico = $4, terminado_at = now() WHERE id = $1`,
        [id, estado, resultado === null ? null : JSON.stringify(resultado), diagnostico]
    );
}

async function empezar(tipo: PruebaRed["tipo"], destino: string | null, usuario: string | null, correr: (id: string) => Promise<void>): Promise<PruebaRed> {
    if (!mikrotikConfigurado()) throw new ErrorRed("El MikroTik no está configurado en este sistema.", 409);
    if (ocupado) throw new ErrorRed("Ya hay una prueba en curso. Esperá a que termine.", 409);
    ocupado = true;
    try {
        const { rows } = await pool.query(
            `INSERT INTO pruebas_red (tipo, destino, creado_por) VALUES ($1, $2, $3) RETURNING *`,
            [tipo, destino, usuario]
        );
        await pool.query(
            `DELETE FROM pruebas_red WHERE id NOT IN (SELECT id FROM pruebas_red ORDER BY created_at DESC LIMIT ${MAXIMO_GUARDADAS})`
        );
        const prueba = aPrueba(rows[0]);
        void correr(prueba.id)
            .catch(async (err) => {
                const mensaje = err instanceof ErrorRed ? err.message : "Error inesperado durante la prueba.";
                if (!(err instanceof ErrorRed)) logger.error({ err, tipo }, "Red: la prueba falló");
                await terminar(prueba.id, "fallo", null, [mensaje]).catch(() => undefined);
            })
            .finally(() => {
                ocupado = false;
            });
        return prueba;
    } catch (err) {
        ocupado = false;
        throw err;
    }
}

// Una descarga del router (sin guardar el archivo); devuelve los bytes que bajó.
async function descargar(url: string): Promise<number> {
    const res = await pedir("POST", "tool/fetch", { url, output: "none" }, 60_000);
    if (!res.ok) {
        const motivo = motivoDelRouter(res.body);
        if (/device-mode/i.test(motivo)) {
            throw new ErrorRed(
                "El router no permite descargas todavía: hay que habilitar \"fetch\" en su device-mode (ver la Guía de reparación)."
            );
        }
        throw new ErrorRed(res.status === 0 ? "El router no contestó a tiempo." : `El router no pudo descargar: ${motivo}.`);
    }
    const final = Array.isArray(res.body) ? res.body[res.body.length - 1] : res.body;
    if (final?.status && final.status !== "finished") throw new ErrorRed(`La descarga no terminó (${final.status}).`);
    return Number(final?.downloaded ?? 0) * 1024; // el router lo informa en KiB
}

// CONEXIONES descargas a la vez de la primera fuente que responda; devuelve Mbps y bytes.
async function bajadaEnParalelo(): Promise<{ mbps: number; bytes: number }> {
    let ultimoError: unknown = null;
    for (const url of FUENTES_DE_BAJADA) {
        try {
            const inicio = Date.now();
            const bajados = await Promise.all(Array.from({ length: CONEXIONES }, () => descargar(url)));
            const segundos = (Date.now() - inicio) / 1000;
            const bytes = bajados.reduce((t, b) => t + b, 0);
            // Cada archivo es de 100 MB: si bajó mucho menos (página de error, archivo
            // cambiado), el número no sirve y se prueba con la siguiente fuente.
            if (bytes >= CONEXIONES * 50e6) return { mbps: (bytes * 8) / segundos / 1e6, bytes };
            ultimoError = new ErrorRed(`El servidor de prueba entregó sólo ${redondear(bytes / 1e6)} MB.`);
        } catch (err) {
            // Sin "fetch" en el router no tiene sentido probar otra fuente.
            if (err instanceof ErrorRed && /device-mode/.test(err.message)) throw err;
            ultimoError = err;
        }
    }
    throw ultimoError instanceof ErrorRed ? ultimoError : new ErrorRed("No respondió ningún servidor de prueba.");
}

// Anota en qué paso va el test, para que el panel lo muestre mientras espera.
function fase(id: string, nombre: "latencia" | "descarga"): Promise<unknown> {
    return pool
        .query(`UPDATE pruebas_red SET resultado = jsonb_build_object('fase', $2::text) WHERE id = $1 AND estado = 'en_curso'`, [id, nombre])
        .catch(() => undefined);
}

async function correrVelocidad(id: string): Promise<void> {
    // Lo que ya usaban los clientes: se suma al resultado para no culpar a la
    // línea de lo que en realidad estaba ocupado.
    const consumo = await consumoPorCliente().catch(() => null);
    const usoClientesMbps = consumo ? consumo.totales.bajadaKbps / 1000 : 0;

    await fase(id, "latencia");
    const ping = await pedir("POST", "ping", { address: "1.1.1.1", count: "10" }, 20_000);
    const finPing = ping.ok && Array.isArray(ping.body) ? ping.body[ping.body.length - 1] : null;
    const latenciaMs = msDeRouter(finPing?.["avg-rtt"]);
    const perdidaPct = finPing ? Number(finPing["packet-loss"] ?? 0) : null;

    await fase(id, "descarga");
    const { mbps: bajadaMbps, bytes } = await bajadaEnParalelo();

    const medicion: MedicionVelocidad = {
        bajadaMbps: redondear(bajadaMbps, 1),
        latenciaMs: latenciaMs === null ? null : redondear(latenciaMs, 1),
        perdidaPct,
        usoClientesMbps: redondear(usoClientesMbps, 1),
    };
    const { rows } = await pool.query(
        `SELECT (resultado->>'bajadaMbps')::float AS bajada FROM pruebas_red
          WHERE tipo = 'velocidad' AND estado = 'listo' AND id <> $1 AND resultado->>'metodo' = $2
          ORDER BY created_at DESC LIMIT 5`,
        [id, METODO_DE_BAJADA]
    );
    const diagnostico = analizarVelocidad(medicion, rows.map((r) => Number(r.bajada)), estadoInternet().estado);
    await terminar(id, "listo", { ...medicion, megasDescargados: redondear(bytes / 1e6), metodo: METODO_DE_BAJADA }, diagnostico);
}

export function iniciarTestVelocidad(usuario: string | null): Promise<PruebaRed> {
    return empezar("velocidad", null, usuario, correrVelocidad);
}

const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const DOMINIO = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

export function destinoValido(destino: string): boolean {
    return IPV4.test(destino) || DOMINIO.test(destino);
}

// ---------------------------------------------------------------------------
// Quién es cada salto (1.43.0): DNS reverso y dueño de la IP. El dueño sale de
// Team Cymru por DNS (gratis, sin clave): <ip al revés>.origin.asn.cymru.com da
// "AS | prefijo | país | …" y AS<n>.asn.cymru.com el nombre de la empresa.
// Lo consulta el servidor (sólo es buscar a quién pertenece la IP, no mide
// nada), con caché de un día y un tope por consulta para no demorar el tracert.
// ---------------------------------------------------------------------------

export function esIpPrivada(ip: string): boolean {
    const p = ip.split(".").map(Number);
    if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
    return (
        p[0] === 10 ||
        p[0] === 127 ||
        (p[0] === 172 && p[1] >= 16 && p[1] <= 31) ||
        (p[0] === 192 && p[1] === 168) ||
        (p[0] === 169 && p[1] === 254) ||
        (p[0] === 100 && p[1] >= 64 && p[1] <= 127) // CGNAT del proveedor
    );
}

// "15169 | 8.8.8.0/24 | US | arin | 2023-12-28" (puede haber varios: gana el
// prefijo más específico) + "… | GOOGLE - Google LLC, US".
export function duenoDeCymru(origen: string[], descripcionAs: string): DuenoIp | null {
    const filas = origen
        .map((t) => t.split("|").map((x) => x.trim()))
        .filter((f) => f.length >= 3 && /^\d+/.test(f[0]))
        .sort((a, b) => Number(b[1].split("/")[1] ?? 0) - Number(a[1].split("/")[1] ?? 0));
    if (filas.length === 0) return null;
    const asn = Number(filas[0][0].split(" ")[0]);
    const pais = (filas[0][2] || "").toUpperCase();
    const crudo = descripcionAs.split("|").pop()?.trim() ?? "";
    const empresa = (crudo.includes(" - ") ? crudo.slice(crudo.indexOf(" - ") + 3) : crudo).replace(/,\s*[A-Z]{2}$/, "").trim();
    return { asn, empresa: empresa || `AS${asn}`, pais };
}

const DIA_MS = 24 * 3600_000;
const cacheIps = new Map<string, { hasta: number; nombre: string | null; dueno: DuenoIp | null }>();

function conTope<T>(p: Promise<T>, ms: number, siNo: T): Promise<T> {
    return Promise.race([p.catch(() => siNo), new Promise<T>((r) => setTimeout(() => r(siNo), ms))]);
}

async function identificarIp(ip: string): Promise<{ nombre: string | null; dueno: DuenoIp | null }> {
    const guardado = cacheIps.get(ip);
    if (guardado && guardado.hasta > Date.now()) return guardado;
    const alReves = ip.split(".").reverse().join(".");
    const [nombres, origen] = await Promise.all([
        conTope(dns.reverse(ip), 2500, [] as string[]),
        conTope(dns.resolveTxt(`${alReves}.origin.asn.cymru.com`), 2500, [] as string[][]),
    ]);
    let dueno: DuenoIp | null = null;
    const origenPlano = origen.map((t) => t.join(""));
    const asn = origenPlano[0]?.split("|")[0]?.trim().split(" ")[0];
    if (asn && /^\d+$/.test(asn)) {
        const desc = await conTope(dns.resolveTxt(`AS${asn}.asn.cymru.com`), 2500, [] as string[][]);
        dueno = duenoDeCymru(origenPlano, desc[0]?.join("") ?? "");
    }
    const r = { hasta: Date.now() + DIA_MS, nombre: nombres[0] ?? null, dueno };
    if (cacheIps.size > 500) cacheIps.clear();
    cacheIps.set(ip, r);
    return r;
}

export async function identificarSaltos(saltos: Salto[]): Promise<void> {
    await Promise.all(
        saltos.map(async (s) => {
            if (!s.direccion) return;
            if (esIpPrivada(s.direccion)) {
                s.privada = true;
                return;
            }
            const { nombre, dueno } = await identificarIp(s.direccion);
            s.nombre = nombre;
            s.dueno = dueno;
        })
    );
}

export function iniciarTracert(destino: string, usuario: string | null): Promise<PruebaRed> {
    if (!destinoValido(destino)) throw new ErrorRed("Destino inválido: escribí una IP (8.8.8.8) o un nombre (google.com).");
    return empezar("tracert", destino, usuario, async (id) => {
        const res = await pedir("POST", "tool/traceroute", { address: destino, count: "3", "max-hops": "20" }, 60_000);
        if (!res.ok) {
            const motivo = motivoDelRouter(res.body);
            throw new ErrorRed(
                /resolve/i.test(motivo)
                    ? `No se encontró "${destino}": el nombre no existe o el DNS del router no responde.`
                    : res.status === 0
                      ? "El router no contestó a tiempo."
                      : `El router no pudo hacer el tracert: ${motivo}.`
            );
        }
        const saltos = saltosDeRouter(Array.isArray(res.body) ? res.body : []);
        await identificarSaltos(saltos);
        const diagnostico = analizarTracert(saltos, destino);
        await terminar(id, "listo", { saltos }, diagnostico);
    });
}
