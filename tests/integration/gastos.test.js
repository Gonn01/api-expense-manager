import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Currency } from "../../utils/enums.js";
import {
    countMovements,
    createEntity,
    createExpense,
    createUser,
    executeQuery,
    paidQuotas,
    resetDatabase,
    startApi,
    stopApi,
} from "./support/harness.js";
import { ErrorCode } from "../../utils/errors.js";

let ana;
let beto;
let entity;

beforeAll(startApi);
afterAll(stopApi);

beforeEach(async () => {
    await resetDatabase();
    ana = await createUser("Ana");
    beto = await createUser("Beto");
    entity = await createEntity(ana);
});

describe("pagos directos", () => {
    it("cuenta las cuotas pagas a partir de los movimientos", async () => {
        const gasto = await createExpense(ana, entity);

        await ana.post(`/gastos/${gasto}/settle-quota`, { direct: true });
        await ana.post(`/gastos/${gasto}/settle-quota`, { direct: true });

        expect(await paidQuotas(ana, gasto)).toBe(2);
        expect(await countMovements(gasto, "PAYMENT")).toBe(2);
    });

    it("registra el monto de una cuota", async () => {
        const gasto = await createExpense(ana, entity, { amount: 300, number_of_quotas: 3 });

        await ana.post(`/gastos/${gasto}/settle-quota`, { direct: true });

        const [movement] = await executeQuery(
            "SELECT amount FROM purchases_movements WHERE purchase_id = $1 AND movement_type = 'PAYMENT'",
            [gasto],
        );
        expect(Number(movement.amount)).toBe(100);
    });

    it("no permite pagar más cuotas de las que tiene", async () => {
        const gasto = await createExpense(ana, entity, { amount: 100, number_of_quotas: 1 });
        await ana.post(`/gastos/${gasto}/settle-quota`, { direct: true });

        const response = await ana.post(`/gastos/${gasto}/settle-quota`, { direct: true });

        expect(response).toMatchObject({ status: 409, code: ErrorCode.EXPENSE_ALREADY_PAID });
        expect(await countMovements(gasto, "PAYMENT")).toBe(1);
    });

    it("pagos simultáneos de la última cuota registran uno solo", async () => {
        const gasto = await createExpense(ana, entity, { amount: 100, number_of_quotas: 1 });

        const responses = await Promise.all(
            Array.from({ length: 5 }, () => ana.post(`/gastos/${gasto}/settle-quota`, { direct: true })),
        );

        expect(responses.filter((r) => r.status === 200)).toHaveLength(1);
        expect(responses.filter((r) => r.status === 409 && r.code === ErrorCode.EXPENSE_ALREADY_PAID)).toHaveLength(4);
        expect(await countMovements(gasto, "PAYMENT")).toBe(1);
    });

    it("pagos simultáneos no superan las cuotas restantes", async () => {
        const gasto = await createExpense(ana, entity, { amount: 300, number_of_quotas: 3 });

        await Promise.all(
            Array.from({ length: 6 }, () => ana.post(`/gastos/${gasto}/settle-quota`, { direct: true })),
        );

        expect(await countMovements(gasto, "PAYMENT")).toBe(3);
    });

    it("reversiones simultáneas devuelven una sola cuota", async () => {
        const gasto = await createExpense(ana, entity);
        await ana.post(`/gastos/${gasto}/settle-quota`, { direct: true });

        await Promise.all(Array.from({ length: 4 }, () => ana.post(`/gastos/${gasto}/refund-cuota`)));

        expect(await countMovements(gasto, "REFUND")).toBe(1);
        expect(await countMovements(gasto, "PAYMENT_REVERTED")).toBe(1);
    });

    it("un id inválido responde 404 sin error de base", async () => {
        const response = await ana.post("/gastos/abc/settle-quota", { direct: true });

        expect(response).toMatchObject({ status: 404, code: ErrorCode.EXPENSE_NOT_FOUND });
    });

    it("revertir una cuota la vuelve a dejar pendiente", async () => {
        const gasto = await createExpense(ana, entity);
        await ana.post(`/gastos/${gasto}/settle-quota`, { direct: true });

        const response = await ana.post(`/gastos/${gasto}/refund-cuota`);

        expect(response.status).toBe(200);
        expect(await paidQuotas(ana, gasto)).toBe(0);
    });

    it("un gasto fijo admite pagos sin límite de cuotas", async () => {
        const gasto = await createExpense(ana, entity, { fixed_expense: true, number_of_quotas: 1 });

        await ana.post(`/gastos/${gasto}/settle-quota`, { direct: true });
        const second = await ana.post(`/gastos/${gasto}/settle-quota`, { direct: true });

        expect(second.status).toBe(200);
        expect(await countMovements(gasto, "PAYMENT")).toBe(2);
    });
});

