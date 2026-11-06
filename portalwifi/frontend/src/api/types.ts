export interface AuthUser {
    id: string;
    username: string;
    role: "admin" | "viewer";
}

export interface EstadoApiCedula {
    configurada: boolean;
    caida: boolean;
    fallosConsecutivos: number;
    ultimoMotivoFallo: string | null;
    ultimaEjecucion: string | null;
}

// Pestaña "API de cédulas" de Configuración (1.28.0).
export type ResultadoPruebaCedula = "funciona" | "credenciales_invalidas" | "no_responde" | "error";

export interface PruebaCedula {
    resultado: ResultadoPruebaCedula;
    motivo: string | null;
    ms: number;
}

export interface EstadoCedulaApi extends EstadoApiCedula {
    ultimaComprobacion: (PruebaCedula & { at: string }) | null;
    origen: "panel" | "env";
    appId: string;
    // Solo los últimos 4 caracteres: el token completo nunca llega al panel.
    tokenFinal: string;
    pendientes: number;
    pidenNombre: number;
}

export interface EstadoRedWifi {
    semaforo: "rojo" | "amarillo" | "verde";
    // null = el controlador no respondió; no se sabe cómo está el AP.
    apOnline: boolean | null;
    internet: boolean;
    motivo: "ap_caido" | "reiniciando" | "sin_datos" | "sin_internet" | null;
}

export interface StatusResponse {
    active_sessions: number;
    total_registered_clients: number;
    uptime_seconds: number;
    cedula_api?: EstadoApiCedula;
    red_wifi?: EstadoRedWifi;
    // Las luces de la barra superior (1.15.0).
    servicios?: EstadoServicios;
}

export type Luz = "verde" | "naranja" | "rojo" | "gris";

export interface ApResumen {
    mac: string;
    nombre: string;
    modelo: string;
    rol: "principal" | "esclavo";
    estado: EstadoAp;
    estadoTexto: string;
    clientes: number;
    calidad: "buena" | "regular" | "debil" | null;
    senalDbm: number | null;
}

export interface EstadoServicios {
    portal: { luz: Luz; texto: string; detalle: string[]; revisado: string | null };
    aps: { luz: Luz; texto: string; aps: ApResumen[]; esperando: number; revisado: string | null };
    internet: {
        luz: Luz;
        texto: string;
        detalle: {
            estado: "bien" | "dudoso" | "corte" | "sin_datos";
            motivo: "enlace" | "sin_internet" | null;
            desde: string | null;
            interfaz: string | null;
            revisado: string | null;
        };
    };
}

export interface ClientSessionEntry {
    id: string;
    client_id: string;
    mac_address: string;
    ip_address: string | null;
    started_at: string;
    expires_at: string;
    ended_at: string | null;
    status: "active" | "expired" | "kicked";
    created_at: string;
    cedula: string;
    nombre_completo: string | null;
    telefono: string | null;
}

export interface AuditLogEntry {
    id: string;
    action: string;
    actor: string;
    actor_id: string | null;
    ip_address: string | null;
    metadata: Record<string, unknown> | null;
    created_at: string;
}

export interface SettingsResponse {
    session_duration_seconds: number;
    reconnect_cooldown_seconds: number;
    default_down_mbps: number;
    default_up_mbps: number;
    /** Interruptor de la copia de seguridad automática (cada 4 horas). */
    respaldo_automatico_activo: boolean;
    reinicio_ap_nocturno: boolean;
}

/** Una de las cinco comprobaciones que pasa cada copia de seguridad. */
export interface ComprobacionRespaldo {
    etapa: "antes" | "durante" | "despues";
    nombre: string;
    ok: boolean;
    detalle: string;
}

export interface EstadoRespaldos {
    activo: boolean;
    /** Se detuvo sola tras 3 intentos fallidos: no reintenta hasta reactivarla. */
    detenido: boolean;
    motivo: string;
    carpeta: string;
    /** La ruta como se ve desde el equipo, no desde adentro del contenedor. */
    rutaVisible: string;
    ultimo: {
        archivo: string;
        creado_at: string;
        tamano_bytes: number;
        intentos: number;
        comprobaciones: ComprobacionRespaldo[];
    } | null;
    copias: number;
    dias: number;
}

