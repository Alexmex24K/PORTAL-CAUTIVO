import { useMemo, useState } from "react";
import { Ban, Gauge, Timer, UserPen, X } from "lucide-react";
import { api, ApiError, type FormatoDescarga } from "../api/client";
import type {
  ClienteHistorial,
  EquipoRecordado,
  ParametroPendiente,
} from "../api/types";
import { BotonAccion } from "./BotonAccion";
import { MenuDescarga } from "./MenuDescarga";
import { EditarClienteDialog } from "./EditarClienteDialog";
import { useOrdenTabla, TituloOrdenable } from "../hooks/useOrdenTabla";
import { useTablaCorrida } from "../hooks/useTablaCorrida";
import { textoAnchoDeBanda } from "../utils/velocidad";
import { SelectorEquipos } from "./SelectorEquipos";
import { FilasEsqueleto } from "./Esqueleto";
import { FILAS_POR_TANDA, PieTandas } from "./PieTandas";
import { NombreCliente, LeyendaNombreCliente } from "./NombreCliente";

interface Props {
  clientes: ClienteHistorial[];
  cargando: boolean;
  velocidadPredeterminada: { down: number; up: number };
  minutosPorDefecto: number;
  // MAC que UniFi ve conectadas ahora, para decir "Conectado" en vez de la fecha.
  macsConectadas: Set<string>;
  // Lo que quedó preparado por cédula, para aplicarse en la próxima conexión
  // (ver pendienteAncho/pendienteTiempo más abajo).
  pendientes: Map<string, ParametroPendiente>;
  onBloquear: (cliente: ClienteHistorial) => void;
  onAnchoDeBanda: (cliente: ClienteHistorial) => void;
  onExtenderSesion: (cliente: ClienteHistorial) => void;
  onQuitarPendienteAncho: (cedula: string) => void;
  onQuitarPendienteTiempo: (cedula: string) => void;
  // Para releer la lista cuando el diálogo de edición cambia algo.
  onRecargar: () => void;
}

// Celda de teléfono. Con un solo número se muestra tal cual; con varios pasa a
// ser un desplegable, que es la única forma de ver todos sin romper el alto de
// la fila. Se acumulan cuando la misma cédula se registra con otro número.
function CeldaTelefono({
  telefonos,
  telefono,
}: {
  telefonos: string[];
  telefono: string | null;
}) {
  // telefonos puede venir vacío en registros viejos; el último usado sí está.
  const lista = telefonos.length > 0 ? telefonos : telefono ? [telefono] : [];

  if (lista.length === 0) return <span className="mono">—</span>;
  if (lista.length === 1) return <span className="mono">{lista[0]}</span>;

  return (
    <select
      className="select-telefonos mono"
      // Se muestra el último registrado, que es el que usa el resto del
      // sistema. No cambia nada al elegir otro: es para consultar.
      defaultValue={telefono ?? lista[lista.length - 1]}
      aria-label={`${lista.length} teléfonos registrados`}
      title="Teléfonos registrados con esta cédula"
    >
      {lista.map((t) => (
        <option key={t} value={t}>
          {t}
        </option>
      ))}
    </select>
  );
}

// Un equipo: el nombre que publica arriba y su dirección abajo.
//
// Van en dos renglones y no en uno solo porque juntos no entran en la columna:
// "HONOR-Play10 (fe:98:4a:cd:11:2…" se cortaba justo en la dirección, que es
// la mitad que sirve para saber cuál equipo es al bloquearlo. Apilados entran
// los dos enteros.
function EquipoDeLaFila({ equipo }: { equipo: EquipoRecordado }) {
  // Sin nombre queda la dirección sola, y ocupando el renglón de arriba: no
  // hay una segunda línea que aclare nada. Poner ahí una palabra como
  // "Desconocido" sólo repetiría, en todas las filas, que no se sabe — y la
  // dirección, que es el dato que hay, quedaría relegada al renglón de abajo.
  if (!equipo.dispositivo) {
    return <div className="equipo-mac-sola mono">{equipo.mac}</div>;
  }

  return (
    <>
      <div className="celda-principal">{equipo.dispositivo}</div>
      <div className="celda-secundaria mono">{equipo.mac}</div>
    </>
  );
}

