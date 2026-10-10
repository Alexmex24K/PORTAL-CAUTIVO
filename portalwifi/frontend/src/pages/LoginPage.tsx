import { useState, type FormEvent } from "react";
import { useAuth } from "../context/AuthContext";
import { useTheme } from "../context/ThemeContext";

export function LoginPage() {
    const { login, sesionVencida } = useAuth();
    const { theme, toggleTheme } = useTheme();
    const [username, setUsername] = useState("");
    const [password, setPassword] = useState("");
    const [error, setError] = useState<string | null>(null);
    const [submitting, setSubmitting] = useState(false);

    async function handleSubmit(event: FormEvent): Promise<void> {
        event.preventDefault();
        setError(null);
        setSubmitting(true);
        try {
            await login(username, password);
        } catch (err) {
            setError(err instanceof Error ? err.message : "Error al iniciar sesión");
        } finally {
            setSubmitting(false);
        }
    }

    return (
        <div className="login-screen">
            <button className="icon-btn theme-toggle-floating" onClick={toggleTheme} aria-label="Cambiar tema" type="button">
                {theme === "dark" ? "☀️" : "🌙"}
            </button>
            <form className="card login-card" onSubmit={handleSubmit}>
                <img src="/logo.svg" className="login-logo" alt="Logo" />
                <h1>
                    <span className="marca-nombre">Portal</span>
                    <span className="marca-wifi">Wifi</span>
                </h1>
                <label>
                    Usuario
                    <input
                        value={username}
                        onChange={(e) => setUsername(e.target.value)}
                        autoFocus
                        autoComplete="username"
                        required
                    />
                </label>
                <label>
                    Contraseña
                    <input
                        type="password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        autoComplete="current-password"
                        required
                    />
                </label>
                {/* El aviso se calla apenas se escribe: ya se entendió por qué
                    volvió acá, y dejarlo puesto mientras reintenta molesta. */}
                {sesionVencida && !error && !username && !password && (
                    <p className="aviso-sesion">Tu sesión venció. Ingresá de nuevo para seguir.</p>
                )}
                {error && <p className="error-text">{error}</p>}
                <button className="btn-primary" type="submit" disabled={submitting}>
                    {submitting ? "Ingresando..." : "Ingresar"}
                </button>
            </form>
        </div>
    );
}
