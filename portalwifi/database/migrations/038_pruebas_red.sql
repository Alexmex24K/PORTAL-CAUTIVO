-- Módulo "Red" (1.40.0): test de velocidad y tracert hechos desde el MikroTik.
--
-- Cada prueba corre en segundo plano (tarda más que el tiempo de espera de
-- nginx) y el panel pregunta su estado. Se guardan solo las últimas 30: sirven
-- para comparar contra días anteriores, no como archivo histórico.

CREATE TABLE IF NOT EXISTS pruebas_red (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tipo         VARCHAR(20) NOT NULL CHECK (tipo IN ('velocidad', 'tracert')),
    estado       VARCHAR(20) NOT NULL DEFAULT 'en_curso' CHECK (estado IN ('en_curso', 'listo', 'fallo')),
    destino      VARCHAR(255),
    resultado    JSONB,
    -- Frases cortas del análisis automático, una por renglón.
    diagnostico  TEXT[] NOT NULL DEFAULT '{}',
    creado_por   VARCHAR(100),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    terminado_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_pruebas_red_created ON pruebas_red (created_at DESC);
