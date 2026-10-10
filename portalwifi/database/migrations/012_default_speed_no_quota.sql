-- Cambio de política: los clientes pueden consumir todos los datos que
-- quieran, pero navegan a una velocidad tope (20 Mbps por defecto).
--
-- Antes era al revés: velocidad libre pero cortados a los 20 MB de consumo,
-- lo que dejaba sin internet a cualquiera en pocos segundos.

-- Sin límite de datos (0 = ilimitado).
UPDATE settings SET value = '0', updated_at = now() WHERE key = 'data_quota_mb';

-- Velocidad por defecto de TODOS los invitados, en Mbps (0 = sin límite).
-- Se aplica al grupo de usuario que la red de invitados usa en UniFi, así que
-- no hace falta tocar cliente por cliente. Los "clientes exclusivos" tienen su
-- propio grupo asignado, que tiene prioridad sobre este.
INSERT INTO settings (key, value, description)
VALUES
    ('default_down_mbps', '20', 'Velocidad de bajada por defecto para los invitados, en Mbps (0 = sin límite)'),
    ('default_up_mbps',   '20', 'Velocidad de subida por defecto para los invitados, en Mbps (0 = sin límite)')
ON CONFLICT (key) DO NOTHING;
