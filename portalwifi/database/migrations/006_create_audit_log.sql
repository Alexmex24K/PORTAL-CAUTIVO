-- Auditoría de todo evento relevante del sistema
CREATE TABLE IF NOT EXISTS audit_log (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    action     VARCHAR(50) NOT NULL, -- token_generated, token_forced, token_validate_success, token_validate_fail, admin_login, admin_login_failed, settings_updated...
    actor      VARCHAR(50) NOT NULL DEFAULT 'system',
    actor_id   UUID REFERENCES users(id) ON DELETE SET NULL,
    ip_address VARCHAR(45),
    metadata   JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_audit_log_created_at ON audit_log (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_log_action ON audit_log (action);
