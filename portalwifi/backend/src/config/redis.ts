import Redis from "ioredis";
import { env } from "./env";
import { logger } from "./logger";

// Redis acá es SOLO una caché de la tabla settings: el dato de verdad está en
// Postgres. Por eso se configura para fallar rápido en vez de esperar:
//
//  - enableOfflineQueue: false -> si no hay conexión, el comando falla en el
//    acto en lugar de quedar encolado esperando a que Redis vuelva. Con la
//    cola activada (el valor por defecto), una caída de Redis dejaba colgado
//    el registro de clientes en el portal y hasta /api/health, que es
//    justamente lo que se usa para saber si el sistema está sano.
//  - commandTimeout -> tope duro por comando, por si la conexión queda a
//    medias (no cerrada pero sin responder).
//
// Quien lo use tiene que tratar el error como "no estaba en caché" y seguir
// contra Postgres (ver settingsService).
export const redis = new Redis(env.redisUrl, {
    maxRetriesPerRequest: 1,
    commandTimeout: 2000,
    enableOfflineQueue: false,
    retryStrategy: (attempts) => Math.min(attempts * 200, 5000),
});

// Con Redis caído, ioredis emite un error por cada reintento de reconexión.
// Sin este control el log se llenaba de la misma línea varias veces por
// segundo y tapaba cualquier otro problema; así queda una sola al caerse y
// otra al recuperarse.
let caido = false;

redis.on("error", (err) => {
    if (!caido) {
        caido = true;
        logger.error({ err }, "Redis no responde: la caché queda fuera de juego, se sigue contra Postgres");
    }
});

redis.on("connect", () => {
    if (caido) {
        caido = false;
        logger.info("Redis se recuperó");
    } else {
        logger.info("Conectado a Redis");
    }
});
