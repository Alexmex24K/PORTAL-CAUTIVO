import { useMemo, useState } from "react";
import { GaugeCircle, TimerReset } from "lucide-react";
import type { ClienteExclusivo, ParametroPendiente } from "../api/types";
import { BotonAccion } from "./BotonAccion";
import { useOrdenTabla, TituloOrdenable } from "../hooks/useOrdenTabla";
import { Tarjeta } from "./informe";
import { TablaEsqueleto } from "./Esqueleto";

// CLIENTES EXCLUSIVOS (rediseño 1.20.0, simplificado en la 1.20.1: el usuario
// pidió menos texto; las pestañas ya llevan las cantidades)
//
// Misma línea que el resto: "¿Quién tiene trato especial?" con una frase y
// las cifras; la lista en una tarjeta con buscador y filtro; y, aparte, lo
// preparado por cédula para alguien que todavía no tiene equipo (antes no se
// veía en ningún lado). Cada valor se compara contra lo normal con ▲ (más) o
// ▼ (menos), en verde o rojo.
//
// Un cliente llega acá por tener velocidad propia, tiempo de sesión propio, o
// ambos. Cada mitad se restablece por separado. Para ASIGNAR valores nuevos se
// usan los botones de Dispositivos conectados / Clientes Registrados.

interface Props {
  exclusivos: ClienteExclusivo[];
  // Primera carga del panel: todavía no se sabe si hay exclusivos.
  cargando?: boolean;
  velocidadPredeterminada: { down: number; up: number };
  minutosPorDefecto: number;
  macsBloqueadas: Set<string>;
  macsConectadas?: Set<string>;
  pendientes?: ParametroPendiente[];
  onRestablecer: (cliente: ClienteExclusivo) => void;
  onRestablecerTiempo: (cliente: ClienteExclusivo) => void;
}

type Filtro = "todos" | "velocidad" | "tiempo" | "conectados";

const num = (n: number): string => n.toLocaleString("es-VE");

// El tiempo REAL que le aplica: si no tiene uno propio, el del sistema. El 0
// significa "sin límite" en las tres formas.
function minutosEfectivos(e: ClienteExclusivo, porDefecto: number): number {
  if (
    e.sin_vencimiento ||
    e.minutos_asignados === 0 ||
    e.minutos_persistentes === 0
  )
    return Infinity;
  return e.minutos_persistentes ?? e.minutos_asignados ?? porDefecto;
}

// 0 Mbps es "sin límite": para comparar vale más que cualquier número.
const comparable = (mbps: number): number => (mbps === 0 ? Infinity : mbps);

type Comparacion = "mas" | "igual" | "menos";

function comparar(valor: number, base: number): Comparacion {
  if (valor === base) return "igual";
  return valor > base ? "mas" : "menos";
}

function Valor({ texto, c }: { texto: string; c: Comparacion }) {
  return (
    <span className={`cli-valor cli-valor--${c}`}>
      {c === "mas" && <span aria-label="más que lo normal">▲ </span>}
      {c === "menos" && <span aria-label="menos que lo normal">▼ </span>}
      {texto}
    </span>
  );
}

function detalleTiempo(e: ClienteExclusivo): string {
  if (e.minutos_persistentes === 0) return "fijo, en cada conexión";
  if (e.minutos_persistentes !== null) return "fijo, en cada conexión";
  if (e.sin_vencimiento) return "esta sesión";
  if (e.minutos_asignados !== null && e.minutos_asignados > 0)
    return "solo esta vez";
  return "";
}

