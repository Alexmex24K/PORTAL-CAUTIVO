import http from "http";
import { createApp } from "./app";
import { env } from "./config/env";
import { logger } from "./config/logger";
import { pool } from "./db/pool";
import { redis } from "./config/redis";
import { initWebSocketServer } from "./services/wsServer";
import { startSessionExpiryScheduler, stopSessionExpiryScheduler } from "./services/scheduler";
import {
    startCedulaBackfillScheduler,
    stopCedulaBackfillScheduler,
} from "./services/cedulaBackfillScheduler";
import { sincronizarVelocidadPorDefecto } from "./services/defaultSpeedService";
import {
    iniciarRespaldosAutomaticos,
    detenerRespaldosAutomaticos,
} from "./services/respaldoAutomaticoService";
import { iniciarReinicioNocturnoDeAps, detenerReinicioNocturnoDeAps } from "./services/apReinicioNocturnoService";
import {
    iniciarVigilanciaDireccionDeReporte,
    detenerVigilanciaDireccionDeReporte,
} from "./services/direccionDeReporteService";
import { iniciarMuestrasDeRed, detenerMuestrasDeRed } from "./services/muestrasRedService";
import { iniciarVigilanciaProveedor, detenerVigilanciaProveedor } from "./services/proveedorService";
import { iniciarSeguimientoDeAltas, detenerSeguimientoDeAltas } from "./services/mallaService";
import { iniciarEstadoServicios, detenerEstadoServicios } from "./services/estadoServiciosService";
import { retomarOptimizacionPendiente } from "./services/optimizarPromoService";

async function main(): Promise<void> {
    await pool.query("SELECT 1"); // falla rápido si Postgres no está listo
    await redis.ping(); // falla rápido si Redis no está listo

    const app = createApp();
    const httpServer = http.createServer(app);
    // nginx reutiliza las conexiones hacia el backend hasta 60 s (keepalive del
    // upstream); Node las cerraba a los 5 s. Si nginx usaba una justo cuando
    // Node la cerraba, el pedido salía con 502 ("Connection reset by peer"):
    // ~10 por día, uno de ellos un registro real (26-10-2026). Node tiene que
    // esperar MÁS que nginx; headersTimeout, un poco más que keepAliveTimeout.
    httpServer.keepAliveTimeout = 65_000;
    httpServer.headersTimeout = 66_000;

    initWebSocketServer(httpServer);
    startSessionExpiryScheduler();
    startCedulaBackfillScheduler();
    iniciarRespaldosAutomaticos();
    iniciarReinicioNocturnoDeAps();
    iniciarVigilanciaDireccionDeReporte();
    iniciarMuestrasDeRed();
    iniciarVigilanciaProveedor();
    iniciarSeguimientoDeAltas();
    iniciarEstadoServicios();
    void retomarOptimizacionPendiente();

    // No se espera: si UniFi está lento o caído, el backend igual arranca.
    void sincronizarVelocidadPorDefecto();

    httpServer.listen(env.port, () => {
        logger.info(`Backend escuchando en el puerto ${env.port} (${env.nodeEnv})`);
    });

    const shutdown = async (signal: string): Promise<void> => {
        logger.info(`Señal ${signal} recibida, cerrando de forma ordenada...`);
        stopSessionExpiryScheduler();
        stopCedulaBackfillScheduler();
        detenerRespaldosAutomaticos();
        detenerReinicioNocturnoDeAps();
        detenerVigilanciaDireccionDeReporte();
        detenerMuestrasDeRed();
        detenerVigilanciaProveedor();
        detenerSeguimientoDeAltas();
        detenerEstadoServicios();
        httpServer.close();
        await redis.quit();
        await pool.end();
        process.exit(0);
    };

    process.on("SIGTERM", () => void shutdown("SIGTERM"));
    process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((err) => {
    logger.error({ err }, "Error fatal iniciando el backend");
    process.exit(1);
});
