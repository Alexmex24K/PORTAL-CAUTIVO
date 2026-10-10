-- Dos registros nuevos para Estadísticas (versión 1.11.0). Solo AGREGA tablas.

-- MUESTRAS DE LA RED
--
-- Cada 5 minutos el backend anota cuántos equipos había en el WiFi y cuántos
-- de esos tenían sesión. Las sesiones solo dicen quién NAVEGÓ; los equipos
-- conectados sin sesión (los que todavía no pasaron por el portal, o a los que
-- se les venció el tiempo) no quedaban guardados en ningún lado, y sin eso no
-- se puede saber a qué hora hay más gente en el WiFi sin internet.
--
-- Son 288 filas por día, unas 105.000 por año: se borran solas al año y un mes.
CREATE TABLE IF NOT EXISTS muestras_red (
    momento     TIMESTAMPTZ PRIMARY KEY DEFAULT now(),
    conectados  INTEGER NOT NULL,
    navegando   INTEGER NOT NULL,
    sin_sesion  INTEGER NOT NULL
);

-- PUBLICIDAD VISTA
--
-- Una fila cada vez que el portal le muestra la publicidad a alguien. El
-- portal avisa cuando la empieza a mostrar, y otra vez cuando terminó (el
-- video llegó al final o se cumplió su tiempo). Si la persona cierra la
-- ventana antes, la fila queda sin completar, con los segundos que alcanzó a
-- ver.
--
-- "archivo" es el nombre del archivo de publicidad vigente en ese momento, lo
-- pone el servidor (no el teléfono): al cambiar la publicidad, cada una tiene
-- sus propias cifras.
CREATE TABLE IF NOT EXISTS promo_vistas (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    mostrada_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    mac_address    VARCHAR(17) NOT NULL,
    archivo        VARCHAR(255) NOT NULL,
    tipo           VARCHAR(20) NOT NULL,
    completa       BOOLEAN NOT NULL DEFAULT false,
    segundos_vistos INTEGER,
    terminada_at   TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_promo_vistas_mostrada ON promo_vistas (mostrada_at);
