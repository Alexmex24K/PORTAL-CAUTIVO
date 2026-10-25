import { pool } from "../db/pool";
import { BYTES_UMBRAL_NAVEGO } from "./clientSessionService";
import { getSessionDurationSeconds } from "./settingsService";
import { getActiveSessionsCount } from "./statsService";
import { resumenCortes } from "./proveedorService";
import { carruselActivo } from "./promoService";

// ---------------------------------------------------------------------------
// Los ocho indicadores del panel de Estadísticas
// ---------------------------------------------------------------------------
//
// POR QUÉ LA ZONA HORARIA APARECE EN CASI TODAS LAS CONSULTAS
//
// El contenedor de Postgres corre en UTC y su medianoche cae a las 20:00 de
// Venezuela. Un `::date` o un `EXTRACT(HOUR ...)` a secas partiría los días
// cuatro horas antes de tiempo: las conexiones de las 8 de la noche contarían
// como del día siguiente, y la hora pico saldría corrida. Por eso todo lo que
// agrupa por día o por hora lleva `AT TIME ZONE ZONA` explícito.
//
// Los extremos del rango (desde/hasta) se calculan en Node, que sí corre en
// hora de Venezuela, igual que hace inicioDeHoy() en clientSessionService.
const ZONA = "America/Caracas";

// Cuántos días mira el panel cuando no se pide otra cosa. Dos semanas es lo
// que también conservan los respaldos, así que las dos pantallas hablan del
// mismo período.
const DIAS_POR_DEFECTO = 14;

export interface Estadisticas {
    desde: string;
    // OJO: `hasta` es el corte EXCLUSIVO (la medianoche siguiente al último
    // día, o el instante actual). No sirve para rotular la pantalla: al pedir
    // "del 5 al 10" vale 11. Para mostrar están desdeDia/hastaDia, que son los
    // días realmente incluidos, ya recortados contra hoy.
    hasta: string;
    desdeDia: string;
    hastaDia: string;
    dias: number;

    // El período anterior de la misma duración, para comparar las cifras de
    // arriba ("▲ 12% contra los 14 días anteriores"). null en "Todo", que no
    // tiene un antes con qué comparar, o si el anterior cae antes del primer
    // dato que existe.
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

    // 1. Cuánta gente navega a la vez.
    concurrencia: {
        ahora: number;
        pico: number;
        picoCuando: string | null;
        promedio: number;
        porHoraDelDia: Array<{ hora: number; promedio: number; pico: number }>;
    };

    // 2. Cuántos datos se consumen y a qué hora.
    consumo: {
        totalGb: number;
        promedioPorSesionMb: number;
        horaPico: number | null;
        porHoraDelDia: Array<{ hora: number; gb: number }>;
    };

    // 3. Gente nueva: cédulas que nunca antes se habían registrado.
    registros: {
        total: number;
        promedioDiario: number;
        porDia: Array<{ dia: string; nuevos: number }>;
    };

    // 4. Cuánto tiempo de navegación junta cada persona en un día.
    tiempoDeNavegacion: {
        otorgadoMin: number;
        duracionRealMin: number;
        promedioDiarioMin: number;
        diasPersona: number;
        sinLimite: number;
        porTramo: Array<{ tramo: string; dias: number }>;
    };

    // 3 bis. Cuántas personas (cédulas) navegaron de verdad en el período.
    navegaron: {
        personas: number;
        conectadas: number;
        porcentaje: number;
    };

    // 3 ter. Personas que ya habían venido otro día.
    recurrentes: {
        personas: number;
        recurrentes: number;
        porcentaje: number;
    };

    // 5. Los que se conectan pero no llegan a navegar (por PERSONAS desde la
    // 1.11.0: antes eran sesiones).
    friccion: {
        personas: number;
        sinNavegar: number;
        porcentaje: number;
    };

    // 6. Hora pico de conexiones, de las muestras de la red cada 5 minutos.
    // Cada serie: conectados con sesión, sin sesión y todos.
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

    // 9. La publicidad del portal: cuántas veces se mostró y cuántas completa.
    publicidad: {
        medidoDesde: string | null;
        mostradas: number;
        completas: number;
        porcentajeCompletas: number;
        personas: number;
        segundosPromedio: number;
        // id: la publicidad del carrusel (1.35.0); null en vistas de antes que
        // no se pudieron enlazar.
        archivos: Array<{ id: string | null; archivo: string; tipo: string; mostradas: number; completas: number; vigente: boolean }>;
    };

    // 10. Cortes del proveedor de internet (desde la 1.13.0, proveedorService).
    proveedor: {
        cantidad: number;
        minutos: number;
        masLargoMin: number;
        enCurso: boolean;
        ultimos: Array<{ inicio: string; fin: string | null; minutos: number; motivo: string }>;
    };

    // 7. Si las copias de seguridad se están haciendo.
    respaldos: {
        diasConRespaldo: number;
        diasEsperados: number;
        porcentaje: number;
        ultimo: string | null;
        fallos: number;
    };

    // 8. Quién vuelve a entrar una y otra vez.
    reconexiones: {
        sesiones: number;
        expulsados: number;
        promedioPorPersona: number;
        top: Array<{ cedula: string; nombre: string | null; veces: number }>;
    };
}

