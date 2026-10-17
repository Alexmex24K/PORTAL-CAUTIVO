import { Router } from "express";
import { z } from "zod";
import {
    evaluarEstadoMac,
    registrarCliente,
    reconectarCliente,
    ValidationError,
    NombreRequeridoError,
} from "../services/clientSessionService";
import {
    autorizarClienteUnifi,
    unifiConfigurado,
    listarClientesConectadosUnifi,
} from "../services/unifiService";
import { getPedirDatosSiempre } from "../services/settingsService";
import {
    estaBloqueado,
    reaplicarAnchoDeBandaSiCorresponde,
    reaplicarColaDelRouterSiCorresponde,
} from "../services/clientControlService";
import { broadcastSessionStats } from "../services/wsServer";
import { validateRateLimiter } from "../middleware/rateLimiter";
import { obtenerPromo, rutaArchivo, urlPromoPublica } from "../services/promoService";
import { moverIndiceAlPrincipio } from "../services/videoInicioRapido";
import { logger } from "../config/logger";
import { pool } from "../db/pool";

export const portalRouter = Router();

// GET /api/portal/promo — el portal cautivo lo consulta al cargar la página
// (en paralelo con /check) para saber si tiene que mostrar la pantalla de
// promoción en vez del mensaje "Conectado" apenas termine el registro.
portalRouter.get("/promo", async (_req, res, next) => {
    try {
        const promo = await obtenerPromo();
        if (!promo?.activo) {
            res.json({ activo: false, tipo: null, url: null });
            return;
        }
        // bucle: un GIF convertido a video se repite durante toda la publicidad.
        res.json({ activo: true, tipo: promo.tipo, url: urlPromoPublica(promo), bucle: promo.bucle });
    } catch (err) {
        next(err);
    }
});

// PUBLICIDAD VISTA (Estadísticas, desde la versión 1.11.0)
//
// El portal avisa cuando empieza a mostrar la publicidad (POST /promo/vista) y
// cuando termina (POST /promo/vista/:id): completa si llegó al final, o los
// segundos que alcanzó a verse si la persona cerró la ventana antes.
//
// Son rutas públicas, como todo el portal. Se cuidan así: qué publicidad era lo
// decide el servidor (no el teléfono), una vista solo se puede cerrar una vez
// y dentro de la hora, y los segundos se recortan a un rango posible. Les
// alcanza el límite general de pedidos: un teléfono hace dos por registro.
const MAC_VALIDA = /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/i;
const vistaNuevaSchema = z.object({ mac: z.string().regex(MAC_VALIDA) });
const vistaFinSchema = z.object({
    completa: z.boolean(),
    segundos: z.number().min(0).max(3600),
});

portalRouter.post("/promo/vista", async (req, res, next) => {
    try {
        const parsed = vistaNuevaSchema.safeParse(req.body);
        if (!parsed.success) {
            res.status(400).json({ error: "Datos inválidos" });
            return;
        }
        const promo = await obtenerPromo();
        if (!promo?.activo || !promo.archivo) {
            res.json({ id: null });
            return;
        }
        const { rows } = await pool.query<{ id: string }>(
            `INSERT INTO promo_vistas (mac_address, archivo, tipo) VALUES ($1, $2, $3) RETURNING id`,
            [parsed.data.mac.toLowerCase(), promo.archivo, promo.tipo]
        );
        res.json({ id: rows[0]?.id ?? null });
    } catch (err) {
        next(err);
    }
});

portalRouter.post("/promo/vista/:id", async (req, res, next) => {
    try {
        const id = z.string().uuid().safeParse(req.params.id);
        const parsed = vistaFinSchema.safeParse(req.body);
        if (!id.success || !parsed.success) {
            res.status(400).json({ error: "Datos inválidos" });
            return;
        }
        await pool.query(
            `UPDATE promo_vistas
                SET completa = $2, segundos_vistos = $3, terminada_at = now()
              WHERE id = $1 AND terminada_at IS NULL AND mostrada_at > now() - interval '1 hour'`,
            [id.data, parsed.data.completa, Math.round(parsed.data.segundos)]
        );
        res.json({ ok: true });
    } catch (err) {
        next(err);
    }
});

// GET /api/portal/promo/archivo — el archivo en sí (imagen/GIF/video).
// Cada video se revisa una sola vez por proceso: el primer pedido le pasa el
// índice al principio si hacía falta (ver videoInicioRapido.ts), y los que
// llegan mientras tanto esperan esa misma promesa.
const videosPreparados = new Map<string, Promise<void>>();

