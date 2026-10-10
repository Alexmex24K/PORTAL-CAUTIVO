import { Router } from "express";
import { requireAuth } from "../middleware/auth";
import {
    borrarTodosLosClientes,
    obtenerSesionesRecientes,
    obtenerTodasLasSesiones,
    obtenerResumenClientes,
} from "../services/clientSessionService";
import {
    generarExcelSesiones,
    generarPdfSesiones,
    generarTxtSesiones,
    generarExcelResumenClientes,
    generarPdfResumenClientes,
    generarTxtResumenClientes,
} from "../services/exportService";
import { recordAudit } from "../services/auditService";
import { quitarTopeCliente } from "../services/mikrotikService";
import { desautorizarClienteUnifi } from "../services/unifiService";
import { logger } from "../config/logger";
import {
    obtenerPersona,
    cambiarCedula,
    editarTelefono,
    eliminarTelefono,
    eliminarEquipo,
    borrarPersona,
    editarNombre,
    PersonaError,
} from "../services/personaService";

export const clientsRouter = Router();

// Traduce los errores del servicio de personas al código HTTP que
// corresponde. Sin esto todos saldrían como 500 y el panel mostraría "Error
// interno del servidor" en vez del motivo real ("ya hay otra persona con esa
// cédula", "es el único teléfono", etc.), que es justo lo que necesita ver
// quien está editando.
function responderErrorPersona(err: unknown, res: import("express").Response, next: import("express").NextFunction) {
    if (err instanceof PersonaError) {
        res.status(err.codigo).json({ error: err.message });
        return;
    }
    next(err);
}

// GET /api/clients/sessions — historial de conexiones para el dashboard
// (reemplaza al viejo historial de tokens).
clientsRouter.get("/sessions", requireAuth, async (req, res, next) => {
    try {
        const limit = Number(req.query.limit ?? 50);
        const sessions = await obtenerSesionesRecientes(limit);
        res.json({ sessions });
    } catch (err) {
        next(err);
    }
});

// GET /api/clients/registered?desde=ISO&hasta=ISO — una fila por persona con
// cuántas veces se conectó y cuántas realmente navegó en ese período.
clientsRouter.get("/registered", requireAuth, async (req, res, next) => {
    try {
        const desde = req.query.desde ? String(req.query.desde) : null;
        const hasta = req.query.hasta ? String(req.query.hasta) : null;
        res.json({ clientes: await obtenerResumenClientes(desde, hasta) });
    } catch (err) {
        next(err);
    }
});

// GET /api/clients/registered/export — descarga el histórico de conexiones
// con EXACTAMENTE el mismo rango de fechas que se está viendo en pantalla.
clientsRouter.get("/registered/export", requireAuth, async (req, res, next) => {
    try {
        const desde = req.query.desde ? String(req.query.desde) : null;
        const hasta = req.query.hasta ? String(req.query.hasta) : null;
        const formato = String(req.query.format ?? "excel");

        const clientes = await obtenerResumenClientes(desde, hasta);
        const fecha = new Date().toISOString().slice(0, 10);
        const descripcionFiltro =
            desde || hasta
                ? `Desde ${desde ? new Date(desde).toLocaleString("es-VE") : "el inicio"} hasta ${
                      hasta ? new Date(hasta).toLocaleString("es-VE") : "ahora"
                  }`
                : "Sin filtro de fecha";

        if (formato === "pdf") {
            res.setHeader("Content-Type", "application/pdf");
            res.setHeader("Content-Disposition", `attachment; filename="historico-conexiones-${fecha}.pdf"`);
            generarPdfResumenClientes(clientes, descripcionFiltro).pipe(res);
            return;
        }

        if (formato === "excel") {
            const buffer = await generarExcelResumenClientes(clientes);
            res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
            res.setHeader("Content-Disposition", `attachment; filename="historico-conexiones-${fecha}.xlsx"`);
            res.send(buffer);
            return;
        }

        if (formato === "txt") {
            res.setHeader("Content-Type", "text/plain; charset=utf-8");
            res.setHeader("Content-Disposition", `attachment; filename="historico-conexiones-${fecha}.txt"`);
            res.send(generarTxtResumenClientes(clientes, descripcionFiltro));
            return;
        }

        res.status(400).json({ error: "Formato inválido, usar ?format=excel, ?format=pdf o ?format=txt" });
    } catch (err) {
        next(err);
    }
});

// GET /api/clients/export?format=excel|pdf — historial completo de clientes
// que se conectaron alguna vez, para descargar desde el dashboard.
clientsRouter.get("/export", requireAuth, async (req, res, next) => {
    try {
        const formato = String(req.query.format ?? "excel");
        const sesiones = await obtenerTodasLasSesiones();
        const fecha = new Date().toISOString().slice(0, 10);

        if (formato === "pdf") {
            res.setHeader("Content-Type", "application/pdf");
            res.setHeader("Content-Disposition", `attachment; filename="clientes-wifi-${fecha}.pdf"`);
            const doc = generarPdfSesiones(sesiones);
            doc.pipe(res);
            return;
        }

        if (formato === "excel") {
            const buffer = await generarExcelSesiones(sesiones);
            res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
            res.setHeader("Content-Disposition", `attachment; filename="clientes-wifi-${fecha}.xlsx"`);
            res.send(buffer);
            return;
        }

        if (formato === "txt") {
            res.setHeader("Content-Type", "text/plain; charset=utf-8");
            res.setHeader("Content-Disposition", `attachment; filename="clientes-wifi-${fecha}.txt"`);
            res.send(generarTxtSesiones(sesiones));
            return;
        }

        res.status(400).json({ error: "Formato inválido, usar ?format=excel, ?format=pdf o ?format=txt" });
    } catch (err) {
        next(err);
    }
});

