import { useState } from "react";
import { Ban, Gauge, Timer } from "lucide-react";
import type { ClienteConectado } from "../api/types";
import { textoTiempoSesion } from "../utils/tiempoSesion";
import { textoAnchoDeBanda } from "../utils/velocidad";
import { BotonAccion } from "./BotonAccion";
import { useOrdenTabla, TituloOrdenable } from "../hooks/useOrdenTabla";
import type { VistaRed } from "./TarjetaRed";
import { NombreCliente, LeyendaNombreCliente } from "./NombreCliente";
import { FilasEsqueleto } from "./Esqueleto";

interface Props {
  clientes: ClienteConectado[];
  cargando: boolean;
  // Velocidad que aplica cuando el cliente NO tiene ancho de banda propio —
  // siempre se muestra un número real, nunca la palabra "Normal".
  velocidadPredeterminada: { down: number; up: number };
  // Un bloqueado puede seguir asociado a la red (el bloqueo se aplica en el
  // portal, no en la radio), así que hay que poder marcarlo acá.
  macsBloqueadas: Set<string>;
  onBloquear: (cliente: ClienteConectado) => void;
  onAnchoDeBanda: (cliente: ClienteConectado) => void;
  onExtenderSesion: (cliente: ClienteConectado) => void;
  // Lo que se eligió en la tarjeta de la red, arriba: la tabla muestra lo
  // mismo que se está leyendo ahí.
  vista: VistaRed;
  onVerTodos: () => void;
}

// Con sesión vigente: es lo que tiene internet. Mismo criterio que el backend
// (getActiveSessionsCount) y que la tarjeta de arriba.
export function tieneSesion(c: ClienteConectado): boolean {
  return c.sesionSinVencimiento || c.segundosRestantes !== null;
}

function identificador(c: ClienteConectado): {
  principal: string;
  secundario: string;
} {
  if (c.nombre && c.cedula)
    return { principal: c.nombre, secundario: c.cedula };
  if (c.cedula) return { principal: c.cedula, secundario: "Nombre pendiente" };
  return { principal: "Sin registrar", secundario: c.mac };
}