// Medianoche local de hace `dias - 1` días: con dias=14 el rango arranca en la
// medianoche de hace 13 días y llega hasta ahora, o sea 14 días contando hoy.
function inicioDelRango(dias: number): Date {
    const ahora = new Date();
    const inicio = new Date(ahora.getFullYear(), ahora.getMonth(), ahora.getDate());
    inicio.setDate(inicio.getDate() - (dias - 1));
    return inicio;
}

// Qué período se está mirando. O bien los últimos N días, o bien un rango de
// fechas elegido a mano en el panel (las dos puntas incluidas).
export interface RangoPedido {
    dias?: number;
    desde?: string;
    hasta?: string;
    // "Todo": desde que hay datos hasta ahora. No lleva fechas porque el
    // comienzo lo decide la base, no quien pregunta.
    todo?: boolean;
}

// Se avisa con un mensaje entendible en vez de dejar que una fecha rara
// termine en una consulta vacía sin explicación.
export class RangoInvalido extends Error {}

const FORMATO_FECHA = /^\d{4}-\d{2}-\d{2}$/;

// Tope del rango. No es capricho: la consulta de concurrencia arma una fila por
// HORA del período, así que un rango largo multiplica el trabajo. Un año es más
// de lo que nadie mira de una sentada y deja el peor caso acotado.
const DIAS_MAXIMOS = 366;

// Convierte "YYYY-MM-DD" en la medianoche LOCAL de ese día. Se construye con
// los números sueltos y no con Date.parse() porque un "2026-09-05" pelado lo
// interpreta como UTC y en Venezuela caería a las 20:00 del día anterior.
function medianocheLocal(texto: string): Date {
    const [y, m, d] = texto.split("-").map(Number);
    const fecha = new Date(y, m - 1, d);
    if (Number.isNaN(fecha.getTime())) throw new RangoInvalido("La fecha no es válida");
    return fecha;
}

// Resuelve el período a las dos puntas que usan todas las consultas: `desde`
// inclusive y `hasta` EXCLUSIVO. El final exclusivo es lo que hace que el
// último día entre completo sin tener que sumarle 23:59:59 en cada consulta.
function resolverRango(pedido: RangoPedido): { desde: Date; hasta: Date; dias: number } {
    const ahora = new Date();

    if (pedido.desde || pedido.hasta) {
        if (!pedido.desde || !pedido.hasta) {
            throw new RangoInvalido("Hay que indicar las dos fechas del rango");
        }
        if (!FORMATO_FECHA.test(pedido.desde) || !FORMATO_FECHA.test(pedido.hasta)) {
            throw new RangoInvalido("Las fechas deben tener el formato AAAA-MM-DD");
        }

        const desde = medianocheLocal(pedido.desde);
        const ultimoDia = medianocheLocal(pedido.hasta);
        if (ultimoDia < desde) {
            throw new RangoInvalido("La fecha de inicio no puede ser posterior a la de fin");
        }

        const dias = diasEntre(pedido.desde, pedido.hasta) + 1;
        if (dias > DIAS_MAXIMOS) {
            throw new RangoInvalido(`El rango no puede pasar de ${DIAS_MAXIMOS} días`);
        }

        const finExclusivo = new Date(ultimoDia);
        finExclusivo.setDate(finExclusivo.getDate() + 1);

        // Si el rango llega a hoy o más allá, se corta en este instante. Y los
        // días se recuentan sobre lo que de verdad quedó dentro: si alguien
        // pide "todo septiembre" un día 19, dibujar los once días que faltan
        // como barras en cero se leería como que nadie se registró, cuando en
        // realidad todavía no pasaron.
        if (finExclusivo > ahora) {
            const ultimoTranscurrido = diaLocal(new Date(ahora.getTime()));
            return {
                desde,
                hasta: ahora,
                dias: Math.max(1, diasEntre(pedido.desde, ultimoTranscurrido) + 1),
            };
        }

        return { desde, hasta: finExclusivo, dias };
    }

    const dias = Math.max(1, Math.min(DIAS_MAXIMOS, Math.floor(pedido.dias ?? DIAS_POR_DEFECTO)));
    return { desde: inicioDelRango(dias), hasta: ahora, dias };
}

// "Todo": arranca en el primer dato que existe. Se miran las dos puntas
// posibles —la primera conexión y el primer registro— porque no tienen por qué
// coincidir: un respaldo restaurado trae clientes sin su historial, así que el
// cliente más viejo puede ser anterior a la sesión más vieja.
//
// El tope de días NO se aplica acá: el período no lo eligió nadie, salió de los
// datos, y recortarlo daría un "Todo" que no es todo.
async function rangoDeTodo(): Promise<{ desde: Date; hasta: Date; dias: number }> {
    const { rows } = await pool.query<{ primera: Date | null }>(
        `SELECT LEAST(
                    (SELECT min(started_at) FROM wifi_sessions),
                    (SELECT min(created_at) FROM wifi_clients)
                ) AS primera`
    );

    const ahora = new Date();
    const primera = rows[0]?.primera ?? null;
    // Sin datos todavía, "Todo" es hoy: cualquier otra cosa dibujaría un
    // gráfico lleno de días vacíos que nunca existieron.
    if (!primera) return { desde: inicioDelRango(1), hasta: ahora, dias: 1 };

    const inicio = new Date(primera);
    const desde = new Date(inicio.getFullYear(), inicio.getMonth(), inicio.getDate());
    return { desde, hasta: ahora, dias: diasEntre(diaLocal(desde), diaLocal(ahora)) + 1 };
}

