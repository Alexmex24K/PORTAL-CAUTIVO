import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { readFileSync } from "fs";

// La versión del sistema (package.json) se muestra al pie de la barra lateral.
const VERSION = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf-8")).version as string;

// Apunta al NGINX local (HTTPS autofirmado en desarrollo). En producción el
// frontend se compila a estático y NGINX lo sirve desde el mismo origen que
// la API, así que este proxy solo importa para `npm run dev`.
const DEV_PROXY_TARGET = process.env.VITE_DEV_PROXY_TARGET || "https://localhost:8443";

export default defineConfig({
    plugins: [react()],
    define: { __APP_VERSION__: JSON.stringify(VERSION) },
    server: {
        port: 5173,
        proxy: {
            "/api": { target: DEV_PROXY_TARGET, changeOrigin: true, secure: false },
            "/ws": { target: DEV_PROXY_TARGET, changeOrigin: true, secure: false, ws: true },
        },
    },
});
