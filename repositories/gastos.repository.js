import { executeQuery } from "../db.js";
import { Currency, ExpenseType, ExpenseStatus, EntityExpenseState } from "../utils/enums.js";
import { logGreen, logRed } from "../utils/logs_custom.js";

const CALCULATED_FIELDS = `
  (SELECT COUNT(*) FROM purchases_movements WHERE purchase_id = p.id AND movement_type = 'PAYMENT')::int AS payed_quotas,
  (SELECT COUNT(*) FROM purchases_movements WHERE purchase_id = p.id AND movement_type = 'PENDING_PAYMENT')::int AS pending_quotas,
  CASE WHEN p.number_of_quotas > 0 THEN p.amount::numeric / p.number_of_quotas ELSE p.amount END AS amount_per_quota,
  (SELECT payment_date FROM purchases_movements WHERE purchase_id = p.id AND movement_type = 'PAYMENT' ORDER BY payment_date ASC NULLS LAST LIMIT 1) AS first_quota_date,
  (SELECT MAX(payment_date) FROM purchases_movements WHERE purchase_id = p.id AND movement_type = 'PAYMENT') AS last_payment_date,
  CASE WHEN p.fixed_expense = false AND (SELECT COUNT(*) FROM purchases_movements WHERE purchase_id = p.id AND movement_type = 'PAYMENT') >= p.number_of_quotas
       THEN (SELECT MAX(payment_date) FROM purchases_movements WHERE purchase_id = p.id AND movement_type = 'PAYMENT')
       ELSE NULL END AS finalization_date
`;

export async function ensureGastosSchema() {
  const steps = [
    ["purchases_movements.created_by_user_id", `
      ALTER TABLE purchases_movements ADD COLUMN IF NOT EXISTS created_by_user_id INTEGER
    `],
    ["purchases_movements.detail", `
      ALTER TABLE purchases_movements ADD COLUMN IF NOT EXISTS detail TEXT
    `],
    ["purchases.is_postponed", `
      ALTER TABLE purchases ADD COLUMN IF NOT EXISTS is_postponed BOOLEAN NOT NULL DEFAULT false
    `],
    ["purchases.is_paused", `
      ALTER TABLE purchases ADD COLUMN IF NOT EXISTS is_paused BOOLEAN NOT NULL DEFAULT false
    `],
    ["purchases.is_favorite", `
      ALTER TABLE purchases ADD COLUMN IF NOT EXISTS is_favorite BOOLEAN NOT NULL DEFAULT false
    `],
    ["financial_entities.is_favorite", `
      ALTER TABLE financial_entities ADD COLUMN IF NOT EXISTS is_favorite BOOLEAN NOT NULL DEFAULT false
    `],
    ["idx purchases(financial_entity_id, status)", `
      CREATE INDEX IF NOT EXISTS purchases_entity_status_idx
        ON purchases (financial_entity_id, status) WHERE deleted = false
    `],
    ["idx purchases_movements(purchase_id, movement_type)", `
      CREATE INDEX IF NOT EXISTS purchases_movements_purchase_type_idx
        ON purchases_movements (purchase_id, movement_type)
    `],
  ];

  for (const [name, sql] of steps) {
    try {
      await executeQuery(sql);
    } catch (err) {
      logRed(`[gastos schema] falló "${name}": ${err.message}`);
      throw err;
    }
  }

  for (const value of ["PENDING_PAYMENT", "EDITED", "RESTORE", "DELETE", "PAUSED", "RESUMED"]) {
    try {
      await ensureMovementTypeValue(value);
    } catch (err) {
      logRed(`[gastos schema] falló "movement_type += ${value}": ${err.message}`);
      throw err;
    }
  }

  logGreen("[gastos schema] OK");
}

async function ensureMovementTypeValue(value) {
  const typeRows = await executeQuery(`
    SELECT t.typname, t.typtype
    FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid
    JOIN pg_type  t ON t.oid = a.atttypid
    WHERE c.relname = 'purchases_movements'
      AND a.attname = 'movement_type'
      AND a.attnum > 0
      AND NOT a.attisdropped
    LIMIT 1
  `);

  const meta = typeRows[0];
  if (!meta || meta.typtype !== "e") return;

  const exists = await executeQuery(
    `
    SELECT 1
    FROM pg_enum e
    JOIN pg_type t ON t.oid = e.enumtypid
    WHERE t.typname = $1 AND e.enumlabel = $2
    LIMIT 1
  `,
    [meta.typname, value]
  );

  if (exists.length) return;

  await executeQuery(`ALTER TYPE "${meta.typname}" ADD VALUE '${value}'`);
}

