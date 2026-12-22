import { executeQuery } from "../db.js";
import { USER_PUBLIC_COLUMNS } from "./user-columns.js";

const OWN_PURCHASES = `SELECT p.id FROM purchases p
  JOIN financial_entities fe ON fe.id = p.financial_entity_id
  WHERE fe.user_id = $1`;

export class UserRepository {
    async updatePreferredCurrency(userId, preferredCurrency) {
        return await executeQuery(
            `UPDATE users
             SET preferred_currency = $2
             WHERE id = $1
             RETURNING ${USER_PUBLIC_COLUMNS}`,
            [userId, preferredCurrency]
        );
    }

    async updateSueldo(userId, sueldo, sueldoCurrency) {
        return await executeQuery(
            `UPDATE users
             SET sueldo = $2,
                 sueldo_currency = COALESCE($3, sueldo_currency)
             WHERE id = $1
             RETURNING ${USER_PUBLIC_COLUMNS}`,
            [userId, sueldo, sueldoCurrency ?? null]
        );
    }

    async clearSueldo(userId) {
        return await executeQuery(
            `UPDATE users
             SET sueldo = NULL,
                 sueldo_currency = NULL
             WHERE id = $1
             RETURNING ${USER_PUBLIC_COLUMNS}`,
            [userId]
        );
    }

    async getPasswordInfo(userId) {
        return await executeQuery(
            `SELECT password, firebase_user_id, email, name FROM users WHERE id = $1`,
            [userId]
        );
    }

    async moveToFirebasePassword(userId, firebaseId) {
        return await executeQuery(
            `UPDATE users
             SET password = NULL, firebase_user_id = $2, token_version = token_version + 1
             WHERE id = $1
             RETURNING id, token_version`,
            [userId, firebaseId]
        );
    }

    async updatePassword(userId, hash) {
        return await executeQuery(
            `UPDATE users
             SET password = $2, token_version = token_version + 1
             WHERE id = $1
             RETURNING id, token_version`,
            [userId, hash]
        );
    }

    async getTokenVersion(userId) {
        return await executeQuery(`SELECT token_version FROM users WHERE id = $1`, [userId]);
    }

    async revokeSessions(userId) {
        return await executeQuery(
            `UPDATE users SET token_version = token_version + 1 WHERE id = $1 RETURNING id`,
            [userId]
        );
    }

    async getPushLanguage(userId) {
        return await executeQuery(
            `SELECT push_language FROM users WHERE id = $1`,
            [userId]
        );
    }

    async lockForDeletion(userId) {
        return await executeQuery(
            `SELECT id, name, email, firebase_user_id FROM users WHERE id = $1 FOR UPDATE`,
            [userId]
        );
    }

    async getActiveEntityIds(userId) {
        return await executeQuery(
            `SELECT id FROM financial_entities WHERE user_id = $1 AND deleted = false ORDER BY id`,
            [userId]
        );
    }

    async detachSharesWithOthers(userId) {
        return await executeQuery(
            `WITH propios AS (${OWN_PURCHASES}),
             pares AS (
               SELECT id, shared_from_id FROM purchases
               WHERE shared_from_id IS NOT NULL
                 AND (id IN (SELECT id FROM propios) OR shared_from_id IN (SELECT id FROM propios))
               FOR UPDATE
             ),
             soltados AS (
               UPDATE purchases p SET shared_from_id = NULL
               FROM pares
               WHERE p.id = pares.id
               RETURNING pares.id AS copy_id, pares.shared_from_id AS original_id
             )
             SELECT DISTINCT ajeno.id
             FROM soltados s
             JOIN purchases ajeno ON ajeno.id IN (s.copy_id, s.original_id)
             WHERE ajeno.deleted = false AND ajeno.id NOT IN (SELECT id FROM propios)`,
            [userId]
        );
    }

    async unlinkFromOthers(userId) {
        return await executeQuery(
            `UPDATE financial_entities
             SET linked_user_id = NULL
             WHERE linked_user_id = $1 AND user_id <> $1
             RETURNING id, deleted`,
            [userId]
        );
    }

    async deleteAccountData(userId) {
        const statements = [
            `DELETE FROM purchase_edit_requests
             WHERE requested_by_user_id = $1 OR counterparty_user_id = $1 OR resolved_by_user_id = $1
                OR purchase_id IN (${OWN_PURCHASES}) OR sibling_purchase_id IN (${OWN_PURCHASES})`,
            `UPDATE purchases SET receiver_user_id = NULL
             WHERE receiver_user_id = $1 AND id NOT IN (${OWN_PURCHASES})`,
            `UPDATE purchases_movements SET paired_movement_id = NULL
             WHERE purchase_id NOT IN (${OWN_PURCHASES})
               AND paired_movement_id IN (
                 SELECT id FROM purchases_movements WHERE purchase_id IN (${OWN_PURCHASES})
               )`,
            `DELETE FROM settlement_session_items
             WHERE session_id IN (SELECT id FROM settlement_sessions WHERE user_id = $1)
                OR purchase_id IN (${OWN_PURCHASES})`,
            `DELETE FROM settlement_session_partials
             WHERE session_id IN (SELECT id FROM settlement_sessions WHERE user_id = $1)`,
            `UPDATE purchases SET remainder_of_session_id = NULL
             WHERE remainder_of_session_id IN (SELECT id FROM settlement_sessions WHERE user_id = $1)`,
            `DELETE FROM settlement_sessions WHERE user_id = $1`,
            `DELETE FROM settlement_snapshots WHERE user_id = $1`,
            `DELETE FROM purchases_categories
             WHERE purchase_id IN (${OWN_PURCHASES})
                OR category_id IN (SELECT id FROM user_categories WHERE user_id = $1)`,
            `DELETE FROM purchases_movements WHERE purchase_id IN (${OWN_PURCHASES})`,
            `DELETE FROM purchases WHERE id IN (${OWN_PURCHASES})`,
            `DELETE FROM financial_entities_movements
             WHERE financial_entity_id IN (SELECT id FROM financial_entities WHERE user_id = $1)`,
            `DELETE FROM entity_invitations WHERE inviter_id = $1`,
            `DELETE FROM financial_entities WHERE user_id = $1`,
            `DELETE FROM user_categories WHERE user_id = $1`,
            `DELETE FROM notifications WHERE user_id = $1`,
        ];
        for (const statement of statements) {
            await executeQuery(statement, [userId]);
        }
        return await executeQuery(`DELETE FROM users WHERE id = $1 RETURNING id`, [userId]);
    }

    async updatePushLanguage(userId, language) {
        return await executeQuery(
            `UPDATE users
             SET push_language = $2
             WHERE id = $1
             RETURNING push_language`,
            [userId, language]
        );
    }
}
