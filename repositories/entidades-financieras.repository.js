import { executeQuery } from "../db.js";

const PENDING_INVITATION_SQL = `(
    SELECT json_build_object('email', ei.email, 'expires_at', ei.expires_at)
    FROM entity_invitations ei
    WHERE ei.entity_id = fe.id AND ei.status = 'PENDING' AND ei.expires_at > now() AND fe.deleted = false
) AS pending_invitation`;

export class EntidadesFinancierasRepository {
    async listar(userId) {
        return await executeQuery(
            `SELECT fe.id, fe.name, fe.linked_user_id, fe.is_favorite, fe.deleted,
                    u.name AS linked_user_name, u.email AS linked_user_email,
                    COUNT(p.id) FILTER (
                        WHERE p.status = 'ACTIVE'
                          AND (p.fixed_expense OR COALESCE(pm.paid, 0) < p.number_of_quotas)
                    )::int AS cantidad,
                    COUNT(p.id) FILTER (WHERE p.status = 'PENDING_APPROVAL')::int AS pending_count,
                    ${PENDING_INVITATION_SQL}
             FROM financial_entities fe
             LEFT JOIN users u ON u.id = fe.linked_user_id
             LEFT JOIN purchases p
                    ON p.financial_entity_id = fe.id
                   AND p.deleted = false
             LEFT JOIN LATERAL (
                 SELECT COUNT(*) AS paid
                 FROM purchases_movements
                 WHERE purchase_id = p.id AND movement_type = 'PAYMENT'
             ) pm ON true
             WHERE fe.user_id = $1
             GROUP BY fe.id, u.name, u.email
             ORDER BY fe.deleted, fe.is_favorite DESC, fe.created_at DESC`,
            [userId]
        );
    }

    async getById(id, userId) {
        return await executeQuery(
            `SELECT fe.id, fe.name, fe.user_id, fe.deleted, fe.created_at, fe.linked_user_id, fe.is_favorite,
                    fe.mercado_pago_alias,
                    u.name AS linked_user_name, u.email AS linked_user_email,
                    ${PENDING_INVITATION_SQL}
             FROM financial_entities fe
             LEFT JOIN users u ON u.id = fe.linked_user_id
             WHERE fe.id = $1 AND fe.deleted = false AND fe.user_id = $2
             LIMIT 1`,
            [id, userId]
        );
    }

    async getByIds(ids, userId) {
        if (!ids.length) return [];
        const placeholders = ids.map((_, i) => `$${i + 2}`).join(", ");
        return await executeQuery(
            `SELECT fe.id, fe.name, fe.user_id, fe.deleted, fe.created_at, fe.linked_user_id, fe.is_favorite,
                    fe.mercado_pago_alias,
                    u.name AS linked_user_name, u.email AS linked_user_email
             FROM financial_entities fe
             LEFT JOIN users u ON u.id = fe.linked_user_id
             WHERE fe.id IN (${placeholders}) AND fe.deleted = false AND fe.user_id = $1
             ORDER BY fe.id`,
            [userId, ...ids]
        );
    }

    async setFavorite(id, userId, value) {
        return await executeQuery(
            `UPDATE financial_entities
             SET is_favorite = $3
             WHERE id = $1 AND user_id = $2 AND deleted = false
             RETURNING id, name, user_id, deleted, created_at, linked_user_id, is_favorite`,
            [id, userId, value]
        );
    }

    async setMercadoPagoAlias(id, userId, alias) {
        return await executeQuery(
            `UPDATE financial_entities
             SET mercado_pago_alias = $3
             WHERE id = $1 AND user_id = $2 AND deleted = false
             RETURNING id, name, user_id, deleted, created_at, linked_user_id, is_favorite, mercado_pago_alias`,
            [id, userId, alias]
        );
    }

    async findByName(userId, name, excludeId = null) {
        if (excludeId) {
            return await executeQuery(
                `SELECT id, name FROM financial_entities
                 WHERE user_id = $1 AND LOWER(name) = LOWER($2) AND deleted = false AND id != $3
                 LIMIT 1`,
                [userId, name, excludeId]
            );
        }

        return await executeQuery(
            `SELECT id, name FROM financial_entities
             WHERE user_id = $1 AND LOWER(name) = LOWER($2) AND deleted = false
             LIMIT 1`,
            [userId, name]
        );
    }

    async create(name, userId) {
        return await executeQuery(
            `INSERT INTO financial_entities (name, user_id, deleted, created_at)
             VALUES ($1, $2, false, NOW())
             RETURNING id, name, user_id, deleted, created_at, linked_user_id`,
            [name, userId]
        );
    }

    async update(id, name, userId) {
        return await executeQuery(
            `UPDATE financial_entities
             SET name = $1
             WHERE id = $2 AND user_id = $3
             RETURNING id, name, user_id, deleted, created_at, linked_user_id`,
            [name, id, userId]
        );
    }

    async deleteMany(ids, userId) {
        if (!ids.length) return [];
        const placeholders = ids.map((_, i) => `$${i + 2}`).join(", ");
        return await executeQuery(
            `UPDATE financial_entities
             SET deleted = true, linked_user_id = NULL
             WHERE id IN (${placeholders}) AND user_id = $1
             RETURNING id`,
            [userId, ...ids]
        );
    }

    async restaurar(id, userId) {
        return await executeQuery(
            `UPDATE financial_entities
             SET deleted = false
             WHERE id = $1 AND user_id = $2 AND deleted = true
             RETURNING id, name, user_id, deleted, created_at, linked_user_id`,
            [id, userId]
        );
    }

    async lockEntities(ids, userId, { share = false } = {}) {
        const unique = [...new Set(ids.filter((id) => id != null).map(Number))].sort((a, b) => a - b);
        if (!unique.length) return [];
        const placeholders = unique.map((_, i) => `$${i + 2}::bigint`).join(", ");
        return await executeQuery(
            `SELECT id FROM financial_entities
             WHERE user_id = $1 AND id IN (${placeholders})
             ORDER BY id
             ${share ? "FOR SHARE" : "FOR UPDATE"}`,
            [userId, ...unique]
        );
    }

    async lockLinksOf(userId) {
        return await executeQuery(`SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE`, [userId]);
    }

    async findByLinkedUser(userId, linkedUserId) {
        return await executeQuery(
            `SELECT id, name FROM financial_entities
             WHERE user_id = $1 AND linked_user_id = $2 AND deleted = false
             LIMIT 1`,
            [userId, linkedUserId]
        );
    }

    async vincularUsuario(id, userId, linkedUserId) {
        return await executeQuery(
            `UPDATE financial_entities
             SET linked_user_id = $3
             WHERE id = $1 AND user_id = $2 AND deleted = false
             RETURNING id, name, user_id, deleted, created_at, linked_user_id`,
            [id, userId, linkedUserId]
        );
    }

    async desvincularUsuario(id, userId) {
        return await executeQuery(
            `UPDATE financial_entities
             SET linked_user_id = NULL
             WHERE id = $1 AND user_id = $2 AND deleted = false
             RETURNING id, name, user_id, deleted, created_at, linked_user_id`,
            [id, userId]
        );
    }
}
