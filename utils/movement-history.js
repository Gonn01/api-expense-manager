import { MovementType } from "./enums.js";

const PAYMENT_EVENT_TYPES = new Set([
    MovementType.PAYMENT,
    MovementType.PENDING_PAYMENT,
    MovementType.PAYMENT_REQUESTED,
    "PAYMENT_RECEIVED",
    MovementType.PAYMENT_REJECTED,
    MovementType.PAYMENT_WITHDRAWN,
    MovementType.PAYMENT_REVERTED,
    MovementType.REFUND,
]);

const PAYMENT_LINKED_TYPES = new Set([
    MovementType.PAYMENT_REQUESTED,
    "PAYMENT_RECEIVED",
    MovementType.REVERSAL_REQUESTED,
    MovementType.REVERSAL_CANCELLED,
    MovementType.REVERSAL_REJECTED,
]);

const time = (value) => {
    const ms = value == null ? NaN : new Date(value).getTime();
    return Number.isNaN(ms) ? 0 : ms;
};

const historyRank = (movement) => {
    if (movement.movement_type === MovementType.CREATION) return 0;
    return movement.movement_type === "SHARED_SENT" ? 1 : 2;
};

export const compareHistory = (a, b) =>
    time(b.created_at) - time(a.created_at) ||
    historyRank(b) - historyRank(a) ||
    Number(b.id) - Number(a.id);

const isDatedByResolution = (movement) => {
    const type = movement.movement_type;
    if (type === MovementType.PAYMENT_REJECTED || type === MovementType.PAYMENT_WITHDRAWN) return true;
    return (
        (type === MovementType.PAYMENT || type === MovementType.PAYMENT_REVERTED) &&
        movement.created_by_user_id != null
    );
};

export function eventDate(movement) {
    if (!PAYMENT_EVENT_TYPES.has(movement.movement_type) || isDatedByResolution(movement)) {
        return movement.created_at;
    }
    return movement.payment_date ?? movement.created_at;
}

export function inInstantRange(value, { from = null, to = null } = {}) {
    if (!from && !to) return true;
    if (value == null) return false;
    const ms = new Date(value).getTime();
    if (Number.isNaN(ms)) return false;
    if (from && ms < from.getTime()) return false;
    if (to && ms > to.getTime()) return false;
    return true;
}

const byPaymentDate = (a, b) =>
    time(a.payment_date) - time(b.payment_date) || time(a.created_at) - time(b.created_at);

export function paymentNumbers(movements) {
    const numbers = new Map();
    const pagos = movements.filter((m) => m.movement_type === MovementType.PAYMENT).sort(byPaymentDate);
    const pendientes = movements
        .filter((m) => m.movement_type === MovementType.PENDING_PAYMENT)
        .sort(byPaymentDate);
    pagos.forEach((m, i) => numbers.set(String(m.id), i + 1));
    pendientes.forEach((m, i) => numbers.set(String(m.id), pagos.length + i + 1));
    for (const m of movements) {
        if (!PAYMENT_LINKED_TYPES.has(m.movement_type) || m.paired_movement_id == null) continue;
        const number = numbers.get(String(m.paired_movement_id));
        if (number != null) numbers.set(String(m.id), number);
    }
    return numbers;
}

export function withPaymentNumbers(movements) {
    const numbers = paymentNumbers(movements);
    return movements.map((m) => ({ ...m, payment_number: numbers.get(String(m.id)) ?? null }));
}

export function lastPayment(movements) {
    const pagos = movements.filter((m) => m.movement_type === MovementType.PAYMENT).sort(byPaymentDate);
    return pagos.at(-1) ?? null;
}
