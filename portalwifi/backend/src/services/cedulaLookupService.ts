import https from "https";
import { env } from "../config/env";
import { logger } from "../config/logger";
import { getSetting } from "./settingsService";

// ---------------------------------------------------------------------
// Credenciales (1.28.0)
// ---------------------------------------------------------------------
// Se cargan desde el panel (Configuración → API de cédulas) y quedan en la
// tabla settings. Si ahí no hay nada, se usan las del .env, como hasta la 1.27:
// así una instalación que nunca las tocó desde el panel sigue igual.
//
// Se guardan en memoria para que cedulaApiConfigurado() siga siendo inmediata
// (la usa el estado que se muestra en el panel a cada rato). Se recargan al
// arrancar y cada vez que se guardan desde el panel.
//
// Estas claves NO van a los respaldos: respaldoService usa una lista de
// ajustes permitidos y estas no están, a propósito.
export const CLAVE_APP_ID = "cedula_api_app_id";
export const CLAVE_TOKEN = "cedula_api_token";

export interface CredencialesCedula {
    appId: string;
    token: string;
    origen: "panel" | "env";
}

let credenciales: CredencialesCedula = {
    appId: env.cedulaApiAppId,
    token: env.cedulaApiToken,
    origen: "env",
};

export async function recargarCredencialesCedula(): Promise<CredencialesCedula> {
    try {
        const appId = (await getSetting(CLAVE_APP_ID, "")).trim();
        const token = (await getSetting(CLAVE_TOKEN, "")).trim();
        credenciales =
            appId && token
                ? { appId, token, origen: "panel" }
                : { appId: env.cedulaApiAppId, token: env.cedulaApiToken, origen: "env" };
    } catch (err) {
        logger.warn({ err }, "No se pudieron leer las credenciales de cédulas del panel; se usan las del .env");
    }
    return credenciales;
}

export function credencialesCedula(): CredencialesCedula {
    return credenciales;
}

export function cedulaApiConfigurado(): boolean {
    return Boolean(credenciales.appId && credenciales.token);
}

// Para mostrar sin revelar: solo los últimos 4 caracteres.
export function finalDelToken(token: string): string {
    return token ? token.slice(-4) : "";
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
            `${env.cedulaApiBaseUrl}?app_id=${encodeURIComponent(credenciales.appId)}` +
            `&token=${encodeURIComponent(credenciales.token)}` +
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

// ---------------------------------------------------------------------
// Probar la API (1.28.0): "Comprobar ahora" y la prueba antes de guardar
// credenciales nuevas.
// ---------------------------------------------------------------------
// Se consulta una cédula que no existe ("V-1"). Si las credenciales son
// buenas, la API contesta RECORD_NOT_FOUND: eso ya prueba que el servicio
// anda y que el token sirve, sin gastar la consulta en una persona real.
export type ResultadoPrueba = "funciona" | "credenciales_invalidas" | "no_responde" | "error";

export interface PruebaApiCedula {
    resultado: ResultadoPrueba;
    motivo: string | null;
    ms: number;
}

const ERRORES_DE_CREDENCIALES = /TOKEN|APP_?ID|AUTH|KEY|CREDENTIAL|UNAUTHORIZED|FORBIDDEN/i;

export async function probarApiCedula(cred: { appId: string; token: string } = credenciales): Promise<PruebaApiCedula> {
    const inicio = Date.now();
    if (!cred.appId || !cred.token) {
        return { resultado: "credenciales_invalidas", motivo: "Faltan el App ID o el token", ms: 0 };
    }
    const url =
        `${env.cedulaApiBaseUrl}?app_id=${encodeURIComponent(cred.appId)}` +
        `&token=${encodeURIComponent(cred.token)}&nacionalidad=V&cedula=1`;
    let respuesta: any;
    try {
        respuesta = await getJson(url);
    } catch (err) {
        return {
            resultado: "no_responde",
            motivo: err instanceof Error ? err.message : "error de red",
            ms: Date.now() - inicio,
        };
    }
    const ms = Date.now() - inicio;
    if (!respuesta) {
        return { resultado: "error", motivo: "respuesta vacía", ms };
    }
    if (respuesta.error === true) {
        const motivo = String(respuesta.error_str ?? "error desconocido");
        if (motivo === "RECORD_NOT_FOUND") return { resultado: "funciona", motivo: null, ms };
        if (ERRORES_DE_CREDENCIALES.test(motivo)) return { resultado: "credenciales_invalidas", motivo, ms };
        return { resultado: "error", motivo, ms };
    }
    return { resultado: "funciona", motivo: null, ms };
}
