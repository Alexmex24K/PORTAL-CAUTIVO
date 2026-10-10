-- Clientes bloqueados: no pueden asociarse al WiFi (UniFi los rechaza a nivel
-- de AP) ni registrarse en el portal.
--
-- Se identifica por MAC porque es lo que UniFi bloquea realmente. Se guardan
-- también cédula/nombre/hostname para poder mostrar la lista sin depender de
-- que el cliente esté conectado.
CREATE TABLE IF NOT EXISTS client_blocks (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    mac_address     VARCHAR(20) NOT NULL UNIQUE,
    cedula          VARCHAR(20),
    nombre_completo VARCHAR(200),
    hostname        VARCHAR(120),
    -- NULL = bloqueo de por vida (el usuario dejó 0 en el formulario).
    blocked_until   TIMESTAMPTZ,
    motivo          TEXT,
    created_by      VARCHAR(100),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- El scheduler busca los vencidos por esta columna; los permanentes
-- (blocked_until NULL) quedan fuera del índice a propósito.
CREATE INDEX IF NOT EXISTS idx_client_blocks_vencimiento
    ON client_blocks (blocked_until)
    WHERE blocked_until IS NOT NULL;

-- Clientes "exclusivos": los que tienen una velocidad propia distinta a la
-- del resto. Al quitarlos de acá vuelven al grupo por defecto de UniFi.
CREATE TABLE IF NOT EXISTS client_bandwidth (
    id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    mac_address        VARCHAR(20) NOT NULL UNIQUE,
    cedula             VARCHAR(20),
    nombre_completo    VARCHAR(200),
    hostname           VARCHAR(120),
    -- Velocidad en Mbps. 0 = sin límite en ese sentido.
    down_mbps          INTEGER NOT NULL,
    up_mbps            INTEGER NOT NULL,
    -- Grupo de usuario de UniFi que aplica estas velocidades. Se reutiliza
    -- entre clientes que tengan la misma combinación de bajada/subida, para
    -- no crear un grupo por cliente.
    unifi_usergroup_id VARCHAR(64),
    created_by         VARCHAR(100),
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_client_bandwidth_mac ON client_bandwidth (mac_address);
