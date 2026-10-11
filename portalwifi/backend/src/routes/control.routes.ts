import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../middleware/auth";
import { listarClientesConectadosUnifi, desconectarClienteUnifi, autorizarClienteUnifi } from "../services/unifiService";
import { parseCedula } from "../services/cedulaLookupService";
import {
    bloquearCliente,
    cambiarTiempoBloqueo,
    liberarCliente,
    listarBloqueados,
    asignarAnchoDeBanda,
    quitarAnchoDeBanda,
    listarExclusivos,
    obtenerAnchosDeBandaPorMac,
    obtenerHistorialConectados,
    guardarTiempoPersistente,
    quitarTiempoPersistente,
    obtenerTiemposPersistentesPorMac,
    listarPendientes,
    guardarPendienteAncho,
    quitarPendienteAncho,
    guardarPendienteTiempo,
    quitarPendienteTiempo,
} from "../services/clientControlService";
import {
    extenderSesion,
    restablecerSesionPorDefecto,
    MINUTOS_SESION_ILIMITADA,
} from "../services/clientSessionService";
import { pool } from "../db/pool";
import { recordAudit } from "../services/auditService";
import { broadcastSessionStats } from "../services/wsServer";
import { logger } from "../config/logger";

export const controlRouter = Router();

const macSchema = z.string().trim().regex(/^[0-9a-fA-F:.-]{12,20}$/, "MAC inválida");

// Devuelve la MAC normalizada, o null si no es válida. Se usa safeParse (no
// parse) para responder 400 en vez de que la excepción termine en un 500.
function leerMac(valor: unknown): string | null {
    const parsed = macSchema.safeParse(valor);
    return parsed.success ? parsed.data.toLowerCase() : null;
}

// Identidad (cédula + nombre) de cada MAC conectada, para mostrarla junto al
// dispositivo.
//
// Sale de wifi_client_macs —la lista de equipos de la ficha— y NO del historial
// de sesiones. La diferencia importa cuando un administrador le quita un equipo
// a alguien desde "Clientes Registrados": eso borra la fila de la ficha y las
// sesiones de HOY, pero las de días anteriores quedan a propósito, porque son
// el historial de consumo. Resolviendo por sesiones, esa sesión vieja seguía
// poniéndole el nombre del ex dueño al equipo acá, así que el equipo quitado
// seguía apareciendo como suyo. La ficha es la única fuente que el
// administrador edita, y por lo tanto la única que debe mandar.
async function identidadesPorMac(
    macs: string[]
): Promise<Map<string, { cedula: string; nombre: string | null; nombrePorCliente: boolean }>> {
    if (macs.length === 0) return new Map();

    const { rows } = await pool.query<{
        mac_address: string;
        cedula: string;
        nombre_completo: string | null;
        nombre_por_cliente: boolean;
    }>(
        `SELECT DISTINCT ON (m.mac_address) m.mac_address, c.cedula, c.nombre_completo, c.nombre_por_cliente
         FROM wifi_client_macs m
         JOIN wifi_clients c ON c.id = m.client_id
         WHERE m.mac_address = ANY($1::text[])
         ORDER BY m.mac_address, m.visto_at DESC`,
        [macs]
    );

    return new Map(
        rows.map((r) => [
            r.mac_address,
            { cedula: r.cedula, nombre: r.nombre_completo, nombrePorCliente: r.nombre_por_cliente },
        ])
    );
}

function segundosHasta(expiresAt: string): number {
    return Math.max(0, Math.round((new Date(expiresAt).getTime() - Date.now()) / 1000));
}

// Estado de la sesión ACTIVA de cada MAC.
//  - segundosRestantes: para la columna "Tiempo de sesión" (el panel lo
//    muestra en minutos, y en segundos cuando falta menos de uno).
//  - minutosAsignados: lo que estableció el administrador (null = duración
//    del sistema). Es lo que precarga el diálogo, NO el tiempo restante.
interface SesionVigente {
    segundosRestantes: number;
    sinVencimiento: boolean;
    minutosAsignados: number | null;
}

