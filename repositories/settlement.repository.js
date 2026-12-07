import { executeQuery } from "../db.js";

export class SettlementRepository {
    async getOpenSession(userId, { forUpdate = false } = {}) {
        const rows = await executeQuery(
            `SELECT id, user_id, status, started_at, finished_at
             FROM settlement_sessions
             WHERE user_id = $1 AND status = 'OPEN'
             LIMIT 1
             ${forUpdate ? "FOR UPDATE" : ""}`,
            [userId],
        );
        return rows[0] ?? null;
    }

    async createSession(userId) {
        const rows = await executeQuery(
            `INSERT INTO settlement_sessions (user_id, status)
             VALUES ($1, 'OPEN')
             RETURNING id, user_id, status, started_at, finished_at`,
            [userId],
        );
        return rows[0];
    }

    async getSessionItems(sessionId) {
        return await executeQuery(
            `SELECT purchase_id, quota_number, checked_at, amount
             FROM settlement_session_items
             WHERE session_id = $1
             ORDER BY checked_at ASC`,
            [sessionId],
        );
    }

    async hasItem(sessionId, purchaseId) {
        const rows = await executeQuery(
            `SELECT 1 FROM settlement_session_items
             WHERE session_id = $1 AND purchase_id = $2
             LIMIT 1`,
            [sessionId, purchaseId],
        );
        return rows.length > 0;
    }

    async upsertItem(sessionId, purchaseId, amount = null) {
        const amounts = amount == null ? new Map() : new Map([[Number(purchaseId), amount]]);
        return await this.upsertItems(sessionId, [purchaseId], amounts);
    }

    async upsertItems(sessionId, purchaseIds, amounts = new Map()) {
        const ids = [...new Set(purchaseIds.map(Number))];
        if (!ids.length) return [];
        const values = ids.map((_, i) => `($${i * 2 + 2}::int, $${i * 2 + 3}::numeric)`).join(", ");
        return await executeQuery(
            `INSERT INTO settlement_session_items (session_id, purchase_id, quota_number, amount)
             SELECT $1::int, v.id,
                    (SELECT COUNT(*)::int FROM purchases_movements m
                     WHERE m.purchase_id = v.id AND m.movement_type IN ('PAYMENT', 'PENDING_PAYMENT')),
                    v.amount
             FROM (VALUES ${values}) AS v(id, amount)
             ON CONFLICT (session_id, purchase_id)
             DO UPDATE SET
                 quota_number = GREATEST(
                     COALESCE(settlement_session_items.quota_number, 0),
                     COALESCE(EXCLUDED.quota_number, 0)
                 ),
                 amount = COALESCE(EXCLUDED.amount, settlement_session_items.amount)`,
            [sessionId, ...ids.flatMap((id) => [id, amounts.get(id) ?? null])],
        );
    }

    async removeItem(sessionId, purchaseId) {
        return await executeQuery(
            `DELETE FROM settlement_session_items
             WHERE session_id = $1 AND purchase_id = $2`,
            [sessionId, purchaseId],
        );
    }

    async removeFromOpenSessions(purchaseIds) {
        const ids = [...new Set(purchaseIds.map(Number))].filter(Number.isFinite);
        if (!ids.length) return [];
        const placeholders = ids.map((_, i) => `$${i + 1}`).join(", ");
        return await executeQuery(
            `DELETE FROM settlement_session_items i
             USING settlement_sessions s
             WHERE s.id = i.session_id AND s.status = 'OPEN' AND i.purchase_id IN (${placeholders})
             RETURNING i.purchase_id`,
            ids,
        );
    }

    async removeItems(sessionId, purchaseIds) {
        if (!purchaseIds.length) return [];
        const placeholders = purchaseIds.map((_, i) => `$${i + 2}`).join(", ");
        return await executeQuery(
            `DELETE FROM settlement_session_items
             WHERE session_id = $1 AND purchase_id IN (${placeholders})`,
            [sessionId, ...purchaseIds],
        );
    }

    async addItems(sessionId, purchaseIds) {
        return await this.upsertItems(sessionId, purchaseIds);
    }

