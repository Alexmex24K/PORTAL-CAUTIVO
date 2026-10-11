import { logger } from "../config/logger";
import {
    buscarNombrePorCedula,
    cedulaApiConfigurado,
    probarApiCedula,
    recargarCredencialesCedula,
    type PruebaApiCedula,
} from "./cedulaLookupService";
import {
    obtenerClientesSinNombre,
    guardarNombreCliente,
    sumarIntentoNombre,
    marcarNombreAgotado,
} from "./clientSessionService";
import { recordAudit } from "./auditService";

// Cuántas veces se insiste antes de rendirse y pedirle el nombre a la persona.
//
// El resultado final es el mismo en los dos casos —el cliente queda como "No
// Encontrado" y el portal le va a pedir el nombre a mano— pero se llega con
// distinta cantidad de intentos, porque no son la misma situación:
//
//   La API contestó que esa cédula no está en su registro (RECORD_NOT_FOUND),
//   o la cédula ni siquiera pasó la validación de formato. Es una respuesta
//   definitiva: se pregunta una segunda vez por si la primera fue un cruce
//   raro, y ahí se cierra.
//
//   La API contestó pero de ahí no salió un nombre con letras. Es más
//   ambiguo, así que se le da más margen antes de rendirse.
//
// Una pasada donde el servicio directamente falló (timeout, token, cuota) NO
// cuenta para ninguno de los dos: en esa pasada nunca hubo una respuesta sobre
// la persona. Contarlas significaría que una caída de dos horas deje marcada
// a gente cuya cédula está perfectamente bien.
//
// Desde la 1.28.0 son 2 pasadas en los dos casos (pedido explícito): a la
// segunda sin nombre, se le pide a la persona y no se vuelve a consultar.
const PASADAS_SIN_REGISTRO = 2;
const PASADAS_SIN_NOMBRE = 2;

// Una sola etiqueta para los dos casos. A nivel de API son indistinguibles:
// RECORD_NOT_FOUND llega igual para una cédula mal tipeada que para una válida
// que el registro civil no tiene (comprobado: hay cédulas reales del mismo
// rango, unas están y otras no). Decir "Documento Errado" sería acusar al
// cliente de algo que no se puede saber.
const NOMBRE_NO_ENCONTRADO = "No Encontrado";

// Cada cuánto se revisa la base buscando cédulas sin nombre.
const INTERVALO_MS = 30 * 60 * 1000; // 30 minutos

// Tope de cédulas por ciclo: si un día entran 2000 clientes nuevos, no se le
// tiran 2000 peticiones seguidas a la API. Lo que sobre se toma en el
// siguiente ciclo.
const MAX_POR_CICLO = 30;

// Hasta la 1.27 las cédulas "No Encontrado" se volvían a consultar una vez por
// semana. Desde la 1.28.0 no: quien agotó sus 2 pasadas escribe su nombre en
// el portal y a la API no se le vuelve a preguntar por él.

// Pausa entre consultas dentro del mismo ciclo, para no golpear la API.
const PAUSA_ENTRE_CONSULTAS_MS = 500;

// Fallos consecutivos de la API (no de "cédula no encontrada") a partir de los
// cuales se considera el servicio caído y se notifica.
const FALLOS_PARA_NOTIFICAR = 5;

let timer: NodeJS.Timeout | null = null;
let corriendo = false;

// Estado del servicio externo, expuesto al dashboard para poder avisar.
let fallosConsecutivos = 0;
let apiCaida = false;
let ultimoMotivoFallo: string | null = null;
let ultimaEjecucion: Date | null = null;
// La última vez que alguien tocó "Comprobar ahora" en el panel (1.28.0).
let ultimaComprobacion: (PruebaApiCedula & { at: string }) | null = null;

export interface EstadoApiCedula {
    configurada: boolean;
    caida: boolean;
    fallosConsecutivos: number;
    ultimoMotivoFallo: string | null;
    ultimaEjecucion: string | null;
    ultimaComprobacion: (PruebaApiCedula & { at: string }) | null;
}

export function obtenerEstadoApiCedula(): EstadoApiCedula {
    return {
        configurada: cedulaApiConfigurado(),
        caida: apiCaida,
        fallosConsecutivos,
        ultimoMotivoFallo,
        ultimaEjecucion: ultimaEjecucion?.toISOString() ?? null,
        ultimaComprobacion,
    };
}

const esperar = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function registrarFallo(motivo: string): Promise<void> {
    fallosConsecutivos += 1;
    ultimoMotivoFallo = motivo;

    // Se notifica una sola vez al cruzar el umbral, no en cada fallo posterior,
    // para no llenar la auditoría de entradas repetidas mientras dure la caída.
    if (fallosConsecutivos >= FALLOS_PARA_NOTIFICAR && !apiCaida) {
        apiCaida = true;
        logger.error(
            { fallosConsecutivos, motivo },
            `API de cédulas CAÍDA: ${FALLOS_PARA_NOTIFICAR} fallos consecutivos. Los nombres no se están completando.`
        );
        await recordAudit({
            action: "cedula_api_caida",
            metadata: { fallosConsecutivos, motivo },
        });
    }
}

