import https from "https";
import { env } from "../config/env";
import { logger } from "../config/logger";

export function cedulaApiConfigurado(): boolean {
    return Boolean(env.cedulaApiAppId && env.cedulaApiToken);
}

// Tipos de documento venezolanos: V (venezolano), E (extranjero), J (jurídico/empresa),
// G (gobierno), P (pasaporte), C (consejo comunal).
//
// Cuántos dígitos admite cada uno. No es lo mismo para todos: las cédulas de
// personas (V y E) van de 7 a 8 dígitos, mientras que los documentos de
// empresas y organismos llegan a 9.
//
// Esta es la regla de referencia: el portal cautivo y el panel la repiten para
// poder avisar mientras se escribe, pero la que decide es esta.
export const LARGOS_DE_DOCUMENTO: Record<string, number[]> = {
    V: [7, 8],
    E: [7, 8],
    J: [7, 8, 9],
    G: [7, 8, 9],
    P: [7, 8, 9],
};

// Acepta "V-9565655", "v9565655", etc. y separa tipo + número.
export function parseCedula(cedula: string): { nacionalidad: string; numero: string; normalizada: string } | null {
    const match = cedula.trim().toUpperCase().match(/^([VEJGP])-?(\d+)$/);
    if (!match) return null;

    const [, nacionalidad, numero] = match;
    if (!LARGOS_DE_DOCUMENTO[nacionalidad]?.includes(numero.length)) return null;

    return { nacionalidad, numero, normalizada: `${nacionalidad}-${numero}` };
}

function getJson(urlString: string): Promise<any> {
    return new Promise((resolve, reject) => {
        const req = https.get(urlString, { timeout: 5000 }, (res) => {
            let data = "";
            res.on("data", (chunk) => (data += chunk));
            res.on("end", () => {
                try {
                    resolve(data ? JSON.parse(data) : null);
                } catch (err) {
                    reject(err);
                }
            });
        });
        req.on("timeout", () => req.destroy(new Error("Timeout consultando la API de cédula")));
        req.on("error", reject);
        req.end();
    });
}

// Resultado de consultar una cédula. La distinción entre "no_encontrado" y
// "error_api" es la que evita falsas alarmas: una cédula que no existe NO
// significa que el servicio esté caído, y no debe reintentarse nunca; un
// timeout o un token rechazado sí son fallos del servicio y sí se reintentan.
export type ResultadoCedula =
    | { estado: "ok"; nombre: string }
    // Respuesta definitiva sobre el documento: no sirve. La cédula está mal
    // escrita o no existe en el registro. Insistir no va a cambiar nada.
    | { estado: "documento_errado"; motivo: string }
    // La API respondió, pero de ahí no sale un nombre usable.
    | { estado: "sin_nombre" }
    // El servicio falló (timeout, token, cuota). No dijo nada sobre la persona.
    | { estado: "error_api"; motivo: string };

// Consulta el nombre completo asociado a una cédula venezolana en cedula.com.ve.
// Formato de respuesta CONFIRMADO contra la API real (08-08-2026):
//   OK        -> {"error":false,"data":{"primer_nombre":"...","segundo_nombre":"...",
//                 "primer_apellido":"...","segundo_apellido":"...", ...}}
//   No existe -> {"error":true,"data":false,"error_str":"RECORD_NOT_FOUND"}
//   Token mal -> {"error":true,"data":false,"error_str":"INVALID_TOKEN"}
// Ojo: los tres casos vienen con HTTP 200, así que el código de estado no
// sirve para distinguirlos — hay que mirar `error` y `error_str`.
export async function buscarNombrePorCedula(cedula: string): Promise<ResultadoCedula> {
    if (!cedulaApiConfigurado()) {
        return { estado: "error_api", motivo: "CEDULA_API_APP_ID/CEDULA_API_TOKEN no configurados" };
    }

    const parsed = parseCedula(cedula);
    if (!parsed) {
        // Mal formada: no hay nada que consultar y reintentarlo no cambia nada.
        return { estado: "documento_errado", motivo: "formato de cédula inválido" };
    }

    let respuesta: any;
    try {
        const url =
            `${env.cedulaApiBaseUrl}?app_id=${encodeURIComponent(env.cedulaApiAppId)}` +
            `&token=${encodeURIComponent(env.cedulaApiToken)}` +
            `&nacionalidad=${encodeURIComponent(parsed.nacionalidad)}` +
            `&cedula=${encodeURIComponent(parsed.numero)}`;

        respuesta = await getJson(url);
    } catch (err) {
        return { estado: "error_api", motivo: err instanceof Error ? err.message : "error de red" };
    }

    if (!respuesta) {
        return { estado: "error_api", motivo: "respuesta vacía" };
    }

    if (respuesta.error === true) {
        const motivo = String(respuesta.error_str ?? "error desconocido");
        // Único caso definitivo: esa cédula no está en el registro civil.
        if (motivo === "RECORD_NOT_FOUND") {
            return { estado: "documento_errado", motivo };
        }
        // INVALID_TOKEN, límite de cuota, etc.: el servicio respondió pero algo
        // está mal de nuestro lado o del suyo. Se reintenta.
        return { estado: "error_api", motivo };
    }

    const data = respuesta.data;
    if (!data || typeof data !== "object") {
        return { estado: "error_api", motivo: "respuesta sin campo data" };
    }

    const nombre = [data.primer_nombre, data.segundo_nombre, data.primer_apellido, data.segundo_apellido]
        .filter((parte: unknown) => typeof parte === "string" && parte.trim().length > 0)
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();

    // Tiene que tener letras. Un "nombre" que son solo símbolos o números no
    // es un nombre, y guardarlo sería peor que no tener ninguno.
    if (!nombre || !/\p{L}/u.test(nombre)) {
        logger.warn({ cedula: parsed.normalizada }, "cedula.com.ve respondió sin nombre utilizable");
        return { estado: "sin_nombre" };
    }

    return { estado: "ok", nombre };
}