// DELETE /api/clients/all — TEMPORAL (pedido para pruebas): borra todos los
// clientes registrados y su historial. Quitar antes de producción.
clientsRouter.delete("/all", requireAuth, async (req, res, next) => {
    try {
        const { macs, macsExclusivas, ...resultado } = await borrarTodosLosClientes();

        // Igual que al borrar una sola persona: las colas del router se van con
        // ellos, para que no queden límites apuntando a direcciones que van a
        // reutilizar otros invitados.
        await Promise.allSettled(macsExclusivas.map((mac) => quitarTopeCliente(mac)));

        // Borrar la base no alcanza: si UniFi todavía considera autorizado a
        // un MAC, el portal no le vuelve a pedir cédula/teléfono aunque ya no
        // quede ningún rastro en nuestra base. Se revoca uno por uno — si
        // alguno falla (UniFi caído, etc.) no debe tumbar el borrado, que ya
        // se aplicó igual en la base de datos.
        const resultadosUnifi = await Promise.allSettled(
            macs.map((mac) => desautorizarClienteUnifi({ clientMac: mac }))
        );
        const macsNoRevocadas = resultadosUnifi.filter(
            (r) => r.status !== "fulfilled" || r.value !== true
        ).length;
        if (macsNoRevocadas > 0) {
            logger.warn(
                { total: macs.length, sinRevocar: macsNoRevocadas },
                "No se pudo revocar la autorización de UniFi de algunos clientes borrados"
            );
        }

        await recordAudit({
            action: "clients_purged",
            actor: req.user?.username,
            actorId: req.user?.id,
            ipAddress: req.ip ?? null,
            metadata: { ...resultado, macsDesautorizadas: macs.length - macsNoRevocadas, macsSinRevocar: macsNoRevocadas },
        });

        res.json(resultado);
    } catch (err) {
        next(err);
    }
});

// --------------------------------------------------------------------
// Edición de una persona registrada.
//
// El identificador es la cédula y no un id interno, porque es lo que el panel
// ya tiene a mano en cada fila y lo que el administrador reconoce. Va
// codificada en la URL porque incluye un guion (V-12345678).
// --------------------------------------------------------------------

// GET /api/clients/persona/:cedula — datos para el diálogo de edición.
clientsRouter.get("/persona/:cedula", requireAuth, async (req, res, next) => {
    try {
        const persona = await obtenerPersona(req.params.cedula);
        if (!persona) {
            res.status(404).json({ error: "No existe esa cédula registrada" });
            return;
        }
        res.json(persona);
    } catch (err) {
        responderErrorPersona(err, res, next);
    }
});

// PUT /api/clients/persona/:cedula/cedula — corrige la cédula.
clientsRouter.put("/persona/:cedula/cedula", requireAuth, async (req, res, next) => {
    try {
        const nueva = typeof req.body?.cedula === "string" ? req.body.cedula : "";
        const antes = await obtenerPersona(req.params.cedula);
        const persona = await cambiarCedula(req.params.cedula, nueva);

        await recordAudit({
            action: "cliente_cedula_editada",
            actor: req.user?.username,
            actorId: req.user?.id,
            ipAddress: req.ip ?? null,
            metadata: { antes: antes?.cedula ?? req.params.cedula, despues: persona.cedula },
        });

        res.json(persona);
    } catch (err) {
        responderErrorPersona(err, res, next);
    }
});

// PUT /api/clients/persona/:cedula/telefono — corrige el teléfono (solo si hay uno).
// PUT /api/clients/persona/:cedula/nombre — corrige el nombre de una empresa u
// organismo. El servicio rechaza las cédulas V y E: ese nombre lo trae la
// consulta al registro civil y escribirlo a mano se perdería en el próximo
// ciclo del proceso de fondo.
clientsRouter.put("/persona/:cedula/nombre", requireAuth, async (req, res, next) => {
    try {
        const nombre = typeof req.body?.nombre === "string" ? req.body.nombre : "";
        const antes = await obtenerPersona(req.params.cedula);
        const persona = await editarNombre(req.params.cedula, nombre);

        await recordAudit({
            action: "cliente_nombre_editado",
            actor: req.user?.username,
            actorId: req.user?.id,
            ipAddress: req.ip ?? null,
            metadata: {
                cedula: persona.cedula,
                antes: antes?.nombre_completo ?? null,
                despues: persona.nombre_completo,
            },
        });

        res.json(persona);
    } catch (err) {
        responderErrorPersona(err, res, next);
    }
});

