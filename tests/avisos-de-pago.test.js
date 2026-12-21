import { describe, expect, it } from "vitest";
import { agruparAvisosDePago } from "../utils/avisos-de-pago.js";

describe("agruparAvisosDePago", () => {
    it("deja igual un solo pago", () => {
        const aviso = { userId: 1, purchaseId: 10, copyId: 20 };
        expect(agruparAvisosDePago([aviso])).toEqual([aviso]);
    });

    it("junta en un aviso los pagos de cada persona", () => {
        expect(
            agruparAvisosDePago([
                { userId: 1, purchaseId: 10, copyId: 20 },
                { userId: 2, purchaseId: 11, copyId: 21 },
                { userId: "1", purchaseId: 12, copyId: 22 },
            ]),
        ).toEqual([
            { userId: 1, paymentsCount: 2 },
            { userId: 2, purchaseId: 11, copyId: 21 },
        ]);
    });

    it("conserva el gasto si todos los pagos son del mismo", () => {
        expect(
            agruparAvisosDePago([
                { userId: 1, purchaseId: 10, copyId: 20 },
                { userId: 1, purchaseId: 10, copyId: 20 },
            ]),
        ).toEqual([{ userId: 1, purchaseId: 10, paymentsCount: 2 }]);
    });

    it("sin pagos no avisa", () => {
        expect(agruparAvisosDePago([])).toEqual([]);
    });
});
