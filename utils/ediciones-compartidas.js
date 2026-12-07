import { ExpenseType, normalizeCurrency, oppositeExpenseType } from "./enums.js";
import { customError, ErrorCode } from "./errors.js";
import { MAX_INSTALLMENTS } from "./gasto-input.js";

export const invalid = (field, message) => customError(ErrorCode.VALIDATION_ERROR, { message, details: { field } });

export function parseChanges(value) {
    return typeof value === "string" ? JSON.parse(value) : value;
}

export function modo(fixed, quotas) {
    if (fixed) return "fixed";
    return Number(quotas) > 1 ? "installment" : "single";
}

export function modoLabel(fixed, quotas) {
    if (fixed) return "Fijo";
    return Number(quotas) > 1 ? `En cuotas (${quotas})` : "Pago único";
}

export function tipoLabel(type) {
    return type === ExpenseType.INGRESO ? "Ingreso" : "Egreso";
}

export function cambiosParaContraparte(changes) {
    return changes.type ? { ...changes, type: oppositeExpenseType(changes.type) } : changes;
}

export function normalizarCambios(input, gasto) {
    const has = (k) => input[k] !== undefined && input[k] !== null;

    let amount = Number(gasto.amount);
    if (has("amount")) {
        amount = Number(input.amount);
        if (!Number.isFinite(amount) || amount <= 0) throw invalid("amount", "El monto debe ser mayor a 0.");
    }

    let currency_type = gasto.currency_type;
    if (has("currency_type")) {
        currency_type = normalizeCurrency(input.currency_type);
        if (!currency_type) throw invalid("currency_type", "La moneda es inválida.");
    }

    let type = gasto.type;
    if (has("type")) {
        type = String(input.type).toUpperCase();
        if (!Object.values(ExpenseType).includes(type)) throw invalid("type", "El tipo del gasto es inválido.");
    }

    const fixed_expense = has("fixed_expense") ? Boolean(input.fixed_expense) : Boolean(gasto.fixed_expense);
    if (has("variable_amount") && input.variable_amount === true && !fixed_expense) {
        throw invalid("variable_amount", "Solo un gasto fijo puede tener monto variable.");
    }
    const variable_amount =
        fixed_expense && (has("variable_amount") ? Boolean(input.variable_amount) : Boolean(gasto.variable_amount));

    let number_of_quotas = Number(gasto.number_of_quotas) || 1;
    if (!fixed_expense && has("number_of_quotas")) {
        number_of_quotas = Number(input.number_of_quotas);
        if (!Number.isInteger(number_of_quotas) || number_of_quotas < 1) {
            throw invalid("number_of_quotas", "La cantidad de cuotas debe ser un entero positivo.");
        }
        if (number_of_quotas > MAX_INSTALLMENTS) {
            throw invalid("number_of_quotas", `El máximo es de ${MAX_INSTALLMENTS} cuotas.`);
        }
    }

    const changes = {};
    if (has("name")) {
        if (typeof input.name !== "string" || !input.name.trim()) {
            throw invalid("name", "El nombre del gasto es obligatorio.");
        }
        const name = input.name.trim();
        if (name !== String(gasto.name ?? "").trim()) changes.name = name;
    }
    if (amount !== Number(gasto.amount)) changes.amount = amount;
    if (currency_type !== gasto.currency_type) changes.currency_type = currency_type;
    if (type !== gasto.type) changes.type = type;
    if (fixed_expense !== Boolean(gasto.fixed_expense)) changes.fixed_expense = fixed_expense;
    if (variable_amount !== Boolean(gasto.variable_amount)) changes.variable_amount = variable_amount;
    if (number_of_quotas !== (Number(gasto.number_of_quotas) || 1)) changes.number_of_quotas = number_of_quotas;
    return changes;
}

export function esPausa(changes) {
    return typeof changes?.paused === "boolean";
}

export function describirCambios(changes, gasto) {
    if (esPausa(changes)) return changes.paused ? "Pausar el gasto" : "Reanudar el gasto";
    const lineas = [];
    if (changes.name) lineas.push(`Nombre: "${gasto.name}" → "${changes.name}"`);
    if (changes.amount !== undefined) lineas.push(`Monto: $${gasto.amount} → $${changes.amount}`);
    if (changes.currency_type) lineas.push(`Moneda: ${gasto.currency_type} → ${changes.currency_type}`);
    if (changes.type) lineas.push(`Tipo: ${tipoLabel(gasto.type)} → ${tipoLabel(changes.type)}`);
    if (changes.fixed_expense !== undefined || changes.number_of_quotas !== undefined) {
        const fixed = changes.fixed_expense ?? Boolean(gasto.fixed_expense);
        const quotas = changes.number_of_quotas ?? gasto.number_of_quotas;
        lineas.push(
            `Frecuencia: ${modoLabel(gasto.fixed_expense, gasto.number_of_quotas)} → ${modoLabel(fixed, quotas)}`,
        );
    }
    const fijoAlFinal = changes.fixed_expense ?? Boolean(gasto.fixed_expense);
    if (changes.variable_amount !== undefined && fijoAlFinal && gasto.fixed_expense) {
        const label = (variable) => (variable ? "Variable" : "Fijo");
        lineas.push(`Monto por pago: ${label(Boolean(gasto.variable_amount))} → ${label(changes.variable_amount)}`);
    }
    return lineas.join("\n");
}