clientsRouter.put("/persona/:cedula/telefono", requireAuth, async (req, res, next) => {
    try {
        const telefono = typeof req.body?.telefono === "string" ? req.body.telefono : "";
        const antes = await obtenerPersona(req.params.cedula);
        const persona = await editarTelefono(req.params.cedula, telefono);

        await recordAudit({
            action: "cliente_telefono_editado",
            actor: req.user?.username,
            actorId: req.user?.id,
            ipAddress: req.ip ?? null,
            metadata: {
                cedula: persona.cedula,
                antes: antes?.telefonos?.[0] ?? null,
                despues: persona.telefonos[0] ?? null,
            },
        });

        res.json(persona);
    } catch (err) {
        responderErrorPersona(err, res, next);
    }
});

// DELETE /api/clients/persona/:cedula/telefono/:telefono — borra un teléfono
// de la lista. Nunca el último: eso lo impide el servicio.
clientsRouter.delete("/persona/:cedula/telefono/:telefono", requireAuth, async (req, res, next) => {
    try {
        const persona = await eliminarTelefono(req.params.cedula, req.params.telefono);

        await recordAudit({
            action: "cliente_telefono_borrado",
            actor: req.user?.username,
            actorId: req.user?.id,
            ipAddress: req.ip ?? null,
            metadata: { cedula: persona.cedula, telefono: req.params.telefono, quedan: persona.telefonos.length },
        });

        res.json(persona);
    } catch (err) {
        responderErrorPersona(err, res, next);
    }
});

// DELETE /api/clients/persona/:cedula/equipo/:mac — desvincula un equipo.
//
// El equipo deja de estar asociado a esa persona y vuelve a ser un
// desconocido para el portal: la próxima vez que se conecte tiene que
// registrarse de nuevo. La persona, sus teléfonos y su historial anterior
// quedan intactos.
clientsRouter.delete("/persona/:cedula/equipo/:mac", requireAuth, async (req, res, next) => {
    try {
        const { persona, mac, sesionesBorradas } = await eliminarEquipo(req.params.cedula, req.params.mac);

        // Sin esto el equipo se queda con el permiso que UniFi ya le dio: sigue
        // navegando y el portal no le aparece, así que el borrado no se notaría
        // hasta que venciera su autorización. Si la revocación falla, el
        // desvinculado igual quedó hecho y se avisa en el registro.
        const revocado = await desautorizarClienteUnifi({ clientMac: mac }).catch(() => false);
        if (!revocado) {
            logger.warn(
                { cedula: persona.cedula, mac },
                "Equipo desvinculado, pero no se pudo revocar su autorización en UniFi"
            );
        }

        await recordAudit({
            action: "cliente_equipo_desvinculado",
            actor: req.user?.username,
            actorId: req.user?.id,
            ipAddress: req.ip ?? null,
            metadata: { cedula: persona.cedula, mac, sesionesBorradas, revocado, quedan: persona.equipos.length },
        });

        res.json(persona);
    } catch (err) {
        responderErrorPersona(err, res, next);
    }
});

// DELETE /api/clients/persona/:cedula — borra a la persona por completo.
//
// Se lleva sus datos, sus teléfonos y todo su historial de conexiones. No hay
// vuelta atrás, así que el panel lo pide con confirmación escrita.
clientsRouter.delete("/persona/:cedula", requireAuth, async (req, res, next) => {
    try {
        const borrado = await borrarPersona(req.params.cedula);

        // La cola del router también se va. Si quedara, ese equipo seguiría con
        // la velocidad de alguien que ya no existe — y peor: la cola apunta a
        // una IP, así que el próximo invitado que reciba esa dirección heredaría
        // ese límite sin que nadie lo haya decidido.
        await Promise.allSettled(borrado.macsExclusivas.map((mac) => quitarTopeCliente(mac)));

        // Igual que en el borrado masivo: si UniFi sigue considerando
        // autorizados esos dispositivos, siguen navegando y el portal no les
        // vuelve a pedir nada aunque en la base ya no exista nadie. Si la
        // revocación falla no se deshace el borrado, que ya se aplicó.
        const revocaciones = await Promise.allSettled(
            borrado.macs.map((mac) => desautorizarClienteUnifi({ clientMac: mac }))
        );
        const sinRevocar = revocaciones.filter((r) => r.status !== "fulfilled" || r.value !== true).length;
        if (sinRevocar > 0) {
            logger.warn(
                { cedula: borrado.cedula, total: borrado.macs.length, sinRevocar },
                "No se pudo revocar la autorización de UniFi de algunos dispositivos del cliente borrado"
            );
        }

        await recordAudit({
            action: "cliente_borrado",
            actor: req.user?.username,
            actorId: req.user?.id,
            ipAddress: req.ip ?? null,
            metadata: {
                cedula: borrado.cedula,
                nombre: borrado.nombre,
                sesiones: borrado.sesiones,
                telefonos: borrado.telefonos,
                dispositivos: borrado.macs.length,
                sinRevocar,
            },
        });

        res.json({ ...borrado, sinRevocar });
    } catch (err) {
        responderErrorPersona(err, res, next);
    }
});
