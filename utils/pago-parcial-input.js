import { invalidField, parseAmount, parseCurrency } from "./gasto-input.js";

export const roundMoney = (value) => Math.round(Number(value) * 100) / 100;

export const parsePartialPayment = ({ entity_id, currency, amount, name } = {}) => {
    if (!/^\d+$/.test(String(entity_id ?? ""))) {
        throw invalidField("entity_id", "La entidad debe ser un id válido.");
    }
    const parsed = { entityId: Number(entity_id), currency: parseCurrency(currency) };
    if (amount === undefined || amount === null || amount === "") {
        return { ...parsed, amount: null, name: null };
    }
    const remainderName = typeof name === "string" ? name.trim() : "";
    if (!remainderName) {
        throw invalidField("name", "Escribí el nombre del gasto que va a tener el remanente.");
    }
    return { ...parsed, amount: roundMoney(parseAmount(amount)), name: remainderName };
};