export interface AnchoDeBanda {
    down: number;
    up: number;
}

export interface ClienteConectado {
    mac: string;
    ip: string | null;
    dispositivo: string;
    sistemaOperativo: string | null;
    cedula: string | null;
    nombre: string | null;
    // El nombre lo escribió la persona en el portal (1.28.0): se sombrea en azul.
    nombrePorCliente?: boolean;
    autorizado: boolean;
    señal: number | null;
    consumoMb: number;
    minutosConectado: number;
    // null = no tiene sesión activa nuestra (puede pasar si UniFi lo ve
    // conectado pero nunca pasó por el registro/reconexión del portal).
    segundosRestantes: number | null;
    // true = se le puso "no vence nunca" (0 en el diálogo).
    sesionSinVencimiento: boolean;
    // Lo que estableció el administrador (null = duración del sistema). Es lo
    // que precarga el diálogo, no el tiempo que va quedando.
    minutosAsignados: number | null;
    // Minutos fijos que recibe en cada conexión (null = no tiene tiempo fijo).
    minutosPersistentes: number | null;
    anchoDeBanda: AnchoDeBanda | null;
}

export interface ClienteBloqueado {
    id: string;
    mac_address: string;
    cedula: string | null;
    nombre_completo: string | null;
    telefono: string | null;
    hostname: string | null;
    blocked_until: string | null; // null = de por vida
    created_by: string | null;
    created_at: string;
    // Tiene velocidad o tiempo de sesión propios (se pinta la fila).
    es_exclusivo: boolean;
}

// Un cliente es exclusivo por velocidad propia, por tiempo de sesión propio,
// o por ambos — de ahí que las dos mitades puedan venir en null.
export interface ClienteExclusivo {
    mac_address: string;
    cedula: string | null;
    nombre_completo: string | null;
    telefono: string | null;
    hostname: string | null;
    down_mbps: number | null;
    up_mbps: number | null;
    minutos_asignados: number | null;
    sin_vencimiento: boolean;
    segundosRestantes: number | null;
    // Tiempo fijo que se le aplica en cada conexión (null = no tiene).
    minutos_persistentes: number | null;
    created_by: string | null;
    updated_at: string;
}

// Velocidad y/o tiempo preparados para una persona que todavía no tiene
// ningún dispositivo utilizable. Se aplican solos en su próxima conexión.
export interface ParametroPendiente {
    cedula: string;
    nombre_completo: string | null;
    down_mbps: number | null;
    up_mbps: number | null;
    minutos: number | null;
    created_by: string | null;
    updated_at: string;
    // false = la cédula todavía no está registrada (se preparó de antemano).
    persona_existe: boolean;
}

// Un equipo recordado de una persona. `dispositivo` es el nombre que el propio
// equipo publica en la red ("iPhone de Ana", "Galaxy-A51"); viene en null
// mientras no se lo haya visto conectado, y entonces sólo se muestra la MAC.
export interface EquipoRecordado {
    mac: string;
    dispositivo: string | null;
}

export interface ClienteHistorial {
    // El equipo de su última conexión: es sobre el que actúan los botones de
    // la fila. null = la persona está registrada pero todavía no tiene ningún
    // dispositivo. Pasa con quienes vuelven de un respaldo: el archivo trae a
    // las personas, no su historial de conexiones.
    mac: string | null;
    // Todos los equipos que se le recuerdan, del más reciente al más viejo.
    // Con más de uno, la celda pasa a ser un desplegable — igual que los
    // teléfonos. Se le guardan los últimos 4 por orden de conexión; el más
    // viejo se cae solo cuando aparece uno nuevo.
    macs: EquipoRecordado[];
    cedula: string;
    nombre: string | null;
    nombrePorCliente?: boolean;
    // El ultimo telefono usado.
    telefono: string | null;
    // Todos los que esa cedula registro alguna vez. Con mas de uno, la celda
    // pasa a ser un desplegable.
    telefonos: string[];
    ultimaConexion: string | null;
    estado: "active" | "expired" | "kicked" | null;
    // Solo tienen valor cuando estado === "active"; null en cualquier otro caso.
    segundosRestantes: number | null;
    sesionSinVencimiento: boolean;
    minutosAsignados: number | null;
    minutosPersistentes: number | null;
    anchoDeBanda: AnchoDeBanda | null;
}