const ENTITY_EXPENSE_STATE_SQL = `(CASE
  WHEN p.deleted = true AND p.is_paused = true THEN 'pausados'
  WHEN p.deleted = true THEN 'eliminados'
  WHEN p.status <> 'ACTIVE' THEN NULL
  WHEN p.fixed_expense = true
    OR (SELECT COUNT(*) FROM purchases_movements WHERE purchase_id = p.id AND movement_type = 'PAYMENT') < p.number_of_quotas
    THEN 'activos'
  ELSE 'finalizados'
END)`;

const CAN_RESTORE_FIELD = `NOT (p.shared_from_id IS NOT NULL
  OR EXISTS (SELECT 1 FROM purchases c WHERE c.shared_from_id = p.id)) AS can_restore`;

const PAUSED_SHARE_FIELDS = `(SELECT cp.name
   FROM purchases sib
   LEFT JOIN financial_entities sfe ON sfe.id = sib.financial_entity_id
   LEFT JOIN users cp
     ON cp.id = CASE WHEN p.shared_from_id IS NULL THEN sib.receiver_user_id ELSE sfe.user_id END
   WHERE sib.is_paused = true
     AND ((p.shared_from_id IS NULL AND sib.shared_from_id = p.id)
       OR (p.shared_from_id IS NOT NULL AND sib.id = p.shared_from_id))
   LIMIT 1) AS paused_counterparty_name,
  (SELECT json_build_object('id', r.id, 'requested_by_me', r.purchase_id = p.id)
   FROM purchase_edit_requests r
   WHERE r.status = 'PENDING' AND (r.purchase_id = p.id OR r.sibling_purchase_id = p.id)
   LIMIT 1) AS pending_resume_request`;

export const escapeLike =(text) => String(text).replace(/[\\%_]/g, (char) => `\\${char}`);

function entityExpenseFilterSql({ query = null, currency = null, type = null, fixed = null, from = null, to = null } = {}, params) {
  const clauses = [];
  const add = (sql, value) => {
    params.push(value);
    clauses.push(sql.replace("?", `$${params.length}`));
  };
  if (query) add("p.name ILIKE '%' || ? || '%'", escapeLike(query));
  if (currency) add("p.currency_type::text = ?", currency);
  if (type) add("p.type::text = ?", type);
  if (fixed !== null) add("p.fixed_expense = ?", fixed);
  if (from) add("p.created_at >= ?::timestamptz", from);
  if (to) add("p.created_at <= ?::timestamptz", to);
  return clauses.map((clause) => `AND ${clause}`).join(" ");
}

function visibleCondition(alias, includePaused) {
  return includePaused
    ? `(${alias}.deleted = false OR ${alias}.is_paused = true)`
    : `${alias}.deleted = false`;
}

function siblingStatusCondition(includePendingApproval) {
  return includePendingApproval
    ? "sib.status IN ('ACTIVE', 'PENDING_APPROVAL')"
    : "sib.status = 'ACTIVE'";
}

export class GastosRepository {
  async getById(id, { includePaused = false } = {}) {
    return await executeQuery(
      `SELECT p.*, ${CALCULATED_FIELDS}
       FROM purchases p
       WHERE p.id = $1 AND ${visibleCondition("p", includePaused)}`,
      [id]
    );
  }

  async getByIds(ids) {
    if (!ids.length) return [];
    const placeholders = ids.map((_, i) => `$${i + 1}`).join(", ");
    return await executeQuery(
      `SELECT p.*, ${CALCULATED_FIELDS}
       FROM purchases p
       WHERE p.deleted = false AND p.id IN (${placeholders})`,
      ids
    );
  }

  async getOwnedIds(ids, userId) {
    if (!ids.length) return [];
    const placeholders = ids.map((_, i) => `$${i + 2}`).join(", ");
    return await executeQuery(
      `SELECT p.id
       FROM purchases p
       JOIN financial_entities fe ON fe.id = p.financial_entity_id
       WHERE fe.user_id = $1 AND fe.deleted = false
         AND p.deleted = false AND p.id IN (${placeholders})`,
      [userId, ...ids]
    );
  }

