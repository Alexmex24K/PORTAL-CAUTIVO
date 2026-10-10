import { logger } from "../config/logger";
import {
    obtenerSesionesVencidas,
    marcarSesionFinalizada,
    registrarConsumoDeSesiones,
    obtenerSesionesIlimitadasDesconectadas,
    podarMacsSobrantes,
    actualizarDispositivosDeMacs,
    MAX_MACS_POR_PERSONA,
} from "./clientSessionService";
import { desautorizarClienteUnifi, unifiConfigurado, listarClientesConectadosUnifi } from "./unifiService";
import { obtenerBloqueosVencidos, liberarCliente } from "./clientControlService";
import { recordAudit } from "./auditService";
import { broadcastSessionStats } from "./wsServer";
import { depurarLogsSiCorresponde } from "./logArchiveService";
import { sincronizarVelocidadPorDefecto, velocidadPorDefectoPendiente } from "./defaultSpeedService";

const CHECK_INTERVAL_MS = 5_000;

// El consumo se anota en su propio ciclo, más espaciado.
//
// Cada pasada le pide a UniFi la lista COMPLETA de conectados. Con 5 segundos
// y 500 clientes eso son 12 listas por minuto de varios cientos de kilobytes
// cada una, contra un controlador que al mismo tiempo está autorizando gente.
// El dato que se guarda es el total acumulado por sesión, así que espaciarlo
// no pierde información: solo se actualiza con menos frecuencia.
const CHECK_CONSUMO_MS = 30_000;

// Cuántas desautorizaciones se mandan a UniFi a la vez.
//
// Antes se hacían de a una, esperando cada respuesta. En hora pico pueden
// vencer 200 sesiones en el mismo momento; a ~150ms cada ida y vuelta eso son
// 30 segundos de trabajo dentro de un ciclo que se dispara cada 5.
//
// De a 10 en paralelo, esas mismas 200 salen en unos 3 segundos. No se manda
// todo junto a propósito: 200 peticiones simultáneas contra el controlador lo
// dejarían sin atender a los clientes que se están registrando en ese momento.
const LOTE_EXPULSION = 10;
// La depuración de logs se mira una vez por hora: el período es de 2 años, no
// hace falta comprobarlo más seguido.
const CHECK_DEPURACION_MS = 60 * 60_000;
// Reintento de la velocidad por defecto: un minuto alcanza de sobra para
// cubrir el arranque de UniFi sin castigar al controlador con pedidos.
const CHECK_VELOCIDAD_MS = 60_000;

// Cuántos minutos seguidos tiene que estar ausente de la red un equipo con
// sesión SIN VENCIMIENTO antes de darle la sesión por terminada.
//
// No es cero por la cobertura del local: la señal va de -75 a -93 dBm con
// reintentos de 69% a 135%, así que un teléfono puede desaparecer de la lista
// de conectados unos segundos sin que su dueño se haya movido de la silla.
// Tres minutos distinguen bien "se fue" de "se le cayó la señal un momento".
const MINUTOS_AUSENTE_PARA_CERRAR = 3;

// El tope de equipos por persona vive en clientSessionService (MAX_MACS_POR_PERSONA)
// y se aplica solo en cada conexión. Acá sólo se repasa una vez por hora, junto
// con la depuración de logs, por si quedó algo de antes.

let timer: ReturnType<typeof setInterval> | null = null;
let timerConsumo: ReturnType<typeof setInterval> | null = null;
let timerDepuracion: ReturnType<typeof setInterval> | null = null;
let timerVelocidad: ReturnType<typeof setInterval> | null = null;

// Candados: sin esto, un ciclo lento hace que el siguiente arranque encima del
// anterior. Los dos terminan trabajando sobre las mismas sesiones y compitiendo
// por el controlador, que es justo lo que hay que evitar cuando hay carga.
let expulsando = false;
let anotandoConsumo = false;

