-- Promoción que se muestra en el portal cautivo justo después de que el
-- cliente completa el registro, en vez del mensaje "Conectado" directo.
-- Fila única (id fijo en 1): un solo archivo activo a la vez, se reemplaza
-- al subir uno nuevo. El archivo en sí vive en disco (volumen `promo_uploads`
-- del backend), acá solo se guarda su nombre y metadata.
CREATE TABLE IF NOT EXISTS promo (
    id         SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    archivo    VARCHAR(255) NOT NULL,
    mime_type  VARCHAR(100) NOT NULL,
    tipo       VARCHAR(20) NOT NULL CHECK (tipo IN ('imagen', 'gif', 'video')),
    activo     BOOLEAN NOT NULL DEFAULT false,
    updated_by VARCHAR(100),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
