import { ExpenseStatus } from "./enums.js";

const ESTADOS_SIN_ACEPTAR = new Set([ExpenseStatus.PENDING_APPROVAL, ExpenseStatus.REJECTED]);
const ESTRUCTURA = [
    "amount",
    "currency_type",
    "type",
    "mode",
    "number_of_quotas",
    "variable_amount",
    "financial_entity_id",
];

export function esOriginalSinAceptar(gasto) {
    return !gasto.shared_from_id && ESTADOS_SIN_ACEPTAR.has(gasto.status);
}

export function computeEditLocks(gasto, { hasSibling = false, ignoreShared = false } = {}) {
    const paid = Number(gasto.payed_quotas) || 0;
    const pending = Number(gasto.pending_quotas) || 0;
    const quotas = Math.max(Number(gasto.number_of_quotas) || 0, 1);
    const finalized = !gasto.fixed_expense && paid >= quotas;
    const editableSinAceptar = !ignoreShared && !hasSibling && esOriginalSinAceptar(gasto);
    const shared =
        !ignoreShared &&
        !editableSinAceptar &&
        (hasSibling || Boolean(gasto.shared_from_id) || ESTADOS_SIN_ACEPTAR.has(gasto.status));
    const conContraparte = !ignoreShared && !editableSinAceptar && (hasSibling || ESTADOS_SIN_ACEPTAR.has(gasto.status));

    const locks = {};
    const lock = (fields, reason) => {
        for (const f of fields) if (!locks[f]) locks[f] = reason;
    };

    lock(["payed_quotas"], "Los pagos se registran con Pagar y se deshacen con Revertir.");
    if (finalized) {
        lock(ESTRUCTURA, "El gasto está finalizado: solo se pueden cambiar el nombre y las categorías.");
    }
    if (shared) {
        lock(ESTRUCTURA, "El gasto está compartido con otro usuario: el cambio no llegaría a su copia.");
    }
    if (conContraparte) {
        lock(
            ["name"],
            gasto.status === ExpenseStatus.ACTIVE
                ? "El gasto está compartido con otro usuario: el nombre se cambia con una solicitud de edición."
                : "El gasto compartido todavía no está aceptado: no se puede cambiar el nombre hasta que lo esté.",
        );
    }
    if (editableSinAceptar) {
        lock(["financial_entity_id"], "El gasto está compartido con otro usuario: no se puede mover a otra entidad.");
    }
    if (ignoreShared) {
        lock(["financial_entity_id"], "Cada persona elige la entidad de su copia del gasto compartido.");
    }
    if (paid + pending > 0) {
        lock(["currency_type", "type", "mode"], "El gasto ya tiene pagos registrados.");
    }
    return locks;
}
