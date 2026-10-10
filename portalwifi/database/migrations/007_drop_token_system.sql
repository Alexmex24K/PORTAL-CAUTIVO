-- El sistema pasó de token rotativo por caja POS a registro directo por
-- cédula + teléfono. Ya no hay cajas POS, ni tokens, ni dispositivos que
-- identificar por WebSocket.
DROP TABLE IF EXISTS sessions CASCADE;
DROP TABLE IF EXISTS devices CASCADE;
DROP TABLE IF EXISTS tokens CASCADE;
