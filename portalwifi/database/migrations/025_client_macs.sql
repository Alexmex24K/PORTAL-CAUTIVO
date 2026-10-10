-- Los dispositivos de una persona, como lista.
--
-- POR QUÉ. La MAC no identifica a nadie: sólo sirve para recordar el equipo y
-- no volver a pedirle los datos al que ya se registró hoy. Pero el panel
-- armaba una fila por MAC, así que la misma persona con dos teléfonos —o con
-- el mismo teléfono que rotó su MAC aleatoria, que es lo habitual hoy—
-- aparecía dos veces, como si fueran dos clientes distintos.
--
-- Es la misma forma que ya tiene wifi_client_telefonos: una fila por dato, la
-- persona sigue siendo una sola.
--
-- Se separa del historial de sesiones a propósito. wifi_sessions es el registro
-- de lo que pasó y no se toca; esta lista es "qué equipos recuerdo de esta
-- persona", y se puede podar sin perder historia.
CREATE TABLE IF NOT EXISTS wifi_client_macs (
    client_id   UUID NOT NULL REFERENCES wifi_clients(id) ON DELETE CASCADE,
    mac_address VARCHAR(20) NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- La última vez que esta persona se conectó con ESTE equipo. Es la fecha
    -- que decide la poda: borrar por antigüedad de alta castigaría al equipo de
    -- todos los días sólo por ser el más viejo.
    visto_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (client_id, mac_address)
);

CREATE INDEX IF NOT EXISTS idx_wifi_client_macs_visto ON wifi_client_macs (visto_at);

-- Se arma con lo que ya existe: para cada persona y equipo, cuándo se vio por
-- primera y por última vez. Sin esto la lista arrancaría vacía y el panel
-- dejaría de mostrar la MAC de todos los clientes ya registrados.
INSERT INTO wifi_client_macs (client_id, mac_address, created_at, visto_at)
SELECT s.client_id, s.mac_address, MIN(s.created_at), MAX(s.created_at)
FROM wifi_sessions s
GROUP BY s.client_id, s.mac_address
ON CONFLICT (client_id, mac_address) DO NOTHING;