// Cada 5s: busca sesiones cuyos 30 minutos ya se cumplieron, expulsa al
// cliente del WiFi (UniFi) y marca la sesión como finalizada, para que el
// cupo quede libre para otros clientes.
async function expulsarSesionesVencidas(): Promise<void> {
    if (expulsando) {
        logger.warn("El ciclo anterior de expulsiones sigue corriendo, se saltea este.");
        return;
    }
    expulsando = true;

    try {
        const vencidas = await obtenerSesionesVencidas();
        if (vencidas.length === 0) {
            return;
        }

        if (vencidas.length > LOTE_EXPULSION) {
            logger.info({ vencidas: vencidas.length }, "Expulsando sesiones vencidas en lotes");
        }

        // Una sesión cerrada mal no debe frenar a las demás: cada una se
        // resuelve por su cuenta y los errores se registran sin cortar el lote.
        const cerrarUna = async (sesion: (typeof vencidas)[number]): Promise<void> => {
            try {
                const expulsado = await desautorizarClienteUnifi({ clientMac: sesion.mac_address });
                const status = unifiConfigurado() && expulsado ? "kicked" : "expired";

                await marcarSesionFinalizada(sesion.id, status);
                await recordAudit({
                    action: "client_session_ended",
                    metadata: { sessionId: sesion.id, mac: sesion.mac_address, status },
                });
                logger.info({ sessionId: sesion.id, mac: sesion.mac_address, status }, "Sesión de cliente finalizada");
            } catch (err) {
                logger.error({ err, sessionId: sesion.id, mac: sesion.mac_address }, "No se pudo cerrar una sesión vencida");
            }
        };

        for (let i = 0; i < vencidas.length; i += LOTE_EXPULSION) {
            await Promise.all(vencidas.slice(i, i + LOTE_EXPULSION).map(cerrarUna));
        }

        await broadcastSessionStats();
    } catch (err) {
        logger.error({ err }, "Error expirando sesiones de clientes");
    } finally {
        expulsando = false;
    }
}

// Bloqueos con tiempo cumplido: se liberan solos. Los bloqueos de por vida
// (blocked_until NULL) nunca entran acá, solo se quitan a mano.
async function liberarBloqueosVencidos(): Promise<void> {
    try {
        const vencidos = await obtenerBloqueosVencidos();
        if (vencidos.length === 0) {
            return;
        }

        for (const bloqueo of vencidos) {
            await liberarCliente(bloqueo.mac_address);
            await recordAudit({
                action: "client_unblocked",
                metadata: { mac: bloqueo.mac_address, cedula: bloqueo.cedula, automatico: true },
            });
            logger.info({ mac: bloqueo.mac_address }, "Bloqueo vencido: cliente liberado automáticamente");
        }
    } catch (err) {
        logger.error({ err }, "Error liberando bloqueos vencidos");
    }
}

// Anota cuánto lleva consumido cada cliente conectado. Tiene que correr
// mientras el cliente está en la red: cuando se va, UniFi deja de reportarlo
// y ese dato se pierde para siempre.
//
// De paso cierra las sesiones sin vencimiento de quienes ya se fueron (ver
// cerrarIlimitadasDesconectadas). Va acá y no en su propio ciclo porque esta
// función ya tiene la lista de conectados: hacerlo aparte significaría pedirle
// a UniFi la lista completa una segunda vez, que es justo lo que este ciclo
// está espaciado para evitar.
async function anotarConsumoDeConectados(): Promise<void> {
    if (anotandoConsumo) {
        return;
    }
    anotandoConsumo = true;

    try {
        const conectados = await listarClientesConectadosUnifi();

        // Lista vacía: puede ser que no haya nadie, o que el controlador no
        // haya contestado (listarClientesConectadosUnifi devuelve [] en los dos
        // casos). Como no se pueden distinguir, no se toca nada — dar por
        // desconectado a todo el mundo porque UniFi se cayó sería expulsar a
        // gente que está navegando tranquila.
        if (conectados.length === 0) {
            return;
        }

        await registrarConsumoDeSesiones(
            conectados.map((c) => ({ mac: c.mac, bytes: c.rxBytes + c.txBytes }))
        );

        // Se anota cómo se llama cada equipo mientras está conectado, que es el
        // único momento en que UniFi lo informa. Sirve después para que el
        // administrador sepa cuál está bloqueando. Se prefiere el nombre que
        // publica el propio equipo (hostname); si no dice nada, la familia que
        // adivina UniFi, y como último recurso el fabricante.
        await actualizarDispositivosDeMacs(
            conectados.map((c) => ({
                mac: c.mac,
                dispositivo: c.hostname ?? c.dispositivo ?? c.fabricante,
            }))
        );

        await cerrarIlimitadasDesconectadas();
    } catch (err) {
        logger.error({ err }, "Error anotando el consumo de los clientes conectados");
    } finally {
        anotandoConsumo = false;
    }
}