  async getByIdsWithOwner(ids, userId, { includePaused = false } = {}) {
    if (!ids.length) return [];
    const placeholders = ids.map((_, i) => `$${i + 2}`).join(", ");
    return await executeQuery(
      `SELECT p.*, ${CALCULATED_FIELDS}, (fe.id IS NOT NULL) AS owned
       FROM purchases p
       LEFT JOIN financial_entities fe
              ON fe.id = p.financial_entity_id AND fe.user_id = $1 AND fe.deleted = false
       WHERE ${visibleCondition("p", includePaused)} AND p.id IN (${placeholders})`,
      [userId, ...ids]
    );
  }

  async getByIdIncludingDeleted(id) {
    return await executeQuery(
      `SELECT p.*, ${CALCULATED_FIELDS}
       FROM purchases p
       WHERE p.id = $1`,
      [id]
    );
  }

  async getEntityExpensesPage(entidadId, { estado, filters = {}, after = null, limit }) {
    const params = [entidadId, estado];
    const filterSql = entityExpenseFilterSql(filters, params);
    const descending = estado === EntityExpenseState.ELIMINADOS || estado === EntityExpenseState.PAUSADOS;
    const direction = descending ? "DESC" : "ASC";
    params.push(after);
    const afterParam = `$${params.length}::bigint`;
    params.push(limit);
    const limitParam = `$${params.length}`;
    return await executeQuery(
      `SELECT p.*, ${CALCULATED_FIELDS},
          (SELECT COUNT(*)::int FROM purchases_movements sm
           JOIN purchases sib ON sib.id = sm.purchase_id
           WHERE sm.movement_type = 'PENDING_PAYMENT'
             AND sib.deleted = false
             AND sib.status = 'ACTIVE'
             AND ((p.shared_from_id IS NULL AND sib.shared_from_id = p.id)
               OR (p.shared_from_id IS NOT NULL AND sib.id = p.shared_from_id))
          ) AS counterparty_pending_quotas,
          ${descending ? `${CAN_RESTORE_FIELD},` : ""}
          ${estado === EntityExpenseState.PAUSADOS ? `${PAUSED_SHARE_FIELDS},` : ""}
          COALESCE(
            (SELECT json_agg(json_build_object('id', c.id, 'name', c.name, 'color', c.color))
             FROM purchases_categories pc
             JOIN user_categories c ON c.id = pc.category_id
             WHERE pc.purchase_id = p.id),
            '[]'::json
          ) AS categories
       FROM purchases p
       WHERE p.financial_entity_id = $1
         AND ${ENTITY_EXPENSE_STATE_SQL} = $2
         ${filterSql}
         AND (${afterParam} IS NULL OR (p.created_at, p.id) ${descending ? "<" : ">"}
              (SELECT a.created_at, a.id FROM purchases a WHERE a.id = ${afterParam}))
       ORDER BY p.created_at ${direction}, p.id ${direction}
       LIMIT ${limitParam}`,
      params
    );
  }

  async countEntityExpenses(entidadId, filters = {}) {
    const params = [entidadId];
    const filterSql = entityExpenseFilterSql(filters, params);
    return await executeQuery(
      `SELECT estado, COUNT(*)::int AS count, COUNT(*) FILTER (WHERE fixed_expense)::int AS fixed
       FROM (
         SELECT ${ENTITY_EXPENSE_STATE_SQL} AS estado, p.fixed_expense
         FROM purchases p
         WHERE p.financial_entity_id = $1 ${filterSql}
       ) t
       WHERE estado IS NOT NULL
       GROUP BY estado`,
      params
    );
  }

  async getEntityExpenseFacets(entidadId) {
    return await executeQuery(
      `SELECT p.currency_type::text AS currency, p.fixed_expense, COUNT(*)::int AS count
       FROM purchases p
       WHERE p.financial_entity_id = $1
         AND (p.deleted = true OR p.status IN ('ACTIVE', 'PENDING_APPROVAL'))
       GROUP BY p.currency_type, p.fixed_expense`,
      [entidadId]
    );
  }

