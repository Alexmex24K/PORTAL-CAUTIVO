-- Un parámetro pendiente también puede ser "sin vencimiento".
--
-- client_pending_params nació exigiendo minutos > 0, cuando una sesión sin
-- vencimiento duraba para siempre y no tenía sentido dejarla preparada.
--
-- Ahora que esa sesión se cierra al irse la persona (migración 024), sí hace
-- falta poder dejarle preparado el acceso ilimitado a alguien que todavía no
-- tiene ningún equipo: es el mismo 0 que ya usa client_session_time, y el
-- mismo criterio del resto del sistema (0 = sin límite).
ALTER TABLE client_pending_params
    DROP CONSTRAINT IF EXISTS client_pending_params_minutos_check;

ALTER TABLE client_pending_params
    ADD CONSTRAINT client_pending_params_minutos_check CHECK (minutos IS NULL OR minutos >= 0);
