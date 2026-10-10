-- Cajas POS conectadas por WebSocket
CREATE TABLE IF NOT EXISTS devices (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    device_identifier VARCHAR(100) NOT NULL UNIQUE, -- generado y persistido por el cliente POS (localStorage)
    label             VARCHAR(100),                 -- nombre visible, ej. "Caja 12"
    ip_address        VARCHAR(45),
    user_agent        VARCHAR(255),
    status            VARCHAR(20) NOT NULL DEFAULT 'disconnected' CHECK (status IN ('connected', 'disconnected')),
    connected_at      TIMESTAMPTZ,
    last_seen_at      TIMESTAMPTZ,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_devices_status ON devices (status);
