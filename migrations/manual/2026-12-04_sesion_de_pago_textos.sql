-- Motivo: el modo "Hacer cuentas" pasó a llamarse "Sesión de pago". El historial de
-- entidades guarda en `detail` un texto armado por la API al finalizar la sesión
-- ("Postergación quitada al finalizar la sesión de cuentas: ..."), que los clientes
-- muestran tal cual. Se reescriben las filas existentes con el nombre nuevo.
--
-- Ejecutar manualmente contra la base real. Es idempotente.

UPDATE financial_entities_movements
SET detail = replace(detail, 'al finalizar la sesión de cuentas:', 'al finalizar la sesión de pago:')
WHERE movement_type = 'UNPOSTPONED'
  AND detail LIKE 'Postergación quitada al finalizar la sesión de cuentas:%';