async function sesionesVigentesPorMac(macs: string[]): Promise<Map<string, SesionVigente>> {
    if (macs.length === 0) return new Map();

    const { rows } = await pool.query<{
        mac_address: string;
        expires_at: string;
        sin_vencimiento: boolean;
        minutos_asignados: number | null;
    }>(
        `SELECT DISTINCT ON (mac_address) mac_address, expires_at, sin_vencimiento, minutos_asignados
         FROM wifi_sessions
         WHERE mac_address = ANY($1::text[]) AND status = 'active'
         ORDER BY mac_address, created_at DESC`,
        [macs]
    );

    return new Map(
        rows.map((r) => [
            r.mac_address,
            {
                segundosRestantes: segundosHasta(r.expires_at),
                sinVencimiento: r.sin_vencimiento,
                minutosAsignados: r.minutos_asignados,
            },
        ])
    );
}

// GET /api/control/connected — lo que se muestra en la pantalla principal:
// dispositivos conectados ahora, con su identidad y su velocidad asignada.
controlRouter.get("/connected", requireAuth, async (_req, res, next) => {
    try {
        const conectados = await listarClientesConectadosUnifi();
        const [identidades, anchos, sesiones, persistentes] = await Promise.all([
            identidadesPorMac(conectados.map((c) => c.mac)),
            obtenerAnchosDeBandaPorMac(),
            sesionesVigentesPorMac(conectados.map((c) => c.mac)),
            obtenerTiemposPersistentesPorMac(),
        ]);

        const clientes = conectados.map((c) => {
            const identidad = identidades.get(c.mac);
            const ancho = anchos.get(c.mac);
            const sesion = sesiones.get(c.mac);
            return {
                mac: c.mac,
                ip: c.ip,
                // Con MAC aleatoria UniFi no identifica marca/modelo; el hostname
                // que reporta el propio equipo es el dato más confiable.
                dispositivo: c.hostname ?? c.dispositivo ?? c.fabricante ?? "Desconocido",
                sistemaOperativo: c.sistemaOperativo,
                cedula: identidad?.cedula ?? null,
                nombre: identidad?.nombre ?? null,
                nombrePorCliente: identidad?.nombrePorCliente ?? false,
                autorizado: c.authorized,
                señal: c.signal,
                consumoMb: Math.round(((c.rxBytes + c.txBytes) / 1048576) * 10) / 10,
                minutosConectado: Math.round(c.uptime / 60),
                segundosRestantes: sesion?.segundosRestantes ?? null,
                sesionSinVencimiento: sesion?.sinVencimiento ?? false,
                minutosAsignados: sesion?.minutosAsignados ?? null,
                minutosPersistentes: persistentes.get(c.mac) ?? null,
                anchoDeBanda: ancho ? { down: ancho.down, up: ancho.up } : null,
            };
        });

        res.json({ clientes });
    } catch (err) {
        next(err);
    }
});

// GET /api/control/history — usuarios que se conectaron con éxito alguna vez
// (uno por dispositivo, con su última conexión), gestionables con las mismas
// acciones que "Dispositivos conectados".
controlRouter.get("/history", requireAuth, async (_req, res, next) => {
    try {
        const [historial, anchos, persistentes] = await Promise.all([
            obtenerHistorialConectados(),
            obtenerAnchosDeBandaPorMac(),
            obtenerTiemposPersistentesPorMac(),
        ]);

        const clientes = historial.map((h) => {
            // Sin dispositivo no hay nada que buscar por MAC: es alguien que
            // está registrado pero todavía no se conectó.
            const ancho = h.mac_address ? anchos.get(h.mac_address) : undefined;
            return {
                mac: h.mac_address,
                macs: h.macs ?? [],
                cedula: h.cedula,
                nombre: h.nombre_completo,
                nombrePorCliente: h.nombre_por_cliente,
                telefono: h.telefono,
                telefonos: h.telefonos ?? [],
                ultimaConexion: h.ultima_conexion,
                estado: h.estado,
                segundosRestantes:
                    h.estado === "active" && h.expires_at ? segundosHasta(h.expires_at) : null,
                sesionSinVencimiento: h.estado === "active" && h.sin_vencimiento,
                minutosAsignados: h.estado === "active" ? h.minutos_asignados : null,
                minutosPersistentes: h.mac_address ? (persistentes.get(h.mac_address) ?? null) : null,
                anchoDeBanda: ancho ? { down: ancho.down, up: ancho.up } : null,
            };
        });

        res.json({ clientes });
    } catch (err) {
        next(err);
    }
});

