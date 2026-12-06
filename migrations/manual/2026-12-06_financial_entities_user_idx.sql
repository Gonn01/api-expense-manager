CREATE INDEX IF NOT EXISTS financial_entities_user_idx
    ON financial_entities (user_id);

CREATE INDEX IF NOT EXISTS financial_entities_linked_user_idx
    ON financial_entities (linked_user_id)
    WHERE linked_user_id IS NOT NULL;
