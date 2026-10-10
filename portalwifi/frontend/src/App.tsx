import { AuthProvider, useAuth } from "./context/AuthContext";
import { ThemeProvider } from "./context/ThemeContext";
import { LoginPage } from "./pages/LoginPage";
import { DashboardPage } from "./pages/DashboardPage";

function AppContent() {
    const { user, loading } = useAuth();

    if (loading) {
        return <div className="full-screen-center">Cargando...</div>;
    }

    return user ? <DashboardPage /> : <LoginPage />;
}

export default function App() {
    return (
        <ThemeProvider>
            <AuthProvider>
                <AppContent />
            </AuthProvider>
        </ThemeProvider>
    );
}