    async getSnapshotSourceItems(sessionId) {
        return await executeQuery(
            `SELECT
                i.purchase_id,
                i.checked_at,
                i.quota_number,
                p.name,
                p.currency_type,
                p.type,
                p.fixed_expense,
                p.variable_amount,
                p.number_of_quotas,
                COALESCE(i.amount, CASE WHEN p.number_of_quotas > 0
                     THEN p.amount::numeric / p.number_of_quotas
                     ELSE p.amount END) AS amount_per_quota,
                fe.id   AS entity_id,
                fe.name AS entity_name,
                COALESCE((
                    SELECT json_agg(json_build_object('id', c.id, 'name', c.name, 'color', c.color) ORDER BY c.name)
                    FROM purchases_categories pc
                    JOIN user_categories c ON c.id = pc.category_id AND c.deleted = false
                    WHERE pc.purchase_id = i.purchase_id
                ), '[]'::json) AS categories
             FROM settlement_session_items i
             JOIN purchases p ON p.id = i.purchase_id
             LEFT JOIN financial_entities fe ON fe.id = p.financial_entity_id
             WHERE i.session_id = $1
             ORDER BY fe.name NULLS LAST, p.name`,
            [sessionId],
        );
    }

    async finishSession(sessionId) {
        return await executeQuery(
            `UPDATE settlement_sessions
             SET status = 'FINISHED', finished_at = NOW()
             WHERE id = $1`,
            [sessionId],
        );
    }

    async releasePostponedForUser(userId) {
        return await executeQuery(
            `UPDATE purchases p
             SET is_postponed = false
             FROM financial_entities fe
             WHERE p.financial_entity_id = fe.id
               AND fe.user_id = $1
               AND p.is_postponed = true
               AND p.deleted = false
             RETURNING p.id, p.name, p.financial_entity_id`,
            [userId],
        );
    }

    async deleteOpenSession(sessionId) {
        return await executeQuery(
            `DELETE FROM settlement_sessions WHERE id = $1 AND status = 'OPEN' RETURNING id`,
            [sessionId],
        );
    }

    async insertSnapshot({ userId, sessionId, month, startedAt, finishedAt, totals, items }) {
        const rows = await executeQuery(
            `INSERT INTO settlement_snapshots
                (user_id, session_id, month, started_at, finished_at, totals, items)
             VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb)
             RETURNING *`,
            [
                userId,
                sessionId,
                month,
                startedAt,
                finishedAt,
                JSON.stringify(totals),
                JSON.stringify(items),
            ],
        );
        return rows[0];
    }

    async listSnapshots(userId, { before = null, from = null, to = null, limit }) {
        return await executeQuery(
            `SELECT s.id, s.month, s.started_at, s.finished_at, s.totals, s.created_at,
                    (SELECT COUNT(*)
                     FROM jsonb_array_elements(
                         CASE jsonb_typeof(s.items)
                             WHEN 'array' THEN s.items
                             WHEN 'string' THEN (s.items #>> '{}')::jsonb
                             ELSE '[]'::jsonb
                         END
                     ) it
                     JOIN purchases_movements m ON m.id = (it->>'movement_id')::int
                     WHERE (it->>'shared')::boolean IS TRUE
                       AND m.movement_type = 'PENDING_PAYMENT')::int AS pending_count
             FROM settlement_snapshots s
             WHERE s.user_id = $1
               AND ($2::int IS NULL OR (s.finished_at, s.id) <
                    (SELECT b.finished_at, b.id FROM settlement_snapshots b
                     WHERE b.id = $2::int AND b.user_id = $1))
               AND ($3::timestamptz IS NULL OR s.finished_at >= $3::timestamptz)
               AND ($4::timestamptz IS NULL OR s.finished_at <= $4::timestamptz)
             ORDER BY s.finished_at DESC, s.id DESC
             LIMIT $5`,
            [userId, before, from, to, limit],
        );
    }

    async listSnapshotsForCharts(userId, { limit, before = null }) {
        return await executeQuery(
            `SELECT id, month, finished_at, items
             FROM settlement_snapshots
             WHERE user_id = $1 AND ($2::int IS NULL OR id < $2::int)
             ORDER BY id DESC
             LIMIT $3`,
            [userId, before, limit],
        );
    }

    async getCurrentCategories(purchaseIds) {
        const ids = [...new Set(purchaseIds.map(Number))].filter(Number.isFinite);
        if (!ids.length) return [];
        const placeholders = ids.map((_, i) => `$${i + 1}::bigint`).join(", ");
        return await executeQuery(
            `SELECT p.id AS purchase_id, COALESCE((
                    SELECT json_agg(json_build_object('id', c.id, 'name', c.name, 'color', c.color) ORDER BY c.name)
                    FROM purchases_categories pc
                    JOIN user_categories c ON c.id = pc.category_id AND c.deleted = false
                    WHERE pc.purchase_id = p.id
                ), '[]'::json) AS categories
             FROM purchases p
             WHERE p.id IN (${placeholders})`,
            ids,
        );
    }

    async getSnapshot(userId, id) {
        const rows = await executeQuery(
            `SELECT * FROM settlement_snapshots WHERE id = $1 AND user_id = $2 LIMIT 1`,
            [id, userId],
        );
        return rows[0] ?? null;
    }
}
