BEGIN;

CREATE INDEX IF NOT EXISTS purchases_entity_idx
    ON public.purchases (financial_entity_id, created_at, id);

DROP INDEX IF EXISTS public.purchases_entity_status_idx;

CREATE INDEX IF NOT EXISTS purchases_receiver_idx
    ON public.purchases (receiver_user_id)
    WHERE receiver_user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS purchases_movements_pending_idx
    ON public.purchases_movements (purchase_id)
    WHERE movement_type = 'PENDING_PAYMENT';

CREATE INDEX IF NOT EXISTS purchases_movements_reversal_idx
    ON public.purchases_movements (purchase_id)
    WHERE reversal_requested_by_user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS financial_entities_movements_entity_idx
    ON public.financial_entities_movements (financial_entity_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS settlement_session_items_purchase_idx
    ON public.settlement_session_items (purchase_id);

CREATE INDEX IF NOT EXISTS settlement_snapshots_user_finished_idx
    ON public.settlement_snapshots (user_id, finished_at DESC, id DESC);

DROP INDEX IF EXISTS public.settlement_snapshots_user_month;

COMMIT;
