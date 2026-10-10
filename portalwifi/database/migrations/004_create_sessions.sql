-- Clientes de wifi que validaron un token y recibieron acceso
CREATE TABLE IF NOT EXISTS sessions (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    token_id     UUID NOT NULL REFERENCES tokens(id) ON DELETE CASCADE,
    client_mac   VARCHAR(17),
    client_ip    VARCHAR(45),
    session_time INTEGER NOT NULL, -- segundos de acceso otorgados
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at   TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_token_id ON sessions (token_id);
CREATE INDEX IF NOT EXISTS idx_sessions_created_at ON sessions (created_at DESC);
