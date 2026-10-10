import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { api, getStoredToken, setStoredToken, registrarSesionVencida } from "../api/client";
import type { AuthUser } from "../api/types";

interface AuthContextValue {
    user: AuthUser | null;
    loading: boolean;
    // true cuando se salió por vencimiento y no por tocar "Salir": el login lo
    // usa para explicar por qué volvió a esta pantalla.
    sesionVencida: boolean;
    login: (username: string, password: string) => Promise<void>;
    logout: () => void;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
    const [user, setUser] = useState<AuthUser | null>(null);
    const [loading, setLoading] = useState(true);
    const [sesionVencida, setSesionVencida] = useState(false);

    // El cliente de API avisa cuando el servidor rechaza el token. Sin esto, el
    // panel se quedaba en pantalla consultando cada pocos segundos y mostrando
    // un error nuevo cada vez, sin volver nunca al login.
    useEffect(() => {
        registrarSesionVencida(() => {
            setUser(null);
            setSesionVencida(true);
        });
        return () => registrarSesionVencida(null);
    }, []);

    useEffect(() => {
        const token = getStoredToken();
        if (!token) {
            setLoading(false);
            return;
        }
        api
            .me()
            .then((res) => setUser(res.user))
            .catch(() => setStoredToken(null))
            .finally(() => setLoading(false));
    }, []);

    async function login(username: string, password: string): Promise<void> {
        const res = await api.login(username, password);
        setStoredToken(res.token);
        setUser(res.user);
        setSesionVencida(false);
    }

    function logout(): void {
        setStoredToken(null);
        setUser(null);
        setSesionVencida(false);
    }

    return (
        <AuthContext.Provider value={{ user, loading, sesionVencida, login, logout }}>
            {children}
        </AuthContext.Provider>
    );
}

export function useAuth(): AuthContextValue {
    const ctx = useContext(AuthContext);
    if (!ctx) {
        throw new Error("useAuth debe usarse dentro de <AuthProvider>");
    }
    return ctx;
}
