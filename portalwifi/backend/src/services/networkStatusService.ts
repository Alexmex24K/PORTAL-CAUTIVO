import https from "https";
import { apOnlineUnifi, hayReinicioEnCurso } from "./unifiService";

export type SemaforoWifi = "rojo" | "amarillo" | "verde";

// Por qué el semáforo no está en verde. Sirve para que el panel explique la
// situación en vez de dejar al administrador adivinando.
export type MotivoSemaforo = "ap_caido" | "reiniciando" | "sin_datos" | "sin_internet" | null;

export interface EstadoRedWifi {
    semaforo: SemaforoWifi;
    // null = no se pudo averiguar (el controlador no respondió), que NO es lo
    // mismo que "está apagado".
    apOnline: boolean | null;
    internet: boolean;
    motivo: MotivoSemaforo;
}

// Se cachea unos segundos: el dashboard consulta cada 2s y no tiene sentido
// salir a internet en cada una de esas consultas.
//
// Ocho y no quince: con quince, entre que internet volvía y que el panel lo
// mostraba podían pasar hasta quince segundos, y ese retraso es justo lo que
// hace dudar de si el indicador funciona. Ocho segundos son 7 salidas por
// minuto, que no le pesan a nadie.
const DURACION_CACHE_INTERNET_MS = 8_000;
let internetCacheado: { valor: boolean; expiraEn: number } | null = null;

// El estado del AP también se cachea, y por un motivo más fuerte que el ahorro:
// cada consulta sin caché era una llamada al controlador de UniFi. Con el
// semáforo expuesto públicamente eso significaba que cualquiera podía hacer que
// el servidor golpeara al controlador tantas veces por minuto como el límite de
// nginx lo permitiera. Con caché, por más peticiones que lleguen, a UniFi se le
// pregunta como mucho una vez cada 12 segundos.
// Doce segundos era demasiado para un indicador que la gente mira esperando
// que reaccione: el panel pregunta cada 2 segundos, así que el estado podía
// venir de hace doce. Con tres, el indicador va prácticamente en vivo y a UniFi
// se le sigue preguntando como mucho 20 veces por minuto, pase lo que pase con
// el volumen de peticiones.
const DURACION_CACHE_AP_MS = 3_000;

// Mientras un reinicio está en curso se pregunta aún más seguido. Es el único
// momento en que alguien mira el indicador fijo esperando un cambio, y sería
// absurdo hacerlo esperar tres segundos de más después de dos minutos de
// reinicio.
const DURACION_CACHE_AP_REINICIANDO_MS = 1_500;
let apCacheado: { valor: boolean | null; expiraEn: number } | null = null;

async function apOnlineCacheado(): Promise<boolean | null> {
    if (apCacheado && Date.now() < apCacheado.expiraEn) {
        return apCacheado.valor;
    }
    const valor = await apOnlineUnifi();
    const duracion = hayReinicioEnCurso() ? DURACION_CACHE_AP_REINICIANDO_MS : DURACION_CACHE_AP_MS;
    apCacheado = { valor, expiraEn: Date.now() + duracion };
    return valor;
}

// Después de mandar un reinicio no sirve seguir contestando con el valor de
// hace diez segundos: el AP acaba de cambiar de estado.
export function invalidarCacheDelAp(): void {
    apCacheado = null;
}

function hayInternetAhora(): Promise<boolean> {
    return new Promise((resolve) => {
        const req = https.get(
            { hostname: "connectivitycheck.gstatic.com", path: "/generate_204", timeout: 3000 },
            (res) => {
                res.destroy();
                resolve((res.statusCode ?? 0) < 500);
            }
        );
        req.on("timeout", () => req.destroy());
        req.on("error", () => resolve(false));
    });
}

async function hayInternet(): Promise<boolean> {
    if (internetCacheado && Date.now() < internetCacheado.expiraEn) {
        return internetCacheado.valor;
    }
    const valor = await hayInternetAhora();
    internetCacheado = { valor, expiraEn: Date.now() + DURACION_CACHE_INTERNET_MS };
    return valor;
}

// Rojo se reserva para lo que de verdad es una falla: el AP está apagado o se
// cayó del controlador. Los otros dos casos en que antes también se ponía rojo
// ahora son amarillo, porque no son fallas:
//
//   reiniciando  el administrador acaba de pedir el reinicio; el AP va a estar
//                caído un minuto y eso es lo esperado, no un problema.
//
//   sin_datos    el controlador no contestó. No sabemos cómo está el AP;
//                afirmar que está caído es inventar. Este era el falso positivo
//                que aparecía justo al reiniciar, cuando la API de UniFi está
//                ocupada y la consulta del semáforo falla.
export async function obtenerEstadoRedWifi(): Promise<EstadoRedWifi> {
    const [apOnline, internet] = await Promise.all([apOnlineCacheado(), hayInternet()]);

    // La ventana de reinicio solo cuenta mientras el AP NO esté en línea: si ya
    // volvió, lo que corresponde es mostrar el estado real aunque falten
    // minutos de ventana.
    if (apOnline !== true && hayReinicioEnCurso()) {
        return { semaforo: "amarillo", apOnline, internet, motivo: "reiniciando" };
    }
    if (apOnline === null) {
        return { semaforo: "amarillo", apOnline, internet, motivo: "sin_datos" };
    }
    if (!apOnline) {
        return { semaforo: "rojo", apOnline, internet, motivo: "ap_caido" };
    }
    if (!internet) {
        return { semaforo: "amarillo", apOnline, internet, motivo: "sin_internet" };
    }
    return { semaforo: "verde", apOnline, internet, motivo: null };
}