const sesionSchema = z.object({
    // 0 = no vence nunca.
    minutos: z.number().int().min(0).max(525_600),
    // true = este tiempo se le vuelve a aplicar cada vez que se conecte, en
    // vez de valer solo para la sesión actual. Sin sentido con minutos = 0
    // (esa sesión no se agota nunca), así que ahí se ignora.
    persistente: z.boolean().optional(),
});

// PUT /api/control/:mac/session — cambia cuánto le falta a la sesión ACTIVA
// de este cliente para vencer (contando desde ahora, no desde que se conectó).
// Solo tiene efecto si el cliente tiene una sesión activa en este momento.
controlRouter.put("/:mac/session", requireAuth, async (req, res, next) => {
    try {
        const mac = leerMac(req.params.mac);
        if (!mac) {
            res.status(400).json({ error: "MAC inválida" });
            return;
        }
        const parsed = sesionSchema.safeParse(req.body);
        if (!parsed.success) {
            res.status(400).json({ error: "Datos inválidos: minutos debe ser un número (0 = no vence nunca)" });
            return;
        }

        const sesion = await extenderSesion(mac, parsed.data.minutos);
        if (!sesion) {
            res.status(404).json({ error: "Este cliente no tiene una sesión activa en este momento" });
            return;
        }

        // El 0 TAMBIÉN se puede dejar fijo, y es el caso que más lo necesita.
        //
        // Antes se descartaba: una sesión sin vencimiento duraba para siempre,
        // así que no había nada que volver a aplicar. Ahora esa sesión se cierra
        // cuando la persona se va de la red, así que sin el tiempo fijo volvería
        // con los minutos normales y un administrador tendría que devolverle el
        // acceso ilimitado cada vez que sale del local.
        if (parsed.data.persistente) {
            await guardarTiempoPersistente(mac, parsed.data.minutos, { actor: req.user?.username ?? null });
        } else {
            await quitarTiempoPersistente(mac);
        }

        // El vencimiento de nuestra base no alcanza solo: UniFi tiene su
        // propio reloj de autorización, hay que empujarle el mismo cambio.
        const minutosEfectivos = parsed.data.minutos > 0 ? parsed.data.minutos : MINUTOS_SESION_ILIMITADA;
        const autorizado = await autorizarClienteUnifi({ clientMac: mac, sessionMinutes: minutosEfectivos });
        if (!autorizado) {
            logger.warn({ mac }, "Se extendió la sesión en la base pero no se pudo actualizar en UniFi");
        }

        await recordAudit({
            action: "client_session_extended",
            actor: req.user?.username,
            actorId: req.user?.id,
            ipAddress: req.ip ?? null,
            metadata: {
                mac,
                minutos: parsed.data.minutos,
                persistente: Boolean(parsed.data.persistente && parsed.data.minutos > 0),
            },
        });

        await broadcastSessionStats();

        res.json({
            mac,
            expiresAt: sesion.expires_at,
            segundosRestantes: segundosHasta(sesion.expires_at),
            sesionSinVencimiento: sesion.sin_vencimiento,
            minutosAsignados: sesion.minutos_asignados,
        });
    } catch (err) {
        next(err);
    }
});

