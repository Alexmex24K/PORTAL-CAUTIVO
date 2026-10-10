import { logger } from "../config/logger";
import { getDefaultDownMbps, getDefaultUpMbps } from "./settingsService";
import { aplicarVelocidadPorDefecto, unifiConfigurado } from "./unifiService";
import { sincronizarTopePorDefecto, mikrotikConfigurado } from "./mikrotikService";

// Sincroniza la velocidad tope de los invitados con lo que diga la
// configuración. Se llama al arrancar el backend y cada vez que el
// administrador la cambia desde el dashboard.
//
// Nunca lanza: si el router o UniFi no responden, el resto del sistema sigue
// funcionando y esto queda pendiente para reintentar.
//
// POR QUÉ HAY REINTENTOS
// Antes esto corría una sola vez al arrancar. Si UniFi todavía estaba
// levantando (tarda 1 o 2 minutos en frío) la sincronización fallaba y NO SE
// VOLVÍA A INTENTAR: la velocidad configurada quedaba guardada en la base
// pero nunca llegaba al controlador, así que los invitados navegaban con el
// límite viejo hasta que alguien entrara al panel y volviera a guardar la
// configuración a mano. Como el arranque del backend y el de UniFi son
// simultáneos, era una situación bastante probable, no un caso raro.
//
// Ahora queda marcada como pendiente y el scheduler reintenta hasta lograrlo.

const INTENTOS_PARA_ESCALAR_A_ERROR = 10;

let pendiente = true;
let intentosFallidos = 0;
let reportadoComoError = false;

export function velocidadPorDefectoPendiente(): boolean {
    return pendiente;
}

export async function sincronizarVelocidadPorDefecto(): Promise<boolean> {
    if (!unifiConfigurado()) {
        // Sin controlador configurado no hay nada que sincronizar: se da por
        // resuelto para no reintentar en vano cada minuto.
        pendiente = false;
        return true;
    }

    try {
        const [down, up] = await Promise.all([getDefaultDownMbps(), getDefaultUpMbps()]);

        // Se le manda a los dos, y el que manda de verdad es el ROUTER.
        //
        // UniFi se sigue actualizando porque es lo que muestra su panel y no
        // cuesta nada tenerlo coherente, pero su límite NO se cumple (ver el
        // encabezado de mikrotikService). El que decide si esto salió bien es
        // el MikroTik: si el router falla, esto queda pendiente y se reintenta,
        // aunque UniFi haya aceptado.
        const okUnifi = await aplicarVelocidadPorDefecto(down, up);
        const okRouter = await sincronizarTopePorDefecto(down, up);
        const ok = mikrotikConfigurado() ? okRouter : okUnifi;

        if (ok) {
            const veniaFallando = intentosFallidos > 0;
            pendiente = false;
            intentosFallidos = 0;
            reportadoComoError = false;

            logger.info(
                { downMbps: down, upMbps: up, ...(veniaFallando ? { trasReintentos: true } : {}) },
                veniaFallando
                    ? "Velocidad por defecto aplicada tras reintentar"
                    : "Velocidad por defecto de los invitados aplicada"
            );
            return true;
        }

        anotarFallo({ downMbps: down, upMbps: up });
        return false;
    } catch (err) {
        anotarFallo({ err });
        return false;
    }
}

// Se avisa en el primer fallo y después se calla: el scheduler va a seguir
// reintentando solo. Recién si no lo logra en varios intentos se registra un
// error, que ahí sí amerita que alguien mire.
function anotarFallo(datos: Record<string, unknown>): void {
    pendiente = true;
    intentosFallidos += 1;

    if (intentosFallidos === 1) {
        logger.warn(
            datos,
            "No se pudo aplicar la velocidad por defecto; se va a reintentar. " +
                "El detalle del fallo está en la línea anterior (MikroTik o UniFi)"
        );
        return;
    }

    if (intentosFallidos >= INTENTOS_PARA_ESCALAR_A_ERROR && !reportadoComoError) {
        reportadoComoError = true;
        logger.error(
            { ...datos, intentos: intentosFallidos },
            "La velocidad por defecto sigue sin poder aplicarse: los invitados pueden estar " +
                "navegando sin límite. Si el router rechaza la conexión, revisar " +
                "MIKROTIK_USERNAME y MIKROTIK_PASSWORD en el .env"
        );
    }
}