function prepararVideo(archivo: string): Promise<void> {
    let p = videosPreparados.get(archivo);
    if (!p) {
        p = moverIndiceAlPrincipio(rutaArchivo(archivo))
            .then((movido) => {
                if (movido) logger.info({ archivo }, "Video de la promoción: índice movido al principio");
            })
            .catch((err) => {
                logger.warn({ err, archivo }, "No se pudo reordenar el video de la promoción; se sirve tal cual");
            });
        videosPreparados.set(archivo, p);
    }
    return p;
}

portalRouter.get("/promo/archivo", async (_req, res, next) => {
    try {
        const promo = await obtenerPromo();
        if (!promo?.archivo) {
            res.status(404).end();
            return;
        }
        if (promo.tipo === "video") await prepararVideo(promo.archivo);
        res.setHeader("Content-Type", promo.mime_type);
        // El nombre de archivo cambia en cada subida, así que cachear agresivo
        // es seguro: una promoción nueva siempre pide una URL nueva (?v=...).
        res.setHeader("Cache-Control", "public, max-age=86400, immutable");
        // sendFile y no un stream a mano: responde a los pedidos por tramos
        // (Range → 206) y manda Content-Length. El iPhone pide el video así, y
        // sin eso tenía que bajarlo entero antes de reproducir (05-10-2026).
        res.sendFile(rutaArchivo(promo.archivo), { cacheControl: false }, (err) => {
            if (err && !res.headersSent) next(err);
        });
    } catch (err) {
        next(err);
    }
});

// La página a la que el cliente quería ir (la manda UniFi en el enlace del
// portal). Sólo se acepta una dirección web normal, http o https (1.28.1):
// con "javascript:..." el portal ejecutaba código al redirigir. Si no sirve,
// se descarta sin cortar el registro: el portal manda a la página por defecto.
function soloPaginaWeb(valor: string | undefined): string | undefined {
    if (!valor) return undefined;
    try {
        const u = new URL(valor);
        return u.protocol === "http:" || u.protocol === "https:" ? u.href : undefined;
    } catch {
        return undefined;
    }
}

const unifiParamsSchema = {
    apMac: z.string().trim().max(20).optional(),
    ssidName: z.string().trim().max(64).optional(),
    redirectUrl: z.string().trim().max(1000).optional().transform(soloPaginaWeb),
};

function segundosAMinutos(sessionSeconds: number): number {
    return Math.max(1, Math.ceil(sessionSeconds / 60));
}

// GET /api/portal/check — el portal cautivo lo llama al cargar, con el
// clientMac que UniFi agrega en la URL de redirección (parámetro `id`), para
// decidir si muestra el formulario completo, un botón único "Conectarme"
// (MAC ya registrado en las últimas 24h), o un mensaje de espera (cooldown
// tras ser expulsado por agotar sus 30 minutos).
portalRouter.get("/check", validateRateLimiter, async (req, res, next) => {
    try {
        const mac = String(req.query.mac ?? "").trim();
        if (!mac) {
            res.status(400).json({ error: "Falta el parámetro mac" });
            return;
        }

        // El bloqueo se aplica acá, no a nivel de radio: un dispositivo
        // bloqueado se puede asociar a la red igual, para que le llegue a
        // cargar el portal y vea por qué no tiene acceso, en vez de quedar
        // pegado en "Conectando..." sin ninguna explicación.
        const bloqueo = await estaBloqueado(mac);
        if (bloqueo.bloqueado) {
            res.json({ estado: "bloqueado", bloqueadoHasta: bloqueo.hasta, segundosRestantesCooldown: null });
            return;
        }

        const estado = await evaluarEstadoMac(mac);

        // Con "pedir los datos siempre" encendido no hay atajo: al dispositivo
        // conocido se lo trata como si fuera la primera vez, así que el portal
        // muestra el formulario completo en vez del botón "Conectarme".
        //
        // El estado de espera (cooldown) NO se toca: es un freno para el que
        // acaba de agotar su tiempo, y saltearlo dejaría reconectarse sin
        // pausa una y otra vez.
        if (estado.estado === "conocido" && (await getPedirDatosSiempre())) {
            res.json({ estado: "desconocido", segundosRestantesCooldown: null });
            return;
        }

        res.json({
            estado: estado.estado,
            segundosRestantesCooldown: estado.segundosRestantesCooldown ?? null,
        });
    } catch (err) {
        next(err);
    }
});

