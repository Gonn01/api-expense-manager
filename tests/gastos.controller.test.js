import { describe, it, expect, vi, beforeEach } from "vitest";
import { GastosController } from "../controller/gastos.controller.js";
import { customError, ErrorCode } from "../utils/errors.js";

function makeRes() {
    const res = {};
    res.status = vi.fn().mockReturnValue(res);
    res.json = vi.fn().mockReturnValue(res);
    return res;
}

function makeReq(overrides = {}) {
    return { body: {}, params: {}, session: { userId: 1 }, ...overrides };
}

describe("GastosController", () => {
    let service;
    let controller;

    beforeEach(() => {
        service = {
            crearGasto: vi.fn(),
            obtenerMovimientosPorGasto: vi.fn(),
            getById: vi.fn(),
            update: vi.fn(),
            delete: vi.fn(),
            settleQuota: vi.fn(),
            refundCuota: vi.fn(),
            actualizarCategorias: vi.fn(),
            settleQuotasLote: vi.fn(),
        };
        controller = new GastosController(service);
    });

    describe("crear", () => {
        const validBody = {
            financial_entity_id: 1,
            name: "Netflix",
            amount: 15000,
            number_of_quotas: 12,
            currency_type: "ARS",
            fixed_expense: false,
            image_url: null,
            type: "EGRESO",
            payed_quotas: 0,
        };

        it("responde 201 con el gasto creado", async () => {
            const req = makeReq({ body: validBody });
            const res = makeRes();
            const mockGasto = [{ id: 10, name: "Netflix" }];
            service.crearGasto.mockResolvedValue(mockGasto);

            await controller.crear(req, res);

            expect(service.crearGasto).toHaveBeenCalledWith(
                1, "Netflix", 15000, 12, "ARS", false, null, "EGRESO", 1, 0, undefined, undefined, undefined, undefined
            );
            expect(res.status).toHaveBeenCalledWith(201);
            expect(res.json).toHaveBeenCalledWith({
                message: "Gasto creado con éxito",
                data: { id: 10, name: "Netflix" },
            });
        });

        it("responde 400 cuando falta financial_entity_id", async () => {
            const req = makeReq({ body: { name: "Netflix", amount: 15000 } });
            const res = makeRes();

            await controller.crear(req, res);

            expect(res.status).toHaveBeenCalledWith(400);
            expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ error: "Faltan campos obligatorios", code: ErrorCode.VALIDATION_ERROR }));
            expect(service.crearGasto).not.toHaveBeenCalled();
        });

        it("responde 400 cuando falta name", async () => {
            const req = makeReq({ body: { financial_entity_id: 1, amount: 15000 } });
            const res = makeRes();

            await controller.crear(req, res);

            expect(res.status).toHaveBeenCalledWith(400);
            expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ error: "Faltan campos obligatorios", code: ErrorCode.VALIDATION_ERROR }));
        });

        it("responde 400 cuando falta amount", async () => {
            const req = makeReq({ body: { financial_entity_id: 1, name: "Netflix" } });
            const res = makeRes();

            await controller.crear(req, res);

            expect(res.status).toHaveBeenCalledWith(400);
            expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ error: "Faltan campos obligatorios", code: ErrorCode.VALIDATION_ERROR }));
        });

        it("con monto 0 no responde 'faltan campos': delega la validación en el servicio", async () => {
            const req = makeReq({ body: { ...validBody, amount: 0 } });
            const res = makeRes();
            service.crearGasto.mockRejectedValue(
                customError(ErrorCode.VALIDATION_ERROR, {
                    message: "El monto debe ser un número mayor a 0.",
                    details: { field: "amount" },
                }),
            );

            await controller.crear(req, res);

            expect(res.status).toHaveBeenCalledWith(400);
            expect(res.json).toHaveBeenCalledWith({
                error: "El monto debe ser un número mayor a 0.",
                code: ErrorCode.VALIDATION_ERROR,
                details: { field: "amount" },
            });
        });

        it("responde 500 cuando el servicio lanza un error", async () => {
            const req = makeReq({ body: validBody });
            const res = makeRes();
            service.crearGasto.mockRejectedValue(new Error("DB error"));

            await controller.crear(req, res);

            expect(res.status).toHaveBeenCalledWith(500);
            expect(res.json).toHaveBeenCalledWith({ error: "Error en el servidor" });
        });
    });

    describe("getById", () => {
        it("responde con el gasto encontrado", async () => {
            const req = makeReq({ params: { id: "10" } });
            const res = makeRes();
            const mockGasto = { id: 10, name: "Netflix", movements: [] };
            service.getById.mockResolvedValue(mockGasto);

            await controller.getById(req, res);

            expect(service.getById).toHaveBeenCalledWith("10", 1);
            expect(res.json).toHaveBeenCalledWith({ message: "Gasto encontrado", data: mockGasto });
        });

        it("responde 500 cuando el servicio lanza un error", async () => {
            const req = makeReq({ params: { id: "10" } });
            const res = makeRes();
            service.getById.mockRejectedValue(new Error("DB error"));

            await controller.getById(req, res);

            expect(res.status).toHaveBeenCalledWith(500);
            expect(res.json).toHaveBeenCalledWith({ error: "Error en el servidor" });
        });
    });

    describe("update", () => {
        it("responde con el gasto actualizado", async () => {
            const req = makeReq({ params: { id: "10" }, body: { name: "Netflix Premium", amount: 20000, image_url: null, fixed_expense: false, type: 0, category_ids: [1], payed_quotas: 0 } });
            const res = makeRes();
            const mockUpdated = { id: 10, name: "Netflix Premium", amount: 20000 };
            service.update.mockResolvedValue(mockUpdated);

            await controller.update(req, res);

            expect(service.update).toHaveBeenCalledWith("10", 1, expect.objectContaining({ name: "Netflix Premium", amount: 20000, image_url: null, fixed_expense: false, type: 0, category_ids: [1], payed_quotas: 0 }));
            expect(res.json).toHaveBeenCalledWith({ message: "Gasto actualizado", data: mockUpdated });
        });

        it("responde 500 cuando el servicio lanza un error", async () => {
            const req = makeReq({ params: { id: "10" }, body: { name: "Netflix" } });
            const res = makeRes();
            service.update.mockRejectedValue(new Error("DB error"));

            await controller.update(req, res);

            expect(res.status).toHaveBeenCalledWith(500);
            expect(res.json).toHaveBeenCalledWith({ error: "Error en el servidor" });
        });
    });

    describe("delete", () => {
        it("responde con confirmación al eliminar el gasto", async () => {
            const req = makeReq({ params: { id: "10" } });
            const res = makeRes();
            service.delete.mockResolvedValue();

            await controller.delete(req, res);

            expect(service.delete).toHaveBeenCalledWith("10", 1);
            expect(res.json).toHaveBeenCalledWith({ message: "Gasto eliminado correctamente", data: "10" });
        });

        it("responde 500 cuando el servicio lanza un error", async () => {
            const req = makeReq({ params: { id: "10" } });
            const res = makeRes();
            service.delete.mockRejectedValue(new Error("DB error"));

            await controller.delete(req, res);

            expect(res.status).toHaveBeenCalledWith(500);
            expect(res.json).toHaveBeenCalledWith({ error: "Error en el servidor" });
        });
    });

    describe("settleQuota", () => {
        it("responde con el resultado del pago de cuota", async () => {
            const req = makeReq({ params: { id: "10" } });
            const res = makeRes();
            const mockResult = { id: 10, payed_quotas: 1, movements: [] };
            service.settleQuota.mockResolvedValue(mockResult);

            await controller.settleQuota(req, res);

            expect(service.settleQuota).toHaveBeenCalledWith("10", 1, { direct: false, comment: undefined, quotas: undefined });
            expect(res.json).toHaveBeenCalledWith({ message: "Cuota pagada con éxito", data: mockResult });
        });

        it("pasa el comentario del pago al servicio", async () => {
            const req = makeReq({ params: { id: "10" }, body: { direct: true, comment: "pagado en efectivo", quotas: undefined } });
            const res = makeRes();
            service.settleQuota.mockResolvedValue({ id: 10 });

            await controller.settleQuota(req, res);

            expect(service.settleQuota).toHaveBeenCalledWith("10", 1, { direct: true, comment: "pagado en efectivo", quotas: undefined });
        });

        it("responde 500 cuando el servicio lanza un error", async () => {
            const req = makeReq({ params: { id: "10" } });
            const res = makeRes();
            service.settleQuota.mockRejectedValue(new Error("DB error"));

            await controller.settleQuota(req, res);

            expect(res.status).toHaveBeenCalledWith(500);
            expect(res.json).toHaveBeenCalledWith({ error: "Error en el servidor" });
        });
    });

    describe("refundCuota", () => {
        it("revierte la cuota en nombre del usuario de la sesión", async () => {
            const req = makeReq({ params: { id: "10" } });
            const res = makeRes();
            const mockResult = [{ id: 10, payed_quotas: 0 }];
            service.refundCuota.mockResolvedValue(mockResult);

            await controller.refundCuota(req, res);

            expect(service.refundCuota).toHaveBeenCalledWith("10", 1);
            expect(res.json).toHaveBeenCalledWith({ message: "Cuota revertida con éxito", data: mockResult[0] });
        });
    });

    describe("revertirPago", () => {
        it("revierte un pago puntual e informa qué pasó", async () => {
            const req = makeReq({ params: { id: "10", movementId: "500" } });
            const res = makeRes();
            const data = { resultado: "solicitada", gasto: { id: 10 } };
            service.revertirPago = vi.fn().mockResolvedValue(data);

            await controller.revertirPago(req, res);

            expect(service.revertirPago).toHaveBeenCalledWith("10", "500", 1);
            expect(res.json).toHaveBeenCalledWith({ message: "Se pidió la reversión a la otra persona", data });
        });
    });

    describe("actualizarCategorias", () => {
        it("actualiza las categorías en nombre del usuario de la sesión", async () => {
            const req = makeReq({ params: { id: "10" }, body: { category_ids: [1, 2] } });
            const res = makeRes();
            service.actualizarCategorias.mockResolvedValue([{ id: 1 }, { id: 2 }]);

            await controller.actualizarCategorias(req, res);

            expect(service.actualizarCategorias).toHaveBeenCalledWith("10", 1, [1, 2]);
        });

        it("responde 400 cuando category_ids no es un array", async () => {
            const req = makeReq({ params: { id: "10" }, body: { category_ids: "1" } });
            const res = makeRes();

            await controller.actualizarCategorias(req, res);

            expect(res.status).toHaveBeenCalledWith(400);
            expect(service.actualizarCategorias).not.toHaveBeenCalled();
        });
    });

    describe("settleQuotasLote", () => {
        it("responde con los gastos actualizados en lote", async () => {
            const req = makeReq({ body: { purchase_ids: [1, 2, 3] } });
            const res = makeRes();
            const mockUpdated = [{ id: 1 }, { id: 2 }, { id: 3 }];
            service.settleQuotasLote.mockResolvedValue(mockUpdated);

            await controller.settleQuotasLote(req, res);

            expect(service.settleQuotasLote).toHaveBeenCalledWith([1, 2, 3], 1, undefined);
        });

        it("responde 400 cuando purchase_ids no es un array", async () => {
            const req = makeReq({ body: { purchase_ids: "1,2,3" } });
            const res = makeRes();

            await controller.settleQuotasLote(req, res);

            expect(res.status).toHaveBeenCalledWith(400);
            expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ error: "Debe enviar 'purchase_ids' como array no vacío", code: ErrorCode.VALIDATION_ERROR }));
            expect(service.settleQuotasLote).not.toHaveBeenCalled();
        });

        it("responde 400 cuando purchase_ids es un array vacío", async () => {
            const req = makeReq({ body: { purchase_ids: [] } });
            const res = makeRes();

            await controller.settleQuotasLote(req, res);

            expect(res.status).toHaveBeenCalledWith(400);
            expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ error: "Debe enviar 'purchase_ids' como array no vacío", code: ErrorCode.VALIDATION_ERROR }));
            expect(service.settleQuotasLote).not.toHaveBeenCalled();
        });

        it("responde 400 cuando falta purchase_ids", async () => {
            const req = makeReq({ body: {} });
            const res = makeRes();

            await controller.settleQuotasLote(req, res);

            expect(res.status).toHaveBeenCalledWith(400);
            expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ error: "Debe enviar 'purchase_ids' como array no vacío", code: ErrorCode.VALIDATION_ERROR }));
        });

        it("responde 500 cuando el servicio lanza un error", async () => {
            const req = makeReq({ body: { purchase_ids: [1, 2] } });
            const res = makeRes();
            service.settleQuotasLote.mockRejectedValue(new Error("DB error"));

            await controller.settleQuotasLote(req, res);

            expect(res.status).toHaveBeenCalledWith(500);
            expect(res.json).toHaveBeenCalledWith({ error: "Error en el servidor" });
        });
    });
});