  async getPendingByEntidad(entidadId) {
    return await executeQuery(
      `SELECT p.*, ${CALCULATED_FIELDS},
          COALESCE(
            (SELECT json_agg(json_build_object('id', c.id, 'name', c.name, 'color', c.color))
             FROM purchases_categories pc
             JOIN user_categories c ON c.id = pc.category_id
             WHERE pc.purchase_id = p.id),
            '[]'::json
          ) AS categories
       FROM purchases p
       WHERE p.financial_entity_id = $1 AND p.deleted = false AND p.status = 'PENDING_APPROVAL'
       ORDER BY p.created_at DESC`,
      [entidadId]
    );
  }

  async restore(id) {
    return await executeQuery(
      `UPDATE purchases SET deleted = false, deleted_with_entity = false, is_postponed = false
       WHERE id = $1 AND deleted = true AND is_paused = false
       RETURNING id`,
      [id]
    );
  }

  async pause(id) {
    return await executeQuery(
      `UPDATE purchases SET deleted = true, is_paused = true, deleted_with_entity = false, is_postponed = false
       WHERE id = $1 AND deleted = false
       RETURNING id`,
      [id]
    );
  }

  async resume(id) {
    return await executeQuery(
      `UPDATE purchases SET deleted = false, is_paused = false
       WHERE id = $1 AND deleted = true AND is_paused = true
       RETURNING id`,
      [id]
    );
  }

  async deletePaused(id) {
    return await executeQuery(
      `UPDATE purchases SET is_paused = false
       WHERE id = $1 AND deleted = true AND is_paused = true
       RETURNING id`,
      [id]
    );
  }

  async countPendingByEntidad(entidadId) {
    const rows = await executeQuery(
      `SELECT COUNT(*)::int AS count
       FROM purchases
       WHERE financial_entity_id = $1 AND deleted = false AND status = 'PENDING_APPROVAL'`,
      [entidadId]
    );
    return rows[0]?.count ?? 0;
  }

  async update(id, { name, amount, image_url, fixed_expense, type, number_of_quotas, currency_type, financial_entity_id }) {
    return await executeQuery(
      `UPDATE purchases
       SET name = $1, amount = $2, image_url = $3, fixed_expense = $4, type = $5,
           number_of_quotas = $6, currency_type = $7, financial_entity_id = $8
       WHERE id = $9 AND deleted = false
       RETURNING id`,
      [
        name,
        amount,
        image_url || null,
        Boolean(fixed_expense),
        String(type).toUpperCase(),
        number_of_quotas,
        currency_type,
        financial_entity_id,
        id,
      ]
    );
  }

  async delete(id) {
    return await executeQuery(
      `UPDATE purchases SET deleted = true, deleted_with_entity = false WHERE id = $1 RETURNING id`,
      [id]
    );
  }

  async deleteMany(ids) {
    if (!ids.length) return [];
    const placeholders = ids.map((_, i) => `$${i + 1}`).join(", ");
    return await executeQuery(
      `UPDATE purchases SET deleted = true, deleted_with_entity = false
       WHERE id IN (${placeholders})
       RETURNING id`,
      ids
    );
  }

  async getIdsByEntidad(entidadId) {
    return await executeQuery(
      `SELECT id FROM purchases WHERE financial_entity_id = $1 AND deleted = false`,
      [entidadId]
    );
  }

  async deleteByEntidad(entidadId) {
    return await executeQuery(
      `UPDATE purchases SET deleted = true, deleted_with_entity = true
       WHERE financial_entity_id = $1 AND deleted = false
       RETURNING id`,
      [entidadId]
    );
  }

  async restoreByEntidad(entidadId) {
    return await executeQuery(
      `WITH previous AS (
         SELECT id, is_postponed FROM purchases
         WHERE financial_entity_id = $1 AND deleted = true AND deleted_with_entity = true
         FOR UPDATE
       )
       UPDATE purchases p
       SET deleted = false, deleted_with_entity = false, status = 'ACTIVE', is_postponed = false
       FROM previous
       WHERE p.id = previous.id
       RETURNING p.id, p.name, previous.is_postponed AS was_postponed`,
      [entidadId]
    );
  }

  async detachShares(ids) {
    if (!ids.length) return [];
    const placeholders = ids.map((_, i) => `$${i + 1}`).join(", ");
    return await executeQuery(
      `WITH pares AS (
         SELECT id, shared_from_id FROM purchases
         WHERE shared_from_id IS NOT NULL
           AND (id IN (${placeholders}) OR shared_from_id IN (${placeholders}))
         FOR UPDATE
       )
       UPDATE purchases p SET shared_from_id = NULL
       FROM pares
       WHERE p.id = pares.id
       RETURNING pares.id AS copy_id, pares.shared_from_id AS original_id`,
      ids
    );
  }

