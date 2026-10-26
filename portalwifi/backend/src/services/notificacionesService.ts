import { pool } from "../db/pool";
import { logger } from "../config/logger";

export type Gravedad = "info" | "grave";

export interface Notificacion {
    id: string;
    tipo: string;
    titulo: string;
    mensaje: string;
    gravedad: Gravedad;
    created_at: string;
}

// LA CAMPANITA DEL PANEL
//
// Dos clases de aviso (migración 030):
//
//   info   "pasó esto": se generó una copia, se archivaron logs, el AP se
//          reinició de noche. Se quitan solas en cuanto el administrador abre
//          la campanita y las ve.
//
//   grave  "esto no anda": la copia se detuvo, el AP no volvió. NO se quitan
//          por verlas. Se quitan cuando el sistema comprueba que se solucionó
//          (resolverNotificaciones) o cuando alguien la marca como solucionada
//          en el panel (marcarSolucionada), y queda anotado quién.
//
// Todo el que genera avisos pasa por acá, para que las reglas vivan en un solo
// lugar. La única excepción es la copia fuera del servidor
// (scripts/copia-externa.sh), que corre afuera del backend y escribe en la
// tabla con las mismas reglas.

// Crea un aviso. El anterior del mismo tipo deja de estar vigente: interesa el
// último ("la última copia"), no la lista de todas.
//
// Una "grave" del mismo tipo que sigue abierta NO se reemplaza por otra igual:
// se deja la primera, que dice desde cuándo viene pasando. Sin esto, una falla
// que se repite cada noche quedaría siempre con la fecha de anoche.
export async function crearNotificacion(datos: {
    tipo: string;
    titulo: string;
    mensaje: string;
    gravedad?: Gravedad;
}): Promise<void> {
    const gravedad = datos.gravedad ?? "info";

    if (gravedad === "grave") {
        const { rows } = await pool.query<{ n: string }>(
            "SELECT count(*) AS n FROM notificaciones WHERE tipo = $1 AND vigente AND gravedad = 'grave'",
            [datos.tipo]
        );
        if (Number(rows[0]?.n ?? 0) > 0) return;
    } else {
        await pool.query("UPDATE notificaciones SET vigente = false WHERE tipo = $1 AND gravedad = 'info'", [
            datos.tipo,
        ]);
    }

    await pool.query("INSERT INTO notificaciones (tipo, titulo, mensaje, gravedad) VALUES ($1, $2, $3, $4)", [
        datos.tipo,
        datos.titulo,
        datos.mensaje,
        gravedad,
    ]);
}

// El sistema comprobó que el problema ya no está: cierra las graves de ese
// tipo que seguían abiertas. Devuelve cuántas cerró.
export async function resolverNotificaciones(tipo: string): Promise<number> {
    const { rowCount } = await pool.query(
        `UPDATE notificaciones
            SET vigente = false, resuelta_at = now(), resuelta_como = 'sistema'
          WHERE tipo = $1 AND vigente AND gravedad = 'grave'`,
        [tipo]
    );
    if (rowCount) logger.info({ tipo, cerradas: rowCount }, "Alerta grave resuelta sola: el sistema comprobó que se solucionó");
    return rowCount ?? 0;
}

// ¿Hay una grave abierta de este tipo?
export async function hayGraveAbierta(tipo: string): Promise<boolean> {
    const { rows } = await pool.query<{ n: string }>(
        "SELECT count(*) AS n FROM notificaciones WHERE tipo = $1 AND vigente AND gravedad = 'grave'",
        [tipo]
    );
    return Number(rows[0]?.n ?? 0) > 0;
}

// Lo que muestra la campanita: las graves abiertas y las info sin ver. Las
// graves primero: son las que hay que atender.
export async function listarNotificacionesVigentes(): Promise<Notificacion[]> {
    const { rows } = await pool.query<Notificacion>(
        `SELECT id, tipo, titulo, mensaje, gravedad, created_at
           FROM notificaciones
          WHERE vigente = true
            AND (gravedad = 'grave' OR vista_at IS NULL)
          ORDER BY (gravedad = 'grave') DESC, created_at DESC`
    );
    return rows;
}

// El administrador abrió la campanita: las "info" que vio dejan de mostrarse.
// Las graves no se tocan aunque vengan en la lista: verlas no las soluciona.
export async function marcarVistas(ids: string[]): Promise<number> {
    if (ids.length === 0) return 0;
    const { rowCount } = await pool.query(
        `UPDATE notificaciones
            SET vista_at = now(), vigente = false
          WHERE id = ANY($1::uuid[]) AND gravedad = 'info' AND vigente`,
        [ids]
    );
    return rowCount ?? 0;
}

