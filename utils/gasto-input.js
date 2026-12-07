import { normalizeCurrency } from "./enums.js";
import { customError, ErrorCode } from "./errors.js";

export const MAX_INSTALLMENTS = 360;
export const MAX_PAYMENT_COMMENT_LENGTH = 200;
export const MAX_INSTALLMENTS_MESSAGE = `El máximo es de ${MAX_INSTALLMENTS} cuotas.`;

export const invalidField = (field, message) =>
    customError(ErrorCode.VALIDATION_ERROR, { message, details: { field } });

export const parsePaymentComment = (value) => {
    if (value === undefined || value === null) return null;
    if (typeof value !== "string") {
        throw invalidField("comment", "El comentario debe ser un texto.");
    }
    const comment = value.trim();
    if (!comment) return null;
    if (comment.length > MAX_PAYMENT_COMMENT_LENGTH) {
        throw invalidField(
            "comment",
            `El comentario puede tener como máximo ${MAX_PAYMENT_COMMENT_LENGTH} caracteres.`,
        );
    }
    return comment;
};

export const parsePaymentQuotas = (value) => {
    if (value === undefined || value === null) return 1;
    const quotas = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
    if (!Number.isInteger(quotas) || quotas < 1 || quotas > MAX_INSTALLMENTS) {
        throw invalidField("quotas", `La cantidad de cuotas a pagar debe ser un entero entre 1 y ${MAX_INSTALLMENTS}.`);
    }
    return quotas;
};

export const toStrictNumber = (value) => {
    if (typeof value === "number") return value;
    if (typeof value === "string" && value.trim() !== "") return Number(value);
    return Number.NaN;
};

export const parseAmount = (value) => {
    const amount = toStrictNumber(value);
    if (!Number.isFinite(amount) || amount <= 0) {
        throw invalidField("amount", "El monto debe ser un número mayor a 0.");
    }
    return amount;
};

export const parsePaidAmount = (value, { variableAmount, quotas = 1 }) => {
    const sent = value !== undefined && value !== null && value !== "";
    if (!variableAmount) {
        if (sent) throw invalidField("amount", "Solo un gasto fijo de monto variable admite el monto pagado.");
        return null;
    }
    if (!sent) throw customError(ErrorCode.VARIABLE_AMOUNT_REQUIRED, { details: { field: "amount" } });
    if (quotas > 1) {
        throw invalidField("quotas", "Un gasto de monto variable se paga de a un período por vez.");
    }
    return parseAmount(value);
};

export const parsePaidAmounts = (value) => {
    if (value === undefined || value === null) return new Map();
    if (typeof value !== "object" || Array.isArray(value)) {
        throw invalidField("amounts", "Los montos pagados deben ser un objeto { id del gasto: monto }.");
    }
    const amounts = new Map();
    for (const [id, raw] of Object.entries(value)) {
        const amount = toStrictNumber(raw);
        if (!/^\d+$/.test(id) || !Number.isFinite(amount) || amount <= 0) {
            throw invalidField("amounts", "Cada monto pagado debe ser un número mayor a 0.");
        }
        amounts.set(Number(id), amount);
    }
    return amounts;
};

export const parseCurrency = (value) => {
    const currency = normalizeCurrency(value);
    if (!currency) throw invalidField("currency_type", "La moneda es inválida.");
    return currency;
};

export const parseQuotas = (value, fixedExpense) => {
    const quotas = toStrictNumber(value);
    const minimum = fixedExpense ? 0 : 1;
    if (!Number.isInteger(quotas) || quotas < minimum) {
        throw invalidField(
            "number_of_quotas",
            fixedExpense
                ? "La cantidad de cuotas no puede ser negativa."
                : "La cantidad de cuotas debe ser un entero de 1 o más.",
        );
    }
    if (!fixedExpense && quotas > MAX_INSTALLMENTS) {
        throw invalidField("number_of_quotas", MAX_INSTALLMENTS_MESSAGE);
    }
    return quotas;
};