// DELETE /api/control/:mac/session — deshace el tiempo personalizado: la
// sesión vuelve a la duración por defecto y el cliente sale de la lista de
// exclusivos por tiempo.
controlRouter.delete("/:mac/session", requireAuth, async (req, res, next) => {
    try {
        const mac = leerMac(req.params.mac);
        if (!mac) {
            res.status(400).json({ error: "MAC inválida" });
            return;
        }

        // Se quita primero el tiempo fijo: si no, restablecer la sesión no
        // serviría de nada porque la próxima conexión volvería a aplicarlo.
        const teniaTiempoFijo = await quitarTiempoPersistente(mac);
        const sesion = await restablecerSesionPorDefecto(mac);

        if (!sesion && !teniaTiempoFijo) {
            res.status(404).json({ error: "Este cliente no tiene un tiempo de sesión personalizado" });
            return;
        }

        // UniFi lleva su propio reloj de autorización: hay que reflejarle la
        // duración nueva, si no seguiría con la anterior.
        if (sesion) {
            const minutos = Math.max(1, Math.ceil(segundosHasta(sesion.expires_at) / 60));
            const autorizado = await autorizarClienteUnifi({ clientMac: mac, sessionMinutes: minutos });
            if (!autorizado) {
                logger.warn({ mac }, "Se restableció la sesión en la base pero no se pudo actualizar en UniFi");
            }
        }

        await recordAudit({
            action: "client_session_reset",
            actor: req.user?.username,
            actorId: req.user?.id,
            ipAddress: req.ip ?? null,
            metadata: { mac },
        });

        await broadcastSessionStats();

        res.json({
            mac,
            expiresAt: sesion?.expires_at ?? null,
            segundosRestantes: sesion ? segundosHasta(sesion.expires_at) : null,
        });
    } catch (err) {
        next(err);
    }
});

const bloqueoSchema = z.object({
    // 0 = de por vida.
    minutos: z.number().int().min(0).max(525_600),
    hostname: z.string().trim().max(120).optional(),
});

// POST /api/control/:mac/block
controlRouter.post("/:mac/block", requireAuth, async (req, res, next) => {
    try {
        const mac = leerMac(req.params.mac);
        if (!mac) {
            res.status(400).json({ error: "MAC inválida" });
            return;
        }
        const parsed = bloqueoSchema.safeParse(req.body);
        if (!parsed.success) {
            res.status(400).json({ error: "Datos inválidos: minutos debe ser un número (0 = de por vida)" });
            return;
        }

        const bloqueo = await bloquearCliente(mac, parsed.data.minutos, {
            hostname: parsed.data.hostname ?? null,
            actor: req.user?.username ?? null,
        });

        // Bloquear no expulsa por sí solo en todos los casos: se fuerza la
        // desconexión para que el efecto sea inmediato.
        await desconectarClienteUnifi(mac);

        await recordAudit({
            action: "client_blocked",
            actor: req.user?.username,
            actorId: req.user?.id,
            ipAddress: req.ip ?? null,
            metadata: {
                mac,
                minutos: parsed.data.minutos,
                permanente: parsed.data.minutos === 0,
                cedula: bloqueo.cedula,
            },
        });

        res.json({ bloqueo });
    } catch (err) {
        next(err);
    }
});

// PUT /api/control/:mac/block — cambiar el tiempo de un bloqueo existente.
controlRouter.put("/:mac/block", requireAuth, async (req, res, next) => {
    try {
        const mac = leerMac(req.params.mac);
        if (!mac) {
            res.status(400).json({ error: "MAC inválida" });
            return;
        }
        const parsed = bloqueoSchema.safeParse(req.body);
        if (!parsed.success) {
            res.status(400).json({ error: "Datos inválidos: minutos debe ser un número (0 = de por vida)" });
            return;
        }

        const bloqueo = await cambiarTiempoBloqueo(mac, parsed.data.minutos);
        if (!bloqueo) {
            res.status(404).json({ error: "Ese dispositivo no está bloqueado" });
            return;
        }

        await recordAudit({
            action: "client_blocked",
            actor: req.user?.username,
            actorId: req.user?.id,
            ipAddress: req.ip ?? null,
            metadata: { mac, minutos: parsed.data.minutos, cambioDeTiempo: true },
        });

        res.json({ bloqueo });
    } catch (err) {
        next(err);
    }
});

// DELETE /api/control/:mac/block — liberar.
controlRouter.delete("/:mac/block", requireAuth, async (req, res, next) => {
    try {
        const mac = leerMac(req.params.mac);
        if (!mac) {
            res.status(400).json({ error: "MAC inválida" });
            return;
        }
        const ok = await liberarCliente(mac);

        await recordAudit({
            action: "client_unblocked",
            actor: req.user?.username,
            actorId: req.user?.id,
            ipAddress: req.ip ?? null,
            metadata: { mac, ok },
        });

        res.json({ ok });
    } catch (err) {
        next(err);
    }
});