  async create({
    financial_entity_id,
    name,
    amount,
    number_of_quotas,
    currency_type,
    fixed_expense,
    image_url,
    type,
    status = ExpenseStatus.ACTIVE,
    shared_from_id = null,
    receiver_user_id = null,
    is_postponed = false,
  }) {
    const dbType = type && Object.values(ExpenseType).includes(String(type).toUpperCase())
      ? String(type).toUpperCase()
      : null;
    const dbCurrency = currency_type && Object.values(Currency).includes(String(currency_type).toUpperCase())
      ? String(currency_type).toUpperCase()
      : null;

    return await executeQuery(
      `INSERT INTO purchases (
        financial_entity_id, name, amount, number_of_quotas,
        currency_type, fixed_expense, deleted, image_url, created_at, type,
        status, shared_from_id, receiver_user_id, is_postponed
      )
      VALUES ($1,$2,$3,$4,$5,$6,false,$7,now(),$8,$9,$10,$11,$12)
      RETURNING *,
          0::int AS payed_quotas,
          CASE WHEN $4 > 0 THEN $3::numeric / $4 ELSE $3 END AS amount_per_quota,
          NULL::timestamptz AS first_quota_date,
          NULL::timestamptz AS finalization_date`,
      [
        financial_entity_id ?? null,
        name,
        amount,
        number_of_quotas,
        dbCurrency,
        fixed_expense || false,
        image_url || null,
        dbType,
        status,
        shared_from_id,
        receiver_user_id,
        Boolean(is_postponed),
      ]
    );
  }

  async updateStatus(id, status) {
    return await executeQuery(
      `UPDATE purchases SET status = $2 WHERE id = $1 AND deleted = false RETURNING *`,
      [id, status]
    );
  }

  async updateStatusIfPendingApproval(id, status) {
    return await executeQuery(
      `UPDATE purchases SET status = $2
       WHERE id = $1 AND deleted = false AND status = 'PENDING_APPROVAL'
       RETURNING *`,
      [id, status]
    );
  }

  async setPostponed(id, value) {
    return await executeQuery(
      `UPDATE purchases p
       SET is_postponed = $2
       WHERE p.id = $1 AND p.deleted = false
       RETURNING p.*, ${CALCULATED_FIELDS}`,
      [id, value]
    );
  }

  async setFavorite(id, value) {
    return await executeQuery(
      `UPDATE purchases p
       SET is_favorite = $2
       WHERE p.id = $1 AND p.deleted = false
       RETURNING p.*, ${CALCULATED_FIELDS}`,
      [id, value]
    );
  }

  async clearFavoritesIfFinalized(purchaseIds) {
    if (!purchaseIds.length) return [];
    const placeholders = purchaseIds.map((_, i) => `$${i + 1}`).join(", ");
    return await executeQuery(
      `UPDATE purchases p
       SET is_favorite = false
       WHERE p.id IN (${placeholders})
         AND p.is_favorite = true
         AND p.fixed_expense = false
         AND p.number_of_quotas > 0
         AND (SELECT COUNT(*) FROM purchases_movements m
              WHERE m.purchase_id = p.id AND m.movement_type = 'PAYMENT') >= p.number_of_quotas`,
      purchaseIds
    );
  }

  async clearFavoriteIfFinalized(purchaseId) {
    return await executeQuery(
      `UPDATE purchases
       SET is_favorite = false
       WHERE id = $1
         AND is_favorite = true
         AND fixed_expense = false
         AND number_of_quotas > 0
         AND (SELECT COUNT(*) FROM purchases_movements
              WHERE purchase_id = $1 AND movement_type = 'PAYMENT') >= number_of_quotas`,
      [purchaseId]
    );
  }

  async aprobarGasto(id, financialEntityId) {
    return await executeQuery(
      `UPDATE purchases
       SET status = 'ACTIVE', financial_entity_id = $2
       WHERE id = $1 AND deleted = false AND status = 'PENDING_APPROVAL'
       RETURNING *, ${CALCULATED_FIELDS.replace(/p\./g, '')}`,
      [id, financialEntityId]
    );
  }

