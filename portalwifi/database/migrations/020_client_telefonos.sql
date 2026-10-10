-- Todos los teléfonos que una persona registró alguna vez.
--
-- Hasta acá, `wifi_clients.telefono` guardaba UN teléfono por cédula, y el
-- portal solo lo completaba si estaba vacío: si la misma persona volvía a
-- registrarse con otro número, ese número se perdía sin dejar rastro. Eso es
-- justo lo que hay que poder revisar — un número mal tipeado, o el cliente que
-- cambió de línea — así que ahora se guardan todos.
--
-- `wifi_clients.telefono` NO se elimina: sigue siendo el último teléfono
-- usado, que es lo que muestran los listados y los reportes cuando hace falta
-- uno solo. La regla que mantiene a los dos lados consistentes es una sola y
-- vive en clientSessionService.registrarTelefono(): todo teléfono que entra se
-- inserta acá Y pasa a ser el `telefono` del cliente.
CREATE TABLE IF NOT EXISTS wifi_client_telefonos (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id  UUID NOT NULL REFERENCES wifi_clients(id) ON DELETE CASCADE,
    telefono   VARCHAR(11) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

    -- El mismo número repetido en la misma persona no aporta nada: cuando
    -- alguien se reconecta con el teléfono de siempre, no se agrega una fila.
    CONSTRAINT wifi_client_telefonos_unicos UNIQUE (client_id, telefono)
);

CREATE INDEX IF NOT EXISTS idx_wifi_client_telefonos_client
    ON wifi_client_telefonos (client_id);

-- Los teléfonos que ya estaban guardados pasan a la tabla nueva, para que
-- ninguna persona registrada quede con la lista vacía.
INSERT INTO wifi_client_telefonos (client_id, telefono, created_at)
SELECT id, telefono, created_at
FROM wifi_clients
WHERE telefono IS NOT NULL AND telefono <> ''
ON CONFLICT (client_id, telefono) DO NOTHING;
