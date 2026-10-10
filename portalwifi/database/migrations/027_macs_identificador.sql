-- Cómo se llama cada equipo, para poder distinguirlos al bloquear.
--
-- Una MAC suelta no le dice nada a nadie: con dos equipos en la lista, un
-- administrador no tiene forma de saber cuál es el teléfono de la persona y
-- cuál la tablet. UniFi sí reporta un nombre —el que publica el propio equipo—
-- así que se guarda acá y el panel lo muestra al lado de la MAC.
--
-- Queda en null para los equipos que nunca se vieron conectados desde que
-- existe esta columna (por ejemplo, los que se cargaron del historial viejo).
-- Ahí el panel muestra la MAC sola, que es lo honesto: no se sabe el nombre.
ALTER TABLE wifi_client_macs
    ADD COLUMN IF NOT EXISTS dispositivo VARCHAR(120);
