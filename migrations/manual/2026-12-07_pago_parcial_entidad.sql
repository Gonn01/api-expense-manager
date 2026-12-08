-- Motivo: pago parcial de una entidad en la sesión de pago (RF-PAG-14). Quien paga
-- menos que el total marcado de una entidad escribe cuánto pagó, por moneda; al
-- terminar la sesión las cuotas se pagan completas y la diferencia queda como un
-- gasto nuevo (el remanente) en la misma entidad, con referencia a la sesión.
--
-- * settlement_session_partials: el monto pagado y el nombre del remanente de cada
--   entidad y moneda, mientras la sesión está abierta. Se borra con la sesión.
-- * purchases.remainder_of_session_id: la sesión que generó el remanente.
-- * settlement_snapshots.partials: los pagos parciales aplicados al terminarla.
--
-- Ejecutar manualmente contra la base real antes de desplegar la API.

CREATE TABLE IF NOT EXISTS settlement_session_partials (
    session_id INTEGER NOT NULL REFERENCES settlement_sessions(id) ON DELETE CASCADE,
    entity_id BIGINT NOT NULL REFERENCES financial_entities(id),
    currency public.currency NOT NULL,
    paid_amount NUMERIC NOT NULL CHECK (paid_amount > 0),
    remainder_name TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (session_id, entity_id, currency)
);

ALTER TABLE purchases
    ADD COLUMN IF NOT EXISTS remainder_of_session_id INTEGER REFERENCES settlement_sessions(id);

ALTER TABLE settlement_snapshots
    ADD COLUMN IF NOT EXISTS partials JSONB NOT NULL DEFAULT '[]'::jsonb;
