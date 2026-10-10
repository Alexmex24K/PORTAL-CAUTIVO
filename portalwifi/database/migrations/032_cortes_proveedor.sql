-- Cortes del proveedor de internet (versión 1.13.0). Solo AGREGA una tabla.
--
-- El backend vigila cada 30 segundos, a través del MikroTik, el enlace con el
-- proveedor: si la interfaz de salida (hoy ether1) se cae, o si el router deja
-- de llegar a internet durante un minuto. Cada corte queda como una fila, para
-- poder reclamarle al proveedor con fechas y duraciones exactas.
--
--   motivo = 'enlace'      la interfaz se cayó (cable, módem/ONT del proveedor)
--            'sin_internet' la interfaz sigue arriba pero no hay salida
--   fin NULL = el corte sigue en curso.
CREATE TABLE IF NOT EXISTS cortes_proveedor (
    id       BIGSERIAL PRIMARY KEY,
    inicio   TIMESTAMPTZ NOT NULL,
    fin      TIMESTAMPTZ,
    motivo   TEXT NOT NULL CHECK (motivo IN ('enlace', 'sin_internet')),
    interfaz TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS cortes_proveedor_inicio_idx ON cortes_proveedor (inicio);
