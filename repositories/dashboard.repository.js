import { executeQuery } from "../db.js";

export class DashboardRepository {
  async getHomeData(userId, entityId = null) {
    return await executeQuery(`
      SELECT
              e.id,
              e.name,
              e.is_favorite,
              e.created_at,
              (SELECT COUNT(*) FROM purchases pp
                 WHERE pp.financial_entity_id = e.id
                   AND pp.deleted = false
                   AND pp.status = 'PENDING_APPROVAL')::int AS pending_count,
              COALESCE(
              json_agg(
                json_build_object(
                  'id', g.id,
                  'name', g.name,
                  'amount', g.amount,
                  'number_of_quotas', g.number_of_quotas,
                  'amount_per_quota', CASE WHEN g.number_of_quotas > 0 THEN g.amount::numeric / g.number_of_quotas ELSE g.amount END,
                  'payed_quotas', (SELECT COUNT(*) FROM purchases_movements WHERE purchase_id = g.id AND movement_type = 'PAYMENT'),
                  'pending_quotas', (SELECT COUNT(*) FROM purchases_movements WHERE purchase_id = g.id AND movement_type = 'PENDING_PAYMENT'),
                  'counterparty_pending_quotas', (
                    SELECT COUNT(*) FROM purchases_movements sm
                    JOIN purchases sib ON sib.id = sm.purchase_id
                    WHERE sm.movement_type = 'PENDING_PAYMENT'
                      AND sib.deleted = false
                      AND sib.status = 'ACTIVE'
                      AND ((g.shared_from_id IS NULL AND sib.shared_from_id = g.id)
                        OR (g.shared_from_id IS NOT NULL AND sib.id = g.shared_from_id))
                  ),
                  'currency_type', g.currency_type,
                  'type', g.type,
                  'fixed_expense', g.fixed_expense,
                  'variable_amount', g.variable_amount,
                  'is_postponed', g.is_postponed,
                  'is_favorite', g.is_favorite,
                  'created_at', g.created_at,
                  'last_payment_date', (SELECT MAX(payment_date) FROM purchases_movements WHERE purchase_id = g.id AND movement_type = 'PAYMENT'),
                  'categories', COALESCE(
                    (SELECT json_agg(json_build_object('id', uc.id, 'name', uc.name, 'color', uc.color))
                     FROM purchases_categories pc
                     JOIN user_categories uc ON uc.id = pc.category_id
                     WHERE pc.purchase_id = g.id AND uc.deleted = false),
                    '[]'::json
                  )
                )
                ORDER BY g.is_favorite DESC, g.created_at DESC
              ) FILTER (WHERE g.id IS NOT NULL),
              '[]'::json
            ) AS gastos
            FROM financial_entities e
            LEFT JOIN purchases g
              ON g.financial_entity_id = e.id
              AND (g.fixed_expense = true OR (
                  SELECT COUNT(*) FROM purchases_movements WHERE purchase_id = g.id AND movement_type = 'PAYMENT'
              ) < g.number_of_quotas)
              AND g.deleted = false
              AND g.status = 'ACTIVE'
            WHERE e.user_id = $1
              AND e.deleted = false
              AND ($2::bigint IS NULL OR e.id = $2::bigint)
            GROUP BY e.id ORDER BY e.is_favorite DESC, e.created_at DESC;
    `, [userId, entityId]);
  }
}