  async getEntityOwnerByPurchaseId(purchaseId) {
    return await executeQuery(
      `SELECT fe.user_id
       FROM purchases p
       JOIN financial_entities fe ON fe.id = p.financial_entity_id
       WHERE p.id = $1 AND p.deleted = false
       LIMIT 1`,
      [purchaseId]
    );
  }

  async getCopyNotificationData(copyId) {
    return await executeQuery(
      `SELECT
          fe_sender.user_id AS sender_user_id,
          fe_sender.id      AS sender_entity_id,
          original.name     AS gasto_name,
          receiver.name     AS receiver_name
       FROM purchases copy
       JOIN purchases original ON original.id = copy.shared_from_id AND original.deleted = false
       JOIN financial_entities fe_sender ON fe_sender.id = original.financial_entity_id
       JOIN users receiver ON receiver.id = copy.receiver_user_id
       WHERE copy.id = $1 AND copy.deleted = false
       LIMIT 1`,
      [copyId]
    );
  }

  async getUserName(userId) {
    return await executeQuery(
      `SELECT name FROM users WHERE id = $1 LIMIT 1`,
      [userId]
    );
  }

  async getSharedCopyByOriginalId(originalId) {
    return await executeQuery(
      `SELECT * FROM purchases WHERE shared_from_id = $1 AND deleted = false LIMIT 1`,
      [originalId]
    );
  }

  async getSharedSiblings(purchaseIds, { includePendingApproval = false } = {}) {
    if (!purchaseIds.length) return [];
    const placeholders = purchaseIds.map((_, i) => `$${i + 1}`).join(", ");
    return await executeQuery(
      `SELECT DISTINCT ON (p.id)
          p.id AS purchase_id,
          sib.id AS sibling_id,
          cp.id AS counterparty_user_id,
          cp.name AS counterparty_name,
          sib.status AS sibling_status
       FROM purchases p
       JOIN purchases sib
         ON ((p.shared_from_id IS NULL AND sib.shared_from_id = p.id)
          OR (p.shared_from_id IS NOT NULL AND sib.id = p.shared_from_id))
        AND sib.deleted = false
        AND ${siblingStatusCondition(includePendingApproval)}
       LEFT JOIN financial_entities fe ON fe.id = sib.financial_entity_id
       LEFT JOIN users cp
         ON cp.id = CASE WHEN p.shared_from_id IS NULL THEN sib.receiver_user_id ELSE fe.user_id END
       WHERE p.id IN (${placeholders}) AND p.deleted = false
       ORDER BY p.id`,
      purchaseIds
    );
  }

  async getSharedSibling(purchaseId, { includePendingApproval = false, includePaused = false } = {}) {
    return await executeQuery(
      `SELECT
          sib.id AS sibling_id,
          cp.id AS counterparty_user_id,
          cp.name AS counterparty_name,
          sib.status AS sibling_status
       FROM purchases p
       JOIN purchases sib
         ON ((p.shared_from_id IS NULL AND sib.shared_from_id = p.id)
          OR (p.shared_from_id IS NOT NULL AND sib.id = p.shared_from_id))
        AND ${visibleCondition("sib", includePaused)}
        AND ${siblingStatusCondition(includePendingApproval)}
       LEFT JOIN financial_entities fe ON fe.id = sib.financial_entity_id
       LEFT JOIN users cp
         ON cp.id = CASE WHEN p.shared_from_id IS NULL THEN sib.receiver_user_id ELSE fe.user_id END
       WHERE p.id = $1 AND ${visibleCondition("p", includePaused)}
       LIMIT 1`,
      [purchaseId]
    );
  }

  async getSharedState(purchaseId) {
    return await this.getSharedStates([purchaseId]);
  }

  async getSharedStates(purchaseIds) {
    const unique = [...new Set(purchaseIds.map(String))];
    if (!unique.length) return [];
    const placeholders = unique.map((_, i) => `$${i + 1}`).join(", ");
    return await executeQuery(
      `SELECT DISTINCT ON (p.id)
          p.id AS purchase_id,
          p.name AS gasto_name,
          (p.shared_from_id IS NOT NULL
           OR EXISTS (SELECT 1 FROM purchases c WHERE c.shared_from_id = p.id)) AS was_shared,
          sib.id AS sibling_id,
          sib.status AS sibling_status,
          cp.id AS counterparty_user_id,
          cp.name AS counterparty_name
       FROM purchases p
       LEFT JOIN purchases sib
         ON ((p.shared_from_id IS NULL AND sib.shared_from_id = p.id)
          OR (p.shared_from_id IS NOT NULL AND sib.id = p.shared_from_id))
        AND (sib.deleted = false OR (p.is_paused = true AND sib.is_paused = true))
       LEFT JOIN financial_entities fe ON fe.id = sib.financial_entity_id
       LEFT JOIN users cp
         ON cp.id = CASE WHEN p.shared_from_id IS NULL THEN sib.receiver_user_id ELSE fe.user_id END
       WHERE p.id IN (${placeholders})
       ORDER BY p.id`,
      unique
    );
  }