// Alguien la marcó como solucionada desde el panel. Devuelve la notificación
// cerrada, o null si no existía o ya estaba cerrada.
export async function marcarSolucionada(id: string, usuario: string | null): Promise<Notificacion | null> {
    const { rows } = await pool.query<Notificacion>(
        `UPDATE notificaciones
            SET vigente = false, resuelta_at = now(), resuelta_como = 'usuario', resuelta_por = $2
          WHERE id = $1 AND vigente AND gravedad = 'grave'
          RETURNING id, tipo, titulo, mensaje, gravedad, created_at`,
        [id, usuario]
    );
    return rows[0] ?? null;
}

// ---------------------------------------------------------------------------
// Historial y campanita (1.18.0)
// ---------------------------------------------------------------------------
//
// Nada se borra: cada aviso queda en la tabla para siempre, con su estado.
// La campanita muestra los últimos 5 (más las graves abiertas, siempre
// arriba) aunque ya se hayan visto; verla sólo apaga el número. El historial
// completo está en el menú lateral → Notificaciones.

export type EstadoNotificacion = "nueva" | "vista" | "reemplazada" | "abierta" | "resuelta";
export type CategoriaNotificacion = "copias" | "aps" | "internet" | "publicidad" | "sistema";
export type NivelNotificacion = "grave" | "atencion" | "bien" | "rutina";

export interface NotificacionDetalle extends Notificacion {
    estado: EstadoNotificacion;
    categoria: CategoriaNotificacion;
    nivel: NivelNotificacion;
    vista_at: string | null;
    resuelta_at: string | null;
    resuelta_como: "sistema" | "usuario" | null;
    resuelta_por: string | null;
}

const ESTADO_SQL = `CASE
    WHEN gravedad = 'grave' AND vigente THEN 'abierta'
    WHEN gravedad = 'grave' THEN 'resuelta'
    WHEN vista_at IS NULL AND vigente THEN 'nueva'
    WHEN vista_at IS NULL THEN 'reemplazada'
    ELSE 'vista' END`;

const CATEGORIA_SQL = `CASE
    WHEN tipo LIKE 'respaldo%' OR tipo LIKE 'copia%' THEN 'copias'
    WHEN tipo LIKE 'ap!_%' ESCAPE '!' OR tipo LIKE 'direccion%' OR tipo LIKE 'malla%' THEN 'aps'
    WHEN tipo LIKE 'proveedor%' THEN 'internet'
    WHEN tipo LIKE 'promo%' THEN 'publicidad'
    ELSE 'sistema' END`;

// NIVEL (1.19.0): el color de cada aviso, por lo que significa, no por si se
// vio. Se calcula del tipo con una tabla fija, así que las notificaciones
// viejas también lo tienen.
//   grave     algo dejó de andar y afecta a los clientes (rojo)
//   atencion  no está caído, pero conviene mirarlo (naranja)
//   bien      algo se arregló o salió bien (verde)
//   rutina    pasa siempre y no pide nada: copias, logs (gris)
// Los parpadeos viejos se reconocen por el título: hasta la 1.18.0 usaban el
// tipo proveedor_volvio.
const NIVEL_SQL = `CASE
    WHEN gravedad = 'grave' THEN 'grave'
    WHEN tipo IN ('proveedor_parpadeo', 'promo_no_optimizada', 'inform_host_corregido', 'monitoreo_errores')
      OR titulo LIKE 'El enlace del proveedor parpade%'
      OR (tipo = 'ap_reinicio_nocturno' AND titulo LIKE '%no se reinici%') THEN 'atencion'
    WHEN tipo IN ('proveedor_volvio', 'ap_volvio', 'ap_sumado', 'ap_reinicio_nocturno', 'monitoreo_sin_errores') THEN 'bien'
    ELSE 'rutina' END`;

const COLUMNAS_DETALLE = `id, tipo, titulo, mensaje, gravedad, created_at, vista_at, resuelta_at, resuelta_como,
    resuelta_por, ${ESTADO_SQL} AS estado, ${CATEGORIA_SQL} AS categoria, ${NIVEL_SQL} AS nivel`;

// Lo que cuenta el número de la campanita: avisos sin ver + graves abiertas.
// "nivelPendiente" es el color del número: el de lo más grave que falta.
async function pendientes(): Promise<{ sinVer: number; abiertas: number; nivelPendiente: NivelNotificacion | null }> {
    const { rows } = await pool.query<{ sin_ver: number; abiertas: number; atencion: number }>(
        `SELECT count(*) FILTER (WHERE gravedad = 'info' AND vigente AND vista_at IS NULL)::int AS sin_ver,
                count(*) FILTER (WHERE gravedad = 'grave' AND vigente)::int AS abiertas,
                count(*) FILTER (WHERE gravedad = 'info' AND vigente AND vista_at IS NULL
                                   AND (${NIVEL_SQL}) = 'atencion')::int AS atencion
           FROM notificaciones`
    );
    const r = rows[0] ?? { sin_ver: 0, abiertas: 0, atencion: 0 };
    return {
        sinVer: r.sin_ver,
        abiertas: r.abiertas,
        nivelPendiente: r.abiertas > 0 ? "grave" : r.atencion > 0 ? "atencion" : r.sin_ver > 0 ? "rutina" : null,
    };
}