describe("pertenencia", () => {
    it("otro usuario no puede leer, pagar, editar ni borrar el gasto", async () => {
        const gasto = await createExpense(ana, entity);

        const responses = await Promise.all([
            beto.get(`/gastos/${gasto}`),
            beto.post(`/gastos/${gasto}/settle-quota`, { direct: true }),
            beto.put(`/gastos/${gasto}`, { name: "Robado" }),
            beto.delete(`/gastos/${gasto}`),
        ]);

        for (const response of responses) expect([403, 404]).toContain(response.status);
        const [row] = await executeQuery("SELECT name, deleted FROM purchases WHERE id = $1", [gasto]);
        expect(row).toMatchObject({ name: "Gasto", deleted: false });
        expect(await countMovements(gasto, "PAYMENT")).toBe(0);
    });

    it("otro usuario no puede crear gastos en una entidad ajena", async () => {
        const response = await beto.post("/gastos", {
            financial_entity_id: entity,
            name: "Intruso",
            amount: 10,
            number_of_quotas: 1,
            currency_type: "ARS",
            type: "EGRESO",
        });

        expect(response.status).toBe(404);
    });

    it("otro usuario no puede ver ni borrar la entidad", async () => {
        expect((await beto.get(`/entidades-financieras/${entity}`)).status).toBe(404);
        expect((await beto.delete(`/entidades-financieras/${entity}`)).status).toBe(404);
    });

    it("el listado de entidades solo trae las propias", async () => {
        await createEntity(beto, "De Beto");

        const response = await ana.get("/entidades-financieras");

        expect(response.data.map((e) => e.name)).toEqual(["Banco"]);
    });
});

describe("entidad de pago", () => {
    it("crea en la entidad de pago un gasto independiente del tipo opuesto", async () => {
        const pago = await createEntity(ana, "Billetera");

        const gasto = await createExpense(ana, entity, { payment_entity_id: pago });

        const rows = await executeQuery("SELECT id, type, financial_entity_id FROM purchases ORDER BY id");
        expect(rows).toHaveLength(2);
        expect(Number(rows[0].id)).toBe(gasto);
        expect(rows[0]).toMatchObject({ type: "EGRESO" });
        expect(rows[1]).toMatchObject({ type: "INGRESO" });
        expect(Number(rows[1].financial_entity_id)).toBe(Number(pago));

        const edit = await ana.put(`/gastos/${gasto}`, { name: "Solo este" });
        expect(edit.status).toBe(200);
        const [otro] = await executeQuery("SELECT name FROM purchases WHERE id = $1", [rows[1].id]);
        expect(otro.name).not.toBe("Solo este");
    });

    it("si la entidad de pago es ajena no crea nada", async () => {
        const ajena = await createEntity(beto, "Ajena");

        const response = await ana.post("/gastos", {
            financial_entity_id: entity,
            name: "Gasto",
            amount: 10,
            number_of_quotas: 1,
            currency_type: "ARS",
            type: "EGRESO",
            payment_entity_id: ajena,
        });

        const [row] = await executeQuery("SELECT count(*)::int AS total FROM purchases");
        expect(response.status).toBe(404);
        expect(row.total).toBe(0);
    });
});