function redondear(valor: number, decimales = 1): number {
    const f = 10 ** decimales;
    return Math.round(valor * f) / f;
}

// El día local en texto (YYYY-MM-DD). getFullYear/getMonth/getDate dan la hora
// de Venezuela porque el proceso corre en esa zona.
function diaLocal(fecha: Date): string {
    const m = String(fecha.getMonth() + 1).padStart(2, "0");
    const d = String(fecha.getDate()).padStart(2, "0");
    return `${fecha.getFullYear()}-${m}-${d}`;
}

// Días de calendario entre dos "YYYY-MM-DD". Se arman a mediodía para que un
// cambio de horario de verano no corra el resultado un día.
function diasEntre(desde: string, hasta: string): number {
    const a = new Date(`${desde}T12:00:00`);
    const b = new Date(`${hasta}T12:00:00`);
    return Math.round((b.getTime() - a.getTime()) / 86_400_000);
}

// -- 1. Concurrencia -------------------------------------------------------
//
// Una sesión "ocupa" una hora si estuvo viva en algún momento de esa hora: su
// intervalo va de started_at a cuando terminó (ended_at) o, si sigue abierta,
// a la última vez que se la vio en la red (visto_at). Contar así sobreestima un
// poco —alguien que estuvo dos minutos cuenta igual que quien estuvo la hora
// entera— pero es la aproximación honesta si lo que se quiere saber es cuántos
// equipos tuvo que aguantar el AP en el peor momento, que es para lo que sirve
// este número al dimensionar la red.
async function concurrencia(desde: Date, hasta: Date, ahora: number): Promise<Estadisticas["concurrencia"]> {
    const { rows } = await pool.query<{ h: Date; activos: number }>(
        `WITH horas AS (
             SELECT generate_series($1::timestamptz, $2::timestamptz, '1 hour') AS h
         )
         SELECT horas.h,
                count(s.id)::int AS activos
         FROM horas
         LEFT JOIN wifi_sessions s
                ON s.started_at < horas.h + interval '1 hour'
               AND COALESCE(s.ended_at, s.visto_at) >= horas.h
         GROUP BY horas.h
         ORDER BY horas.h`,
        [desde, hasta]
    );

    if (rows.length === 0) {
        return { ahora, pico: 0, picoCuando: null, promedio: 0, porHoraDelDia: [] };
    }

    let pico = 0;
    let picoCuando: string | null = null;
    let suma = 0;

    // Acumulador por hora del día (0..23) para el perfil "un día promedio".
    const porHora = Array.from({ length: 24 }, () => ({ suma: 0, dias: 0, pico: 0 }));

    for (const fila of rows) {
        suma += fila.activos;
        if (fila.activos > pico) {
            pico = fila.activos;
            picoCuando = fila.h.toISOString();
        }
        // getHours() da la hora local porque el proceso corre en Venezuela.
        const hora = fila.h.getHours();
        porHora[hora].suma += fila.activos;
        porHora[hora].dias += 1;
        if (fila.activos > porHora[hora].pico) porHora[hora].pico = fila.activos;
    }

    // Se redondea a entero, no a un decimal como el resto de los promedios: un
    // equipo es una unidad discreta y "9.6 equipos" no significa nada para
    // quien lo lee, aunque la cuenta matemática sea correcta.
    return {
        ahora,
        pico,
        picoCuando,
        promedio: Math.round(suma / rows.length),
        porHoraDelDia: porHora.map((h, hora) => ({
            hora,
            promedio: h.dias > 0 ? Math.round(h.suma / h.dias) : 0,
            pico: h.pico,
        })),
    };
}

// -- 2. Consumo ------------------------------------------------------------
//
// consumo_bytes es el acumulado de toda la sesión, no un caudal por hora, así
// que se le atribuye a la hora en que la sesión EMPEZÓ. Para la pregunta que
// importa —a qué hora del día se mueve más tráfico— alcanza, porque la mayoría
// de las sesiones duran menos que la franja. Queda anotado para que nadie lo
// lea como "megas transferidos exactamente en esa hora".
async function consumo(desde: Date, hasta: Date): Promise<Estadisticas["consumo"]> {
    const { rows } = await pool.query<{ hora: number; bytes: string; sesiones: number }>(
        `SELECT EXTRACT(HOUR FROM s.started_at AT TIME ZONE $3)::int AS hora,
                COALESCE(SUM(s.consumo_bytes), 0)::text                AS bytes,
                count(*)::int                                          AS sesiones
         FROM wifi_sessions s
         WHERE s.started_at >= $1 AND s.started_at < $2
         GROUP BY 1
         ORDER BY 1`,
        [desde, hasta, ZONA]
    );

    const porHora = Array.from({ length: 24 }, (_, hora) => ({ hora, gb: 0 }));
    let totalBytes = 0;
    let totalSesiones = 0;
    let horaPico: number | null = null;
    let bytesPico = 0;

    for (const fila of rows) {
        const bytes = Number(fila.bytes);
        totalBytes += bytes;
        totalSesiones += fila.sesiones;
        porHora[fila.hora].gb = redondear(bytes / 1024 ** 3, 2);
        if (bytes > bytesPico) {
            bytesPico = bytes;
            horaPico = fila.hora;
        }
    }

    return {
        totalGb: redondear(totalBytes / 1024 ** 3, 2),
        promedioPorSesionMb: totalSesiones > 0 ? redondear(totalBytes / totalSesiones / 1024 ** 2) : 0,
        horaPico,
        porHoraDelDia: porHora,
    };
}

