-- El nombre lo escribió la persona en el portal (1.28.0).
--
-- Cuando la API de cédulas no resuelve una cédula después de sus 2 pasadas, el
-- portal le pide el nombre a la persona. Hasta ahora, una vez escrito no
-- quedaba registrado de dónde había salido: requiere_nombre_manual vuelve a
-- false y el nombre se ve igual que uno del registro civil. Con esta marca el
-- panel lo sombrea en azul, para saber cuáles los escribió el cliente.
--
-- Sin relleno hacia atrás: con lo que hay en la base no se puede saber con
-- certeza quién escribió su nombre antes de esta versión.
ALTER TABLE wifi_clients
    ADD COLUMN IF NOT EXISTS nombre_por_cliente BOOLEAN NOT NULL DEFAULT false;
