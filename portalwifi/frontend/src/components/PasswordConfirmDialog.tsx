import { useEffect, useState, type FormEvent } from "react";
import { api, ApiError } from "../api/client";
import type { CambioPendiente } from "./ConfirmDialog";

interface Props {
    abierto: boolean;
    titulo: string;
    descripcion?: string;
    cambios?: CambioPendiente[];
    textoConfirmar?: string;
    // Para usarla en algo que no es destructivo (abrir UniFi, 1.30.0): otro
    // encabezado y otro texto del campo, botón normal en vez de rojo, y quien
    // la usa verifica la contraseña con su propia ruta.
    encabezado?: string;
    etiquetaPassword?: string;
    peligro?: boolean;
    verificar?: (password: string) => Promise<boolean>;
    onConfirmar: () => void;
    onCancelar: () => void;
}

// Igual que ConfirmDialog, pero para acciones destructivas (borrar todos los
// clientes registrados) que además de "¿estás seguro?" piden re-confirmar
// la contraseña de la sesión actual. La verificación pasa por el backend
// (no compara nada en el navegador) y no cierra ni cambia la sesión.
export function PasswordConfirmDialog({
    abierto,
    titulo,
    descripcion,
    cambios = [],
    textoConfirmar = "Sí, confirmar",
    encabezado = "¿Estás seguro?",
    etiquetaPassword = "Escribí tu contraseña para confirmar",
    peligro = true,
    verificar,
    onConfirmar,
    onCancelar,
}: Props) {
    const [password, setPassword] = useState("");
    const [verificando, setVerificando] = useState(false);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        if (abierto) {
            setPassword("");
            setError(null);
        }
    }, [abierto]);

    useEffect(() => {
        if (!abierto) return;
        function onKey(e: KeyboardEvent): void {
            if (e.key === "Escape") onCancelar();
        }
        document.addEventListener("keydown", onKey);
        return () => document.removeEventListener("keydown", onKey);
    }, [abierto, onCancelar]);

    if (!abierto) return null;

    async function enviar(e: FormEvent): Promise<void> {
        e.preventDefault();
        setError(null);
        setVerificando(true);
        try {
            const ok = verificar ? await verificar(password) : (await api.verifyPassword(password)).ok;
            if (!ok) {
                setError("Contraseña incorrecta.");
                return;
            }
            onConfirmar();
        } catch (err) {
            setError(err instanceof ApiError ? err.message : "No se pudo verificar la contraseña.");
        } finally {
            setVerificando(false);
        }
    }

    return (
        // El fondo NO cierra la ventana (ver ConfirmDialog): acá además se
        // estaría perdiendo la contraseña ya escrita.
        <div className="modal-overlay" role="presentation">
            <form
                className="modal-card"
                onSubmit={enviar}
                role="dialog"
                aria-modal="true"
                aria-labelledby="password-confirm-titulo"
            >
                <h3 id="password-confirm-titulo">{encabezado}</h3>
                <p className="modal-subtitulo">{titulo}</p>
                {descripcion && <p className="modal-descripcion">{descripcion}</p>}

                {cambios.length > 0 && (
                    <ul className="modal-cambios">
                        {cambios.map((c) => (
                            <li key={c.etiqueta}>
                                <span className="modal-cambio-label">{c.etiqueta}</span>
                                <span className="modal-cambio-valores">
                                    <span className="modal-antes">{c.antes}</span>
                                    <span className="modal-flecha">→</span>
                                    <span className="modal-despues">{c.despues}</span>
                                </span>
                            </li>
                        ))}
                    </ul>
                )}

                <label className="modal-password-campo">
                    {etiquetaPassword}
                    <input
                        type="password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        autoFocus
                        autoComplete="current-password"
                        required
                    />
                </label>
                {error && <p className="error-text">{error}</p>}

                <div className="modal-acciones">
                    <button className="btn-secondary" type="button" onClick={onCancelar}>
                        Cancelar
                    </button>
                    <button className={peligro ? "portal-btn portal-btn-peligro" : "portal-btn"} type="submit" disabled={verificando}>
                        {verificando ? "Verificando..." : textoConfirmar}
                    </button>
                </div>
            </form>
        </div>
    );
}