// Una fila por PERSONA en el reporte de clientes registrados.
export interface ResumenCliente {
    cedula: string;
    nombre_completo: string | null;
    nombre_por_cliente?: boolean;
    telefono: string | null;
    // null = está registrado pero nunca llegó a conectarse. Pasa con los que
    // vuelven de un respaldo: el archivo trae a las personas, no su historial.
    ultima_conexion: string | null;
    // Sesiones que consumieron 512 KB o menos: se asoció pero no llegó a usar la red.
    veces_conectado: number;
    // Sesiones que superaron ese consumo: realmente navegó.
    veces_navego: number;
    macs: string[];
}

// "info": se quita sola al verla. "grave": queda hasta que el sistema la da
// por solucionada o alguien la marca como solucionada.
export interface Notificacion {
    id: string;
    tipo: string;
    titulo: string;
    mensaje: string;
    gravedad: "info" | "grave";
    created_at: string;
    // Desde la 1.18.0 (nada se borra; cada una tiene su estado).
    estado: "nueva" | "vista" | "reemplazada" | "abierta" | "resuelta";
    categoria: "copias" | "aps" | "internet" | "publicidad" | "sistema";
    // El color (1.19.0): por lo que significa, no por si se vio.
    nivel: NivelNotificacion;
    vista_at: string | null;
    resuelta_at: string | null;
    resuelta_como: "sistema" | "usuario" | null;
    resuelta_por: string | null;
}

export type NivelNotificacion = "grave" | "atencion" | "bien" | "rutina";

// La campanita: los últimos 5 (más las graves abiertas) y qué falta atender.
export interface CampanaDatos {
    notificaciones: Notificacion[];
    sinVer: number;
    abiertas: number;
    nivelPendiente?: NivelNotificacion | null;
}

export interface HistorialNotificaciones {
    notificaciones: Notificacion[];
    hayMas: boolean;
    resumen: { total: number; sinVer: number; abiertas: number; ultimos7: number; graves7: number };
    categorias: Array<{ categoria: Notificacion["categoria"]; total: number }>;
    niveles: Array<{ nivel: NivelNotificacion; total: number }>;
}

// Un ZIP de logs ya depurados. Estos registros ya NO están en el sistema.
export interface ArchivoDeLogs {
    id: string;
    rango: string;
    archivo: string;
    ruta: string;
    periodo_desde: string;
    periodo_hasta: string;
    registros: number;
    bytes: number;
    checksum: string;
    created_at: string;
}

export type TipoPromo = "imagen" | "gif" | "video";

// Carrusel de publicidad (1.35.0): una lista en orden; a cada cliente le toca
// la siguiente.
export interface OptimizacionPromo {
    estado: "optimizando" | "optimizada" | "sin_cambio" | "fallo" | "original" | null;
    detalle: string | null;
    bytesOriginal: number | null;
    bytesFinal: number | null;
    hayOriginal: boolean;
}

export interface PromoArchivo {
    id: string;
    orden: number;
    // false = pausada: sigue en la lista pero no le toca a nadie.
    activo: boolean;
    tipo: TipoPromo;
    url: string;
    actualizadoEn: string;
    actualizadoPor: string | null;
    bucle: boolean;
    // Compresión automática (1.16.0).
    optimizacion: OptimizacionPromo;
}

export interface CarruselResponse {
    // El interruptor general "Mostrar en el portal".
    activo: boolean;
    maximo: number;
    // La que le toca al próximo cliente (null si está apagado o no hay ninguna encendida).
    siguienteId: string | null;
    archivos: PromoArchivo[];
}

export type TipoLog = "admin" | "clientes" | "todo";

export interface EntradaLog {
    id: string;
    fecha: string;
    origen: "admin" | "cliente";
    accion: string;
    actor: string | null;
    detalle: string | null;
    ip: string | null;
}

// Una persona registrada, tal como la muestra el dialogo de edicion.
export interface PersonaRegistrada {
    id: string;
    cedula: string;
    nombre_completo: string | null;
    nombre_por_cliente?: boolean;
    telefonos: string[];
    dispositivos: number;
    // Los equipos que se le recuerdan, del más reciente al más viejo. Se
    // pueden desvincular uno por uno desde el editor.
    equipos: EquipoRecordado[];
}

