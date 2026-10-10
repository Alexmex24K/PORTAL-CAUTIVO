-- Códigos mostrados en las cajas POS
CREATE TABLE IF NOT EXISTS tokens (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    token             VARCHAR(12) NOT NULL,
    status            VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'expired', 'revoked')),
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at        TIMESTAMPTZ NOT NULL,
    revoked_at        TIMESTAMPTZ,
    created_by        UUID REFERENCES users(id) ON DELETE SET NULL, -- NULL = generado automáticamente por el sistema
    generation_reason VARCHAR(30) NOT NULL DEFAULT 'scheduled_rotation'
        CHECK (generation_reason IN ('initial', 'scheduled_rotation', 'manual_force'))
);

-- Solo puede existir UN token activo a la vez
CREATE UNIQUE INDEX IF NOT EXISTS idx_tokens_single_active
    ON tokens (status)
    WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_tokens_created_at ON tokens (created_at DESC);
