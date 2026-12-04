-- Motivo: un gasto pausado no está finalizado ni eliminado. Funciona como un
-- gasto eliminado (deleted = true, fuera del dashboard, de los totales y de la
-- sesión de hacer cuentas), pero se lista aparte y se reanuda en lugar de restaurarse.
--
-- * is_paused: marca los gastos dados de baja por una pausa. Reanudar o
--   eliminar el gasto la deja en false.
--
-- Ejecutar manualmente contra la base real antes de desplegar la API.
-- ALTER TYPE ... ADD VALUE no puede correr dentro de una transacción en
-- versiones viejas de Postgres: ejecutar cada sentencia por separado.

ALTER TABLE purchases ADD COLUMN IF NOT EXISTS is_paused BOOLEAN NOT NULL DEFAULT false;
ALTER TYPE movement_type ADD VALUE IF NOT EXISTS 'PAUSED';
ALTER TYPE movement_type ADD VALUE IF NOT EXISTS 'RESUMED';