describe("monedas", () => {
    const createIn = (currency) =>
        ana.post("/gastos", {
            financial_entity_id: entity,
            name: "Gasto",
            amount: 10,
            number_of_quotas: 1,
            currency_type: currency,
            type: "EGRESO",
        });

    it.each(["ARS", "USD", "EUR"])("permite crear un gasto en %s", async (currency) => {
        expect((await createIn(currency)).status).toBe(201);
    });

    it("permite crear un gasto en todas las monedas declaradas", async () => {
        const rejected = [];
        for (const currency of Object.values(Currency)) {
            const response = await createIn(currency);
            if (response.status !== 201) rejected.push(currency);
        }

        expect(rejected).toEqual([]);
    });
});

describe("gastos pausados", () => {
    it("un gasto pausado sale de activos y del dashboard, y vuelve al reanudarlo", async () => {
        const gasto = await createExpense(ana, entity, { name: "Gimnasio" });

        const paused = await ana.post(`/gastos/${gasto}/pausar`);
        expect(paused.status).toBe(200);

        const pausados = await ana.get(`/entidades-financieras/${entity}/gastos?estado=pausados`);
        expect(pausados.data.items.map((g) => Number(g.id))).toEqual([gasto]);
        expect(pausados.data.counts).toMatchObject({ activos: 0, eliminados: 0, pausados: 1 });
        const detalle = await ana.get(`/gastos/${gasto}`);
        expect(detalle.status).toBe(404);
        expect(detalle.code).toBe(ErrorCode.EXPENSE_PAUSED);
        expect((await ana.post(`/gastos/${gasto}/settle-quota`, { direct: true })).status).toBe(404);

        const restored = await ana.post(`/gastos/${gasto}/restaurar`);
        expect(restored.code).toBe(ErrorCode.PAUSED_EXPENSE_NOT_RESTORABLE);

        const resumed = await ana.post(`/gastos/${gasto}/reanudar`);
        expect(resumed.status).toBe(200);
        expect(await countMovements(gasto, "PAUSED")).toBe(1);
        expect(await countMovements(gasto, "RESUMED")).toBe(1);
        const activos = await ana.get(`/entidades-financieras/${entity}/gastos?estado=activos`);
        expect(activos.data.items.map((g) => Number(g.id))).toEqual([gasto]);
    });

    it("pausar un gasto marcado lo saca de la sesión abierta", async () => {
        const gasto = await createExpense(ana, entity);
        await ana.post("/settlement/session");
        await ana.put("/settlement/session/items", { purchase_id: gasto, checked: true });

        await ana.post(`/gastos/${gasto}/pausar`);
        await ana.post(`/gastos/${gasto}/reanudar`);

        const session = await ana.get("/settlement/session");
        expect(session.data.items).toEqual([]);
    });

    it("eliminar un gasto pausado lo pasa a eliminados", async () => {
        const gasto = await createExpense(ana, entity);
        await ana.post(`/gastos/${gasto}/pausar`);

        const deleted = await ana.delete(`/gastos/${gasto}`);
        expect(deleted.status).toBe(200);

        const eliminados = await ana.get(`/entidades-financieras/${entity}/gastos?estado=eliminados`);
        expect(eliminados.data.items.map((g) => Number(g.id))).toEqual([gasto]);
        expect(eliminados.data.counts.pausados).toBe(0);
    });

    it("otro usuario no puede pausar ni reanudar el gasto", async () => {
        const gasto = await createExpense(ana, entity);

        expect((await beto.post(`/gastos/${gasto}/pausar`)).status).toBe(403);
        await ana.post(`/gastos/${gasto}/pausar`);
        expect((await beto.post(`/gastos/${gasto}/reanudar`)).status).toBe(403);
    });

    it("pausar o restaurar un gasto le quita la postergación", async () => {
        const pausado = await createExpense(ana, entity, { name: "Pausado" });
        const eliminado = await createExpense(ana, entity, { name: "Eliminado" });
        await ana.put(`/gastos/${pausado}/postergar`, { postponed: true });
        await ana.put(`/gastos/${eliminado}/postergar`, { postponed: true });

        await ana.post(`/gastos/${pausado}/pausar`);
        await ana.post(`/gastos/${pausado}/reanudar`);
        await ana.delete(`/gastos/${eliminado}`);
        await ana.post(`/gastos/${eliminado}/restaurar`);

        const rows = await executeQuery("SELECT is_postponed FROM purchases WHERE id IN ($1, $2)", [pausado, eliminado]);
        expect(rows.map((r) => r.is_postponed)).toEqual([false, false]);
        expect(await countMovements(pausado, "UNPOSTPONED")).toBe(1);
        expect(await countMovements(eliminado, "UNPOSTPONED")).toBe(1);
    });

    it("eliminar un gasto marcado lo saca de la sesión abierta", async () => {
        const gasto = await createExpense(ana, entity);
        await ana.post("/settlement/session");
        await ana.put("/settlement/session/items", { purchase_id: gasto, checked: true });

        await ana.delete(`/gastos/${gasto}`);
        await ana.post(`/gastos/${gasto}/restaurar`);

        const session = await ana.get("/settlement/session");
        expect(session.data.items).toEqual([]);
    });

    it("restaurar la entidad quita la postergación de sus gastos", async () => {
        const gasto = await createExpense(ana, entity);
        await ana.put(`/gastos/${gasto}/postergar`, { postponed: true });

        await ana.delete(`/entidades-financieras/${entity}`);
        await ana.put(`/entidades-financieras/${entity}/restaurar`);

        const [row] = await executeQuery("SELECT deleted, is_postponed FROM purchases WHERE id = $1", [gasto]);
        expect(row).toEqual({ deleted: false, is_postponed: false });
        expect(await countMovements(gasto, "UNPOSTPONED")).toBe(1);
    });

    it("restaurar la entidad no reanuda los gastos pausados", async () => {
        const gasto = await createExpense(ana, entity);
        await ana.post(`/gastos/${gasto}/pausar`);

        await ana.delete(`/entidades-financieras/${entity}`);
        await ana.put(`/entidades-financieras/${entity}/restaurar`);

        const [row] = await executeQuery("SELECT deleted, is_paused FROM purchases WHERE id = $1", [gasto]);
        expect(row).toEqual({ deleted: true, is_paused: true });
    });
});

