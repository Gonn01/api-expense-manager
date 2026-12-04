import { EntityExpenseState, ExpenseType, normalizeCurrency } from "./enums.js";
import { orderedRange, parseOptionalInstant, parseOptionalPositiveInt } from "./pagination.js";

export const MAX_EXPENSE_QUERY_LENGTH = 100;

const ESTADOS = new Set(Object.values(EntityExpenseState));
const TYPES = new Set(Object.values(ExpenseType));
const BOOLEANS = { true: true, false: false };

const present = (value) => value !== undefined && value !== "";

export function parseEntityExpensesQuery(query = {}) {
    const estado = present(query.estado) ? query.estado : null;
    if (estado && !ESTADOS.has(estado)) {
        return { error: `estado debe ser uno de: ${[...ESTADOS].join(", ")}` };
    }

    const limit = parseOptionalPositiveInt(query.limit);
    const after = parseOptionalPositiveInt(query.after);
    if (!limit.valid || !after.valid) return { error: "limit y after deben ser enteros positivos" };
    if (after.value != null && !estado) return { error: "after requiere estado" };

    const text = present(query.q) ? String(query.q).trim() : "";
    if (text.length > MAX_EXPENSE_QUERY_LENGTH) {
        return { error: `q admite hasta ${MAX_EXPENSE_QUERY_LENGTH} caracteres` };
    }

    const currency = present(query.currency) ? normalizeCurrency(query.currency) : null;
    if (present(query.currency) && !currency) return { error: "currency no es una moneda válida" };

    const type = present(query.type) ? String(query.type).toUpperCase() : null;
    if (type && !TYPES.has(type)) return { error: "type debe ser EGRESO o INGRESO" };

    const fixed = present(query.fixed) ? BOOLEANS[String(query.fixed)] : null;
    if (fixed === undefined) return { error: "fixed debe ser true o false" };

    const from = parseOptionalInstant(query.created_from);
    const to = parseOptionalInstant(query.created_to);
    if (!from.valid || !to.valid) return { error: "created_from y created_to deben ser fechas ISO 8601" };

    return {
        estado,
        limit: limit.value,
        after: after.value,
        filters: {
            query: text || null,
            currency,
            type,
            fixed,
            ...orderedRange(from.value, to.value),
        },
    };
}
