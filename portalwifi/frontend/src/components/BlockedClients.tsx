import { useMemo, useState } from "react";
import { Timer, LockOpen } from "lucide-react";
import type { ClienteBloqueado } from "../api/types";
import { BotonAccion } from "./BotonAccion";
import { useOrdenTabla, TituloOrdenable } from "../hooks/useOrdenTabla";
import { TablaEsqueleto } from "./Esqueleto";

// BLOQUEADOS (rediseño 1.20.0, simplificado en la 1.20.1)
//
// Una lista simple no necesita un informe: el usuario pidió menos texto. Las
// pestañas ya llevan las cantidades, así que quedan el título, una leyenda de
// colores (rojo de por vida, naranja por tiempo), el buscador y la lista.

interface Props {
  bloqueados: ClienteBloqueado[];
  // Primera carga del panel: todavía no se sabe si hay bloqueados.
  cargando?: boolean;
  onCambiarTiempo: (cliente: ClienteBloqueado) => void;
  onLiberar: (cliente: ClienteBloqueado) => void;
}

type Filtro = "todos" | "tiempo" | "vida";

const num = (n: number): string => n.toLocaleString("es-VE");

function restante(blockedUntil: string): number {
  return new Date(blockedUntil).getTime() - Date.now();
}

function textoRestante(ms: number): string {
  if (ms <= 0) return "Venciendo…";
  const minutos = Math.ceil(ms / 60_000);
  if (minutos < 60) return `${minutos} min`;
  const horas = Math.floor(minutos / 60);
  if (horas < 24) return `${horas} h ${minutos % 60} min`;
  const dias = Math.floor(horas / 24);
  return `${dias} ${dias === 1 ? "día" : "días"}`;
}

function fechaCorta(iso: string): string {
  const d = new Date(iso);
  return `${d.toLocaleDateString("es-VE", { day: "numeric", month: "short" })} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function BlockedClients({
  bloqueados,
  cargando = false,
  onCambiarTiempo,
  onLiberar,
}: Props) {
  const [filtro, setFiltro] = useState<Filtro>("todos");
  const [texto, setTexto] = useState("");

  const deVida = bloqueados.filter((b) => !b.blocked_until);
  const porTiempo = bloqueados.filter((b) => b.blocked_until);
  const visibles = useMemo(() => {
    const q = texto.trim().toLowerCase();
    return bloqueados.filter((b) => {
      if (filtro === "tiempo" && !b.blocked_until) return false;
      if (filtro === "vida" && b.blocked_until) return false;
      if (!q) return true;
      return [
        b.nombre_completo,
        b.cedula,
        b.telefono,
        b.mac_address,
        b.hostname,
        b.created_by,
      ]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q));
    });
  }, [bloqueados, filtro, texto]);

  // "Bloqueo" se ordena por cuándo se levanta; los de por vida duran más que
  // cualquier fecha, así que van al extremo y no al final como un dato que falta.
  const { filas, orden, alTocarTitulo } = useOrdenTabla(visibles, {
    cliente: (b) => b.nombre_completo ?? b.cedula,
    equipo: (b) => b.hostname ?? b.mac_address,
    bloqueo: (b) =>
      b.blocked_until ? new Date(b.blocked_until) : Number.MAX_SAFE_INTEGER,
    responsable: (b) => b.created_by,
  });

  return (
    <section className="panel">
      <header className="panel-header">
        <div>
          <h2>Clientes bloqueados</h2>
          <p className="panel-sub">
            <span className="cli-leyenda cli-leyenda--grave">De por vida</span>
            <span className="cli-leyenda cli-leyenda--atencion">
              Por tiempo: se liberan solos
            </span>
          </p>
        </div>
        <div className="tabs tabs-compacto">
          {(
            [
              ["todos", "Todos", bloqueados.length],
              ["tiempo", "Por tiempo", porTiempo.length],
              ["vida", "De por vida", deVida.length],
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
        {cargando && bloqueados.length === 0 ? (
          <div className="cli-caja">
            <TablaEsqueleto columnas={["cliente", "cliente", "texto", "texto", "acciones"]} etiqueta="Cargando bloqueados…" />
          </div>
        ) : bloqueados.length === 0 ? (
          <p className="est-vacio">
            Nadie está bloqueado. Se bloquea desde Conectados o Clientes
            Registrados.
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
                aria-label="Buscar bloqueados"
              />
            </div>
            {filas.length === 0 ? (
              <p className="est-vacio">
                Nadie coincide con la búsqueda.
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
                        campo="bloqueo"
                        orden={orden}
                        alTocar={alTocarTitulo}
                      >
                        Bloqueo
                      </TituloOrdenable>
                      <TituloOrdenable
                        campo="responsable"
                        orden={orden}
                        alTocar={alTocarTitulo}
                      >
                        Bloqueado por
                      </TituloOrdenable>
                      <th className="col-acciones">Acciones</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filas.map((b) => {
                      const vida = !b.blocked_until;
                      return (
                        <tr
                          key={b.id}
                          className={`niv ${vida ? "niv--grave" : "niv--atencion"}`}
                        >
                          <td>
                            <div className="celda-principal">
                              {b.nombre_completo ?? b.cedula ?? "Sin registrar"}
                              {b.es_exclusivo && (
                                <span className="cli-pastilla">Exclusivo</span>
                              )}
                            </div>
                            <div className="celda-secundaria mono">
                              {[b.cedula, b.telefono]
                                .filter(Boolean)
                                .join(" · ") || "—"}
                            </div>
                          </td>
                          <td>
                            {b.hostname ? (
                              <>
                                <div className="celda-principal">
                                  {b.hostname}
                                </div>
                                <div className="celda-secundaria mono">
                                  {b.mac_address}
                                </div>
                              </>
                            ) : (
                              <div className="celda-principal mono">
                                {b.mac_address}
                              </div>
                            )}
                          </td>
                          <td>
                            <span
                              className={`niv-etiqueta ${vida ? "niv-etiqueta--grave" : "niv-etiqueta--atencion"}`}
                            >
                              {vida
                                ? "De por vida"
                                : `${textoRestante(restante(b.blocked_until!))}`}
                            </span>
                            {!vida && (
                              <div className="celda-secundaria">
                                hasta el {fechaCorta(b.blocked_until!)}
                              </div>
                            )}
                          </td>
                          <td>
                            <div className="celda-principal">
                              {b.created_by ?? "—"}
                            </div>
                            <div className="celda-secundaria">
                              el {fechaCorta(b.created_at)}
                            </div>
                          </td>
                          <td className="col-acciones">
                            <div className="acciones-fila">
                              <BotonAccion
                                Icono={Timer}
                                etiqueta="Cambiar tiempo de bloqueo"
                                onClick={() => onCambiarTiempo(b)}
                              />
                              <BotonAccion
                                Icono={LockOpen}
                                etiqueta="Liberar"
                                onClick={() => onLiberar(b)}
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
      </div>
    </section>
  );
}
