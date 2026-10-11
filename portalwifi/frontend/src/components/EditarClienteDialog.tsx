import { useEffect, useMemo, useState } from "react";
import { Trash2 } from "lucide-react";
import { api, ApiError } from "../api/client";
import type { PersonaRegistrada } from "../api/types";
import { ConfirmDialog, type CambioPendiente } from "./ConfirmDialog";
import { PasswordConfirmDialog } from "./PasswordConfirmDialog";
import { NombreCliente } from "./NombreCliente";

export interface OpcionPersona {
    cedula: string;
    nombre: string | null;
    // El nombre lo escribió la persona en el portal (1.28.0).
    nombrePorCliente?: boolean;
    telefonos: string[];
}

// Los que no tienen nombre van al final de la lista.
//
// "Sin nombre" incluye la etiqueta que deja el sistema cuando se le acabaron
// las pasadas por la API ("No Encontrado"): tampoco es un nombre real, y son
// justamente los casos que hay que revisar — pero no los que se buscan primero
// cuando uno entra a corregir a alguien puntual.
const ETIQUETAS_SIN_NOMBRE = ["No Encontrado"];

// Los mismos que acepta parseCedula en el backend y que ofrece el portal:
// V (venezolano), E (extranjero), J (jurídico), G (gobierno), P (pasaporte),
// C (consejo comunal).
//
// Cuántos dígitos admite cada uno. Tiene que coincidir con LARGOS_DE_DOCUMENTO
// del backend: las cédulas de personas (V y E) van de 7 a 8 dígitos, y los
// documentos de empresas y organismos llegan a 9.
const LARGOS_DE_DOCUMENTO: Record<string, number[]> = {
    V: [7, 8],
    E: [7, 8],
    J: [7, 8, 9],
    G: [7, 8, 9],
    P: [7, 8, 9],
};

const TIPOS_DOCUMENTO = Object.keys(LARGOS_DE_DOCUMENTO);

function tieneNombreReal(p: OpcionPersona): boolean {
    if (!p.nombre) return false;
    return !ETIQUETAS_SIN_NOMBRE.includes(p.nombre);
}

// "V-12345678" -> { tipo: "V", numero: "12345678" }, para poder mostrarla en
// dos controles separados como hace el portal.
function partirCedula(cedula: string): { tipo: string; numero: string } {
    const m = cedula.trim().toUpperCase().match(/^([VEJGP])-?(\d*)$/);
    if (!m) return { tipo: "V", numero: cedula.replace(/\D/g, "") };
    return { tipo: m[1], numero: m[2] };
}

interface Props {
    abierto: boolean;
    // A quiénes se puede editar. El diálogo arranca pidiendo elegir uno,
    // porque el botón que lo abre está arriba del listado y no sabe de qué
    // fila se trata.
    personas: OpcionPersona[];
    onCerrar: () => void;
    // Se llama cuando algo cambió, para que la lista de atrás se actualice.
    onCambio: () => void;
}