// -- 3. Clientes nuevos ----------------------------------------------------
//
// "Nuevo" es una CÉDULA que nunca antes se había registrado, y se cuenta el
// día de su PRIMERA aparición en todo el historial.
//
// Antes se contaban las filas de wifi_clients creadas en el período. Pero
// cuando un cliente se borra (a mano o con "Purgar"), su fila desaparece, y si
// vuelve a conectarse se crea otra con la fecha de ese día: contaba como nuevo
// alguien que ya venía desde antes. Medido en el servidor el 01-10-2026: 161
// de 1327 clientes tenían registros anteriores a su fila actual.
//
// Por eso la primera aparición sale de dos lugares: la fila del cliente y la
// auditoría (cada registro, reconexión, borrado o edición deja la cédula en
// metadata). La auditoría sobrevive al borrado del cliente, así que guarda la
// fecha de verdad.
//
// Se rellenan los días sin registros: un hueco en el gráfico tiene que leerse
// como "ese día no se registró nadie" y no como "ese día no existe".
async function registros(desde: Date, hasta: Date, dias: number): Promise<Estadisticas["registros"]> {
    const { rows } = await pool.query<{ dia: string; nuevos: number }>(
        `WITH apariciones AS (
             SELECT cedula, created_at AS cuando FROM wifi_clients
             UNION ALL
             SELECT metadata->>'cedula', created_at FROM audit_log
              WHERE metadata ? 'cedula' AND metadata->>'cedula' <> ''
         ), primeras AS (
             SELECT cedula, min(cuando) AS primera
               FROM apariciones
              GROUP BY cedula
         )
         SELECT to_char(primera AT TIME ZONE $3, 'YYYY-MM-DD') AS dia,
                count(*)::int                                   AS nuevos
           FROM primeras
          WHERE primera >= $1 AND primera < $2
          GROUP BY 1
          ORDER BY 1`,
        [desde, hasta, ZONA]
    );

    const conteo = new Map(rows.map((r) => [r.dia, r.nuevos]));
    const porDia: Array<{ dia: string; nuevos: number }> = [];
    let total = 0;

    for (let i = 0; i < dias; i++) {
        const d = new Date(desde);
        d.setDate(d.getDate() + i);
        const clave = diaLocal(d);
        const nuevos = conteo.get(clave) ?? 0;
        total += nuevos;
        porDia.push({ dia: clave, nuevos });
    }

    return { total, promedioDiario: redondear(total / dias), porDia };
}

// -- 4. Tiempo de navegación por persona -----------------------------------
//
// POR QUÉ ESTO NO MIDE "CUÁNTO DURA UNA SESIÓN".
//
// Antes lo medía, repartido en cuatro tramos fijos (hasta 15 min, 15 a 30, 30
// a 60, más de 1 h). Estaba mal de origen: una sesión NO se cierra cuando la
// persona se va, se cierra cuando se le acaba el reloj. Comprobado sobre los
// datos reales: de todas las sesiones con límite, la más corta duró 30,0
// minutos, la más larga 31,9 y el promedio 30,0 — o sea, exactamente lo
// configurado, siempre. La duración es una CONSTANTE, no una distribución:
// los dos primeros tramos eran imposibles de llenar y los otros dos sólo
// decían "todos" y "los ilimitados".
//
// Lo que sí varía, y es lo que hay que saber para decidir si 30 minutos
// alcanzan, es cuánto junta cada persona EN UN DÍA volviendo a entrar. Por eso
// se agrupa por persona y día, y los tramos son cuántas veces tuvo que pasar
// por el portal. Los tramos salen del número de sesiones y no de minutos
// sueltos, así que siguen teniendo sentido si mañana se cambia la duración.
//
// Las sesiones sin vencimiento quedan aparte: no tienen reloj que agotar y
// estirarían el promedio sin representar a nadie.
async function tiempoDeNavegacion(
    desde: Date,
    hasta: Date,
    otorgadoSeg: number
): Promise<Estadisticas["tiempoDeNavegacion"]> {
    const [porDia, real, ilimitadas] = await Promise.all([
        pool.query<{
            una: number;
            dos: number;
            tres_cuatro: number;
            cinco_mas: number;
            dias_persona: number;
            minutos_prom: number | null;
        }>(
            `WITH por_dia AS (
                 SELECT s.client_id,
                        (s.started_at AT TIME ZONE $3)::date AS dia,
                        count(*)                             AS sesiones,
                        SUM(EXTRACT(EPOCH FROM (COALESCE(s.ended_at, s.expires_at) - s.started_at)) / 60)
                                                             AS minutos
                 FROM wifi_sessions s
                 WHERE s.started_at >= $1 AND s.started_at < $2 AND NOT s.sin_vencimiento
                 GROUP BY 1, 2
             )
             SELECT count(*) FILTER (WHERE sesiones = 1)::int             AS una,
                    count(*) FILTER (WHERE sesiones = 2)::int             AS dos,
                    count(*) FILTER (WHERE sesiones BETWEEN 3 AND 4)::int AS tres_cuatro,
                    count(*) FILTER (WHERE sesiones >= 5)::int            AS cinco_mas,
                    count(*)::int                                         AS dias_persona,
                    AVG(minutos)::float                                   AS minutos_prom
             FROM por_dia`,
            [desde, hasta, ZONA]
        ),
        // Cuánto dura de verdad una sesión con límite. Se muestra como dato
        // suelto —no como tramos— justamente porque no varía.
        pool.query<{ mediana_seg: number | null }>(
            `SELECT PERCENTILE_CONT(0.5) WITHIN GROUP (
                        ORDER BY EXTRACT(EPOCH FROM (ended_at - started_at))
                    )::float AS mediana_seg
             FROM wifi_sessions
             WHERE started_at >= $1 AND started_at < $2
               AND ended_at IS NOT NULL AND NOT sin_vencimiento`,
            [desde, hasta]
        ),
        pool.query<{ n: number }>(
            `SELECT count(*)::int AS n
             FROM wifi_sessions
             WHERE started_at >= $1 AND started_at < $2 AND sin_vencimiento`,
            [desde, hasta]
        ),
    ]);

    const d = porDia.rows[0];
    return {
        otorgadoMin: Math.round(otorgadoSeg / 60),
        duracionRealMin: redondear((real.rows[0]?.mediana_seg ?? 0) / 60),
        promedioDiarioMin: redondear(d?.minutos_prom ?? 0),
        diasPersona: d?.dias_persona ?? 0,
        sinLimite: ilimitadas.rows[0]?.n ?? 0,
        porTramo: [
            { tramo: "1 sesión", dias: d?.una ?? 0 },
            { tramo: "2 sesiones", dias: d?.dos ?? 0 },
            { tramo: "3 o 4 sesiones", dias: d?.tres_cuatro ?? 0 },
            { tramo: "5 o más", dias: d?.cinco_mas ?? 0 },
        ],
    };
}

