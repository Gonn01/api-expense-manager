-- Motivo: el historial de una entidad registra cuándo se eliminó y cuándo se restauró,
-- y el de un gasto, cuándo dejó de ser compartido al restaurar su entidad.
--
-- Ejecutar manualmente contra la base real antes de desplegar la API.
-- ALTER TYPE ... ADD VALUE no puede correr dentro de una transacción en
-- versiones viejas de Postgres: ejecutar cada sentencia por separado.

ALTER TYPE movement_type ADD VALUE IF NOT EXISTS 'ENTITY_DELETED';
ALTER TYPE movement_type ADD VALUE IF NOT EXISTS 'ENTITY_RESTORED';
ALTER TYPE movement_type ADD VALUE IF NOT EXISTS 'UNSHARED';
