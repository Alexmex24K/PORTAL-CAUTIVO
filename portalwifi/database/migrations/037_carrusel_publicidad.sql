-- Carrusel de publicidad (1.35.0).
--
-- Antes había una sola publicidad (tabla "promo", de una fila). Ahora hay una
-- lista: cada vez que el portal muestra una, le toca a la siguiente, con un
-- turno general para todo el local (secuencia promo_turno). El turno se gasta
-- recién cuando la publicidad se muestra, no al abrir el portal.
--
-- La tabla "promo" no se borra ni se toca: si hubiera que volver a una versión
-- anterior, sigue ahí con la publicidad que había. Desde esta versión no se usa.

CREATE TABLE IF NOT EXISTS promo_archivos (
    id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    orden                INTEGER NOT NULL,
    archivo              VARCHAR(255) NOT NULL,
    mime_type            VARCHAR(100) NOT NULL,
    tipo                 VARCHAR(20) NOT NULL CHECK (tipo IN ('imagen', 'gif', 'video')),
    -- false = pausada: sigue en la lista pero no entra en el turno.
    activo               BOOLEAN NOT NULL DEFAULT true,
    bucle                BOOLEAN NOT NULL DEFAULT false,
    archivo_original     VARCHAR(255),
    mime_original        VARCHAR(100),
    tipo_original        VARCHAR(20),
    bytes_original       BIGINT,
    bytes_final          BIGINT,
    optimizacion         VARCHAR(20)
        CHECK (optimizacion IN ('optimizando', 'optimizada', 'sin_cambio', 'fallo', 'original')),
    optimizacion_detalle TEXT,
    updated_by           VARCHAR(100),
    created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_promo_archivos_orden ON promo_archivos (orden);

-- La publicidad que había pasa a ser la primera del carrusel, con su
-- optimización y su original.
INSERT INTO promo_archivos (orden, archivo, mime_type, tipo, activo, bucle, archivo_original, mime_original,
                            tipo_original, bytes_original, bytes_final, optimizacion, optimizacion_detalle,
                            updated_by, created_at, updated_at)
SELECT 1, archivo, mime_type, tipo, true, bucle, archivo_original, mime_original,
       tipo_original, bytes_original, bytes_final, optimizacion, optimizacion_detalle,
       updated_by, updated_at, updated_at
  FROM promo
 WHERE id = 1
   AND NOT EXISTS (SELECT 1 FROM promo_archivos);

-- El interruptor general "Mostrar en el portal" pasa a settings: con la lista
-- vacía igual tiene que poder guardarse.
INSERT INTO settings (key, value, description)
SELECT 'promo_activo', CASE WHEN activo THEN 'true' ELSE 'false' END, 'Carrusel de publicidad encendido'
  FROM promo
 WHERE id = 1
ON CONFLICT (key) DO NOTHING;

-- El turno general. nextval es atómico: dos teléfonos a la vez nunca reciben
-- el mismo turno.
CREATE SEQUENCE IF NOT EXISTS promo_turno;

-- Las vistas pasan a contarse por publicidad (el nombre del archivo cambia al
-- optimizarla o al volver a la original). Las viejas se enlazan por nombre.
ALTER TABLE promo_vistas ADD COLUMN IF NOT EXISTS promo_archivo_id UUID;
UPDATE promo_vistas v
   SET promo_archivo_id = a.id
  FROM promo_archivos a
 WHERE v.promo_archivo_id IS NULL
   AND v.archivo = a.archivo;
CREATE INDEX IF NOT EXISTS idx_promo_vistas_archivo_id ON promo_vistas (promo_archivo_id);