  async lockPurchases(ids) {
    const unique = [...new Set(ids.map(Number))].filter(Number.isFinite).sort((a, b) => a - b);
    if (!unique.length) return [];
    const placeholders = unique.map((_, i) => `$${i + 1}`).join(", ");
    return await executeQuery(
      `SELECT id FROM purchases WHERE id IN (${placeholders}) ORDER BY id FOR UPDATE`,
      unique
    );
  }

  async getReversionesCompartidas(userId) {
    return await executeQuery(
      `WITH rev AS (
          SELECT
             m.id AS movement_id,
             m.amount,
             m.payment_date,
             m.reversal_requested_at,
             m.reversal_requested_by_user_id,
             m.purchase_id,
             sib.id AS sibling_purchase_id,
             p.name AS gasto_name,
             p.currency_type,
             p.number_of_quotas,
             CASE WHEN owner_fe.user_id = $1 THEN p.type ELSE sib.type END AS type,
             owner_fe.user_id AS owner_user_id,
             CASE WHEN p.shared_from_id IS NULL THEN sib.receiver_user_id
                  ELSE fe.user_id END AS counterparty_user_id
          FROM purchases_movements m
          JOIN purchases p ON p.id = m.purchase_id AND p.deleted = false
          JOIN financial_entities owner_fe ON owner_fe.id = p.financial_entity_id
          JOIN purchases sib
            ON ((p.shared_from_id IS NULL AND sib.shared_from_id = p.id)
             OR (p.shared_from_id IS NOT NULL AND sib.id = p.shared_from_id))
           AND sib.deleted = false
           AND sib.status = 'ACTIVE'
          LEFT JOIN financial_entities fe ON fe.id = sib.financial_entity_id
          WHERE m.movement_type = 'PAYMENT'
            AND m.reversal_requested_by_user_id IS NOT NULL
            AND (m.paired_movement_id IS NULL OR m.id < m.paired_movement_id)
       )
       SELECT rev.*,
              requester.name AS requester_name,
              owner_u.name AS owner_name,
              counterparty_u.name AS counterparty_name
       FROM rev
       JOIN users requester ON requester.id = rev.reversal_requested_by_user_id
       JOIN users owner_u ON owner_u.id = rev.owner_user_id
       JOIN users counterparty_u ON counterparty_u.id = rev.counterparty_user_id
       WHERE rev.owner_user_id = $1 OR rev.counterparty_user_id = $1
       ORDER BY rev.reversal_requested_at DESC`,
      [userId]
    );
  }

