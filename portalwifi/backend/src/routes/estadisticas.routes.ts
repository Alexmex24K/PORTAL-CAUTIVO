import { Router } from "express";
import { requireAuth } from "../middleware/auth";
import { obtenerEstadisticas, RangoInvalido } from "../services/estadisticasService";

export const estadisticasRouter = Router();

// GET /api/estadisticas — los ocho indicadores de la pantalla de Estadísticas.
//
// El período se pide de una de estas tres formas:
//   ?todo=1                              desde que hay datos hasta ahora
//   ?dias=14                             los últimos 14 días
//   ?desde=2026-09-01&hasta=2026-09-15   un rango, las dos puntas incluidas
//
// Un día, un mes o un año son casos del rango: la pantalla calcula sus dos
// puntas y las manda como cualquier otro. No hace falta un parámetro por cada
// forma de recortar el calendario.
//
// Con `dias` cualquier disparate termina en el valor por defecto, porque no hay
// forma de equivocarse "a medias". Con las fechas sí se responde 400: si
// alguien pidió un rango concreto y estaba mal escrito, devolverle en silencio
// otro período distinto sería peor que decírselo.
estadisticasRouter.get("/", requireAuth, async (req, res, next) => {
    try {
        const { desde, hasta, todo } = req.query;

        let pedido;
        if (todo !== undefined) {
            pedido = { todo: true };
        } else if (typeof desde === "string" || typeof hasta === "string") {
            pedido = {
                desde: typeof desde === "string" ? desde : undefined,
                hasta: typeof hasta === "string" ? hasta : undefined,
            };
        } else {
            pedido = { dias: Number(req.query.dias) || undefined };
        }

        res.json(await obtenerEstadisticas(pedido));
    } catch (err) {
        if (err instanceof RangoInvalido) {
            res.status(400).json({ error: err.message });
            return;
        }
        next(err);
    }
});
