-- Notificaciones: normales y graves.
--
-- Hasta acá una notificación quedaba en la campanita hasta que otra del mismo
-- tipo la reemplazaba, y no había forma de sacarla. Con avisos que llegan
-- seguido (una copia cada 4 horas, el reinicio nocturno del AP) la campanita
-- se llenaba de cosas ya sabidas y lo importante se perdía entre ellas.
--
-- Ahora hay dos clases:
--
--   info   avisos de que algo salió bien o pasó. Se quitan solas en cuanto el
--          administrador abre la campanita y las ve.
--
--   grave  algo que no anda y hay que atender. NO se quitan por verlas: se
--          quitan cuando el sistema comprueba que se solucionó (el AP volvió,
--          la copia volvió a salir bien) o cuando alguien la marca como
--          solucionada en el panel. Queda anotado quién y cuándo.
--
-- "vigente" sigue significando lo mismo: que no fue reemplazada ni resuelta.
-- Solo AGREGA columnas, para que una versión anterior siga entendiendo la
-- tabla (ver Versiones PORTALWIFI/LEEME.txt).

ALTER TABLE notificaciones
    ADD COLUMN IF NOT EXISTS gravedad VARCHAR(10) NOT NULL DEFAULT 'info';

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'notificaciones_gravedad_valida') THEN
        ALTER TABLE notificaciones
            ADD CONSTRAINT notificaciones_gravedad_valida CHECK (gravedad IN ('info', 'grave'));
    END IF;
END $$;

-- Cuándo la vio el administrador (solo importa en las "info").
ALTER TABLE notificaciones ADD COLUMN IF NOT EXISTS vista_at TIMESTAMPTZ;

-- Cuándo y cómo se dio por solucionada una "grave": 'sistema' si lo comprobó
-- solo, 'usuario' si la marcó alguien (y entonces quién, en resuelta_por).
ALTER TABLE notificaciones ADD COLUMN IF NOT EXISTS resuelta_at TIMESTAMPTZ;
ALTER TABLE notificaciones ADD COLUMN IF NOT EXISTS resuelta_como VARCHAR(10);
ALTER TABLE notificaciones ADD COLUMN IF NOT EXISTS resuelta_por VARCHAR(100);

-- Los avisos de falla que ya existían pasan a ser graves.
UPDATE notificaciones SET gravedad = 'grave'
 WHERE tipo IN ('respaldo_fallido', 'copia_externa_fallida') AND gravedad = 'info';