// -- 5. Fricción -----------------------------------------------------------
//
// No existe un registro de "intentó entrar y no pudo": el portal no anota los
// intentos fallidos. Lo que sí se puede medir, y responde a la misma pregunta,
// es cuántos consiguieron sesión pero nunca llegaron a navegar. Se usa el mismo
// corte de 512 KB que ya usa "Histórico de conexiones" para separar "se
// conectó" de "navegó", para que las dos pantallas no se contradigan.
async function friccion(desde: Date, hasta: Date): Promise<Estadisticas["friccion"]> {
    // Una persona "no navegó" si NINGUNA de sus sesiones del período pasó el
    // umbral: alguien que entró dos veces y navegó en una sí navegó.
    const { rows } = await pool.query<{ personas: number; sin_navegar: number }>(
        `SELECT count(*)::int                                AS personas,
                count(*) FILTER (WHERE maximo <= $3)::int    AS sin_navegar
           FROM (SELECT client_id, max(consumo_bytes) AS maximo
                   FROM wifi_sessions
                  WHERE started_at >= $1 AND started_at < $2
                  GROUP BY client_id) p`,
        [desde, hasta, BYTES_UMBRAL_NAVEGO]
    );

    const f = rows[0];
    const personas = f?.personas ?? 0;
    const sinNavegar = f?.sin_navegar ?? 0;
    return {
        personas,
        sinNavegar,
        porcentaje: personas > 0 ? redondear((sinNavegar / personas) * 100) : 0,
    };
}

// -- 3 bis. Clientes que navegaron -----------------------------------------
//
// Personas (cédulas) que en el período tuvieron al menos una sesión en la que
// navegaron de verdad: consumo por encima del umbral, igual que "Se conectan
// pero no navegan". Se cuenta cada persona una vez, aunque haya entrado diez
// veces o con dos teléfonos.
async function navegaron(desde: Date, hasta: Date): Promise<Estadisticas["navegaron"]> {
    const { rows } = await pool.query<{ personas: number; conectadas: number }>(
        `SELECT count(DISTINCT client_id) FILTER (WHERE consumo_bytes > $3)::int AS personas,
                count(DISTINCT client_id)::int                                   AS conectadas
           FROM wifi_sessions
          WHERE started_at >= $1 AND started_at < $2`,
        [desde, hasta, BYTES_UMBRAL_NAVEGO]
    );
    const personas = rows[0]?.personas ?? 0;
    const conectadas = rows[0]?.conectadas ?? 0;
    return {
        personas,
        conectadas,
        porcentaje: conectadas > 0 ? redondear((personas / conectadas) * 100) : 0,
    };
}