// GET /api/portal/paso-libre — ¿el punto de acceso ya está dejando pasar a
// este teléfono?
//
// POR QUÉ EXISTE. Autorizar es pedirle al controlador UniFi que habilite al
// cliente, y esa orden tarda un tiempo VARIABLE en llegar al AP. El portal
// esperaba 5 segundos fijos y después soltaba al teléfono; medido el
// 03-09-2026 sobre 25 registros reales, 9 salieron antes de tiempo: el AP los
// interceptó de nuevo y el formulario reapareció ENCIMA del "¡Listo!". En
// iPhone eso se ve —la ventanita recarga el portal— y en Android el sistema
// reintenta solo, por eso parecía un problema de iPhone y no lo era.
//
// Ahora el portal pregunta acá hasta que la respuesta sea que sí. La lista de
// conectados está cacheada 5 s en unifiService y se comparte entre todos los
// que estén preguntando, así que consultar seguido no golpea al controlador.
//
// Va SIN validateRateLimiter a propósito: ese límite es de 120 por minuto y,
// como nginx le entrega al backend siempre la misma IP, se reparte entre TODOS
// los invitados. Un endpoint que se consulta cada segundo lo agotaría para
// todo el mundo. Queda cubierto por generalRateLimiter (600/min), que ya se
// aplica a toda la API.
portalRouter.get("/paso-libre", async (req, res, next) => {
    try {
        const mac = String(req.query.mac ?? "").trim().toLowerCase();
        if (!mac) {
            res.status(400).json({ error: "Falta el parámetro mac" });
            return;
        }

        // Sin controlador no hay a quién preguntarle. Se responde que sí para
        // que el portal no se quede preguntando para siempre: cae en su espera
        // de respaldo, que es como se comportaba antes.
        if (!unifiConfigurado()) {
            res.json({ listo: true, motivo: "sin_controlador" });
            return;
        }

        const conectados = await listarClientesConectadosUnifi();
        const yo = conectados.find((c) => c.mac.toLowerCase() === mac);
        res.json({ listo: yo?.authorized === true });
    } catch (err) {
        next(err);
    }
});

const registerSchema = z.object({
    cedula: z.string().trim().min(3).max(20),
    telefono: z.string().trim().max(20).optional(),
    // Solo llega cuando el portal se lo pidió: la primera vez el formulario no
    // lo muestra, y la mayoría de la gente nunca lo va a ver.
    nombre: z.string().trim().max(120).optional(),
    clientMac: z.string().trim().min(1).max(20),
    ...unifiParamsSchema,
});

// POST /api/portal/register — formulario de cédula + teléfono. Crea (o
// reutiliza) el cliente, abre una sesión de 30 minutos y autoriza el acceso
// a internet en el controlador UniFi.
portalRouter.post("/register", validateRateLimiter, async (req, res, next) => {
    try {
        const parsed = registerSchema.safeParse(req.body);
        if (!parsed.success) {
            res.status(400).json({ authorized: false, error: "Datos inválidos" });
            return;
        }

        const data = parsed.data;

        const bloqueo = await estaBloqueado(data.clientMac);
        if (bloqueo.bloqueado) {
            res.status(403).json({
                authorized: false,
                bloqueado: true,
                bloqueadoHasta: bloqueo.hasta,
                error: bloqueo.hasta
                    ? "Este dispositivo está bloqueado temporalmente."
                    : "Este dispositivo está bloqueado.",
            });
            return;
        }

        let resultado;
        try {
            resultado = await registrarCliente({
                cedulaInput: data.cedula,
                telefonoInput: data.telefono ?? null,
                mac: data.clientMac,
                ip: req.ip ?? null,
                nombreInput: data.nombre ?? null,
            });
        } catch (err) {
            // No es un error de datos: a esta cédula el registro civil no la
            // resolvió, así que hay que pedirle el nombre a la persona. El
            // portal abre una ventana y vuelve a mandar el registro con él.
            if (err instanceof NombreRequeridoError) {
                res.status(409).json({
                    authorized: false,
                    requiereNombre: true,
                    error: "Necesitamos tu nombre completo para activar el acceso.",
                });
                return;
            }
            if (err instanceof ValidationError) {
                res.status(400).json({ authorized: false, error: err.message });
                return;
            }
            throw err;
        }

        const autorizado = await autorizarClienteUnifi({
            clientMac: data.clientMac,
            apMac: data.apMac,
            sessionMinutes: segundosAMinutos(resultado.sessionSeconds),
        });

        if (!autorizado) {
            logger.warn({ clientMac: data.clientMac }, "Cliente registrado pero falló la autorización en UniFi");
        }

        // Si este cliente tiene velocidad propia, se reaplica ahora que UniFi
        // ya lo conoce (al asignarla puede que todavía no existiera para UniFi).
        await reaplicarAnchoDeBandaSiCorresponde(data.clientMac);
        await reaplicarColaDelRouterSiCorresponde(data.clientMac);

        // Sin await a propósito: esto solo actualiza el contador del panel, y
        // para saberlo hay que preguntarle a UniFi. El teléfono del invitado no
        // tiene por qué esperar por una estadística que ni ve. Al conectarse
        // todos juntos, esa espera se multiplicaba por cada registro.
        void broadcastSessionStats().catch((err) => {
            logger.warn({ err }, "No se pudo avisar al panel del nuevo registro");
        });

        res.json({
            authorized: autorizado,
            unifiConfigurado: unifiConfigurado(),
            sessionSeconds: resultado.sessionSeconds,
            redirectUrl: data.redirectUrl || null,
        });
    } catch (err) {
        next(err);
    }
});