export function ExclusiveClients({
  exclusivos,
  cargando = false,
  velocidadPredeterminada,
  minutosPorDefecto,
  macsBloqueadas,
  macsConectadas = new Set(),
  pendientes = [],
  onRestablecer,
  onRestablecerTiempo,
}: Props) {
  const [filtro, setFiltro] = useState<Filtro>("todos");
  const [texto, setTexto] = useState("");

  const tieneVelocidad = (e: ClienteExclusivo) =>
    e.down_mbps !== null || e.up_mbps !== null;
  const tieneTiempo = (e: ClienteExclusivo) =>
    e.minutos_asignados !== null ||
    e.minutos_persistentes !== null ||
    e.sin_vencimiento;
  const conVelocidad = exclusivos.filter(tieneVelocidad);
  const conTiempo = exclusivos.filter(tieneTiempo);
  const conectados = exclusivos.filter((e) =>
    macsConectadas.has(e.mac_address),
  );

  const visibles = useMemo(() => {
    const q = texto.trim().toLowerCase();
    return exclusivos.filter((e) => {
      if (filtro === "velocidad" && !tieneVelocidad(e)) return false;
      if (filtro === "tiempo" && !tieneTiempo(e)) return false;
      if (filtro === "conectados" && !macsConectadas.has(e.mac_address))
        return false;
      if (!q) return true;
      return [
        e.nombre_completo,
        e.cedula,
        e.telefono,
        e.mac_address,
        e.hostname,
        e.created_by,
      ]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exclusivos, filtro, texto, macsConectadas]);

  const { filas, orden, alTocarTitulo } = useOrdenTabla(visibles, {
    cliente: (e) => e.nombre_completo ?? e.cedula,
    equipo: (e) => e.hostname ?? e.mac_address,
    velocidad: (e) => comparable(e.down_mbps ?? velocidadPredeterminada.down),
    tiempo: (e) => {
      const min = minutosEfectivos(e, minutosPorDefecto);
      return min === Infinity ? Number.MAX_SAFE_INTEGER : min;
    },
    estado: (e) =>
      macsBloqueadas.has(e.mac_address)
        ? 0
        : macsConectadas.has(e.mac_address)
          ? 2
          : 1,
  });

  const vel = (mbps: number) => (mbps > 0 ? `${mbps} Mbps` : "sin límite");

  return (
    <section className="panel">
      <header className="panel-header">
        <div>
          <h2>Clientes exclusivos</h2>
          <p className="panel-sub">
            Lo normal: {vel(velocidadPredeterminada.down)} /{" "}
            {vel(velocidadPredeterminada.up)} y {minutosPorDefecto} min ·{" "}
            <span className="cli-valor--mas">▲ más</span> ·{" "}
            <span className="cli-valor--menos">▼ menos</span>
          </p>
        </div>
        <div className="tabs tabs-compacto">
          {(
            [
              ["todos", "Todos", exclusivos.length],
              ["velocidad", "Velocidad", conVelocidad.length],
              ["tiempo", "Tiempo", conTiempo.length],
              ["conectados", "Conectados", conectados.length],
            ] as Array<[Filtro, string, number]>
          ).map(([id, etiqueta, n]) => (
            <button
              key={id}
              type="button"
              className={`tab ${filtro === id ? "activo" : ""}`}
              onClick={() => setFiltro(id)}
            >
              {etiqueta}
              {n > 0 && <span className="cli-tab-cuenta">{num(n)}</span>}
            </button>
          ))}
        </div>
      </header>

      <div className="est-cuerpo cli-cuerpo">
        {cargando && exclusivos.length === 0 ? (
          <div className="cli-caja">
            <TablaEsqueleto columnas={["cliente", "cliente", "corto", "corto", "corto", "acciones"]} etiqueta="Cargando exclusivos…" />
          </div>
        ) : exclusivos.length === 0 ? (
          <p className="est-vacio">
            Nadie tiene velocidad ni tiempo propios. Se asignan desde
            Dispositivos conectados o Clientes Registrados.
          </p>
        ) : (
          <div className="cli-caja">
            <div className="cli-barra">
              <input
                className="buscador cli-buscar"
                type="search"
                placeholder="Buscar nombre, cédula o equipo"
                value={texto}
                onChange={(e) => setTexto(e.target.value)}
                aria-label="Buscar exclusivos"
              />
            </div>
            {filas.length === 0 ? (
              <p className="est-vacio">
                Nadie coincide con el filtro.
              </p>
            ) : (
              <div className="table-wrap cli-tabla" key={filtro}>
                <table>
                  <thead>
                    <tr>
                      <TituloOrdenable
                        campo="cliente"
                        orden={orden}
                        alTocar={alTocarTitulo}
                      >
                        Cliente
                      </TituloOrdenable>
                      <TituloOrdenable
                        campo="equipo"
                        orden={orden}
                        alTocar={alTocarTitulo}
                      >
                        Equipo
                      </TituloOrdenable>
                      <TituloOrdenable
                        campo="velocidad"
                        orden={orden}
                        alTocar={alTocarTitulo}
                      >
                        Velocidad
                      </TituloOrdenable>
                      <TituloOrdenable
                        campo="tiempo"
                        orden={orden}
                        alTocar={alTocarTitulo}
                      >
                        Tiempo de sesión
                      </TituloOrdenable>
                      <TituloOrdenable
                        campo="estado"
                        orden={orden}
                        alTocar={alTocarTitulo}
                      >
                        Ahora
                      </TituloOrdenable>
                      <th className="col-acciones">Restablecer</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filas.map((e) => {
                      const bajada =
                        e.down_mbps ?? velocidadPredeterminada.down;
                      const subida = e.up_mbps ?? velocidadPredeterminada.up;
                      const min = minutosEfectivos(e, minutosPorDefecto);
                      const bloqueado = macsBloqueadas.has(e.mac_address);
                      const conectado = macsConectadas.has(e.mac_address);
                      return (
                        <tr key={e.mac_address} className="niv niv--bien">
                          <td>
                            <div className="celda-principal">
                              {e.nombre_completo ?? e.cedula ?? "Sin registrar"}
                            </div>
                            <div className="celda-secundaria mono">
                              {[e.cedula, e.telefono]
                                .filter(Boolean)
                                .join(" · ") || "—"}
                            </div>
                          </td>
                          <td>
                            {e.hostname ? (
                              <>
                                <div className="celda-principal">
                                  {e.hostname}
                                </div>
                                <div className="celda-secundaria mono">
                                  {e.mac_address}
                                </div>
                              </>
                            ) : (
                              <div className="celda-principal mono">
                                {e.mac_address}
                              </div>
                            )}
                          </td>
                          <td>
                            <div className="cli-velocidad">
                              <span className="cli-sentido">↓</span>
                              <Valor
                                texto={vel(bajada)}
                                c={comparar(
                                  comparable(bajada),
                                  comparable(velocidadPredeterminada.down),
                                )}
                              />
                            </div>
                            <div className="cli-velocidad">
                              <span className="cli-sentido">↑</span>
                              <Valor
                                texto={vel(subida)}
                                c={comparar(
                                  comparable(subida),
                                  comparable(velocidadPredeterminada.up),
                                )}
                              />
                            </div>
                          </td>
                          <td>
                            <Valor
                              texto={
                                min === Infinity ? "Sin límite" : `${min} min`
                              }
                              c={comparar(min, minutosPorDefecto)}
                            />
                            {detalleTiempo(e) && (
                              <div className="celda-secundaria">
                                {detalleTiempo(e)}
                              </div>
                            )}
                          </td>
                          <td>
                            {bloqueado ? (
                              <span className="niv-etiqueta niv-etiqueta--grave">
                                Bloqueado
                              </span>
                            ) : conectado ? (
                              <span className="niv-etiqueta niv-etiqueta--bien">
                                Conectado
                              </span>
                            ) : (
                              <span className="niv-etiqueta niv-etiqueta--rutina">
                                Desconectado
                              </span>
                            )}
                          </td>
                          <td className="col-acciones">
                            <div className="acciones-fila">
                              <BotonAccion
                                Icono={GaugeCircle}
                                etiqueta="Restablecer velocidad predeterminada"
                                etiquetaDeshabilitado="Ya tiene la velocidad normal"
                                onClick={() => onRestablecer(e)}
                                disabled={!tieneVelocidad(e)}
                              />
                              <BotonAccion
                                Icono={TimerReset}
                                etiqueta="Restablecer tiempo de sesión predeterminado"
                                etiquetaDeshabilitado="Ya tiene el tiempo normal"
                                onClick={() => onRestablecerTiempo(e)}
                                disabled={
                                  !(
                                    e.minutos_asignados !== null ||
                                    e.minutos_persistentes !== null
                                  )
                                }
                              />
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {pendientes.length > 0 && (
          <div className="est-fila">
            <Tarjeta
              titulo="Preparados para su próxima conexión"
            >
              <ul className="est-lista cli-pendientes">
                {pendientes.map((p) => (
                  <li key={p.cedula}>
                    <span>
                      <strong>{p.nombre_completo ?? p.cedula}</strong>
                      <span className="celda-secundaria mono">
                        {" "}
                        {p.cedula}
                        {!p.persona_existe && " · todavía no se registró"}
                      </span>
                    </span>
                    <span className="cli-pendiente-valores">
                      {(p.down_mbps !== null || p.up_mbps !== null) && (
                        <span>
                          ↓ {vel(p.down_mbps ?? velocidadPredeterminada.down)} ·
                          ↑ {vel(p.up_mbps ?? velocidadPredeterminada.up)}
                        </span>
                      )}
                      {p.minutos !== null && (
                        <span>
                          {p.minutos === 0 ? "sin límite" : `${p.minutos} min`}
                        </span>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            </Tarjeta>
          </div>
        )}
      </div>
    </section>
  );
}
