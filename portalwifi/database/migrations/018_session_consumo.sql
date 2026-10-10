-- Datos consumidos durante la sesión, en bytes.
--
-- Sirve para distinguir dos cosas que hasta ahora se veían igual: un cliente
-- que solo se conectó (el teléfono se asoció, mandó cuatro paquetes y nada
-- más) de uno que realmente navegó. El corte lo aplica el reporte de clientes
-- registrados, no la base.
--
-- Lo va llenando el scheduler con lo que reporta UniFi de cada cliente
-- conectado. Se guarda el máximo visto, nunca se baja: los contadores de
-- UniFi se reinician cuando un equipo se vuelve a asociar, y sin eso una
-- reasociación borraría el consumo ya acumulado de la sesión.
--
-- Las sesiones anteriores a esta migración quedan en 0: no hay forma de
-- recuperar hacia atrás un dato que nunca se registró.
ALTER TABLE wifi_sessions
    ADD COLUMN IF NOT EXISTS consumo_bytes BIGINT NOT NULL DEFAULT 0;