// Lo que devuelve el servidor tras restaurar un respaldo: cuántas cosas entraron.
export interface ResultadoRestauracion {
    clientes: number;
    telefonos: number;
    anchoDeBanda: number;
    configuracion: number;
    // Equipos cuya velocidad quedó guardada pero todavía no se pudo poner en el
    // router porque no están conectados. Se les aplica sola cuando vuelvan.
    velocidadesPendientes: number;
}

// Una de las revisiones que se le hacen al respaldo antes de entregarlo.
export interface Comprobacion {
    etapa: "antes" | "durante" | "despues";
    nombre: string;
    ok: boolean;
    detalle: string;
}

export interface RespaldoGenerado {
    nombre: string;
    // El archivo ya serializado. Se guarda ESTE texto: es el que se revisó.
    contenido: string;
    // Huella del texto de arriba, byte por byte. Se recalcula en el navegador
    // antes de guardar, para no escribir un archivo que llegó dañado.
    huellaArchivo: string;
    comprobaciones: Comprobacion[];
    resumen: { clientes: number; telefonos: number; anchoDeBanda: number; ajustes: number };
}

// ---------------------------------------------------------------------------
// Estadísticas
// ---------------------------------------------------------------------------
// Los ocho indicadores de la pantalla de Estadísticas. El backend ya entrega
// todo calculado y redondeado (ver estadisticasService): acá no se hace ninguna
// cuenta, sólo se dibuja, para que no haya dos versiones del mismo número.
export interface Estadisticas {
    desde: string;
    // El corte exclusivo. Para rotular la pantalla se usan desdeDia/hastaDia,
    // que son los días realmente incluidos (ver la nota en estadisticasService).
    hasta: string;
    desdeDia: string;
    hastaDia: string;
    dias: number;

    // El período anterior de la misma duración (null en "Todo").
    comparacion: {
        desdeDia: string;
        hastaDia: string;
        nuevos: number;
        recurrentes: number;
        personas: number;
        navegaron: number;
        totalGb: number;
        pico: number;
    } | null;

    concurrencia: {
        ahora: number;
        pico: number;
        picoCuando: string | null;
        promedio: number;
        porHoraDelDia: Array<{ hora: number; promedio: number; pico: number }>;
    };

    consumo: {
        totalGb: number;
        promedioPorSesionMb: number;
        horaPico: number | null;
        porHoraDelDia: Array<{ hora: number; gb: number }>;
    };

    // Cédulas que nunca antes se habían registrado (por su primera aparición).
    registros: {
        total: number;
        promedioDiario: number;
        porDia: Array<{ dia: string; nuevos: number }>;
    };

    // Personas que navegaron de verdad (consumo por encima del umbral).
    navegaron: {
        personas: number;
        conectadas: number;
        porcentaje: number;
    };

    tiempoDeNavegacion: {
        otorgadoMin: number;
        duracionRealMin: number;
        promedioDiarioMin: number;
        diasPersona: number;
        sinLimite: number;
        porTramo: Array<{ tramo: string; dias: number }>;
    };

    // Personas que ya habían venido otro día.
    recurrentes: {
        personas: number;
        recurrentes: number;
        porcentaje: number;
    };

    // Por personas (desde la 1.11.0): las que se conectaron y no navegaron.
    friccion: {
        personas: number;
        sinNavegar: number;
        porcentaje: number;
    };

    // De las muestras de la red cada 5 minutos (desde la 1.11.0).
    horaPico: {
        medidoDesde: string | null;
        muestras: number;
        porHora: Array<{
            hora: number;
            promedio: { con: number; sin: number; todos: number };
            pico: { con: number; sin: number; todos: number };
        }>;
        horaPico: { con: number | null; sin: number | null; todos: number | null };
    };

    // La publicidad del portal (desde la 1.11.0).
    publicidad: {
        medidoDesde: string | null;
        mostradas: number;
        completas: number;
        porcentajeCompletas: number;
        personas: number;
        segundosPromedio: number;
        archivos: Array<{ id: string | null; archivo: string; tipo: string; mostradas: number; completas: number; vigente: boolean }>;
    };