// -- 3 ter. Clientes recurrentes -------------------------------------------
//
// Personas (cédulas) que vinieron en el período y ya habían venido OTRO DÍA:
// su primera aparición en todo el historial —la misma que usa "Clientes
// nuevos", más sus sesiones— es de un día anterior a su última visita del
// período. Así cuenta tanto quien venía de antes como quien vino dos días
// distintos dentro del período, y no cuenta a quien entró varias veces en el
// mismo día.
async function recurrentes(desde: Date, hasta: Date): Promise<Estadisticas["recurrentes"]> {
    const { rows } = await pool.query<{ personas: number; recurrentes: number }>(
        `WITH apariciones AS (
             SELECT cedula, created_at AS cuando FROM wifi_clients
             UNION ALL
             SELECT metadata->>'cedula', created_at FROM audit_log
              WHERE metadata ? 'cedula' AND metadata->>'cedula' <> ''
             UNION ALL
             SELECT c.cedula, s.started_at FROM wifi_sessions s JOIN wifi_clients c ON c.id = s.client_id
         ), primeras AS (
             SELECT cedula, min(cuando) AS primera FROM apariciones GROUP BY cedula
         ), visitas AS (
             SELECT c.cedula, max((s.started_at AT TIME ZONE $3)::date) AS ultimo_dia
               FROM wifi_sessions s JOIN wifi_clients c ON c.id = s.client_id
              WHERE s.started_at >= $1 AND s.started_at < $2
              GROUP BY c.cedula
         )
         SELECT count(*)::int AS personas,
                count(*) FILTER (WHERE (p.primera AT TIME ZONE $3)::date < v.ultimo_dia)::int AS recurrentes
           FROM visitas v JOIN primeras p USING (cedula)`,
        [desde, hasta, ZONA]
    );
    const personas = rows[0]?.personas ?? 0;
    const rec = rows[0]?.recurrentes ?? 0;
    return { personas, recurrentes: rec, porcentaje: personas > 0 ? redondear((rec / personas) * 100) : 0 };
}

// -- 6. Hora pico de conexiones --------------------------------------------
//
// Sale de muestras_red (una cada 5 minutos, desde la versión 1.11.0), porque
// los conectados SIN sesión no quedan en ningún otro lado. Por cada hora del
// día: el promedio de las muestras de esa hora y el máximo visto, para las
// tres series. Antes de la primera muestra no hay nada que mostrar, y la
// pantalla lo dice ("se mide desde…").
async function horaPico(desde: Date, hasta: Date): Promise<Estadisticas["horaPico"]> {
    const [porHora, primera] = await Promise.all([
        pool.query<{
            hora: number;
            con: number;
            sin: number;
            todos: number;
            pcon: number;
            psin: number;
            ptodos: number;
            n: number;
        }>(
            `SELECT EXTRACT(HOUR FROM momento AT TIME ZONE $3)::int AS hora,
                    AVG(navegando)::float AS con, AVG(sin_sesion)::float AS sin, AVG(conectados)::float AS todos,
                    MAX(navegando)::int AS pcon, MAX(sin_sesion)::int AS psin, MAX(conectados)::int AS ptodos,
                    count(*)::int AS n
               FROM muestras_red
              WHERE momento >= $1 AND momento < $2
              GROUP BY 1`,
            [desde, hasta, ZONA]
        ),
        pool.query<{ primera: Date | null }>("SELECT min(momento) AS primera FROM muestras_red"),
    ]);

    const filas = new Map(porHora.rows.map((r) => [r.hora, r]));
    const lista = Array.from({ length: 24 }, (_, hora) => {
        const r = filas.get(hora);
        return {
            hora,
            promedio: { con: redondear(r?.con ?? 0), sin: redondear(r?.sin ?? 0), todos: redondear(r?.todos ?? 0) },
            pico: { con: r?.pcon ?? 0, sin: r?.psin ?? 0, todos: r?.ptodos ?? 0 },
        };
    });
    const mayor = (clave: "con" | "sin" | "todos"): number | null => {
        let mejor: number | null = null;
        let valor = 0;
        for (const h of lista) {
            if (h.promedio[clave] > valor) {
                valor = h.promedio[clave];
                mejor = h.hora;
            }
        }
        return mejor;
    };
    return {
        medidoDesde: primera.rows[0]?.primera ? new Date(primera.rows[0].primera).toISOString() : null,
        muestras: porHora.rows.reduce((suma, r) => suma + r.n, 0),
        porHora: lista,
        horaPico: { con: mayor("con"), sin: mayor("sin"), todos: mayor("todos") },
    };
}

