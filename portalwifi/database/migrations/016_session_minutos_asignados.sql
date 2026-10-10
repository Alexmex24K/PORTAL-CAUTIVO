-- Minutos que el administrador le asignó a mano a esta sesión desde el panel.
--
-- NULL = nunca se personalizó, vale la duración por defecto del sistema.
-- 0    = se dejó sin vencimiento (ver sin_vencimiento).
--
-- Hace falta porque expires_at solo dice CUÁNDO vence, no CON QUÉ VALOR se
-- configuró: al reabrir el diálogo de "Tiempo de sesión" hay que mostrar lo
-- que se estableció (30, 45, 0...), no los minutos que van quedando.
--
-- También es lo que define a un cliente como "exclusivo" por tiempo: si esta
-- columna tiene valor, aparece en la lista de exclusivos.
ALTER TABLE wifi_sessions
    ADD COLUMN IF NOT EXISTS minutos_asignados INTEGER;
