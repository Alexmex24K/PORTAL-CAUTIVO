-- Clientes de WiFi que se registraron con cédula + teléfono en el portal cautivo
CREATE TABLE IF NOT EXISTS wifi_clients (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    cedula          VARCHAR(20) NOT NULL UNIQUE, -- ej. "V-9565655"
    nombre_completo VARCHAR(200),                -- NULL si no se pudo verificar (API no configurada o consulta fallida)
    telefono        VARCHAR(11),                  -- exactamente 11 dígitos, o NULL si el dato recibido no era válido
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_wifi_clients_cedula ON wifi_clients (cedula);
