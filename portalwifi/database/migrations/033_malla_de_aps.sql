-- Puntos de acceso y malla desde el panel (versión 1.14.0). Solo AGREGA.

-- ALTAS DE AP
--
-- Sumar un AP no es instantáneo: el controlador lo adopta, casi siempre le
-- actualiza el firmware (unos 4 minutos el 02-10-2026) y recién después se le
-- puede poner nombre y configurar la malla. Cada alta queda acá para que el
-- backend la siga aunque se reinicie a mitad de camino, y para que el panel
-- muestre en qué paso va.
--
--   rol    'principal' = llega por cable; 'esclavo' = llega por aire (malla)
--   estado 'en_curso' | 'listo' | 'fallido'
CREATE TABLE IF NOT EXISTS aps_altas (
    id           BIGSERIAL PRIMARY KEY,
    mac          TEXT NOT NULL,
    nombre       TEXT NOT NULL,
    rol          TEXT NOT NULL CHECK (rol IN ('principal', 'esclavo')),
    estado       TEXT NOT NULL DEFAULT 'en_curso' CHECK (estado IN ('en_curso', 'listo', 'fallido')),
    detalle      TEXT,
    pedido_por   TEXT,
    iniciado_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    terminado_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS aps_altas_mac_idx ON aps_altas (mac, iniciado_at DESC);

-- EQUIPOS IGNORADOS
--
-- APs que el panel NO ofrece para sumar. Arranca con el U6 LR de la oficina
-- (60:22:32:fb:99:05, red 192.168.10.x): no es de PORTALWIFI y el usuario pidió
-- expresamente no adoptarlo. Lista JSON de MAC en minúscula.
INSERT INTO settings (key, value, description) VALUES
    ('aps_ignorados', '["60:22:32:fb:99:05"]', 'MAC de los AP que el panel no ofrece para sumar')
ON CONFLICT (key) DO NOTHING;
