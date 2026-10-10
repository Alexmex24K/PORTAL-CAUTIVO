-- Un equipo pertenece a quien lo usó último.
--
-- Pasa de verdad: alguien se registra con su cédula desde el teléfono de un
-- familiar, y ese equipo queda recordado en las dos fichas. La tabla lo
-- permite, porque su clave es (client_id, mac_address).
--
-- Eso es un problema para el bloqueo: desde la ficha se elige qué equipo
-- bloquear, así que un administrador podía cortarle el internet a quien tiene
-- el equipo hoy creyendo que bloqueaba a quien lo usó el mes pasado.
--
-- De acá en adelante lo resuelve registrarMac en cada conexión. Esto limpia lo
-- que ya estaba: de cada equipo repetido se conserva la ficha de quien lo usó
-- más recientemente (visto_at) y se borra de las demás.
--
-- El historial de conexiones NO se toca: esas sesiones ocurrieron y siguen
-- siendo de quien las hizo.
DELETE FROM wifi_client_macs m
WHERE EXISTS (
    SELECT 1 FROM wifi_client_macs otro
    WHERE otro.mac_address = m.mac_address
      AND otro.client_id <> m.client_id
      AND (otro.visto_at, otro.client_id) > (m.visto_at, m.client_id)
);

-- El borrado de arriba y el que corre en cada conexión buscan por dirección
-- sola, y la clave de la tabla empieza por client_id, así que no les servía.
CREATE INDEX IF NOT EXISTS idx_wifi_client_macs_direccion
    ON wifi_client_macs (mac_address);