// Celda de equipo. Mismo criterio que la de teléfonos: con uno solo se muestra
// tal cual, con varios pasa a ser un desplegable con todos adentro.
//
// La diferencia con el de teléfonos es por dentro, no a la vista: un <select>
// nativo sólo admite una línea por opción, y acá cada equipo son dos renglones
// (nombre arriba, dirección abajo). Ver SelectorEquipos.
//
// Una persona puede tener dos equipos, o uno solo que rota su MAC aleatoria —
// que es lo normal en los teléfonos de hoy. Eso NO la convierte en dos
// clientes: la MAC sólo sirve para recordar el equipo y no volver a pedirle los
// datos a quien ya se registró.
function CeldaMac({
  macs,
  mac,
}: {
  macs: EquipoRecordado[];
  mac: string | null;
}) {
  // macs puede venir vacío en registros viejos; el de la última conexión sí está.
  const lista: EquipoRecordado[] =
    macs.length > 0 ? macs : mac ? [{ mac, dispositivo: null }] : [];

  if (lista.length === 0) return <span className="celda-secundaria">—</span>;

  if (lista.length === 1) {
    return (
      <div className="celda-equipo">
        <EquipoDeLaFila equipo={lista[0]} />
      </div>
    );
  }

  return <SelectorEquipos equipos={lista} macInicial={mac} />;
}

// Cuándo fue la última vez, con la precisión que sirve para decidir y sin la
// que no. Los segundos y el año no ayudan a nadie a reconocer una conexión, y
// en una tabla de siete columnas ese ancho hace falta en otro lado.
function textoUltimaConexion(iso: string): string {
  const fecha = new Date(iso);
  const hora = fecha.toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  });
  const hoy = new Date();
  const mismoDia =
    fecha.getDate() === hoy.getDate() &&
    fecha.getMonth() === hoy.getMonth() &&
    fecha.getFullYear() === hoy.getFullYear();

  if (mismoDia) return `Hoy, ${hora}`;

  const dia = fecha.toLocaleDateString([], { day: "numeric", month: "short" });
  // El año sólo aparece cuando no es el corriente: ahí sí cambia lo que uno
  // entiende al leerlo.
  if (fecha.getFullYear() !== hoy.getFullYear()) {
    return `${dia} ${fecha.getFullYear()}, ${hora}`;
  }
  return `${dia}, ${hora}`;
}

// Si está en la red AHORA. Sale de la lista que reporta UniFi, no de la base:
// la sesión sigue figurando activa un rato después de que la persona se fue.
//
// Lo usan el orden de la tabla y el cartel "Conectado" de la fila. Va en una
// sola función a propósito: con dos criterios distintos podrían aparecer filas
// arriba de todo sin el cartel que explica por qué están ahí.
function estaConectado(
  c: ClienteHistorial,
  macsConectadas: Set<string>,
): boolean {
  return c.mac !== null && macsConectadas.has(c.mac);
}

// Tiempo de sesión que tiene configurado, no el que le va quedando.
function textoTiempoConfigurado(
  c: ClienteHistorial,
  minutosPorDefecto: number,
): string {
  // 0 fijo = sin vencimiento en cada conexión. Sin este caso saldría
  // "0 min (fijo)", que se lee como lo contrario de lo que significa.
  //
  // Dice "Sin límite" a secas, igual que en el resto del panel: para quien
  // mira la tabla lo único que importa es que a esa persona no se le vence
  // la sesión. De dónde le viene —fijo o asignado una sola vez— se ve al
  // abrir el botón de tiempo, que es donde se cambia.
  if (c.minutosPersistentes === 0) return "Sin límite";
  if (c.minutosPersistentes !== null)
    return `${c.minutosPersistentes} min (fijo)`;
  if (c.minutosAsignados === 0) return "Sin límite";
  if (c.minutosAsignados !== null) return `${c.minutosAsignados} min`;
  return `${minutosPorDefecto} min`;
}