describe("baja y restauración de entidades", () => {
    it("restaura solo los gastos que se eliminaron con la entidad", async () => {
        const conEntidad = await createExpense(ana, entity, { name: "Con entidad" });
        const borradoAntes = await createExpense(ana, entity, { name: "Borrado antes" });
        await ana.delete(`/gastos/${borradoAntes}`);

        const deleted = await ana.delete(`/entidades-financieras/${entity}`);
        expect(deleted.status).toBe(200);

        const restored = await ana.put(`/entidades-financieras/${entity}/restaurar`);
        expect(restored.status).toBe(200);

        const rows = await executeQuery("SELECT id, deleted FROM purchases ORDER BY id");
        expect(rows.find((r) => Number(r.id) === conEntidad).deleted).toBe(false);
        expect(rows.find((r) => Number(r.id) === borradoAntes).deleted).toBe(true);
        expect(await countMovements(conEntidad, "RESTORE")).toBe(1);
    });

    it("no restaura una entidad que no está eliminada", async () => {
        const restored = await ana.put(`/entidades-financieras/${entity}/restaurar`);

        expect(restored.status).toBe(404);
        expect(restored.code).toBe(ErrorCode.ENTITY_NOT_FOUND);
        const movimientos = await executeQuery(
            "SELECT id FROM financial_entities_movements WHERE financial_entity_id = $1 AND movement_type = 'ENTITY_RESTORED'",
            [entity],
        );
        expect(movimientos).toHaveLength(0);
    });

    it("al eliminar la entidad saca sus gastos de la sesión abierta", async () => {
        const gasto = await createExpense(ana, entity);
        await ana.post("/settlement/session");
        await ana.put("/settlement/session/items", { purchase_id: gasto, checked: true });

        await ana.delete(`/entidades-financieras/${entity}`);

        const session = await ana.get("/settlement/session");
        expect(session.data.items).toEqual([]);
    });
});