export function ConnectedDevices({
  clientes,
  cargando,
  velocidadPredeterminada,
  macsBloqueadas,
  onBloquear,
  onAnchoDeBanda,
  onExtenderSesion,
  vista,
  onVerTodos,
}: Props) {
  const [busqueda, setBusqueda] = useState("");

  const deLaVista = clientes.filter((c) =>
    vista === "navegando"
      ? tieneSesion(c)
      : vista === "sin_sesion"
        ? !tieneSesion(c)
        : true,
  );

  const filtrados = deLaVista.filter((c) => {
    if (!busqueda.trim()) return true;
    const t = busqueda.toLowerCase();
    return (
      (c.nombre ?? "").toLowerCase().includes(t) ||
      (c.cedula ?? "").toLowerCase().includes(t) ||
      c.dispositivo.toLowerCase().includes(t) ||
      (c.ip ?? "").includes(t) ||
      c.mac.includes(t)
    );
  });

  // El orden se aplica DESPUÉS del filtro: si se ordenara antes, buscar
  // reordenaría la tabla por su cuenta.
  const { filas, orden, alTocarTitulo } = useOrdenTabla(filtrados, {
    // La clave es lo que se LEE en la celda, no un dato de más adentro.
    // Con la MAC de respaldo, los "Sin registrar" salían ARRIBA al ordenar
    // de la A a la Z, porque los dos puntos y los dígitos van antes que las
    // letras. Sin nombre ni cédula no hay dato: va null y cae al final.
    cliente: (c) => c.nombre ?? c.cedula,
    dispositivo: (c) => c.dispositivo,
    ip: (c) => c.ip,
    // Se ordena por la bajada, que es lo que la gente mira. Sin velocidad
    // propia le aplica la del sistema, y ése es el número que corresponde.
    ancho: (c) => c.anchoDeBanda?.down ?? velocidadPredeterminada.down,
    // Una sesión que no vence es la más larga posible, no un dato que falta.
    tiempo: (c) =>
      c.sesionSinVencimiento ? Number.MAX_SAFE_INTEGER : c.segundosRestantes,
  });

  // Rediseño 1.24.0: mismo contenido y botones, con la estética del resto
  // del panel. Buscador en una barra, tabla en caja, y las reglas de la
  // tabla de clientes: la pastilla marca la EXCEPCIÓN (velocidad o tiempo
  // propios, bloqueo), el fondo amarillo al exclusivo y una franja roja al
  // equipo bloqueado.
  return (
    <section className="panel">
      <header className="panel-header">
        <div>
          <h2>Dispositivos conectados</h2>
          <p className="panel-sub conn-sub">
            {cargando && clientes.length === 0 ? (
              "Consultando…"
            ) : vista === "conectados" ? (
              `${clientes.length} ${clientes.length === 1 ? "equipo" : "equipos"} en la red`
            ) : (
              <>
                Mostrando{" "}
                {vista === "navegando"
                  ? "los que navegan"
                  : "los que están sin sesión"}
                : {deLaVista.length} de {clientes.length}.{" "}
                <button
                  type="button"
                  className="enlace-boton"
                  onClick={onVerTodos}
                >
                  Mostrar todos
                </button>
              </>
            )}
          </p>
        </div>
        <span className="conn-leyendas">
          {clientes.some((c) => c.nombrePorCliente) && <LeyendaNombreCliente />}
          <span className="reg-leyenda-exclusivo">Exclusivo</span>
        </span>
      </header>

      <div className="est-cuerpo logs-nuevo">
        <div className="cli-caja">
          <div className="cli-barra conn-barra">
            <input
              className="buscador hist-buscar"
              type="search"
              placeholder="Buscar por nombre, cédula, dispositivo o IP"
              value={busqueda}
              onChange={(e) => setBusqueda(e.target.value)}
            />
          </div>
          <div className="table-wrap cli-tabla conn-tabla">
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
                    campo="dispositivo"
                    orden={orden}
                    alTocar={alTocarTitulo}
                  >
                    Dispositivo
                  </TituloOrdenable>
                  <TituloOrdenable
                    campo="ip"
                    orden={orden}
                    alTocar={alTocarTitulo}
                  >
                    IP
                  </TituloOrdenable>
                  <TituloOrdenable
                    campo="ancho"
                    orden={orden}
                    alTocar={alTocarTitulo}
                  >
                    Ancho de banda
                  </TituloOrdenable>
                  <TituloOrdenable
                    campo="tiempo"
                    orden={orden}
                    alTocar={alTocarTitulo}
                  >
                    Tiempo de sesión
                  </TituloOrdenable>
                  <th className="col-acciones">Acciones</th>
                </tr>
              </thead>
              <tbody>
                {cargando && clientes.length === 0 && (
                  <FilasEsqueleto columnas={["cliente", "cliente", "texto", "corto", "corto", "acciones"]} />
                )}
                {filas.map((c) => {
                  const id = identificador(c);
                  // Siempre en números: si no tiene velocidad propia, se muestra
                  // la predeterminada actual (nunca la palabra "Normal").
                  const down =
                    c.anchoDeBanda?.down ?? velocidadPredeterminada.down;
                  const up = c.anchoDeBanda?.up ?? velocidadPredeterminada.up;
                  // Mismo criterio que la lista de exclusivos: velocidad propia,
                  // tiempo propio en esta sesión, o tiempo fijo por dispositivo.
                  const esExclusivo =
                    c.anchoDeBanda !== null ||
                    c.minutosAsignados !== null ||
                    c.minutosPersistentes !== null;
                  const bloqueado = macsBloqueadas.has(c.mac);
                  return (
                    <tr
                      key={c.mac}
                      className={`${esExclusivo ? "fila-exclusiva" : ""} ${bloqueado ? "conn-fila--bloqueado" : ""}`}
                    >
                      <td>
                        <div className="celda-principal">
                          {c.nombre && c.cedula ? (
                            <NombreCliente nombre={id.principal} porCliente={c.nombrePorCliente} />
                          ) : (
                            id.principal
                          )}
                        </div>
                        <div className="celda-secundaria mono">
                          {id.secundario}
                        </div>
                      </td>
                      <td>
                        <div className="celda-principal">{c.dispositivo}</div>
                        <div className="celda-secundaria mono">{c.mac}</div>
                      </td>
                      <td className="mono">{c.ip ?? "—"}</td>
                      <td>
                        {/* La pastilla marca la excepción: la velocidad
                                            normal va como texto, la propia resaltada. */}
                        {c.anchoDeBanda ? (
                          <span className="chip chip-exclusivo">
                            {textoAnchoDeBanda(down, up)}
                          </span>
                        ) : (
                          <span className="celda-valor">
                            {textoAnchoDeBanda(down, up)}
                          </span>
                        )}
                      </td>
                      <td>
                        {bloqueado ||
                        c.sesionSinVencimiento ||
                        c.minutosAsignados !== null ? (
                          <span
                            className={`chip ${bloqueado ? "chip-peligro" : "chip-exclusivo"}`}
                          >
                            {textoTiempoSesion(
                              c.segundosRestantes,
                              c.sesionSinVencimiento,
                              bloqueado,
                            )}
                          </span>
                        ) : (
                          <span className="celda-valor">
                            {textoTiempoSesion(
                              c.segundosRestantes,
                              c.sesionSinVencimiento,
                              bloqueado,
                            )}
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
                          />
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
                    <td colSpan={6} className="empty-row">
                      {clientes.length === 0
                        ? "No hay dispositivos conectados en este momento"
                        : deLaVista.length === 0
                          ? vista === "navegando"
                            ? "Nadie está navegando en este momento"
                            : "Todos los conectados tienen sesión"
                          : "Ningún dispositivo coincide con la búsqueda"}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </section>
  );
}
