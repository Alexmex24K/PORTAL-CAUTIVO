-- Se elimina la cuota de datos por completo: los clientes consumen todo lo que
-- quieran y el único control es la velocidad (ver 012_default_speed_no_quota).
--
-- Ya no queda código que lea este ajuste, así que la fila solo sería basura
-- que confundiría a quien mire la tabla de configuración.
DELETE FROM settings WHERE key = 'data_quota_mb';