export async function registrarExito(): Promise<void> {
    if (apiCaida) {
        logger.info("API de cédulas recuperada: volvió a responder correctamente.");
        await recordAudit({
            action: "cedula_api_recuperada",
            metadata: { fallosPrevios: fallosConsecutivos },
        });
    }
    fallosConsecutivos = 0;
    apiCaida = false;
    ultimoMotivoFallo = null;
}

// Un ciclo: busca pendientes, los consulta uno por uno y completa los nombres.
export async function ejecutarCicloCedulas(): Promise<{
    revisados: number;
    completados: number;
    noEncontrados: number;
    // Contestó la API pero todavía no se agotaron las pasadas: se vuelve a
    // intentar en el próximo ciclo.
    pendientesDeReintento: number;
    fallos: number;
}> {
    const resumen = { revisados: 0, completados: 0, noEncontrados: 0, pendientesDeReintento: 0, fallos: 0 };

    if (!cedulaApiConfigurado()) {
        logger.warn("CEDULA_API_APP_ID/CEDULA_API_TOKEN no configurados: no se completan nombres automáticamente.");
        return resumen;
    }

    const pendientes = await obtenerClientesSinNombre(MAX_POR_CICLO);
    ultimaEjecucion = new Date();

    if (pendientes.length === 0) {
        return resumen;
    }

    logger.info({ pendientes: pendientes.length }, "Revisando cédulas sin nombre");

    for (const cliente of pendientes) {
        resumen.revisados += 1;
        const resultado = await buscarNombrePorCedula(cliente.cedula);

        if (resultado.estado === "ok") {
            await guardarNombreCliente(cliente.id, resultado.nombre);
            resumen.completados += 1;
            await registrarExito();
        } else if (resultado.estado === "documento_errado" || resultado.estado === "sin_nombre") {
            // La API contestó. No sirvió, pero contestó: la pasada cuenta.
            const intentos = await sumarIntentoNombre(cliente.id);
            const tope = resultado.estado === "documento_errado" ? PASADAS_SIN_REGISTRO : PASADAS_SIN_NOMBRE;

            if (intentos >= tope) {
                await marcarNombreAgotado(cliente.id, NOMBRE_NO_ENCONTRADO);
                resumen.noEncontrados += 1;
                logger.info(
                    { cedula: cliente.cedula, intentos, motivo: resultado.estado },
                    "Se agotaron las pasadas por la API: el portal le va a pedir el nombre a mano"
                );
            } else {
                resumen.pendientesDeReintento += 1;
            }
            await registrarExito();
        } else {
            // Fallo del servicio: NO se marca, se reintenta en el próximo ciclo.
            resumen.fallos += 1;
            await registrarFallo(resultado.motivo);

            // Si el servicio está caído, seguir intentando con el resto del lote
            // solo gasta tiempo: se corta el ciclo y se retoma en 30 minutos.
            if (apiCaida) {
                logger.warn("Se corta el ciclo de cédulas: la API no está respondiendo.");
                break;
            }
        }

        await esperar(PAUSA_ENTRE_CONSULTAS_MS);
    }

    logger.info(resumen, "Ciclo de completado de nombres terminado");
    return resumen;
}

async function ejecutarCicloSeguro(): Promise<void> {
    // Evita que dos ciclos se solapen si uno tarda más que el intervalo.
    if (corriendo) {
        logger.warn("El ciclo anterior de cédulas sigue corriendo, se saltea este.");
        return;
    }
    corriendo = true;
    try {
        await ejecutarCicloCedulas();
    } catch (err) {
        logger.error({ err }, "Error inesperado en el ciclo de completado de nombres");
    } finally {
        corriendo = false;
    }
}

// "Comprobar ahora" del panel (1.28.0). Prueba la API en el momento, sin
// esperar al ciclo de 30 minutos:
//   - si anda, levanta el aviso de caída y, si había nombres esperando, corre
//     un ciclo enseguida (en segundo plano) para completarlos;
//   - si no anda, cuenta como un fallo más, igual que en el ciclo.
export async function comprobarApiAhora(): Promise<PruebaApiCedula> {
    const prueba = await probarApiCedula();
    ultimaComprobacion = { ...prueba, at: new Date().toISOString() };
    if (prueba.resultado === "funciona") {
        await registrarExito();
        void ejecutarCicloSeguro();
    } else {
        await registrarFallo(prueba.motivo ?? prueba.resultado);
    }
    logger.info(prueba, "Comprobación de la API de cédulas desde el panel");
    return prueba;
}

export function startCedulaBackfillScheduler(): void {
    if (timer) return;

    // Las credenciales del panel, si las hay, mandan sobre las del .env.
    void recargarCredencialesCedula();

    // Primera pasada al minuto de arrancar (no en el instante 0, para no
    // competir con el arranque del backend), y después cada 30 minutos.
    setTimeout(() => void ejecutarCicloSeguro(), 60_000);
    timer = setInterval(() => void ejecutarCicloSeguro(), INTERVALO_MS);

    logger.info(
        {
            intervaloMinutos: INTERVALO_MS / 60000,
            maxPorCiclo: MAX_POR_CICLO,
        },
        "Scheduler de completado de nombres por cédula iniciado"
    );
}

export function stopCedulaBackfillScheduler(): void {
    if (timer) {
        clearInterval(timer);
        timer = null;
    }
}
