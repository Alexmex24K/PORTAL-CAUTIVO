-- Dos cosas que hacen falta para que una sesión sin vencimiento se cierre
-- cuando la persona se va del local, y vuelva sola cuando regresa.

-- 1. CUÁNDO SE VIO POR ÚLTIMA VEZ A ESTE EQUIPO EN LA RED
--
-- Hasta ahora nadie miraba si un cliente seguía conectado: el scheduler sólo
-- cerraba sesiones por tiempo cumplido, y las marcadas "no vence nunca" quedan
-- fuera de esa consulta a propósito. Así, alguien con sesión ilimitada seguía
-- autorizado en UniFi aunque se hubiera ido hace horas.
--
-- El ciclo de consumo ya le pide a UniFi la lista de conectados cada 30
-- segundos; ahora además estampa acá la hora. Una sesión cuyo visto_at quedó
-- viejo es alguien que se fue de la red.
--
-- Arranca en now() para todas las filas —incluidas las activas de este
-- momento— para que nadie aparezca como ausente por el sólo hecho de aplicar
-- esta migración.
ALTER TABLE wifi_sessions
    ADD COLUMN IF NOT EXISTS visto_at TIMESTAMPTZ NOT NULL DEFAULT now();

-- 2. TIEMPO FIJO "SIN LÍMITE"
--
-- El tiempo fijo (el interruptor "mantener este tiempo en cada conexión")
-- exigía minutos > 0. Tenía sentido mientras una sesión sin vencimiento duraba
-- para siempre: no había nada que volver a aplicar.
--
-- Ahora que esa sesión se cierra al desconectarse, sí hace falta poder decir
-- "esta persona recibe sesión sin vencimiento CADA VEZ que se conecta". Se usa
-- el 0 como "sin límite", que es el mismo criterio que ya usa el resto del
-- sistema (0 minutos = no vence nunca; 0 Mbps = sin tope de velocidad).
ALTER TABLE client_session_time
    DROP CONSTRAINT IF EXISTS client_session_time_minutos_check;

ALTER TABLE client_session_time
    ADD CONSTRAINT client_session_time_minutos_check CHECK (minutos >= 0);
