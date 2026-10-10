import "dotenv/config";

function required(name: string, fallback?: string): string {
    const value = process.env[name] ?? fallback;
    if (value === undefined) {
        throw new Error(`Falta la variable de entorno requerida: ${name}`);
    }
    return value;
}

export const env = {
    nodeEnv: process.env.NODE_ENV ?? "development",
    port: Number(process.env.PORT ?? 4000),
    logLevel: process.env.LOG_LEVEL ?? "info",

    databaseUrl: required("DATABASE_URL"),
    migrationsDir: process.env.MIGRATIONS_DIR ?? "../../../database/migrations",

    redisUrl: required("REDIS_URL"),

    jwtSecret: required("JWT_SECRET"),
    jwtExpiresIn: process.env.JWT_EXPIRES_IN ?? "8h",

    // Duración de la sesión de internet otorgada al registrarse (30 minutos por defecto).
    defaultSessionDurationSeconds: Number(process.env.DEFAULT_SESSION_DURATION_SECONDS ?? 1800),
    // Cuánto debe esperar un cliente ya expulsado antes de poder reconectarse.
    defaultReconnectCooldownSeconds: Number(process.env.DEFAULT_RECONNECT_COOLDOWN_SECONDS ?? 5),
    // Velocidad tope de los invitados en Mbps (0 = sin límite). Se aplica al
    // grupo de usuario de la red de invitados en UniFi, no cliente por cliente.
    defaultDownMbps: Number(process.env.DEFAULT_DOWN_MBPS ?? 20),
    defaultUpMbps: Number(process.env.DEFAULT_UP_MBPS ?? 20),

    corsOrigin: process.env.CORS_ORIGIN ?? "*",

    adminDefaultUsername: process.env.ADMIN_DEFAULT_USERNAME ?? "admin",
    adminDefaultPassword: process.env.ADMIN_DEFAULT_PASSWORD ?? "changeme_admin_password",

    // Integración con el controlador UniFi Network (AP UniFi U7). Si se deja
    // vacío, el portal cautivo sigue registrando al cliente pero no autoriza
    // nada en UniFi todavía (útil para probar sin tener el equipo conectado).
    unifiControllerUrl: process.env.UNIFI_CONTROLLER_URL ?? "",
    // Vacío para un controlador clásico self-hosted (puerto 8443). Poné
    // "/proxy/network" si es una UniFi OS Console (UDM, UDM Pro, Cloud Key
    // Gen2+, etc.) — ver docs/unifi-setup.md.
    unifiApiPrefix: process.env.UNIFI_API_PREFIX ?? "",
    unifiUsername: process.env.UNIFI_USERNAME ?? "",
    unifiPassword: process.env.UNIFI_PASSWORD ?? "",
    unifiSiteName: process.env.UNIFI_SITE_NAME ?? "default",
    unifiAllowSelfSigned: (process.env.UNIFI_ALLOW_SELF_SIGNED ?? "true") === "true",

    // Router MikroTik. Es quien APLICA de verdad el límite de velocidad de los
    // invitados.
    //
    // POR QUÉ NO LO HACE UNIFI. Se midió el 04-09-2026 con tráfico real: el
    // punto de acceso recibe el límite (el controlador reporta
    // `qos_policy_applied: true` y calcula el grupo correcto) pero NO lo
    // cumple, ni de bajada ni de subida. Un invitado con tope de 7 Mbps llegó a
    // 14,10 de bajada y 10,21 de subida. Se probó también asignando el grupo
    // explícitamente a cada cliente en vez de heredarlo de la red: igual. El AP
    // ya está en su última versión de firmware. Por eso el tope pasó a las
    // colas del router, que sí se cumplen.
    //
    // Vacío = no se toca el router. El sistema sigue funcionando y el límite
    // simplemente no se aplica (que es como estaba antes de esto).
    mikrotikUrl: process.env.MIKROTIK_URL ?? "",
    mikrotikUsername: process.env.MIKROTIK_USERNAME ?? "",
    mikrotikPassword: process.env.MIKROTIK_PASSWORD ?? "",
    // La red de los invitados. Se usa como destino de la cola base y como
    // CERCO: el servicio se niega a tocar cualquier cola cuyo destino caiga
    // fuera de acá, para que un error nunca pueda dejar sin internet a la
    // oficina.
    mikrotikRedInvitados: process.env.MIKROTIK_RED_INVITADOS ?? "10.99.0.0/21",

    // Consulta de nombre por cédula (cedula.com.ve). Requiere cuenta registrada
    // (y probablemente de pago) — no es una API gratuita/oficial. Si se deja
    // vacío, el registro sigue funcionando sin completar el nombre.
    cedulaApiBaseUrl: process.env.CEDULA_API_BASE_URL ?? "https://api.cedula.com.ve/api/v1",
    cedulaApiAppId: process.env.CEDULA_API_APP_ID ?? "",
    cedulaApiToken: process.env.CEDULA_API_TOKEN ?? "",
} as const;
