import express, { Express } from "express";
import cors from "cors";
import helmet from "helmet";
import pinoHttp from "pino-http";
import { env } from "./config/env";
import { logger } from "./config/logger";
import { generalRateLimiter } from "./middleware/rateLimiter";
import { notFoundHandler, errorHandler } from "./middleware/errorHandler";
import { authRouter } from "./routes/auth.routes";
import { healthRouter } from "./routes/health.routes";
import { settingsRouter } from "./routes/settings.routes";
import { auditRouter } from "./routes/audit.routes";
import { portalRouter } from "./routes/portal.routes";
import { clientsRouter } from "./routes/clients.routes";
import { unifiRouter } from "./routes/unifi.routes";
import { controlRouter } from "./routes/control.routes";
import { mallaRouter } from "./routes/malla.routes";
import { logsRouter } from "./routes/logs.routes";
import { promoRouter } from "./routes/promo.routes";
import { notificacionesRouter } from "./routes/notificaciones.routes";
import { estadisticasRouter } from "./routes/estadisticas.routes";
import { cedulaApiRouter } from "./routes/cedulaApi.routes";
import { redRouter } from "./routes/red.routes";

export function createApp(): Express {
    const app = express();

    app.disable("x-powered-by");
    app.set("trust proxy", 1); // detrás de NGINX

    // hsts en false por el mismo motivo que en nginx (ver nginx/conf.d/
    // wifi-portal.conf): con certificado autofirmado, HSTS no protege de nada
    // y convierte cualquier problema del certificado en un bloqueo del que no
    // se puede salir. Apagarlo solo en nginx no alcanzaba: helmet lo volvía a
    // poner en cada respuesta de la API.
    app.use(helmet({ hsts: false }));

    // Nada de esta API se cachea. El panel consulta varios endpoints cada pocos
    // segundos y siempre quiere el dato de ahora, no el de la última vez.
    //
    // Además, el ETag que Express pone por defecto causaba un error visible:
    // cuando la respuesta no había cambiado, el navegador revalidaba y recibía
    // un 304 sin cuerpo; el cliente trata todo lo que no sea 2xx como fallo y
    // el panel mostraba "Error 304" sobre datos que en realidad estaban bien.
    app.set("etag", false);
    app.use((_req, res, next) => {
        res.setHeader("Cache-Control", "no-store");
        next();
    });

    app.use(
        cors({
            origin: env.corsOrigin,
            credentials: true,
        })
    );
    // 10 kB alcanza y sobra para cualquier formulario del panel, y deja fuera
    // los cuerpos enormes antes de que lleguen a ningún lado.
    //
    // La única excepción es restaurar un respaldo: ese archivo lleva todos los
    // clientes y pasa de largo los 10 kB con facilidad. Se saltea acá para que
    // esa ruta ponga su propio límite, en vez de aflojarle el cinturón a toda
    // la API por una sola cosa.
    const cuerpoJson = express.json({ limit: "10kb" });
    app.use((req, res, next) => {
        const esRestaurarRespaldo = req.method === "POST" && req.path === "/api/settings/respaldo";
        if (esRestaurarRespaldo) {
            next();
            return;
        }
        cuerpoJson(req, res, next);
    });
    app.use(pinoHttp({ logger, autoLogging: { ignore: (req) => req.url === "/api/health" } }));
    app.use(generalRateLimiter);

    app.use("/api/auth", authRouter);
    app.use("/api/settings", settingsRouter);
    app.use("/api/audit", auditRouter);
    app.use("/api/portal", portalRouter);
    app.use("/api/clients", clientsRouter);
    app.use("/api/unifi", unifiRouter);
    app.use("/api/control", controlRouter);
    app.use("/api/aps", mallaRouter);
    app.use("/api/logs", logsRouter);
    app.use("/api/promo", promoRouter);
    app.use("/api/notifications", notificacionesRouter);
    app.use("/api/estadisticas", estadisticasRouter);
    app.use("/api/cedula-api", cedulaApiRouter);
    app.use("/api/monitor-red", redRouter);
    app.use("/api", healthRouter);

    app.use(notFoundHandler);
    app.use(errorHandler);

    return app;
}
