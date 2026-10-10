import pino from "pino";
import { env } from "./env";

// QUÉ SE TACHA Y POR QUÉ
//
// pino-http registra las cabeceras completas de cada petición, y ahí viaja
// "Authorization: Bearer <token>". Ese token es la sesión del administrador:
// quien lo copie entra al panel sin contraseña hasta que venza. Quedaba en
// texto plano en los registros del contenedor, que además se leen desde el
// visor de registros y viajan en los ZIP que se exportan.
//
// Se tacha también la cookie, que puede llevar sesión, y el cuerpo de la
// respuesta de login, donde va el token recién emitido.
const CAMPOS_SENSIBLES = [
    "req.headers.authorization",
    "req.headers.cookie",
    "res.headers['set-cookie']",
    "responseBody.token",
    "*.password",
    "*.contrasena",
];

export const logger = pino({
    level: env.logLevel,
    redact: { paths: CAMPOS_SENSIBLES, censor: "[oculto]" },
    transport:
        env.nodeEnv === "development"
            ? { target: "pino-pretty", options: { colorize: true, translateTime: "HH:MM:ss" } }
            : undefined,
});