// Edición de una persona registrada.
//
// Dos columnas: a la izquierda el buscador con la lista, a la derecha la ficha
// de quien se elija. La ventana arranca angosta y se ensancha al seleccionar a
// alguien, para no mostrar media pantalla vacía mientras se busca.
//
// El nombre se muestra pero no se toca: no lo escribe nadie, lo trae la API de
// cédulas. Lo editable es la cédula (que es lo que la gente tipea mal en el
// portal) y el teléfono.
export function EditarClienteDialog({ abierto, personas, onCerrar, onCambio }: Props) {
    const [cedula, setCedula] = useState<string | null>(null);
    const [persona, setPersona] = useState<PersonaRegistrada | null>(null);
    const [cargando, setCargando] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [aviso, setAviso] = useState<string | null>(null);
    const [guardando, setGuardando] = useState(false);

    const [busqueda, setBusqueda] = useState("");
    const [nacionalidad, setNacionalidad] = useState("V");
    const [nombreEdit, setNombreEdit] = useState("");
    const [numeroCedula, setNumeroCedula] = useState("");
    const [telefonoEdit, setTelefonoEdit] = useState("");
    // Confirmación en dos tiempos para borrar un teléfono de la lista.
    const [telefonoPorBorrar, setTelefonoPorBorrar] = useState<string | null>(null);
    // Lo mismo para desvincular un equipo: es más grave todavía, porque al
    // equipo se le corta el internet en el momento.
    const [equipoPorBorrar, setEquipoPorBorrar] = useState<string | null>(null);

    const [confirmarGuardado, setConfirmarGuardado] = useState(false);
    const [confirmarBorrado, setConfirmarBorrado] = useState(false);

    function aplicarCedula(valor: string): void {
        const { tipo, numero } = partirCedula(valor);
        setNacionalidad(tipo);
        setNumeroCedula(numero);
    }

    // Se limpia tanto al abrir como al CERRAR.
    //
    // Limpiar solo al abrir no alcanzaba: el efecto corre después del primer
    // render, así que al reabrir la ventana se veía un instante con la ficha
    // del cliente anterior desplegada, y recién entonces se encogía. Limpiando
    // al cerrar, la próxima vez ya arranca angosta.
    useEffect(() => {
        setCedula(null);
        setPersona(null);
        setBusqueda("");
        setError(null);
        setAviso(null);
        setTelefonoPorBorrar(null);
        setEquipoPorBorrar(null);
        setConfirmarGuardado(false);
        setConfirmarBorrado(false);
    }, [abierto]);

    // Sin búsqueda salen todos. El orden es siempre el mismo: primero los que
    // tienen nombre de verdad (alfabético), después los que no (por cédula),
    // que son los que hay que revisar pero no los que uno busca de memoria.
    const encontrados = useMemo(() => {
        const t = busqueda.trim().toLowerCase();
        const coincide = (p: OpcionPersona): boolean =>
            !t ||
            (p.nombre ?? "").toLowerCase().includes(t) ||
            p.cedula.toLowerCase().includes(t) ||
            p.telefonos.some((tel) => tel.includes(t));

        return personas.filter(coincide).sort((a, b) => {
            const na = tieneNombreReal(a);
            const nb = tieneNombreReal(b);
            if (na !== nb) return na ? -1 : 1;
            if (na) return (a.nombre ?? "").localeCompare(b.nombre ?? "", "es");
            return a.cedula.localeCompare(b.cedula, "es");
        });
    }, [personas, busqueda]);

    useEffect(() => {
        if (!abierto || !cedula) return;
        setCargando(true);
        setError(null);
        setAviso(null);
        setTelefonoPorBorrar(null);
        setEquipoPorBorrar(null);
        api.getPersona(cedula)
            .then((p) => {
                setPersona(p);
                aplicarCedula(p.cedula);
                setTelefonoEdit(p.telefonos.length === 1 ? p.telefonos[0] : "");
                setNombreEdit(p.nombre_completo ?? "");
            })
            .catch((err) => setError(err instanceof ApiError ? err.message : "No se pudo cargar el cliente"))
            .finally(() => setCargando(false));
    }, [abierto, cedula]);

    useEffect(() => {
        if (!abierto) return;
        function onKey(e: KeyboardEvent): void {
            // Escape cierra el diálogo principal, pero no cuando hay una
            // confirmación encima: ahí la tiene que cerrar ella.
            if (e.key === "Escape" && !confirmarGuardado && !confirmarBorrado) onCerrar();
        }
        document.addEventListener("keydown", onKey);
        return () => document.removeEventListener("keydown", onKey);
    }, [abierto, onCerrar, confirmarGuardado, confirmarBorrado]);

    if (!abierto) return null;

    async function aplicar(accion: () => Promise<PersonaRegistrada>, mensaje: string): Promise<void> {
        setGuardando(true);
        setError(null);
        setAviso(null);
        try {
            const p = await accion();
            setPersona(p);
            // Si se corrigió la cédula, el selector tiene que seguir apuntando
            // a la persona correcta: la vieja ya no existe.
            setCedula(p.cedula);
            aplicarCedula(p.cedula);
            setTelefonoEdit(p.telefonos.length === 1 ? p.telefonos[0] : "");
            setTelefonoPorBorrar(null);
            setEquipoPorBorrar(null);
            setAviso(mensaje);
            onCambio();
        } catch (err) {
            setError(err instanceof ApiError ? err.message : "No se pudo guardar el cambio");
        } finally {
            setGuardando(false);
        }
    }

    // Mismas exigencias que el portal, y dependen del tipo elegido.
    // El nombre de una cédula V o E lo trae la consulta al registro civil: si se
    // escribiera a mano, el proceso de fondo lo pisaría en su próximo ciclo y el
    // cambio se perdería sin explicación. El de una empresa u organismo lo
    // escribió una persona al registrarse, así que es el único que tiene sentido
    // corregir desde acá.
    const nombreEditable = nacionalidad !== "V" && nacionalidad !== "E";
    // Al menos dos LETRAS, la misma regla que usa el portal y que revalida el
    // servidor.
    const nombreValido = (nombreEdit.match(/\p{L}/gu)?.length ?? 0) >= 2;
    const nombreCambio =
        nombreEditable && nombreEdit.trim() !== (persona?.nombre_completo ?? "") && nombreValido;

    const largosPermitidos = LARGOS_DE_DOCUMENTO[nacionalidad] ?? [7, 8, 9];
    const largoMaximo = largosPermitidos[largosPermitidos.length - 1];
    const cedulaValida = largosPermitidos.includes(numeroCedula.length);
    const cedulaEdit = `${nacionalidad}-${numeroCedula}`;
    const ayudaLargo =
        largosPermitidos.length === 2
            ? `El documento ${nacionalidad} lleva 7 u 8 dígitos.`
            : `El documento ${nacionalidad} lleva 7, 8 o 9 dígitos.`;

    const unSoloTelefono = (persona?.telefonos.length ?? 0) === 1;
    const telefonoLimpio = telefonoEdit.replace(/\D/g, "");
    const telefonoValido = telefonoLimpio.length === 11;
    const telefonoCambio = unSoloTelefono && telefonoLimpio !== persona?.telefonos[0];
    const cedulaCambio = persona !== null && cedulaEdit !== persona.cedula;

    // Lo que se va a aplicar al guardar, para mostrarlo en la confirmación.
    const cambios: CambioPendiente[] = [];
    if (persona) {
        if (cedulaCambio) {
            cambios.push({ etiqueta: "Cédula", antes: persona.cedula, despues: cedulaEdit });
        }
        if (telefonoCambio) {
            cambios.push({ etiqueta: "Teléfono", antes: persona.telefonos[0] ?? "—", despues: telefonoLimpio });
        }
        if (nombreCambio) {
            cambios.push({
                etiqueta: "Nombre",
                antes: persona.nombre_completo ?? "—",
                despues: nombreEdit.trim(),
            });
        }
    }

    const hayCambios = cambios.length > 0;
    const puedeGuardar =
        hayCambios && (!cedulaCambio || cedulaValida) && (!telefonoCambio || telefonoValido) && !guardando;

    // Los dos cambios van uno después del otro y no en una sola llamada porque
    // son endpoints distintos. Si el primero falla, el segundo no se intenta:
    // así no queda la cédula cambiada y el teléfono sin cambiar sin que nadie
    // se entere.
    async function guardarCambios(): Promise<void> {
        setConfirmarGuardado(false);
        if (!persona) return;

        setGuardando(true);
        setError(null);
        setAviso(null);
        try {
            let actualizada = persona;
            if (cedulaCambio) {
                actualizada = await api.setCedula(actualizada.cedula, cedulaEdit);
            }
            if (telefonoCambio) {
                actualizada = await api.setTelefono(actualizada.cedula, telefonoLimpio);
            }
            if (nombreCambio) {
                actualizada = await api.setNombre(actualizada.cedula, nombreEdit.trim());
            }

            setPersona(actualizada);
            setCedula(actualizada.cedula);
            aplicarCedula(actualizada.cedula);
            setTelefonoEdit(actualizada.telefonos.length === 1 ? actualizada.telefonos[0] : "");
            setNombreEdit(actualizada.nombre_completo ?? "");
            setAviso(
                cedulaCambio
                    ? "Cambios guardados. El nombre se va a completar solo en la próxima consulta."
                    : "Cambios guardados."
            );
            onCambio();
        } catch (err) {
            setError(err instanceof ApiError ? err.message : "No se pudieron guardar los cambios");
        } finally {
            setGuardando(false);
        }
    }

    async function borrarCliente(): Promise<void> {
        setConfirmarBorrado(false);
        if (!persona) return;

        setGuardando(true);
        setError(null);
        setAviso(null);
        try {
            await api.borrarPersona(persona.cedula);
            setPersona(null);
            setCedula(null);
            setAviso("Cliente borrado.");
            onCambio();
        } catch (err) {
            setError(err instanceof ApiError ? err.message : "No se pudo borrar el cliente");
        } finally {
            setGuardando(false);
        }
    }

    return (
        // El fondo no cierra la ventana, igual que en el resto de los diálogos.
        <div className="modal-overlay" role="presentation">
            <div
                className={`modal-card modal-editar ${persona ? "con-ficha" : ""}`}
                role="dialog"
                aria-modal="true"
            >
                <h3>Editar cliente registrado</h3>

                <div className="editar-cuerpo">
                    {/* Columna izquierda: buscador + lista */}
                    <div className="editar-columna-lista">
                        <label className="editar-etiqueta" htmlFor="editar-buscar">
                            Buscar cliente
                        </label>
                        <input
                            id="editar-buscar"
                            className="input-ajuste buscador-clientes"
                            type="search"
                            placeholder="Nombre, cédula o teléfono"
                            value={busqueda}
                            onChange={(e) => setBusqueda(e.target.value)}
                            disabled={guardando}
                            autoComplete="off"
                        />
                        <ul className="editar-lista">
                            {encontrados.map((p) => (
                                <li key={p.cedula}>
                                    <button
                                        type="button"
                                        className={`editar-lista-item ${p.cedula === cedula ? "activo" : ""}`}
                                        onClick={() => setCedula(p.cedula)}
                                        disabled={guardando}
                                    >
                                        <span className="editar-lista-nombre">
                                            {tieneNombreReal(p) ? (
                                                <NombreCliente nombre={p.nombre ?? ""} porCliente={p.nombrePorCliente} />
                                            ) : (
                                                <em className="celda-secundaria">{p.nombre ?? "Sin nombre"}</em>
                                            )}
                                        </span>
                                        <span className="editar-lista-datos mono">
                                            {p.cedula}
                                            {p.telefonos.length > 0 && ` · ${p.telefonos.join(" · ")}`}
                                        </span>
                                    </button>
                                </li>
                            ))}
                            {encontrados.length === 0 && (
                                <li className="editar-lista-vacia">Ningún cliente coincide con la búsqueda</li>
                            )}
                        </ul>
                        <span className="prompt-ayuda">
                            {busqueda.trim()
                                ? `${encontrados.length} de ${personas.length}`
                                : `${personas.length} clientes. Los que no tienen nombre quedan al final.`}
                        </span>
                    </div>

                    {/* Columna derecha: la ficha, solo cuando hay alguien elegido */}
                    {persona && (
                        // La `key` hace que React vuelva a montar la ficha al
                        // cambiar de cliente. Sin ella el div se conserva y
                        // solo cambia su contenido, así que la animación de
                        // entrada se veía una sola vez, al elegir al primero.
                        // El estado de los campos vive en este componente, no
                        // adentro, así que volver a montarla no pierde nada.
                        <div className="editar-columna-ficha" key={persona.cedula}>
                            {cargando && <p className="modal-descripcion">Consultando…</p>}
                            {error && <p className="error-text">{error}</p>}
                            {aviso && <p className="ok-text">{aviso}</p>}

                            <div className="editar-campo">
                                <span className="editar-etiqueta">Nombre</span>
                                {nombreEditable ? (
                                    <>
                                        <input
                                            className="input-ajuste"
                                            type="text"
                                            maxLength={120}
                                            value={nombreEdit}
                                            onChange={(e) => setNombreEdit(e.target.value)}
                                            placeholder="Nombre de la empresa u organismo"
                                            disabled={guardando}
                                        />
                                        <span className="prompt-ayuda">
                                            {nombreEdit.trim().length > 0 && !nombreValido
                                                ? "El nombre necesita al menos 2 letras."
                                                : "Se puede corregir: a este documento no lo resuelve la consulta de cédula."}
                                        </span>
                                    </>
                                ) : (
                                    <>
                                        <div className="editar-valor-fijo">
                                            {persona.nombre_completo ? (
                                                <NombreCliente
                                                    nombre={persona.nombre_completo}
                                                    porCliente={persona.nombre_por_cliente}
                                                />
                                            ) : (
                                                <span className="celda-secundaria">
                                                    Pendiente — lo completa el sistema en la próxima consulta
                                                </span>
                                            )}
                                        </div>
                                        <span className="prompt-ayuda">
                                            No se puede modificar: lo trae la consulta de cédula, no se escribe a mano.
                                        </span>
                                    </>
                                )}
                            </div>

                            <div className="editar-campo">
                                <label className="editar-etiqueta" htmlFor="editar-cedula">
                                    Cédula
                                </label>
                                <div className="editar-fila">
                                    <select
                                        className="input-ajuste select-nacionalidad"
                                        value={nacionalidad}
                                        onChange={(e) => {
                                            const tipo = e.target.value;
                                            setNacionalidad(tipo);
                                            // Si venía de un tipo que admite 9
                                            // dígitos y el nuevo no, se recorta
                                            // en vez de quedar en un estado que
                                            // nunca se va a poder guardar.
                                            const max = (LARGOS_DE_DOCUMENTO[tipo] ?? [9]).slice(-1)[0];
                                            setNumeroCedula((n) => n.slice(0, max));
                                        }}
                                        disabled={guardando}
                                        aria-label="Tipo de documento"
                                    >
                                        {TIPOS_DOCUMENTO.map((t) => (
                                            <option key={t} value={t}>
                                                {t}
                                            </option>
                                        ))}
                                    </select>
                                    <input
                                        id="editar-cedula"
                                        className="input-ajuste mono"
                                        type="text"
                                        inputMode="numeric"
                                        maxLength={largoMaximo}
                                        autoComplete="off"
                                        value={numeroCedula}
                                        onChange={(e) => setNumeroCedula(e.target.value.replace(/\D/g, ""))}
                                        placeholder="Número de cédula"
                                        disabled={guardando}
                                    />
                                </div>
                                <span className="prompt-ayuda">
                                    {numeroCedula.length > 0 && !cedulaValida
                                        ? ayudaLargo
                                        : "Al cambiarla, el nombre se borra: pertenecía a la cédula anterior."}
                                </span>
                            </div>

                            <div className="editar-campo">
                                <span className="editar-etiqueta">
                                    {persona.telefonos.length > 1
                                        ? `Teléfonos (${persona.telefonos.length})`
                                        : "Teléfono"}
                                </span>

                                {persona.telefonos.length === 0 && (
                                    <div className="editar-valor-fijo celda-secundaria">Sin teléfono registrado</div>
                                )}

                                {unSoloTelefono && (
                                    <>
                                        <input
                                            className="input-ajuste mono"
                                            type="tel"
                                            inputMode="numeric"
                                            maxLength={11}
                                            value={telefonoEdit}
                                            onChange={(e) => setTelefonoEdit(e.target.value.replace(/\D/g, ""))}
                                            placeholder="04121234567"
                                            disabled={guardando}
                                        />
                                        <span className="prompt-ayuda">
                                            {telefonoEdit.length === 0 || telefonoValido
                                                ? "11 dígitos. No se puede borrar el único teléfono: corregilo acá."
                                                : `Faltan ${11 - telefonoLimpio.length} dígitos.`}
                                        </span>
                                    </>
                                )}

                                {persona.telefonos.length > 1 && (
                                    <>
                                        <ul className="editar-telefonos">
                                            {persona.telefonos.map((t) => (
                                                <li key={t}>
                                                    <span className="mono">{t}</span>
                                                    {telefonoPorBorrar === t ? (
                                                        <span className="editar-confirmar">
                                                            <button
                                                                type="button"
                                                                className="btn-peligro-texto"
                                                                disabled={guardando}
                                                                onClick={() =>
                                                                    void aplicar(
                                                                        () =>
                                                                            api.borrarTelefono(persona.cedula, t),
                                                                        "Teléfono borrado."
                                                                    )
                                                                }
                                                            >
                                                                Confirmar
                                                            </button>
                                                            <button
                                                                type="button"
                                                                className="btn-texto"
                                                                onClick={() => setTelefonoPorBorrar(null)}
                                                            >
                                                                Cancelar
                                                            </button>
                                                        </span>
                                                    ) : (
                                                        <button
                                                            type="button"
                                                            className="icon-btn"
                                                            title="Borrar este teléfono"
                                                            aria-label={`Borrar el teléfono ${t}`}
                                                            disabled={guardando}
                                                            onClick={() => setTelefonoPorBorrar(t)}
                                                        >
                                                            <Trash2 size={16} />
                                                        </button>
                                                    )}
                                                </li>
                                            ))}
                                        </ul>
                                        <span className="prompt-ayuda">
                                            Se acumulan cuando la misma cédula se registra con otro número. Cuando
                                            quede uno solo vas a poder corregirlo.
                                        </span>
                                    </>
                                )}
                            </div>

                            <div className="editar-campo">
                                <span className="editar-etiqueta">
                                    {persona.equipos.length === 1
                                        ? "Equipo"
                                        : `Equipos (${persona.equipos.length})`}
                                </span>

                                {persona.equipos.length === 0 && (
                                    <div className="editar-valor-fijo celda-secundaria">
                                        Todavía no se conectó con ningún equipo
                                    </div>
                                )}

                                {persona.equipos.length > 0 && (
                                    <>
                                        <ul className="editar-telefonos">
                                            {persona.equipos.map((e) => (
                                                <li key={e.mac}>
                                                    <span className="editar-equipo">
                                                        {e.dispositivo ? (
                                                            <>
                                                                <span className="editar-equipo-nombre">
                                                                    {e.dispositivo}
                                                                </span>
                                                                <span className="mono celda-secundaria">{e.mac}</span>
                                                            </>
                                                        ) : (
                                                            // Sin nombre, la dirección es lo único que hay: va sola
                                                            // y en el renglón de arriba.
                                                            <span className="mono editar-equipo-nombre">{e.mac}</span>
                                                        )}
                                                    </span>
                                                    {equipoPorBorrar === e.mac ? (
                                                        <span className="editar-confirmar">
                                                            <button
                                                                type="button"
                                                                className="btn-peligro-texto"
                                                                disabled={guardando}
                                                                onClick={() =>
                                                                    void aplicar(
                                                                        () =>
                                                                            api.borrarEquipo(persona.cedula, e.mac),
                                                                        "Equipo desvinculado. La próxima vez que se conecte va a tener que registrarse."
                                                                    )
                                                                }
                                                            >
                                                                Confirmar
                                                            </button>
                                                            <button
                                                                type="button"
                                                                className="btn-texto"
                                                                onClick={() => setEquipoPorBorrar(null)}
                                                            >
                                                                Cancelar
                                                            </button>
                                                        </span>
                                                    ) : (
                                                        <button
                                                            type="button"
                                                            className="icon-btn"
                                                            title="Desvincular este equipo"
                                                            aria-label={`Desvincular el equipo ${
                                                                e.dispositivo ?? e.mac
                                                            }`}
                                                            disabled={guardando}
                                                            onClick={() => setEquipoPorBorrar(e.mac)}
                                                        >
                                                            <Trash2 size={16} />
                                                        </button>
                                                    )}
                                                </li>
                                            ))}
                                        </ul>
                                        <span className="prompt-ayuda">
                                            Al desvincular uno se le corta el internet y la próxima vez que se
                                            conecte el portal le pide los datos de nuevo. Su historial anterior
                                            queda.
                                        </span>
                                    </>
                                )}
                            </div>

                            <div className="editar-acciones-ficha">
                                <button
                                    type="button"
                                    className="portal-btn"
                                    disabled={!puedeGuardar}
                                    onClick={() => setConfirmarGuardado(true)}
                                >
                                    Guardar cambios
                                </button>
                                <button
                                    type="button"
                                    className="portal-btn portal-btn-peligro"
                                    disabled={guardando}
                                    onClick={() => setConfirmarBorrado(true)}
                                >
                                    Borrar cliente
                                </button>
                            </div>
                        </div>
                    )}
                </div>

                {!persona && error && <p className="error-text">{error}</p>}
                {!persona && aviso && <p className="ok-text">{aviso}</p>}

                <div className="modal-acciones">
                    <button className="btn-secondary" type="button" onClick={onCerrar}>
                        Cerrar
                    </button>
                </div>
            </div>

            <ConfirmDialog
                abierto={confirmarGuardado}
                titulo="Confirmar los cambios"
                descripcion={
                    persona
                        ? `${persona.nombre_completo ?? persona.cedula} — esto se va a aplicar ahora.`
                        : undefined
                }
                cambios={cambios}
                textoConfirmar="Sí, guardar"
                onConfirmar={() => void guardarCambios()}
                onCancelar={() => setConfirmarGuardado(false)}
            />

            {/* Borrar pide además la contraseña: se lleva datos personales y el
                historial completo de esa persona, y no hay forma de recuperarlo. */}
            <PasswordConfirmDialog
                abierto={confirmarBorrado}
                titulo="Borrar este cliente"
                descripcion={
                    persona
                        ? `Se van a borrar ${persona.nombre_completo ?? persona.cedula} (${persona.cedula}), sus ` +
                          `${persona.telefonos.length === 1 ? "teléfono" : `${persona.telefonos.length} teléfonos`} y ` +
                          `todo su historial de conexiones (${persona.dispositivos} ${
                              persona.dispositivos === 1 ? "dispositivo" : "dispositivos"
                          }). No se puede deshacer.`
                        : undefined
                }
                textoConfirmar="Sí, borrar"
                onConfirmar={() => void borrarCliente()}
                onCancelar={() => setConfirmarBorrado(false)}
            />
        </div>
    );
}
