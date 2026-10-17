import rateLimit from "express-rate-limit";

// Protege los endpoints públicos del portal cautivo (/api/portal/check,
// /api/portal/register, /api/portal/reconnect) contra abuso/fuerza bruta.
// Es para el local entero, no por teléfono: todos los invitados llegan con la
// misma dirección (ver api_validate en nginx.conf). 15 se quedaba corto en hora
// pico; 120 por minuto, igual que nginx (1.30.3).
export const validateRateLimiter = rateLimit({
    windowMs: 60_000,
    limit: 120,
    standardHeaders: true,
    legacyHeaders: false,
    message: { authorized: false, error: "Demasiados intentos. Intenta de nuevo en un minuto." },
});

// Protege el login de administración
export const loginRateLimiter = rateLimit({
    windowMs: 15 * 60_000,
    limit: 10,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Demasiados intentos de inicio de sesión. Intenta más tarde." },
});

// Límite general de la API. Tiene que dar cabida al dashboard, que consulta
// cuatro endpoints cada 10 segundos (24/min por pestaña abierta) además de las
// acciones que haga el administrador; con 120 se quedaba corto al tener el
// panel abierto un rato o en más de una pestaña. Los endpoints públicos del
// portal tienen su propio límite estricto (validateRateLimiter).
export const generalRateLimiter = rateLimit({
    windowMs: 60_000,
    limit: 600,
    standardHeaders: true,
    legacyHeaders: false,
});
