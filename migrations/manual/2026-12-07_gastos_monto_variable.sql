-- Motivo: un gasto fijo puede tener monto variable (luz, gas): cada pago guarda el
-- monto que escribe quien paga, y `amount` queda como monto estimado.
--
-- * purchases.variable_amount: solo puede ser true en un gasto fijo.
-- * settlement_session_items.amount: monto escrito al marcar un gasto de monto
--   variable en la sesión de pago; se usa al finalizarla.
--
-- Ejecutar manualmente contra la base real antes de desplegar la API.

ALTER TABLE purchases ADD COLUMN IF NOT EXISTS variable_amount BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE purchases
    ADD CONSTRAINT purchases_variable_amount_fixed
    CHECK (NOT variable_amount OR fixed_expense);

ALTER TABLE settlement_session_items ADD COLUMN IF NOT EXISTS amount NUMERIC;

ALTER TABLE settlement_session_items
    ADD CONSTRAINT settlement_session_items_amount_positive
    CHECK (amount IS NULL OR amount > 0);
