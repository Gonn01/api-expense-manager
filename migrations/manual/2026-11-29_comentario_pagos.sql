-- Motivo: un pago hecho fuera de una sesión de pago puede llevar un comentario opcional
-- escrito por quien paga (por ejemplo "transferencia del 5/12"). Se guarda aparte de
-- `detail`, que la API usa para textos propios del sistema.
--
-- Ejecutar manualmente contra la base real antes de desplegar la API.

ALTER TABLE purchases_movements ADD COLUMN IF NOT EXISTS comment TEXT;

ALTER TABLE purchases_movements
    ADD CONSTRAINT purchases_movements_comment_length
    CHECK (comment IS NULL OR char_length(comment) <= 200);