// Cómo se le cuenta al administrador en qué terminó la última sesión.
//
// Los nombres de la base describen el mecanismo, no lo que pasó: "kicked" es
// la llamada de UniFi que revoca el permiso, y se usa para TODA sesión a la
// que se le cumplió el tiempo — 400 de las 402 que hay. Mostrarlo como
// "Expulsado" le decía al administrador que a esa persona la habían echado,
// cuando lo único que ocurrió es que se le terminaron sus 30 minutos.
const ESTADO_LABELS: Record<string, string> = {
  active: "Activa",
  expired: "Terminada",
  kicked: "Terminada",
};

// Todos los que alguna vez completaron el registro con éxito en el portal —
// uno por dispositivo, con su conexión más reciente. Se gestionan con
// bloquear/ancho de banda, que funcionan igual por MAC aunque ya no estén
// conectados en este momento.
// El subtítulo cuenta dos cosas distintas y conviene no mezclarlas: cuántos
// están registrados, y de esos cuántos llegaron a conectarse. Antes decía que
// TODOS se habían conectado con éxito, porque la lista sólo traía a los que sí.
// Ahora que también trae a los registrados sin conexión, esa frase sería falsa.
function resumenDeLaLista(clientes: ClienteHistorial[]) {
  const total = clientes.length;
  const conConexion = clientes.filter((c) => c.ultimaConexion !== null).length;
  const personas = (
    <span>
      <strong>{total}</strong> {total === 1 ? "registro" : "registros"}
    </span>
  );
  if (conConexion === total) {
    return (
      <>
        {personas}
        <span>todos se conectaron alguna vez</span>
      </>
    );
  }
  if (conConexion === 0) {
    return (
      <>
        {personas}
        <span>ninguno se conectó todavía</span>
      </>
    );
  }
  return (
    <>
      {personas}
      <span>
        <strong>{conConexion}</strong> se conectaron alguna vez
      </span>
    </>
  );
}

// Las tres acciones de la fila son sobre un dispositivo. Quien está registrado
// y todavía no se conectó no tiene ninguno, así que van apagadas y el texto
// explica por qué en vez de dejar botones que no hacen nada.
const SIN_DISPOSITIVO = "Todavía no se conectó con ningún dispositivo";

// Igual que la columna de ancho de banda: "3/3 Mbps" o "Sin límite".
function textoAnchoPendiente(p: ParametroPendiente): string {
  return textoAnchoDeBanda(p.down_mbps ?? 0, p.up_mbps ?? 0);
}