  async getPagosCompartidos(userId) {
    return await executeQuery(
      `WITH pend AS (
          SELECT
             m.id AS movement_id,
             m.amount,
             m.payment_date,
             m.created_at,
             m.purchase_id,
             m.created_by_user_id,
             sib.id AS sibling_purchase_id,
             sib.status AS sibling_status,
             p.name AS gasto_name,
             p.currency_type,
             p.number_of_quotas,
             CASE WHEN p.shared_from_id IS NULL THEN
                    CASE WHEN sib.receiver_user_id = $1 THEN sib.type ELSE p.type END
                  ELSE
                    CASE WHEN fe.user_id = $1 THEN sib.type ELSE p.type END
             END AS type,
             (SELECT COUNT(*) FROM purchases_movements pm
               WHERE pm.purchase_id = p.id AND pm.movement_type = 'PAYMENT')::int AS payed_quotas,
             ((SELECT COUNT(*) FROM purchases_movements pm
                WHERE pm.purchase_id = p.id AND pm.movement_type = 'PAYMENT')
              + (SELECT COUNT(*) FROM purchases_movements pp
                  WHERE pp.purchase_id = m.purchase_id
                    AND pp.movement_type = 'PENDING_PAYMENT'
                    AND (pp.created_at, pp.id) <= (m.created_at, m.id)))::int AS quota_number,
             CASE WHEN p.shared_from_id IS NULL THEN sib.receiver_user_id
                  ELSE fe.user_id END AS counterparty_user_id
          FROM purchases_movements m
          JOIN purchases p ON p.id = m.purchase_id AND p.deleted = false
          JOIN purchases sib
            ON ((p.shared_from_id IS NULL AND sib.shared_from_id = p.id)
             OR (p.shared_from_id IS NOT NULL AND sib.id = p.shared_from_id))
           AND sib.deleted = false
          LEFT JOIN financial_entities fe ON fe.id = sib.financial_entity_id
          WHERE m.movement_type = 'PENDING_PAYMENT'
       )
       SELECT pend.*,
              registrar.name AS registrar_name,
              counterparty.name AS counterparty_name
       FROM pend
       JOIN users registrar ON registrar.id = pend.created_by_user_id
       JOIN users counterparty ON counterparty.id = pend.counterparty_user_id
       WHERE pend.created_by_user_id = $1
          OR (pend.counterparty_user_id = $1 AND pend.sibling_status = 'ACTIVE')
       ORDER BY pend.created_at DESC`,
      [userId]
    );
  }

  async getCompartidosRecibidos(userId) {
    return await executeQuery(
      `SELECT
          p.id, p.name, p.amount, p.number_of_quotas, p.currency_type, p.type,
          p.fixed_expense, p.status, p.created_at, p.shared_from_id, p.financial_entity_id,
          (SELECT COUNT(*) FROM purchases_movements WHERE purchase_id = p.id AND movement_type = 'PAYMENT')::int AS payed_quotas,
          CASE WHEN p.number_of_quotas > 0 THEN p.amount::numeric / p.number_of_quotas ELSE p.amount END AS amount_per_quota,
          u_sender.id AS sender_id,
          u_sender.name AS sender_name,
          u_sender.email AS sender_email,
          fe_original.name AS sender_entity_name,
          fe_assigned.id AS assigned_entity_id,
          fe_assigned.name AS assigned_entity_name,
          (SELECT fe_sug.id FROM financial_entities fe_sug
           WHERE fe_sug.user_id = $1
             AND fe_sug.linked_user_id = fe_original.user_id
             AND fe_sug.deleted = false
           LIMIT 1) AS suggested_entity_id
       FROM purchases p
       JOIN purchases p_original ON p_original.id = p.shared_from_id AND p_original.deleted = false
       JOIN financial_entities fe_original ON fe_original.id = p_original.financial_entity_id
       JOIN users u_sender ON u_sender.id = fe_original.user_id
       LEFT JOIN financial_entities fe_assigned ON fe_assigned.id = p.financial_entity_id
       WHERE p.receiver_user_id = $1 AND p.deleted = false
         AND p.status IN ('PENDING_APPROVAL', 'REJECTED')
       ORDER BY p.created_at DESC`,
      [userId]
    );
  }

  async getCompartidosEmitidos(userId) {
    return await executeQuery(
      `SELECT
          p.id, p.name, p.amount, p.number_of_quotas, p.currency_type, p.type,
          p.fixed_expense, p.created_at, p.financial_entity_id,
          fe.name AS entity_name,
          copy.id AS copy_id,
          copy.status AS copy_status,
          copy.financial_entity_id AS copy_entity_id,
          fe_copy.name AS copy_entity_name,
          u_receiver.id AS receiver_id,
          u_receiver.name AS receiver_name,
          u_receiver.email AS receiver_email,
          (fe.linked_user_id IS NOT DISTINCT FROM copy.receiver_user_id) AS can_retry
       FROM purchases p
       JOIN financial_entities fe ON fe.id = p.financial_entity_id AND fe.user_id = $1
       JOIN purchases copy ON copy.shared_from_id = p.id AND copy.deleted = false
       LEFT JOIN financial_entities fe_copy ON fe_copy.id = copy.financial_entity_id
       JOIN users u_receiver ON u_receiver.id = copy.receiver_user_id
       WHERE p.deleted = false AND p.status IN ('PENDING_APPROVAL', 'REJECTED')
         AND copy.status IN ('PENDING_APPROVAL', 'REJECTED')
       ORDER BY p.created_at DESC`,
      [userId]
    );
  }
}