// Cierra la sesión de quien tenía acceso sin vencimiento y se fue de la red.
//
// POR QUÉ HACE FALTA REVOCAR EN UNIFI Y NO ALCANZA CON CERRAR LA FILA. El que
// decide si un teléfono entra o ve el portal es el punto de acceso, según lo
// que diga UniFi. A una sesión sin vencimiento se la autoriza por un año, así
// que si sólo se cerrara la fila de la base, la persona volvería al local y
// navegaría directo: el portal no llegaría a aparecer nunca.
//
// Al volver se le vuelve a pedir que pase por el portal, y ahí recupera su
// acceso sin vencimiento sola, porque el tiempo fijo de 0 minutos está guardado
// contra su MAC (client_session_time) y no contra la sesión que se cerró.
async function cerrarIlimitadasDesconectadas(): Promise<void> {
    try {
        const idas = await obtenerSesionesIlimitadasDesconectadas(MINUTOS_AUSENTE_PARA_CERRAR);
        if (idas.length === 0) {
            return;
        }

        for (const sesion of idas) {
            try {
                await desautorizarClienteUnifi({ clientMac: sesion.mac_address });
                await marcarSesionFinalizada(sesion.id, "expired");
                await recordAudit({
                    action: "client_session_ended",
                    metadata: {
                        sessionId: sesion.id,
                        mac: sesion.mac_address,
                        status: "expired",
                        motivo: "desconectado",
                        sinVencimiento: true,
                    },
                });
                logger.info(
                    { sessionId: sesion.id, mac: sesion.mac_address, minutosAusente: MINUTOS_AUSENTE_PARA_CERRAR },
                    "Sesión sin vencimiento cerrada: el equipo se fue de la red"
                );
            } catch (err) {
                logger.error(
                    { err, sessionId: sesion.id, mac: sesion.mac_address },
                    "No se pudo cerrar la sesión sin vencimiento de un equipo desconectado"
                );
            }
        }

        await broadcastSessionStats();
    } catch (err) {
        logger.error({ err }, "Error cerrando sesiones sin vencimiento de equipos desconectados");
    }
}

// A cada persona se le recuerdan sus últimos equipos, por orden de conexión.
//
// La MAC sólo sirve para recordar el equipo y no volver a pedirle los datos a
// quien ya se registró. Si no se podaran, cada MAC aleatoria que rota un
// teléfono quedaría acumulada para siempre en la ficha de esa persona.
//
// El tope se aplica en cada conexión; esto es sólo el repaso de las filas que
// nunca pasaron por ahí (historial viejo, un respaldo restaurado).
async function podarMacsOlvidadas(): Promise<void> {
    try {
        const borradas = await podarMacsSobrantes(MAX_MACS_POR_PERSONA);
        if (borradas > 0) {
            logger.info(
                { borradas, tope: MAX_MACS_POR_PERSONA },
                "Equipos olvidados: se conservan los últimos de cada persona"
            );
        }
    } catch (err) {
        logger.error({ err }, "Error podando las MAC sobrantes");
    }
}

// Cada 2 años desde la instalación: los logs del período salen a un ZIP y se
// borran del sistema. Si todavía no se cumplió el plazo no hace nada.
async function depurarLogsVencidos(): Promise<void> {
    try {
        const archivo = await depurarLogsSiCorresponde();
        if (archivo) {
            logger.info({ rango: archivo.rango, ruta: archivo.ruta }, "Logs depurados automáticamente");
        }
    } catch (err) {
        logger.error({ err }, "Error depurando los logs; los registros NO se borraron");
    }
}

// La velocidad por defecto se sincroniza al arrancar, pero si UniFi todavía
// estaba levantando eso falla. Se reintenta hasta que quede aplicada; una vez
// lograda, este chequeo no vuelve a hacer nada.
async function reintentarVelocidadPorDefecto(): Promise<void> {
    if (!velocidadPorDefectoPendiente()) {
        return;
    }
    await sincronizarVelocidadPorDefecto();
}

export function startSessionExpiryScheduler(): void {
    if (timer) {
        return;
    }
    // Expulsiones y bloqueos siguen cada 5s: son consultas a la base y tienen
    // que ser puntuales, porque de eso depende que el cupo se libere a tiempo.
    timer = setInterval(() => {
        void expulsarSesionesVencidas();
        void liberarBloqueosVencidos();
    }, CHECK_INTERVAL_MS);

    // El consumo va aparte y más espaciado: es lo único que le pide a UniFi la
    // lista completa de conectados.
    timerConsumo = setInterval(() => void anotarConsumoDeConectados(), CHECK_CONSUMO_MS);
    void anotarConsumoDeConectados();

    timerDepuracion = setInterval(() => {
        void depurarLogsVencidos();
        void podarMacsOlvidadas();
    }, CHECK_DEPURACION_MS);
    void depurarLogsVencidos();
    void podarMacsOlvidadas();

    timerVelocidad = setInterval(() => void reintentarVelocidadPorDefecto(), CHECK_VELOCIDAD_MS);

    logger.info(`Scheduler de expiración de sesiones iniciado (chequeo cada ${CHECK_INTERVAL_MS / 1000}s)`);
}

export function stopSessionExpiryScheduler(): void {
    if (timer) {
        clearInterval(timer);
        timer = null;
    }
    if (timerConsumo) {
        clearInterval(timerConsumo);
        timerConsumo = null;
    }
    if (timerDepuracion) {
        clearInterval(timerDepuracion);
        timerDepuracion = null;
    }
    if (timerVelocidad) {
        clearInterval(timerVelocidad);
        timerVelocidad = null;
    }
}