// GET /api/control/blocked — lista de bloqueados.
controlRouter.get("/blocked", requireAuth, async (_req, res, next) => {
    try {
        res.json({ bloqueados: await listarBloqueados() });
    } catch (err) {
        next(err);
    }
});

const anchoSchema = z.object({
    // 0 = sin límite en ese sentido.
    down_mbps: z.number().int().min(0).max(10_000),
    up_mbps: z.number().int().min(0).max(10_000),
    hostname: z.string().trim().max(120).optional(),
});

// PUT /api/control/:mac/bandwidth — asignar velocidad propia (entra a exclusivos).
controlRouter.put("/:mac/bandwidth", requireAuth, async (req, res, next) => {
    try {
        const mac = leerMac(req.params.mac);
        if (!mac) {
            res.status(400).json({ error: "MAC inválida" });
            return;
        }
        const parsed = anchoSchema.safeParse(req.body);
        if (!parsed.success) {
            res.status(400).json({ error: "Datos inválidos: down_mbps y up_mbps deben ser números (0 = sin límite)" });
            return;
        }

        const exclusivo = await asignarAnchoDeBanda(mac, parsed.data.down_mbps, parsed.data.up_mbps, {
            hostname: parsed.data.hostname ?? null,
            actor: req.user?.username ?? null,
        });

        await recordAudit({
            action: "client_bandwidth_set",
            actor: req.user?.username,
            actorId: req.user?.id,
            ipAddress: req.ip ?? null,
            metadata: { mac, down_mbps: parsed.data.down_mbps, up_mbps: parsed.data.up_mbps },
        });

        res.json({ exclusivo });
    } catch (err) {
        next(err);
    }
});

// DELETE /api/control/:mac/bandwidth — vuelve a la velocidad normal.
controlRouter.delete("/:mac/bandwidth", requireAuth, async (req, res, next) => {
    try {
        const mac = leerMac(req.params.mac);
        if (!mac) {
            res.status(400).json({ error: "MAC inválida" });
            return;
        }
        const ok = await quitarAnchoDeBanda(mac);

        await recordAudit({
            action: "client_bandwidth_removed",
            actor: req.user?.username,
            actorId: req.user?.id,
            ipAddress: req.ip ?? null,
            metadata: { mac, ok },
        });

        res.json({ ok });
    } catch (err) {
        next(err);
    }
});

// GET /api/control/exclusive — clientes con velocidad propia, tiempo de
// sesión propio, o ambos.
controlRouter.get("/exclusive", requireAuth, async (_req, res, next) => {
    try {
        const filas = await listarExclusivos();
        const exclusivos = filas.map((e) => ({
            ...e,
            segundosRestantes: e.expires_at ? segundosHasta(e.expires_at) : null,
        }));
        res.json({ exclusivos });
    } catch (err) {
        next(err);
    }
});

// ---------------------------------------------------------------------------
// Parámetros pendientes por cédula — para alguien que todavía no tiene ningún
// dispositivo utilizable (nunca se conectó, o no aparece en Conectados ni en
// Historial). Se aplican solos en su próximo registro o reconexión.
// ---------------------------------------------------------------------------

// Devuelve la cédula normalizada, o null si no tiene un formato válido
// (mismo criterio que el resto del panel: V/E de 7-8 dígitos, J/G/P de 7-9).
function leerCedulaParam(valor: unknown): string | null {
    if (typeof valor !== "string") return null;
    const parsed = parseCedula(valor);
    return parsed ? parsed.normalizada : null;
}

const pendienteAnchoSchema = z.object({
    down_mbps: z.number().int().min(0).max(10_000),
    up_mbps: z.number().int().min(0).max(10_000),
});

const pendienteTiempoSchema = z.object({
    // 0 = sin vencimiento, igual que en el resto del sistema. Se admite acá
    // desde que una sesión sin vencimiento se cierra al irse la persona: hay
    // que poder dejarle preparado el acceso ilimitado a alguien que todavía no
    // tiene ningún equipo.
    minutos: z.number().int().min(0).max(525_600),
});

