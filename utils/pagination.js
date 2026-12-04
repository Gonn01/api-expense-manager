export const PAGE_DEFAULT_LIMIT = 10;
export const PAGE_MAX_LIMIT = 100;

const POSITIVE_INT = /^[1-9]\d*$/;

export function pageSize(limit, { fallback = PAGE_DEFAULT_LIMIT, max = PAGE_MAX_LIMIT } = {}) {
    const value = Number(limit);
    if (!Number.isInteger(value) || value < 1) return fallback;
    return Math.min(value, max);
}

export function parseOptionalPositiveInt(value) {
    if (value === undefined || value === "") return { valid: true, value: null };
    if (!POSITIVE_INT.test(String(value))) return { valid: false, value: null };
    return { valid: true, value: Number(value) };
}

export function parseOptionalInstant(value) {
    if (value === undefined || value === "") return { valid: true, value: null };
    const date = new Date(String(value));
    if (Number.isNaN(date.getTime())) return { valid: false, value: null };
    return { valid: true, value: date };
}

export function orderedRange(from, to) {
    if (from && to && from > to) return { from: to, to: from };
    return { from, to };
}

export function parsePageParams(query = {}, { cursor = "before" } = {}) {
    const limit = parseOptionalPositiveInt(query.limit);
    const position = parseOptionalPositiveInt(query[cursor]);
    if (!limit.valid || !position.valid) {
        return { error: `limit y ${cursor} deben ser enteros positivos` };
    }
    const from = parseOptionalInstant(query.from);
    const to = parseOptionalInstant(query.to);
    if (!from.valid || !to.valid) {
        return { error: "from y to deben ser fechas ISO 8601" };
    }
    return {
        limit: limit.value,
        [cursor]: position.value,
        ...orderedRange(from.value, to.value),
    };
}

export function takePage(rows, size, cursorOf = (row) => row.id) {
    const items = rows.slice(0, size);
    return {
        items,
        next: rows.length > size && items.length ? cursorOf(items.at(-1)) : null,
    };
}
