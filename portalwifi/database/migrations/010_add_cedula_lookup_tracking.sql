-- Marca cuándo se obtuvo una respuesta DEFINITIVA de la API de cédulas para
-- este cliente (haya encontrado nombre o no). Sirve para que el proceso de
-- fondo no vuelva a consultar la misma cédula: una cédula = una consulta.
--
-- Se llena en dos casos:
--   * La API devolvió el nombre  -> se guarda el nombre y la fecha.
--   * La API devolvió RECORD_NOT_FOUND (la cédula no existe en el registro)
--     -> se guarda solo la fecha, el nombre queda NULL y no se reintenta.
--
-- NO se llena cuando el fallo es de la API en sí (timeout, red, token
-- inválido): eso se reintenta en el siguiente ciclo, porque el dato sigue
-- siendo obtenible.

ALTER TABLE wifi_clients
    ADD COLUMN IF NOT EXISTS nombre_consultado_at TIMESTAMPTZ;

-- Los pendientes reales son los que no tienen nombre y nunca recibieron una
-- respuesta definitiva. Este índice parcial mantiene esa búsqueda barata
-- aunque la tabla crezca a miles de clientes.
CREATE INDEX IF NOT EXISTS idx_wifi_clients_pendientes_nombre
    ON wifi_clients (created_at)
    WHERE nombre_completo IS NULL AND nombre_consultado_at IS NULL;
