#!/bin/sh
set -e

echo "Esperando a que Postgres y Redis respondan (reintentos manejados por el propio backend)..."

echo "Ejecutando migraciones..."
node dist/db/migrate.js

echo "Verificando datos iniciales (usuario admin y settings)..."
node dist/db/seed.js

echo "Iniciando servidor..."
exec node dist/server.js
