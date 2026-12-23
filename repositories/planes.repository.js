import { executeQuery } from "../db.js";
import { ENTITY_EXPENSE_STATE_SQL } from "./gastos.repository.js";
import { EntityExpenseState } from "../utils/enums.js";

export class PlanesRepository {
    async getPlan(userId, { forUpdate = false } = {}) {
        const rows = await executeQuery(
            `SELECT plan FROM users WHERE id = $1 ${forUpdate ? "FOR NO KEY UPDATE" : ""}`,
            [userId],
        );
        return rows[0]?.plan ?? null;
    }

    async getUsage(userId) {
        const [row] = await executeQuery(
            `SELECT
                (SELECT COUNT(*) FROM financial_entities
                 WHERE user_id = $1 AND deleted = false)::int AS entities,
                ((SELECT COUNT(*) FROM financial_entities
                  WHERE user_id = $1 AND deleted = false AND linked_user_id IS NOT NULL)
                 + (SELECT COUNT(*) FROM entity_invitations ei
                    JOIN financial_entities fe ON fe.id = ei.entity_id
                    WHERE ei.inviter_id = $1 AND ei.status = 'PENDING' AND ei.expires_at > now()
                      AND fe.deleted = false AND fe.linked_user_id IS NULL))::int AS linked_people,
                (SELECT COUNT(*) FROM user_categories
                 WHERE user_id = $1 AND deleted = false)::int AS categories,
                (SELECT COUNT(*) FROM purchases p
                 JOIN financial_entities fe ON fe.id = p.financial_entity_id
                 WHERE fe.user_id = $1 AND fe.deleted = false
                   AND ${ENTITY_EXPENSE_STATE_SQL} = $2)::int AS active_expenses`,
            [userId, EntityExpenseState.ACTIVOS],
        );
        return {
            entities: row?.entities ?? 0,
            active_expenses: row?.active_expenses ?? 0,
            categories: row?.categories ?? 0,
            linked_people: row?.linked_people ?? 0,
        };
    }

    async setPlanByEmail(email, plan) {
        return await executeQuery(
            `UPDATE users SET plan = $2 WHERE lower(email) = lower(trim($1)) RETURNING id, email, plan`,
            [email, plan],
        );
    }
}