const reconnectSchema = z.object({
    // Solo llega cuando el portal se lo pidió: a quien tiene pendiente escribir
    // su nombre, el botón de reconexión también se lo pide (1.28.0).
    nombre: z.string().trim().max(120).optional(),
    clientMac: z.string().trim().min(1).max(20),
    ...unifiParamsSchema,
});

// POST /api/portal/reconnect — MAC ya conocido dentro de la ventana de 24h:
// el portal solo mostró un botón "Conectarme", sin volver a pedir datos.
portalRouter.post("/reconnect", validateRateLimiter, async (req, res, next) => {
    try {
        const parsed = reconnectSchema.safeParse(req.body);
        if (!parsed.success) {
            res.status(400).json({ authorized: false, error: "Datos inválidos" });
            return;
        }

        const data = parsed.data;

        // Con "pedir los datos siempre" encendido este atajo no existe. Se
        // valida ACÁ y no solo en /check porque el endpoint es público: sin
        // esto, un teléfono que ya lo hubiera usado antes podría seguir
        // llamándolo directo y saltarse el formulario, que es justo lo que el
        // ajuste quiere impedir.
        if (await getPedirDatosSiempre()) {
            res.status(409).json({
                authorized: false,
                error: "Necesitamos tus datos para activar el acceso.",
            });
            return;
        }

        // Mismo control que en /register: este endpoint es público, así que un
        // dispositivo bloqueado con MAC ya conocida podría llamarlo directo y
        // saltarse el bloqueo si no se valida acá también.
        const bloqueo = await estaBloqueado(data.clientMac);
        if (bloqueo.bloqueado) {
            res.status(403).json({
                authorized: false,
                bloqueado: true,
                bloqueadoHasta: bloqueo.hasta,
                error: bloqueo.hasta
                    ? "Este dispositivo está bloqueado temporalmente."
                    : "Este dispositivo está bloqueado.",
            });
            return;
        }

        let resultado;
        try {
            resultado = await reconectarCliente({
                mac: data.clientMac,
                ip: req.ip ?? null,
                nombreInput: data.nombre ?? null,
            });
        } catch (err) {
            // Igual que en /register: el portal abre la ventana del nombre y
            // vuelve a mandar la reconexión con él.
            if (err instanceof NombreRequeridoError) {
                res.status(409).json({
                    authorized: false,
                    requiereNombre: true,
                    error: "Necesitamos tu nombre completo para activar el acceso.",
                });
                return;
            }
            if (err instanceof ValidationError) {
                res.status(400).json({ authorized: false, error: err.message });
                return;
            }
            throw err;
        }

        const autorizado = await autorizarClienteUnifi({
            clientMac: data.clientMac,
            apMac: data.apMac,
            sessionMinutes: segundosAMinutos(resultado.sessionSeconds),
        });

        // Si este cliente tiene velocidad propia, se reaplica ahora que UniFi
        // ya lo conoce (al asignarla puede que todavía no existiera para UniFi).
        await reaplicarAnchoDeBandaSiCorresponde(data.clientMac);
        await reaplicarColaDelRouterSiCorresponde(data.clientMac);

        // Sin await a propósito: esto solo actualiza el contador del panel, y
        // para saberlo hay que preguntarle a UniFi. El teléfono del invitado no
        // tiene por qué esperar por una estadística que ni ve. Al conectarse
        // todos juntos, esa espera se multiplicaba por cada registro.
        void broadcastSessionStats().catch((err) => {
            logger.warn({ err }, "No se pudo avisar al panel del nuevo registro");
        });

        res.json({
            authorized: autorizado,
            unifiConfigurado: unifiConfigurado(),
            sessionSeconds: resultado.sessionSeconds,
            redirectUrl: data.redirectUrl || null,
        });
    } catch (err) {
        next(err);
    }
});
