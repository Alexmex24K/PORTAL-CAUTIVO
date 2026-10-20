-- Se quitó el "Modo prueba" del panel (1.32.0): el ajuste ya no existe.
-- Respaldos viejos que lo traigan se restauran igual: solo se cargan las claves
-- que el sistema conoce.
DELETE FROM settings WHERE key = 'pedir_datos_siempre';