    // Cortes del proveedor de internet (desde la 1.13.0).
    proveedor: {
        cantidad: number;
        minutos: number;
        masLargoMin: number;
        enCurso: boolean;
        ultimos: Array<{ inicio: string; fin: string | null; minutos: number; motivo: string }>;
    };

    respaldos: {
        diasConRespaldo: number;
        diasEsperados: number;
        porcentaje: number;
        ultimo: string | null;
        fallos: number;
    };

    reconexiones: {
        sesiones: number;
        expulsados: number;
        promedioPorPersona: number;
        top: Array<{ cedula: string; nombre: string | null; veces: number }>;
    };
}

// ---- Puntos de acceso y malla (1.14.0) ----

export type EstadoAp =
    | "en_linea"
    | "esperando"
    | "actualizando"
    | "configurando"
    | "adoptando"
    | "sin_conexion"
    | "fallo"
    | "aislado";

export interface ApMalla {
    mac: string;
    nombre: string;
    modelo: string;
    estado: EstadoAp;
    estadoTexto: string;
    rol: "principal" | "esclavo";
    padreMac: string | null;
    padreNombre: string | null;
    senalDbm: number | null;
    calidad: "buena" | "regular" | "debil" | null;
    clientes: number;
    encendidoSeg: number | null;
    ip: string | null;
    firmware: string | null;
    canal5: { canal: number | null; fijo: boolean } | null;
    ubicando: boolean;
}

export interface AltaAp {
    id: string;
    mac: string;
    nombre: string;
    rol: "principal" | "esclavo";
    estado: "en_curso" | "listo" | "fallido";
    detalle: string | null;
    iniciadoAt: string;
    terminadoAt: string | null;
    paso: number;
}

export interface PendienteMalla {
    mac: string;
    modelo: string;
    llegaPor: "cable" | "aire";
    ip: string | null;
    firmware: string | null;
    alta: AltaAp | null;
}

export interface EstadoMalla {
    disponible: boolean;
    aps: ApMalla[];
    pendientes: PendienteMalla[];
    ignorados: Array<{ mac: string; modelo: string | null; presente: boolean }>;
    altas: AltaAp[];
    salud: {
        mallaActiva: boolean | null;
        direccionReporte: "bien" | "mal" | "no_aplica";
        canal5Principal: { mac: string; nombre: string; canal: number | null; fijo: boolean; sinRadar: boolean } | null;
        esclavosConSenalDebil: number;
    };
}

// ---- Módulo Red (1.40.0) ----
export interface ConsumoCliente {
    mac: string;
    ip: string | null;
    dispositivo: string;
    cedula: string | null;
    nombre: string | null;
    nombrePorCliente: boolean;
    ap: string | null;
    señal: number | null;
    bajadaKbps: number;
    subidaKbps: number;
    sesionMb: number;
    minutosConectado: number;
}

export interface ConsumoRed {
    clientes: ConsumoCliente[];
    totales: { equipos: number; bajadaKbps: number; subidaKbps: number };
}

export interface ResumenRed {
    internet: {
        estado: "bien" | "dudoso" | "corte" | "sin_datos";
        motivo: "enlace" | "sin_internet" | null;
        desde: string | null;
        interfaz: string | null;
    };
    cortes: Estadisticas["proveedor"];
}

export interface SaltoTracert {
    n: number;
    direccion: string | null;
    perdida: number;
    mejor: number | null;
    promedio: number | null;
    peor: number | null;
    tono: "verde" | "naranja" | "rojo";
    // 1.43.0: quién es el equipo. Los tracert anteriores no lo traen.
    privada?: boolean;
    nombre?: string | null;
    dueno?: { asn: number; empresa: string; pais: string } | null;
}

export interface ResultadoVelocidad {
    bajadaMbps: number;
    latenciaMs: number | null;
    perdidaPct: number | null;
    usoClientesMbps: number;
    megasDescargados: number;
}

export interface PruebaRed {
    id: string;
    tipo: "velocidad" | "tracert";
    estado: "en_curso" | "listo" | "fallo";
    destino: string | null;
    // Mientras está en curso, el test de velocidad guarda acá en qué paso va.
    resultado: (ResultadoVelocidad & { saltos?: undefined }) | { saltos: SaltoTracert[] } | { fase: string } | null;
    diagnostico: string[];
    creadoPor: string | null;
    creadoEn: string;
    terminadoEn: string | null;
}