// -- 9. Publicidad vista -----------------------------------------------------
//
// De promo_vistas (desde la versión 1.11.0). Una vista es "completa" si llegó
// al final: el video terminó o se cumplió su tiempo en pantalla. Las que
// quedaron sin cerrar (el teléfono no llegó a avisar) cuentan como mostradas
// y no completas.
async function publicidad(desde: Date, hasta: Date): Promise<Estadisticas["publicidad"]> {
    const [resumen, porArchivo, primera, vigente] = await Promise.all([
        pool.query<{ mostradas: number; completas: number; personas: number; segundos: number | null }>(
            `SELECT count(*)::int                         AS mostradas,
                    count(*) FILTER (WHERE completa)::int AS completas,
                    count(DISTINCT mac_address)::int      AS personas,
                    AVG(segundos_vistos)::float           AS segundos
               FROM promo_vistas
              WHERE mostrada_at >= $1 AND mostrada_at < $2`,
            [desde, hasta]
        ),
        // Por publicidad del carrusel (1.35.0): por id, porque el nombre del
        // archivo cambia al optimizarla. Las vistas viejas sin id, por nombre.
        pool.query<{ id: string | null; archivo: string; tipo: string; mostradas: number; completas: number }>(
            `SELECT promo_archivo_id::text AS id, max(archivo) AS archivo, max(tipo) AS tipo,
                    count(*)::int AS mostradas, count(*) FILTER (WHERE completa)::int AS completas
               FROM promo_vistas
              WHERE mostrada_at >= $1 AND mostrada_at < $2
              GROUP BY promo_archivo_id, CASE WHEN promo_archivo_id IS NULL THEN archivo END
              ORDER BY max(mostrada_at) DESC
              LIMIT 10`,
            [desde, hasta]
        ),
        pool.query<{ primera: Date | null }>("SELECT min(mostrada_at) AS primera FROM promo_vistas"),
        // "Vigente" = está en el aire: el carrusel encendido y ella sin pausar.
        Promise.all([
            carruselActivo(),
            pool.query<{ id: string }>("SELECT id FROM promo_archivos WHERE activo"),
        ]).then(([encendido, r]) => new Set(encendido ? r.rows.map((x) => x.id) : [])),
    ]);
    const r = resumen.rows[0];
    const mostradas = r?.mostradas ?? 0;
    const completas = r?.completas ?? 0;
    return {
        medidoDesde: primera.rows[0]?.primera ? new Date(primera.rows[0].primera).toISOString() : null,
        mostradas,
        completas,
        porcentajeCompletas: mostradas > 0 ? redondear((completas / mostradas) * 100) : 0,
        personas: r?.personas ?? 0,
        segundosPromedio: redondear(r?.segundos ?? 0),
        archivos: porArchivo.rows.map((a) => ({ ...a, vigente: a.id !== null && vigente.has(a.id) })),
    };
}


// -- 7. Respaldos ----------------------------------------------------------
//
// "Días con respaldo" cuenta días distintos con al menos una copia buena.
//
// TODO SE MIDE CONTRA LA COLUMNA `dia`, NO CONTRA `creado_at`.
//
// `dia` es el día LOCAL que la copia respalda; `creado_at` es el instante UTC
// en que se escribió el archivo, y los dos no coinciden: la copia del 14 se
// escribe a las 20:31 de Venezuela, que en UTC ya es el 15. Mezclarlos daba un
// resultado imposible —6 días con respaldo sobre 5 esperados, 120%— porque el
// numerador contaba días locales y el denominador medía horas UTC.
//
// Los días esperados arrancan en la primera copia que existe: si la función se
// activó anteayer, no tiene sentido reprocharle los doce días anteriores.
async function respaldos(desde: Date, hasta: Date, dias: number): Promise<Estadisticas["respaldos"]> {
    const desdeDia = diaLocal(desde);
    // El último día del período, no "hoy": con un rango a medida que termina en
    // el pasado, contar hasta hoy inventaría días que el período no incluye y
    // el porcentaje saldría bajo sin motivo.
    const ultimoDia = diaLocal(new Date(hasta.getTime() - 1));

    const [copias, fallos, primera] = await Promise.all([
        pool.query<{ dias_con_respaldo: number; ultimo: Date | null }>(
            `SELECT count(DISTINCT dia)::int AS dias_con_respaldo,
                    max(creado_at)           AS ultimo
             FROM respaldos_automaticos
             WHERE dia >= $1::date AND dia <= $2::date`,
            [desdeDia, ultimoDia]
        ),
        pool.query<{ n: number }>(
            `SELECT count(*)::int AS n
             FROM audit_log
             WHERE action = 'respaldo_fallido' AND created_at >= $1 AND created_at < $2`,
            [desde, hasta]
        ),
        pool.query<{ primera: string | null }>(
            "SELECT to_char(min(dia), 'YYYY-MM-DD') AS primera FROM respaldos_automaticos"
        ),
    ]);

    const diasConRespaldo = copias.rows[0]?.dias_con_respaldo ?? 0;
    const ultimo = copias.rows[0]?.ultimo ?? null;

    // El arranque es el más tardío entre "cuándo empezó a haber copias" y el
    // comienzo del rango que se está mirando.
    const primeraCopia = primera.rows[0]?.primera ?? null;
    const arranque = primeraCopia && primeraCopia > desdeDia ? primeraCopia : desdeDia;
    const diasEsperados = Math.max(1, Math.min(dias, diasEntre(arranque, ultimoDia) + 1));

    return {
        diasConRespaldo,
        diasEsperados,
        porcentaje: redondear(Math.min(100, (diasConRespaldo / diasEsperados) * 100)),
        ultimo: ultimo ? new Date(ultimo).toISOString() : null,
        fallos: fallos.rows[0]?.n ?? 0,
    };
}

