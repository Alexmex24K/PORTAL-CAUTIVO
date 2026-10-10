-- Copias de seguridad automáticas.
--
-- Cada 4 horas se genera un respaldo solo, sin que nadie lo pida. Esta tabla
-- lleva la cuenta de los que hay: qué archivo es, de qué día, cuánto pesa y
-- qué comprobaciones pasó.
--
-- POR QUÉ SE GUARDA EL ARCHIVO Y NO EL CONTENIDO
-- Un respaldo dentro de la misma base que respalda no sirve de nada: si la
-- base se pierde, se pierden los dos. Acá va sólo el registro; el archivo vive
-- en la carpeta del equipo.
--
-- CUÁNTO SE CONSERVA
--   - Del día en curso quedan los 6 del día (uno cada 4 horas).
--   - De los días anteriores queda SÓLO el último de cada día.
--   - A los 14 días se borra: así siempre hay dos semanas de historia diaria.
CREATE TABLE IF NOT EXISTS respaldos_automaticos (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    -- Nombre del archivo, sin carpeta. La carpeta puede cambiarla el
    -- administrador, así que se guarda aparte y no pegada al nombre.
    archivo       TEXT        NOT NULL,
    carpeta       TEXT        NOT NULL DEFAULT '',
    -- Día LOCAL al que pertenece (America/Caracas), no el UTC: la retención
    -- "uno por día" tiene que coincidir con el día que vivió la gente.
    dia           DATE        NOT NULL,
    tamano_bytes  BIGINT      NOT NULL,
    -- sha256 del archivo entero. Es lo que permite comprobar, meses después,
    -- que el archivo sigue siendo el que se generó.
    huella        TEXT        NOT NULL,
    -- Las cinco comprobaciones, tal como se le muestran al administrador.
    comprobaciones JSONB      NOT NULL DEFAULT '[]'::jsonb,
    -- Cuántos intentos hicieron falta (1 = salió a la primera).
    intentos      SMALLINT    NOT NULL DEFAULT 1,
    creado_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- La retención pregunta siempre por día y por fecha de creación.
CREATE INDEX IF NOT EXISTS idx_respaldos_dia ON respaldos_automaticos (dia DESC, creado_at DESC);

-- Ajustes de la función. Van en `settings` como todo lo demás para que el
-- panel los lea y escriba por el camino que ya existe.
--
--   respaldo_automatico_activo : el interruptor del panel.
--   respaldo_carpeta           : subcarpeta donde caen los archivos, dentro de
--                                la carpeta de respaldos del equipo. Vacío = la
--                                raíz. No puede salirse de ahí: el backend vive
--                                en un contenedor y sólo esa carpeta está
--                                compartida con el equipo.
--   respaldo_detenido          : se enciende solo cuando fallan 3 intentos
--                                seguidos. Mientras esté encendido no se
--                                vuelve a intentar, para no llenar la pantalla
--                                de avisos repetidos cada 4 horas.
--   respaldo_detenido_motivo   : qué falló, para poder decírselo al
--                                administrador sin que tenga que leer los logs.
INSERT INTO settings (key, value) VALUES
    ('respaldo_automatico_activo', 'false'),
    ('respaldo_carpeta', ''),
    ('respaldo_detenido', 'false'),
    ('respaldo_detenido_motivo', '')
ON CONFLICT (key) DO NOTHING;
