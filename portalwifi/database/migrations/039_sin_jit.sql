-- 1.42.0: sin JIT en esta base. Postgres compilaba la consulta del historial
-- en cada pedido (~32 ms de 300) sin ganar nada: el JIT sólo rinde en
-- consultas analíticas de millones de filas, y acá son miles. Rige para las
-- conexiones nuevas (el backend se reinicia al actualizar).
DO $$
BEGIN
    EXECUTE format('ALTER DATABASE %I SET jit = off', current_database());
END
$$;