// -- 8. Reconexiones -------------------------------------------------------
//
// Mucha gente entrando muchas veces por día suele querer decir una de dos
// cosas: que el tiempo asignado se queda corto y tienen que volver a pasar por
// el portal, o que alguien está siendo expulsado y reintentando. Por eso van
// juntos el promedio, los expulsados y quiénes encabezan la lista.
async function reconexiones(desde: Date, hasta: Date): Promise<Estadisticas["reconexiones"]> {
    const [resumen, top] = await Promise.all([
        pool.query<{ sesiones: number; expulsados: number; personas: number }>(
            `SELECT count(*)::int                                      AS sesiones,
                    count(*) FILTER (WHERE status = 'kicked')::int     AS expulsados,
                    count(DISTINCT client_id)::int                     AS personas
             FROM wifi_sessions
             WHERE started_at >= $1 AND started_at < $2`,
            [desde, hasta]
        ),
        pool.query<{ cedula: string; nombre_completo: string | null; veces: number }>(
            `SELECT c.cedula, c.nombre_completo, count(*)::int AS veces
             FROM wifi_sessions s
             JOIN wifi_clients c ON c.id = s.client_id
             WHERE s.started_at >= $1 AND s.started_at < $2
             GROUP BY c.cedula, c.nombre_completo
             HAVING count(*) > 1
             ORDER BY veces DESC, c.cedula
             LIMIT 5`,
            [desde, hasta]
        ),
    ]);

    const r = resumen.rows[0];
    const sesiones = r?.sesiones ?? 0;
    const personas = r?.personas ?? 0;

    return {
        sesiones,
        expulsados: r?.expulsados ?? 0,
        promedioPorPersona: personas > 0 ? redondear(sesiones / personas) : 0,
        top: top.rows.map((t) => ({ cedula: t.cedula, nombre: t.nombre_completo, veces: t.veces })),
    };
}

// Las ocho consultas van en paralelo: son independientes entre sí y así la
// pantalla no espera la suma de todas. Si UniFi no responde, el número de
// "ahora" cae a 0 y el resto del panel —que sale de la base— se muestra igual.
export async function obtenerEstadisticas(pedido: RangoPedido = {}): Promise<Estadisticas> {
    const { desde, hasta, dias } = pedido.todo ? await rangoDeTodo() : resolverRango(pedido);

    // "Navegando ahora" es lo mismo que en Dispositivos conectados y en la
    // barra de arriba: conectados al WiFi Y con sesión vigente
    // (getActiveSessionsCount). Así cuadra con el pico del período, que
    // se cuenta por sesiones.
    const conectadosAhora = await getActiveSessionsCount().catch(() => 0);

    // Lo que el sistema le da a cada sesión: es la referencia contra la que se
    // leen los tramos del indicador de tiempo.
    const otorgadoSeg = await getSessionDurationSeconds();

    const [conc, cons, regs, nav, rec, tiempo, fric, pico, resp, recon, promo, cortes] = await Promise.all([
        concurrencia(desde, hasta, conectadosAhora),
        consumo(desde, hasta),
        registros(desde, hasta, dias),
        navegaron(desde, hasta),
        recurrentes(desde, hasta),
        tiempoDeNavegacion(desde, hasta, otorgadoSeg),
        friccion(desde, hasta),
        horaPico(desde, hasta),
        respaldos(desde, hasta, dias),
        reconexiones(desde, hasta),
        publicidad(desde, hasta),
        resumenCortes(desde, hasta),
    ]);

    return {
        desde: desde.toISOString(),
        hasta: hasta.toISOString(),
        desdeDia: diaLocal(desde),
        // Un milisegundo antes del corte: es el último instante que entra, así
        // que su día es el último día incluido.
        hastaDia: diaLocal(new Date(hasta.getTime() - 1)),
        dias,
        concurrencia: conc,
        consumo: cons,
        registros: regs,
        navegaron: nav,
        recurrentes: rec,
        tiempoDeNavegacion: tiempo,
        friccion: fric,
        horaPico: pico,
        respaldos: resp,
        reconexiones: recon,
        publicidad: promo,
        proveedor: cortes,
        comparacion: pedido.todo ? null : await comparacionAnterior(desde, hasta, dias),
    };
}

// Las cifras de arriba, para el período anterior de la misma duración (termina
// justo donde empieza el elegido). Si ese período cae entero antes del primer
// dato, no hay con qué comparar: se devuelve null y la pantalla no muestra
// flechas, en vez de un "▲ 100%" contra la nada.
async function comparacionAnterior(desde: Date, hasta: Date, dias: number): Promise<Estadisticas["comparacion"]> {
    const largo = hasta.getTime() - desde.getTime();
    const antesHasta = new Date(desde);
    const antesDesde = new Date(desde.getTime() - largo);
    const { rows } = await pool.query<{ primera: Date | null }>(
        "SELECT LEAST((SELECT min(started_at) FROM wifi_sessions), (SELECT min(created_at) FROM wifi_clients)) AS primera"
    );
    const primera = rows[0]?.primera ? new Date(rows[0].primera) : null;
    if (!primera || primera >= antesHasta) return null;

    const [regs, rec, nav, cons, conc] = await Promise.all([
        registros(antesDesde, antesHasta, dias),
        recurrentes(antesDesde, antesHasta),
        navegaron(antesDesde, antesHasta),
        consumo(antesDesde, antesHasta),
        concurrencia(antesDesde, antesHasta, 0),
    ]);
    return {
        desdeDia: diaLocal(antesDesde),
        hastaDia: diaLocal(new Date(antesHasta.getTime() - 1)),
        nuevos: regs.total,
        recurrentes: rec.recurrentes,
        personas: nav.conectadas,
        navegaron: nav.personas,
        totalGb: cons.totalGb,
        pico: conc.pico,
    };
}
