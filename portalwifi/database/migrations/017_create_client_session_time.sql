-- Tiempo de sesión fijo de un dispositivo, que sobrevive a la sesión actual.
--
-- Sin esto, cambiarle el tiempo a un cliente valía solo para la sesión que
-- tenía abierta: al agotarse y volver a conectarse, arrancaba de nuevo con la
-- duración por defecto del sistema. Con una fila acá, cada vez que ese MAC se
-- registra o se reconecta recibe estos minutos en vez del valor general.
--
-- Solo tiene sentido para tiempos finitos: "sin vencimiento" (0) no necesita
-- repetirse en cada conexión porque la sesión no se agota nunca, y por eso el
-- interruptor del panel queda deshabilitado en ese caso.
--
-- Mientras exista esta fila el cliente sigue apareciendo en "Clientes
-- exclusivos", aunque en este momento no tenga ninguna sesión activa.
CREATE TABLE IF NOT EXISTS client_session_time (
    mac_address     VARCHAR(20) PRIMARY KEY,
    minutos         INTEGER NOT NULL CHECK (minutos > 0),
    cedula          VARCHAR(20),
    nombre_completo VARCHAR(200),
    hostname        VARCHAR(120),
    created_by      VARCHAR(100),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
