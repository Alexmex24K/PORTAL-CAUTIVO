-- Depuración periódica de logs: cada 2 años los registros se sacan del sistema
-- y quedan en un ZIP guardado en el equipo.

-- Un renglón por ZIP generado. Es lo único que queda en la base de esos logs:
-- el contenido ya no está acá, solo en el archivo.
CREATE TABLE IF NOT EXISTS log_archives (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    -- Rango que cubre, tal como aparece en el nombre del ZIP (yyyy-yyyy).
    rango          VARCHAR(20) NOT NULL,
    archivo        VARCHAR(255) NOT NULL,
    -- Ruta tal como la ve el usuario en su equipo, para poder mostrarla.
    ruta           TEXT NOT NULL,
    periodo_desde  TIMESTAMPTZ NOT NULL,
    periodo_hasta  TIMESTAMPTZ NOT NULL,
    -- Cuántos registros se archivaron y se borraron del sistema.
    registros      INTEGER NOT NULL,
    bytes          BIGINT NOT NULL,
    -- SHA-256 del ZIP: permite comprobar después que nadie lo alteró.
    checksum       VARCHAR(64) NOT NULL,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_log_archives_created ON log_archives (created_at DESC);

-- Avisos de la campanita. Hoy solo los usa la depuración de logs, pero la
-- tabla queda genérica a propósito: es el panel de notificaciones del sistema.
CREATE TABLE IF NOT EXISTS notificaciones (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tipo       VARCHAR(40) NOT NULL,
    titulo     VARCHAR(200) NOT NULL,
    mensaje    TEXT NOT NULL,
    -- Se marcan como reemplazadas cuando llega una depuración nueva: el aviso
    -- de logs solo desaparece cuando se genera otro, nunca por leerlo.
    vigente    BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_notificaciones_vigentes ON notificaciones (vigente, created_at DESC);