export async function listarParaCampanita(): Promise<{
    notificaciones: NotificacionDetalle[];
    sinVer: number;
    abiertas: number;
    nivelPendiente: NivelNotificacion | null;
}> {
    const [lista, cuenta] = await Promise.all([
        pool.query<NotificacionDetalle>(
            `SELECT * FROM (
                 (SELECT ${COLUMNAS_DETALLE} FROM notificaciones WHERE gravedad = 'grave' AND vigente)
                 UNION
                 (SELECT ${COLUMNAS_DETALLE} FROM notificaciones ORDER BY created_at DESC LIMIT 5)
             ) t
             ORDER BY (estado = 'abierta') DESC, created_at DESC`
        ),
        pendientes(),
    ]);
    return { notificaciones: lista.rows, ...cuenta };
}

export interface FiltroHistorial {
    estado?: "todas" | "sin_ver" | "graves" | "abiertas";
    categoria?: CategoriaNotificacion | null;
    nivel?: NivelNotificacion | null;
    texto?: string | null;
    antesDe?: string | null; // created_at del último que se mostró (paginado)
    limite?: number;
}

export async function historialNotificaciones(f: FiltroHistorial): Promise<{
    notificaciones: NotificacionDetalle[];
    hayMas: boolean;
    resumen: { total: number; sinVer: number; abiertas: number; ultimos7: number; graves7: number; nivelPendiente: NivelNotificacion | null };
    categorias: Array<{ categoria: CategoriaNotificacion; total: number }>;
    niveles: Array<{ nivel: NivelNotificacion; total: number }>;
}> {
    const limite = Math.min(Math.max(f.limite ?? 50, 1), 200);
    const condiciones: string[] = [];
    const params: unknown[] = [];
    const p = (v: unknown) => {
        params.push(v);
        return `$${params.length}`;
    };
    if (f.estado === "sin_ver") condiciones.push("gravedad = 'info' AND vigente AND vista_at IS NULL");
    if (f.estado === "graves") condiciones.push("gravedad = 'grave'");
    if (f.estado === "abiertas") condiciones.push("gravedad = 'grave' AND vigente");
    if (f.categoria) condiciones.push(`(${CATEGORIA_SQL}) = ${p(f.categoria)}`);
    if (f.nivel) condiciones.push(`(${NIVEL_SQL}) = ${p(f.nivel)}`);
    if (f.texto) {
        const t = p(`%${f.texto.replace(/[!%_]/g, (c) => `!${c}`)}%`);
        condiciones.push(`(titulo ILIKE ${t} ESCAPE '!' OR mensaje ILIKE ${t} ESCAPE '!')`);
    }
    if (f.antesDe) condiciones.push(`created_at < ${p(f.antesDe)}`);
    const where = condiciones.length ? `WHERE ${condiciones.join(" AND ")}` : "";

    const [lista, cuenta, resumen, categorias, niveles] = await Promise.all([
        pool.query<NotificacionDetalle>(
            `SELECT ${COLUMNAS_DETALLE} FROM notificaciones ${where} ORDER BY created_at DESC LIMIT ${limite + 1}`,
            params
        ),
        pendientes(),
        pool.query<{ total: number; ultimos7: number; graves7: number }>(
            `SELECT count(*)::int AS total,
                    count(*) FILTER (WHERE created_at > now() - interval '7 days')::int AS ultimos7,
                    count(*) FILTER (WHERE created_at > now() - interval '7 days' AND gravedad = 'grave')::int AS graves7
               FROM notificaciones`
        ),
        pool.query<{ categoria: CategoriaNotificacion; total: number }>(
            `SELECT ${CATEGORIA_SQL} AS categoria, count(*)::int AS total FROM notificaciones GROUP BY 1 ORDER BY 2 DESC`
        ),
        pool.query<{ nivel: NivelNotificacion; total: number }>(
            `SELECT ${NIVEL_SQL} AS nivel, count(*)::int AS total FROM notificaciones GROUP BY 1`
        ),
    ]);
    const orden: NivelNotificacion[] = ["grave", "atencion", "bien", "rutina"];
    return {
        notificaciones: lista.rows.slice(0, limite),
        hayMas: lista.rows.length > limite,
        resumen: { ...resumen.rows[0], ...cuenta },
        categorias: categorias.rows,
        niveles: orden
            .map((nivel) => ({ nivel, total: niveles.rows.find((r) => r.nivel === nivel)?.total ?? 0 }))
            .filter((n) => n.total > 0),
    };
}

// "Marcar todo como visto" desde la pantalla de Notificaciones.
export async function marcarTodasVistas(): Promise<number> {
    const { rowCount } = await pool.query(
        `UPDATE notificaciones SET vista_at = now(), vigente = false
          WHERE gravedad = 'info' AND vigente AND vista_at IS NULL`
    );
    return rowCount ?? 0;
}
