-- Compresión automática de la publicidad (versión 1.16.0). Solo AGREGA columnas.
--
-- Al subir un archivo se publica tal cual (nunca queda el portal sin
-- publicidad) y en segundo plano se lo achica con ffmpeg. Si el resultado
-- pesa menos, reemplaza al subido; el subido se guarda en uploads/promo/
-- originales/ por si hay que volver a él.
--
--   bucle         un GIF convertido a MP4: el portal lo repite durante los
--                 10 s de la publicidad, como hacía el GIF.
--   optimizacion  'optimizando' | 'optimizada' | 'sin_cambio' (no quedó más
--                 chico) | 'fallo' (ffmpeg falló: se muestra el original) |
--                 'original' (se volvió al original desde el panel).
ALTER TABLE promo ADD COLUMN IF NOT EXISTS bucle BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE promo ADD COLUMN IF NOT EXISTS archivo_original VARCHAR(255);
ALTER TABLE promo ADD COLUMN IF NOT EXISTS mime_original VARCHAR(100);
ALTER TABLE promo ADD COLUMN IF NOT EXISTS tipo_original VARCHAR(20);
ALTER TABLE promo ADD COLUMN IF NOT EXISTS bytes_original BIGINT;
ALTER TABLE promo ADD COLUMN IF NOT EXISTS bytes_final BIGINT;
ALTER TABLE promo ADD COLUMN IF NOT EXISTS optimizacion VARCHAR(20)
    CHECK (optimizacion IN ('optimizando', 'optimizada', 'sin_cambio', 'fallo', 'original'));
ALTER TABLE promo ADD COLUMN IF NOT EXISTS optimizacion_detalle TEXT;
