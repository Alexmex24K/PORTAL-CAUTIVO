-- Cuántas veces se le preguntó a la API de cédulas por esta persona.
--
-- Hasta acá, un cliente cuyo nombre no se podía resolver quedaba sin nombre
-- para siempre y sin explicación: en el panel se veía la cédula sola y no había
-- forma de saber si el sistema todavía lo estaba intentando, si la cédula
-- estaba mal escrita, o si la API nunca respondió.
--
-- Con este contador, después de unas cuantas pasadas el cliente se marca con un
-- nombre que dice qué pasó ("Documento Errado" o "No Encontrado") en vez de
-- quedar en blanco, y deja de consultarse.
ALTER TABLE wifi_clients
    ADD COLUMN IF NOT EXISTS intentos_nombre INTEGER NOT NULL DEFAULT 0;
