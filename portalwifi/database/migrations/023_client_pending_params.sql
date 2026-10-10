-- Parámetros (velocidad y/o tiempo) preparados para una persona que TODAVÍA
-- no tiene ningún dispositivo utilizable: nunca se conectó, o no aparece con
-- una MAC en "Conectados" ni en "Historial".
--
-- client_bandwidth y client_session_time exigen mac_address (una es su clave
-- primaria, la otra tiene un UNIQUE de hecho por el ON CONFLICT que usan): no
-- hay dónde escribir "para esta persona, cuando aparezca". Esta tabla es ese
-- buzón, indexado por cédula.
--
-- Es aditiva: no toca client_bandwidth ni client_session_time. Eso es a
-- propósito — permitir mac_address NULL en esas dos habría exigido volver
-- parcial su índice único, y restaurarRespaldo() hace un
-- INSERT ... ON CONFLICT (mac_address) sobre client_bandwidth que deja de
-- poder inferir el índice apenas deja de ser total.
--
-- Cuando la persona se conecta (registro o reconexión, con cualquier MAC), lo
-- que haya acá se copia a client_bandwidth/client_session_time para esa MAC y
-- la fila de acá se borra: es un pendiente de un solo uso, no una plantilla
-- que se reaplique cada vez (eso ya lo hacen esas dos tablas una vez que la
-- MAC tiene su propia fila).
CREATE TABLE IF NOT EXISTS client_pending_params (
    cedula          VARCHAR(20) PRIMARY KEY,
    nombre_completo VARCHAR(200),
    down_mbps       INTEGER,
    up_mbps         INTEGER,
    minutos         INTEGER CHECK (minutos IS NULL OR minutos > 0),
    created_by      VARCHAR(100),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- Las dos mitades (velocidad y tiempo) son independientes, pero dentro de
    -- la velocidad no puede faltar una punta: 0 significa "sin límite" en ese
    -- sentido, no "no tocar".
    CONSTRAINT client_pending_params_ancho_completo
        CHECK ((down_mbps IS NULL) = (up_mbps IS NULL)),
    -- Sin esto la fila podría quedar sin nada que aplicar, un estado que no
    -- debería existir.
    CONSTRAINT client_pending_params_algo_que_aplicar
        CHECK (down_mbps IS NOT NULL OR minutos IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_client_pending_params_updated
    ON client_pending_params (updated_at DESC);
