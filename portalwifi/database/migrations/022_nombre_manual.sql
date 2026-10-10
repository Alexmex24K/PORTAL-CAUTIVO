-- Clientes a los que hay que pedirles el nombre a mano en el portal.
--
-- Cuando se agotan las pasadas por la API de cédulas, el cliente queda marcado
-- con el nombre "No Encontrado". Eso explica qué pasó, pero no resuelve el
-- problema de fondo: seguimos sin saber cómo se llama esa persona.
--
-- Con esta marca, la próxima vez que entre al portal se le pide el nombre
-- completo antes de dejarlo conectarse. Es la única fuente de datos que queda
-- cuando el registro civil no responde por esa cédula.
ALTER TABLE wifi_clients
    ADD COLUMN IF NOT EXISTS requiere_nombre_manual BOOLEAN NOT NULL DEFAULT false;

-- Los que ya estaban cerrados sin nombre por la lógica anterior.
--
-- Antes, una cédula que la API no encontraba se marcaba como consultada y se
-- dejaba el nombre vacío para siempre. Esos clientes nunca se volvían a mirar,
-- así que las reglas nuevas jamás los alcanzarían: quedarían mostrando la
-- cédula sola en el panel, que es justo lo que esto viene a resolver.
--
-- Se reabren para que el proceso de fondo los tome de nuevo y les aplique las
-- reglas actuales. Son unas pocas consultas más a la API, una sola vez.
UPDATE wifi_clients
SET nombre_consultado_at = NULL,
    intentos_nombre = 0
WHERE nombre_completo IS NULL
  AND nombre_consultado_at IS NOT NULL;

-- Y los que ya habían quedado marcados con la etiqueta pasan a pedir el nombre
-- en el portal (antes de esta migración la marca no existía).
UPDATE wifi_clients
SET requiere_nombre_manual = true
WHERE nombre_completo IN ('No Encontrado', 'Documento Errado');

-- "Documento Errado" se unifica con "No Encontrado": a nivel de API los dos
-- casos llegan como RECORD_NOT_FOUND y no hay forma de distinguir una cédula
-- mal tipeada de una válida que el registro no tiene. Acusar al documento
-- cuando no se puede saber es peor que decir simplemente que no se encontró.
UPDATE wifi_clients
SET nombre_completo = 'No Encontrado'
WHERE nombre_completo = 'Documento Errado';