// GET /api/control/pending — lo que hay preparado, para pintarlo en la
// pantalla de "Clientes Registrados" mientras nadie lo consume todavía.
controlRouter.get("/pending", requireAuth, async (_req, res, next) => {
    try {
        res.json({ pendientes: await listarPendientes() });
    } catch (err) {
        next(err);
    }
});

// PUT /api/control/pending/:cedula/bandwidth
controlRouter.put("/pending/:cedula/bandwidth", requireAuth, async (req, res, next) => {
    try {
        const cedula = leerCedulaParam(req.params.cedula);
        if (!cedula) {
            res.status(400).json({ error: "Cédula inválida. V y E llevan 7 u 8 dígitos; J, G y P llevan 7, 8 o 9." });
            return;
        }
        const parsed = pendienteAnchoSchema.safeParse(req.body);
        if (!parsed.success) {
            res.status(400).json({ error: "Datos inválidos: down_mbps y up_mbps deben ser números (0 = sin límite)" });
            return;
        }

        const pendiente = await guardarPendienteAncho(cedula, parsed.data.down_mbps, parsed.data.up_mbps, {
            actor: req.user?.username ?? null,
        });

        await recordAudit({
            action: "client_pending_bandwidth_set",
            actor: req.user?.username,
            actorId: req.user?.id,
            ipAddress: req.ip ?? null,
            metadata: { cedula, down_mbps: parsed.data.down_mbps, up_mbps: parsed.data.up_mbps },
        });

        res.json({ pendiente });
    } catch (err) {
        next(err);
    }
});

// DELETE /api/control/pending/:cedula/bandwidth
controlRouter.delete("/pending/:cedula/bandwidth", requireAuth, async (req, res, next) => {
    try {
        const cedula = leerCedulaParam(req.params.cedula);
        if (!cedula) {
            res.status(400).json({ error: "Cédula inválida" });
            return;
        }
        const ok = await quitarPendienteAncho(cedula);

        await recordAudit({
            action: "client_pending_bandwidth_removed",
            actor: req.user?.username,
            actorId: req.user?.id,
            ipAddress: req.ip ?? null,
            metadata: { cedula, ok },
        });

        res.json({ ok });
    } catch (err) {
        next(err);
    }
});

// PUT /api/control/pending/:cedula/session
controlRouter.put("/pending/:cedula/session", requireAuth, async (req, res, next) => {
    try {
        const cedula = leerCedulaParam(req.params.cedula);
        if (!cedula) {
            res.status(400).json({ error: "Cédula inválida. V y E llevan 7 u 8 dígitos; J, G y P llevan 7, 8 o 9." });
            return;
        }
        const parsed = pendienteTiempoSchema.safeParse(req.body);
        if (!parsed.success) {
            res.status(400).json({ error: "Datos inválidos: minutos debe ser un número (0 = sin vencimiento)" });
            return;
        }

        const pendiente = await guardarPendienteTiempo(cedula, parsed.data.minutos, {
            actor: req.user?.username ?? null,
        });

        await recordAudit({
            action: "client_pending_session_set",
            actor: req.user?.username,
            actorId: req.user?.id,
            ipAddress: req.ip ?? null,
            metadata: { cedula, minutos: parsed.data.minutos },
        });

        res.json({ pendiente });
    } catch (err) {
        next(err);
    }
});

// DELETE /api/control/pending/:cedula/session
controlRouter.delete("/pending/:cedula/session", requireAuth, async (req, res, next) => {
    try {
        const cedula = leerCedulaParam(req.params.cedula);
        if (!cedula) {
            res.status(400).json({ error: "Cédula inválida" });
            return;
        }
        const ok = await quitarPendienteTiempo(cedula);

        await recordAudit({
            action: "client_pending_session_removed",
            actor: req.user?.username,
            actorId: req.user?.id,
            ipAddress: req.ip ?? null,
            metadata: { cedula, ok },
        });

        res.json({ ok });
    } catch (err) {
        next(err);
    }
});