export function ConnectionHistory({
  clientes,
  cargando,
  velocidadPredeterminada,
  minutosPorDefecto,
  macsConectadas,
  pendientes,
  onBloquear,
  onAnchoDeBanda,
  onExtenderSesion,
  onQuitarPendienteAncho,
  onQuitarPendienteTiempo,
  onRecargar,
}: Props) {
  const [busqueda, setBusqueda] = useState("");
  const [mostrar, setMostrar] = useState(FILAS_POR_TANDA);
  const [descargando, setDescargando] = useState<FormatoDescarga | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editorAbierto, setEditorAbierto] = useState(false);
  const { ref: refTabla, corrida } = useTablaCorrida<HTMLDivElement>(
    clientes.length,
  );

  async function descargar(format: FormatoDescarga): Promise<void> {
    if (descargando) return;
    setDescargando(format);
    setError(null);
    try {
      await api.downloadExport(format);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo descargar");
    } finally {
      setDescargando(null);
    }
  }

  const filtrados = clientes.filter((c) => {
    if (!busqueda.trim()) return true;
    const t = busqueda.toLowerCase();
    return (
      (c.nombre ?? "").toLowerCase().includes(t) ||
      c.cedula.toLowerCase().includes(t) ||
      // Busca en todos los teléfonos de la persona, no solo en el último:
      // si alguien pregunta por el número viejo, tiene que encontrarlo.
      (c.telefonos ?? []).some((tel) => tel.includes(t)) ||
      (c.telefono ?? "").includes(t) ||
      // Busca en todos sus equipos, no sólo en el de la última conexión:
      // si alguien pregunta por una MAC vieja, tiene que encontrarla.
      (c.macs ?? []).some(
        (e) =>
          e.mac.includes(t) || (e.dispositivo ?? "").toLowerCase().includes(t),
      ) ||
      (c.mac ?? "").includes(t)
    );
  });

  // CON QUÉ ORDEN SE ENTRA A ESTA PANTALLA
  //
  // Primero quien está conectado en este momento, porque es sobre quien se
  // actúa: cortarle el acceso, darle más velocidad, extenderle el tiempo. Y
  // dentro de cada grupo, la conexión más reciente arriba.
  //
  // Antes venía sólo por fecha, y entonces alguien conectado ahora podía
  // quedar séptimo, debajo de gente que se había ido hace horas.
  //
  // Esto es el orden NATURAL de la tabla: si el administrador toca el título
  // de una columna, manda el suyo, y al soltarlo (tercer toque) vuelve acá.
  // Cada fecha se convierte una vez, no en cada comparación del orden (1.42.0).
  const fechaDe = new Map(
    filtrados.map((c) => [
      c,
      c.ultimaConexion ? new Date(c.ultimaConexion).getTime() : null,
    ]),
  );
  const porConectadoYFecha = [...filtrados].sort((a, b) => {
    const conectadoA = estaConectado(a, macsConectadas);
    const conectadoB = estaConectado(b, macsConectadas);
    if (conectadoA !== conectadoB) return conectadoA ? -1 : 1;

    // Quien nunca se conectó no tiene fecha: va al final, no adelante como
    // si fuera la conexión más vieja.
    const fechaA = fechaDe.get(a) ?? null;
    const fechaB = fechaDe.get(b) ?? null;
    if (fechaA === null && fechaB === null) return 0;
    if (fechaA === null) return 1;
    if (fechaB === null) return -1;
    return fechaB - fechaA;
  });

  // El orden que elija el administrador va DESPUÉS del filtro. Quien todavía
  // no se conectó no tiene fecha ni dispositivo: esos valores salen en null y
  // el orden los manda al final, en los dos sentidos.
  const { filas, orden, alTocarTitulo } = useOrdenTabla(porConectadoYFecha, {
    cliente: (c) => c.nombre ?? c.cedula,
    telefono: (c) => c.telefono,
    mac: (c) => c.mac,
    ultima: (c) => (c.ultimaConexion ? new Date(c.ultimaConexion) : null),
    ancho: (c) => c.anchoDeBanda?.down ?? velocidadPredeterminada.down,
    // Los mismos minutos que muestra la columna, no los que van quedando.
    // "Sin límite" es el tiempo más largo posible, así que va al extremo y no
    // al final como si fuera un dato que falta.
    tiempo: (c) =>
      c.sesionSinVencimiento ||
      c.minutosAsignados === 0 ||
      c.minutosPersistentes === 0
        ? Number.MAX_SAFE_INTEGER
        : (c.minutosPersistentes ?? c.minutosAsignados ?? minutosPorDefecto),
  });

  // Una persona puede tener varios dispositivos y aparecer en varias filas;
  // para editar interesa una vez cada cédula, con los datos de su primera
  // fila. Se arma en un solo recorrido y sólo cuando cambia la lista (1.42.0):
  // antes buscaba cada cédula entre todas las filas en cada refresco, unas
  // 40 millones de comparaciones cada 2 s con 9.000 registrados.
  const personasParaEditar = useMemo(() => {
    const primera = new Map<string, ClienteHistorial>();
    for (const c of clientes) if (!primera.has(c.cedula)) primera.set(c.cedula, c);
    return Array.from(primera.keys())
      .sort()
      .map((ced) => {
        const fila = primera.get(ced)!;
        return {
          cedula: ced,
          nombre: fila.nombre ?? null,
          nombrePorCliente: fila.nombrePorCliente ?? false,
          telefonos: fila.telefonos ?? [],
        };
      });
  }, [clientes]);

  const conectadosAhora = clientes.filter((c) =>
    estaConectado(c, macsConectadas),
  ).length;

  // Rediseño 1.23.0: mismo contenido y mismos botones, con la estética de
  // Logs e Histórico. El título con su resumen (números en negrita), el
  // botón de editar a la derecha de la cabecera, el buscador y Descargar en
  // una barra, y la tabla en una caja. Se respetan las decisiones de esta
  // tabla: la pastilla marca la excepción, el fondo amarillo al exclusivo,
  // las acciones quedan ancladas al desplazar, y el orden es conectados
  // primero y después de la conexión más reciente a la más antigua. Quien
  // está conectado ahora lleva la franja verde (como en el Histórico).
  return (
    <section className="panel">
      <header className="panel-header">
        <div>
          <h2>Clientes Registrados</h2>
          <p className="panel-sub hist-sub">
            {cargando && clientes.length === 0 ? (
              "Consultando…"
            ) : (
              <>
                {resumenDeLaLista(clientes)}
                {conectadosAhora > 0 && (
                  <span className="hist-leyenda hist-leyenda--navego">
                    <strong>{conectadosAhora}</strong> conectados ahora
                  </span>
                )}
                <span className="reg-leyenda-exclusivo">Exclusivo</span>
                {clientes.some((c) => c.nombrePorCliente) && <LeyendaNombreCliente />}
              </>
            )}
          </p>
        </div>
        {/* Acción sobre la persona (una cédula), no sobre una fila de
                    la tabla: por eso va en la cabecera y no en las acciones. */}
        <button
          type="button"
          className="btn-secondary btn-editar-cliente reg-editar"
          onClick={() => setEditorAbierto(true)}
          disabled={personasParaEditar.length === 0}
        >
          <UserPen size={16} />
          Editar cliente registrado
        </button>
      </header>

      <div className="est-cuerpo logs-nuevo">
        <div className="logs-barra hist-herramientas">
          <input
            className="buscador hist-buscar"
            type="search"
            placeholder="Buscar por nombre, cédula, teléfono o equipo"
            value={busqueda}
            onChange={(e) => {
              setBusqueda(e.target.value);
              setMostrar(FILAS_POR_TANDA);
            }}
          />
          <div className="logs-descargas">
            <MenuDescarga
              onDescargar={(f) => void descargar(f)}
              descargando={descargando}
            />
          </div>
        </div>

        {error && <p className="error-text">{error}</p>}

        <div className="cli-caja">
          <div
            className={`table-wrap cli-tabla reg-tabla ${corrida ? "tabla-corrida" : ""}`}
            ref={refTabla}
          >
            <table>
              <thead>
                <tr>
                  <TituloOrdenable
                    campo="cliente"
                    orden={orden}
                    alTocar={alTocarTitulo}
                    className="col-cliente"
                  >
                    Cliente
                  </TituloOrdenable>
                  <TituloOrdenable
                    campo="telefono"
                    orden={orden}
                    alTocar={alTocarTitulo}
                  >
                    Teléfono
                  </TituloOrdenable>
                  <TituloOrdenable
                    campo="mac"
                    orden={orden}
                    alTocar={alTocarTitulo}
                    className="col-equipo"
                  >
                    Equipo
                  </TituloOrdenable>
                  <TituloOrdenable
                    campo="ultima"
                    orden={orden}
                    alTocar={alTocarTitulo}
                    className="col-fecha"
                  >
                    Última conexión
                  </TituloOrdenable>
                  {/* Son cantidades: van pegadas al borde derecho de su
                                columna, con el encabezado alineado igual, para poder
                                compararlas de un vistazo hacia abajo. */}
                  <TituloOrdenable
                    campo="ancho"
                    orden={orden}
                    alTocar={alTocarTitulo}
                    className="col-cantidad"
                  >
                    Ancho de banda
                  </TituloOrdenable>
                  <TituloOrdenable
                    campo="tiempo"
                    orden={orden}
                    alTocar={alTocarTitulo}
                    className="col-cantidad"
                  >
                    Tiempo de sesión
                  </TituloOrdenable>
                  <th className="col-acciones">Acciones</th>
                </tr>
              </thead>
              <tbody>
                {cargando && clientes.length === 0 && (
                  <FilasEsqueleto
                    columnas={["cliente", "texto", "cliente", "cliente", "corto", "corto", "acciones"]}
                  />
                )}
                {filas.slice(0, mostrar).map((c) => {
                  const down =
                    c.anchoDeBanda?.down ?? velocidadPredeterminada.down;
                  const up = c.anchoDeBanda?.up ?? velocidadPredeterminada.up;
                  const pendiente = pendientes.get(c.cedula);
                  const esExclusivo =
                    c.anchoDeBanda !== null ||
                    c.minutosAsignados !== null ||
                    c.minutosPersistentes !== null;
                  return (
                    // La clave es la CÉDULA, que es lo que identifica a la
                    // fila: acá hay una fila por persona.
                    //
                    // Era `c.mac ?? c.cedula`, de cuando cada fila era un
                    // dispositivo, y con eso dos personas que alguna vez
                    // usaron el mismo equipo —alguien que se registró desde
                    // el teléfono de un familiar— compartían clave. React
                    // entonces no sabía cuál fila era cuál: al reordenar la
                    // tabla duplicaba esas filas y las dejaba fuera de orden.
                    // Pasaba con 2 de las 387 y sólo se veía al ordenar.
                    <tr
                      key={c.cedula}
                      className={`${esExclusivo ? "fila-exclusiva" : ""} ${
                        estaConectado(c, macsConectadas)
                          ? "reg-fila--conectado"
                          : ""
                      }`}
                    >
                      <td className="col-cliente">
                        <div className="celda-principal">
                          {c.nombre ? <NombreCliente nombre={c.nombre} porCliente={c.nombrePorCliente} /> : c.cedula}
                        </div>
                        <div className="celda-secundaria mono">{c.cedula}</div>
                      </td>
                      <td>
                        <CeldaTelefono
                          telefonos={c.telefonos ?? []}
                          telefono={c.telefono}
                        />
                      </td>
                      <td className="col-equipo">
                        <CeldaMac macs={c.macs ?? []} mac={c.mac} />
                      </td>
                      <td>
                        {estaConectado(c, macsConectadas) ? (
                          <span className="niv-etiqueta niv-etiqueta--bien">
                            Conectado
                          </span>
                        ) : !c.ultimaConexion ? (
                          // Registrado, sin conectarse todavía. Sin esto salía
                          // "Invalid Date", que parece un error del sistema
                          // cuando en realidad es un dato que aún no existe.
                          <span className="celda-secundaria">
                            Nunca se conectó
                          </span>
                        ) : (
                          <>
                            <div className="celda-principal">
                              {textoUltimaConexion(c.ultimaConexion)}
                            </div>
                            <div className="celda-secundaria">
                              {(c.estado ? ESTADO_LABELS[c.estado] : null) ??
                                c.estado}
                            </div>
                          </>
                        )}
                      </td>
                      <td className="col-cantidad">
                        {/* La pastilla marca la EXCEPCIÓN, no el dato. Con
                                            pastilla en todas las filas, la velocidad propia
                                            de una persona se perdía entre 280 iguales. */}
                        {c.anchoDeBanda ? (
                          <span className="chip chip-exclusivo">
                            {textoAnchoDeBanda(down, up)}
                          </span>
                        ) : (
                          <span className="celda-valor">
                            {textoAnchoDeBanda(down, up)}
                          </span>
                        )}
                        {/* "Ya tiene efecto ahora" (arriba) vs "lo va a
                                            tener recién en la próxima conexión" (esto). Sin
                                            distinguirlos, un administrador podría creer que
                                            ya se aplicó algo que en realidad está esperando
                                            a que la persona se conecte. */}
                        {pendiente?.down_mbps !== undefined &&
                          pendiente?.down_mbps !== null && (
                            <span className="chip chip-pendiente">
                              Pendiente: {textoAnchoPendiente(pendiente)}
                              <button
                                type="button"
                                className="chip-quitar"
                                title="Quitar velocidad pendiente"
                                onClick={() => onQuitarPendienteAncho(c.cedula)}
                              >
                                <X size={12} />
                              </button>
                            </span>
                          )}
                      </td>
                      <td className="col-cantidad">
                        {/* Solo el tiempo CONFIGURADO. Acá no va la cuenta
                                            regresiva: esta lista muestra la última sesión de
                                            cada equipo, que sigue figurando activa en la base
                                            un rato después de que el cliente se fue de la red,
                                            así que descontaba tiempo de equipos que ya no
                                            estaban. El tiempo restante en vivo está en
                                            "Dispositivos conectados". */}
                        {c.minutosAsignados !== null ||
                        c.minutosPersistentes !== null ? (
                          <span className="chip chip-exclusivo">
                            {textoTiempoConfigurado(c, minutosPorDefecto)}
                          </span>
                        ) : (
                          <span className="celda-valor">
                            {textoTiempoConfigurado(c, minutosPorDefecto)}
                          </span>
                        )}
                        {pendiente?.minutos !== undefined &&
                          pendiente?.minutos !== null && (
                            <span className="chip chip-pendiente">
                              Pendiente: {pendiente.minutos} min
                              <button
                                type="button"
                                className="chip-quitar"
                                title="Quitar tiempo pendiente"
                                onClick={() =>
                                  onQuitarPendienteTiempo(c.cedula)
                                }
                              >
                                <X size={12} />
                              </button>
                            </span>
                          )}
                      </td>
                      <td className="col-acciones">
                        <div className="acciones-fila">
                          <BotonAccion
                            Icono={Ban}
                            etiqueta="Bloquear"
                            peligro
                            onClick={() => onBloquear(c)}
                            disabled={!c.mac}
                            etiquetaDeshabilitado={SIN_DISPOSITIVO}
                          />
                          {/* Estos dos NO se apagan sin dispositivo.
                                                Son el mismo botón para los dos casos: si
                                                la persona tiene un equipo, se le aplica
                                                ahora; si todavía no tiene, queda preparado
                                                y se le aplica solo en cuanto se conecte. */}
                          <BotonAccion
                            Icono={Gauge}
                            etiqueta="Ancho de banda"
                            onClick={() => onAnchoDeBanda(c)}
                          />
                          <BotonAccion
                            Icono={Timer}
                            etiqueta="Tiempo de sesión"
                            onClick={() => onExtenderSesion(c)}
                          />
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {filtrados.length === 0 && !(cargando && clientes.length === 0) && (
                  <tr>
                    <td colSpan={7} className="empty-row">
                      {clientes.length === 0
                        ? "Todavía no hay clientes registrados."
                        : "Ningún usuario coincide con la búsqueda"}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <PieTandas
            mostrando={mostrar}
            total={filas.length}
            onMas={() => setMostrar((m) => m + FILAS_POR_TANDA)}
          />
        </div>
      </div>

      <EditarClienteDialog
        abierto={editorAbierto}
        personas={personasParaEditar}
        onCerrar={() => setEditorAbierto(false)}
        onCambio={onRecargar}
      />
    </section>
  );
}
