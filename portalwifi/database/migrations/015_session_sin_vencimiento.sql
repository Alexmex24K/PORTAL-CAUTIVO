-- Marca explícita de "esta sesión no vence nunca".
--
-- Antes esto se representaba poniendo expires_at a un año en el futuro (ver
-- MINUTOS_SESION_ILIMITADA), y el panel tenía que adivinar que un número muy
-- grande de minutos restantes significaba "ilimitada". Eso era ambiguo: al
-- reabrir el diálogo de "Tiempo de sesión" aparecía 525600 en vez del 0 que
-- el administrador había puesto, y un valor alto pero legítimo se habría
-- confundido con ilimitado.
--
-- expires_at se mantiene con una fecha real (no NULL) a propósito: el
-- scheduler, los exports y los logs siguen comparando/mostrando esa columna
-- sin ningún cambio. Esta bandera solo declara la intención.
ALTER TABLE wifi_sessions
    ADD COLUMN IF NOT EXISTS sin_vencimiento BOOLEAN NOT NULL DEFAULT false;
