import { executeQuery } from "../db.js";
import { ENTITY_EXPENSE_STATE_SQL } from "./gastos.repository.js";
import { EntityExpenseState, InvitationStatus, Plan } from "../utils/enums.js";
import { EFFECTIVE_PLAN_SQL } from "./user-columns.js";

export class PlanesRepository {
    async getPlan(userId, { forUpdate = false } = {}) {
        const rows = await executeQuery(
            `SELECT ${EFFECTIVE_PLAN_SQL} AS plan FROM users WHERE id = $1 ${forUpdate ? "FOR NO KEY UPDATE" : ""}`,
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

    async getReferralState(userId, { forUpdate = false } = {}) {
        const [row] = await executeQuery(
            `SELECT plan,
                    CASE WHEN plan_bonus_until > now() THEN plan_bonus_until END AS bonus_until,
                    referral_months_granted AS months_granted,
                    plan_bonus_months_banked AS banked_months
             FROM users WHERE id = $1 ${forUpdate ? "FOR NO KEY UPDATE" : ""}`,
            [userId],
        );
        return row ?? null;
    }

    async countEffectiveReferrals(userId) {
        const [row] = await executeQuery(
            `SELECT COUNT(DISTINCT ei.accepted_user_id)::int AS effective
             FROM entity_invitations ei
             JOIN users invitado ON invitado.id = ei.accepted_user_id
             WHERE ei.inviter_id = $1 AND ei.status = $2 AND invitado.created_at > ei.created_at`,
            [userId, InvitationStatus.ACCEPTED],
        );
        return row?.effective ?? 0;
    }

    async grantReferralMonths(userId, months) {
        return await executeQuery(
            `UPDATE users SET
                referral_months_granted = referral_months_granted + $2,
                plan_bonus_months_banked = CASE WHEN plan = $3::public.user_plan
                    THEN plan_bonus_months_banked + $2 ELSE plan_bonus_months_banked END,
                plan_bonus_until = CASE WHEN plan = $3::public.user_plan THEN plan_bonus_until
                    ELSE GREATEST(now(), COALESCE(plan_bonus_until, now())) + make_interval(months => $2::int) END
             WHERE id = $1
             RETURNING plan, plan_bonus_until AS bonus_until, plan_bonus_months_banked AS banked_months`,
            [userId, months, Plan.PAGO],
        );
    }

    async setPlanByEmail(email, plan) {
        return await executeQuery(
            `WITH previo AS (
                SELECT id, plan_bonus_months_banked AS banked
                FROM users WHERE lower(email) = lower(trim($1))
                FOR NO KEY UPDATE
             )
             UPDATE users u SET
                plan = $2::public.user_plan,
                plan_bonus_until = CASE WHEN $2::public.user_plan = $3::public.user_plan AND previo.banked > 0
                    THEN GREATEST(now(), COALESCE(u.plan_bonus_until, now())) + make_interval(months => previo.banked)
                    ELSE u.plan_bonus_until END,
                plan_bonus_months_banked = CASE WHEN $2::public.user_plan = $3::public.user_plan
                    THEN 0 ELSE u.plan_bonus_months_banked END
             FROM previo
             WHERE u.id = previo.id
             RETURNING u.id, u.email, u.plan, u.plan_bonus_until AS bonus_until,
                CASE WHEN $2::public.user_plan = $3::public.user_plan THEN previo.banked ELSE 0 END AS activated_months`,
            [email, plan, Plan.GRATIS],
        );
    }
}
