-- Sesiones de acceso a internet otorgadas a un cliente de WiFi ya registrado.
-- Una fila por cada vez que un MAC se conecta (registro nuevo o reconexión
-- dentro de la ventana de 24h) — así se puede saber si ese MAC ya se conectó
-- antes sin tener que volver a preguntar cédula/teléfono.
CREATE TABLE IF NOT EXISTS wifi_sessions (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id   UUID NOT NULL REFERENCES wifi_clients(id) ON DELETE CASCADE,
    mac_address VARCHAR(17) NOT NULL,
    ip_address  VARCHAR(45),
    started_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at  TIMESTAMPTZ NOT NULL,
    ended_at    TIMESTAMPTZ,
    status      VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'expired', 'kicked')),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- La última sesión por MAC es lo que decide si el portal muestra el formulario
-- completo o solo el botón "Conectarme" (ventana de 24h) y si aplica el
-- cooldown de reconexión tras ser expulsado.
CREATE INDEX IF NOT EXISTS idx_wifi_sessions_mac_created ON wifi_sessions (mac_address, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_wifi_sessions_status_expires ON wifi_sessions (status, expires_at);
CREATE INDEX IF NOT EXISTS idx_wifi_sessions_client_id ON wifi_sessions (client_id);
