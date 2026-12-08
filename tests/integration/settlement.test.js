import bcrypt from "bcrypt";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
    countMovements,
    createEntity,
    createExpense,
    createSharedExpense,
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

const mark = (user, purchaseId) => user.put("/settlement/session/items", { purchase_id: purchaseId, checked: true });

describe("sesión de pago", () => {
    it("marcar un gasto no registra el pago", async () => {
        const gasto = await createExpense(ana, entity);
        await ana.post("/settlement/session");

        await mark(ana, gasto);

        expect(await countMovements(gasto, "PAYMENT")).toBe(0);
        expect((await ana.get("/settlement/session")).data.items).toHaveLength(1);
    });

    it("cerrar la sesión registra los pagos y guarda el snapshot", async () => {
        const uno = await createExpense(ana, entity, { name: "Uno", amount: 300, number_of_quotas: 3 });
        const dos = await createExpense(ana, entity, { name: "Dos", amount: 50, number_of_quotas: 1 });
        await ana.post("/settlement/session");
        await mark(ana, uno);
        await mark(ana, dos);

        const finished = await ana.post("/settlement/session/finish");

        expect(finished.status).toBe(200);
        expect(await paidQuotas(ana, uno)).toBe(1);
        expect(await paidQuotas(ana, dos)).toBe(1);
        expect(finished.data.items).toHaveLength(2);
        expect(finished.data.items.map((item) => item.payment_status)).toEqual(["pagado", "pagado"]);
        expect((await ana.get("/settlement/session")).data).toBeNull();
    });

    it("un pago directo de un gasto marcado lo quita de la sesión y al cerrarla no se vuelve a pagar", async () => {
        const gasto = await createExpense(ana, entity, { amount: 300, number_of_quotas: 3 });
        const otro = await createExpense(ana, entity, { name: "Otro", amount: 50, number_of_quotas: 1 });
        await ana.post("/settlement/session");
        await mark(ana, gasto);
        await mark(ana, otro);

        const paid = await ana.post(`/gastos/${gasto}/settle-quota`, { direct: true, comment: "en efectivo" });

        expect(paid.status).toBe(200);
        expect((await ana.get("/settlement/session")).data.items.map((it) => it.purchase_id)).toEqual([otro]);

        await ana.post("/settlement/session/finish");

        expect(await paidQuotas(ana, gasto)).toBe(1);
        expect(await paidQuotas(ana, otro)).toBe(1);
    });

    it("un gasto fijo de monto variable se paga con el monto escrito al marcarlo", async () => {
        const luz = await createExpense(ana, entity, {
            name: "Luz",
            amount: 1000,
            number_of_quotas: 1,
            fixed_expense: true,
            variable_amount: true,
        });
        await ana.post("/settlement/session");

        const sinMonto = await mark(ana, luz);
        expect(sinMonto.status).toBe(400);
        expect(sinMonto.code).toBe(ErrorCode.VARIABLE_AMOUNT_REQUIRED);

        const bulk = await ana.put("/settlement/session/items", { purchase_ids: [luz], checked: true });
        expect(bulk.data.items).toHaveLength(0);

        await ana.put("/settlement/session/items", { purchase_id: luz, checked: true, amount: 1234.5 });
        const marcados = (await ana.get("/settlement/session")).data.items;
        expect(Number(marcados[0].amount)).toBe(1234.5);

        const finished = await ana.post("/settlement/session/finish");

        expect(finished.data.items[0]).toMatchObject({ amount_per_quota: 1234.5, variable_amount: true });
        const [pago] = await executeQuery(
            "SELECT amount FROM purchases_movements WHERE purchase_id = $1 AND movement_type = 'PAYMENT'",
            [luz],
        );
        expect(Number(pago.amount)).toBe(1234.5);
    });

    it("el pago en lote marca cada gasto de monto variable con su monto", async () => {
        const luz = await createExpense(ana, entity, { name: "Luz", amount: 1000, number_of_quotas: 1, fixed_expense: true, variable_amount: true });
        const gas = await createExpense(ana, entity, { name: "Gas", amount: 500, number_of_quotas: 1, fixed_expense: true, variable_amount: true });
        const alquiler = await createExpense(ana, entity, { name: "Alquiler" });
        await ana.post("/settlement/session");

        const lote = await ana.post("/gastos/settle-lote", {
            purchase_ids: [luz, gas, alquiler],
            amounts: { [luz]: 1100 },
        });

        expect(lote.data.updated.map((g) => Number(g.id)).sort()).toEqual([luz, alquiler].sort());
        expect(lote.data.failed).toEqual([expect.objectContaining({ id: gas })]);

        const finished = await ana.post("/settlement/session/finish");
        const pagos = await executeQuery(
            "SELECT purchase_id, amount FROM purchases_movements WHERE purchase_id = ANY($1::int[]) AND movement_type = 'PAYMENT'",
            [[luz, alquiler]],
        );
        expect(Number(pagos.find((p) => Number(p.purchase_id) === luz).amount)).toBe(1100);
        expect(finished.data.items.find((it) => Number(it.purchase_id) === luz)).toMatchObject({ amount_per_quota: 1100 });
    });

    it("el pago directo de un gasto de monto variable registra el monto escrito", async () => {
        const gas = await createExpense(ana, entity, { name: "Gas", amount: 500, number_of_quotas: 1, fixed_expense: true, variable_amount: true });

        const paid = await ana.post(`/gastos/${gas}/settle-quota`, { direct: true, amount: 812 });

        expect(paid.status).toBe(200);
        const [pago] = await executeQuery(
            "SELECT amount FROM purchases_movements WHERE purchase_id = $1 AND movement_type = 'PAYMENT'",
            [gas],
        );
        expect(Number(pago.amount)).toBe(812);
    });

    it("descartar la sesión no registra pagos", async () => {
        const gasto = await createExpense(ana, entity);
        await ana.post("/settlement/session");
        await mark(ana, gasto);

        await ana.delete("/settlement/session");

        expect(await countMovements(gasto, "PAYMENT")).toBe(0);
        expect((await ana.get("/settlement/session")).data).toBeNull();
    });

    it("cerrar una sesión vacía falla y la deja abierta", async () => {
        await ana.post("/settlement/session");

        const response = await ana.post("/settlement/session/finish");

        expect(response).toMatchObject({ status: 409, code: ErrorCode.SETTLEMENT_EMPTY });
        expect((await ana.get("/settlement/session")).data.session).toBeTruthy();
    });

    it("iniciar dos veces devuelve la misma sesión", async () => {
        const first = await ana.post("/settlement/session");
        const second = await ana.post("/settlement/session");

        expect(second.status).toBe(200);
        expect(second.data.session.id).toBe(first.data.session.id);
    });

    it("dos cierres simultáneos pagan una sola vez", async () => {
        const gasto = await createExpense(ana, entity);
        await ana.post("/settlement/session");
        await mark(ana, gasto);

        const responses = await Promise.all([
            ana.post("/settlement/session/finish"),
            ana.post("/settlement/session/finish"),
        ]);

        const [snapshots] = await executeQuery("SELECT count(*)::int AS total FROM settlement_snapshots");
        expect(responses.filter((r) => r.status === 200)).toHaveLength(1);
        expect(await countMovements(gasto, "PAYMENT")).toBe(1);
        expect(snapshots.total).toBe(1);
    });

    it("si falla el snapshot no queda ningún pago registrado", async () => {
        const gasto = await createExpense(ana, entity);
        await ana.post("/settlement/session");
        await mark(ana, gasto);
        await executeQuery(
            "ALTER TABLE settlement_snapshots ADD CONSTRAINT fuerza_fallo CHECK (month = 'nunca') NOT VALID",
        );

        try {
            const response = await ana.post("/settlement/session/finish");

            expect(response.status).toBe(500);
            expect(await countMovements(gasto, "PAYMENT")).toBe(0);
            expect((await ana.get("/settlement/session")).data.items).toHaveLength(1);
        } finally {
            await executeQuery("ALTER TABLE settlement_snapshots DROP CONSTRAINT fuerza_fallo");
        }
    });

    it("no permite marcar un gasto ajeno", async () => {
        const gasto = await createExpense(ana, entity);
        await beto.post("/settlement/session");

        const response = await mark(beto, gasto);

        expect([403, 404]).toContain(response.status);
        expect((await beto.get("/settlement/session")).data.items).toEqual([]);
    });

    it("otro usuario no puede ver el snapshot", async () => {
        const gasto = await createExpense(ana, entity);
        await ana.post("/settlement/session");
        await mark(ana, gasto);
        const finished = await ana.post("/settlement/session/finish");

        const response = await beto.get(`/settlement/snapshots/${finished.data.id}`);

        expect(response.status).toBe(404);
    });

    describe("con pedidos simultáneos", () => {
        const ROUNDS = 5;

        const sessionsByStatus = async () => {
            const rows = await executeQuery(
                "SELECT status, count(*)::int AS total FROM settlement_sessions GROUP BY status",
            );
            return Object.fromEntries(rows.map((r) => [r.status, r.total]));
        };

        it("iniciar dos veces a la vez devuelve la misma sesión", async () => {
            for (let round = 0; round < ROUNDS; round++) {
                await executeQuery("DELETE FROM settlement_sessions");

                const responses = await Promise.all([
                    ana.post("/settlement/session"),
                    ana.post("/settlement/session"),
                ]);

                expect(responses.map((r) => r.status).sort()).toEqual([200, 201]);
                expect(responses[0].data.session.id).toBe(responses[1].data.session.id);
            }
        });

        it("terminar y descartar a la vez no borra una sesión ya cerrada", async () => {
            for (let round = 0; round < ROUNDS; round++) {
                await resetDatabase();
                ana = await createUser("Ana");
                entity = await createEntity(ana);
                const gasto = await createExpense(ana, entity);
                await ana.post("/settlement/session");
                await mark(ana, gasto);

                const [finished, discarded] = await Promise.all([
                    ana.post("/settlement/session/finish"),
                    ana.delete("/settlement/session"),
                ]);

                const [snapshots] = await executeQuery("SELECT count(*)::int AS total FROM settlement_snapshots");
                const sessions = await sessionsByStatus();
                if (finished.status === 200) {
                    expect(discarded.data.discarded).toBe(false);
                    expect(snapshots.total).toBe(1);
                    expect(sessions.FINISHED).toBe(1);
                    expect(await countMovements(gasto, "PAYMENT")).toBe(1);
                } else {
                    expect(finished.code).toBe(ErrorCode.NO_OPEN_SESSION);
                    expect(discarded.data.discarded).toBe(true);
                    expect(snapshots.total).toBe(0);
                    expect(await countMovements(gasto, "PAYMENT")).toBe(0);
                }
                expect(sessions.OPEN ?? 0).toBe(0);
            }
        });

        it("marcar mientras se termina no deja ítems sueltos en una sesión cerrada", async () => {
            for (let round = 0; round < ROUNDS; round++) {
                await resetDatabase();
                ana = await createUser("Ana");
                entity = await createEntity(ana);
                const uno = await createExpense(ana, entity, { name: "Uno" });
                const dos = await createExpense(ana, entity, { name: "Dos" });
                await ana.post("/settlement/session");
                await mark(ana, uno);

                const [finished, marked] = await Promise.all([
                    ana.post("/settlement/session/finish"),
                    mark(ana, dos),
                ]);

                expect(finished.status).toBe(200);
                expect([200, 409]).toContain(marked.status);
                const [snapshot] = await executeQuery("SELECT items FROM settlement_snapshots");
                const snapshotItems =
                    typeof snapshot.items === "string" ? JSON.parse(snapshot.items) : snapshot.items;
                const inSnapshot = snapshotItems.map((item) => Number(item.purchase_id)).sort((a, b) => a - b);
                const items = await executeQuery(
                    `SELECT i.purchase_id FROM settlement_session_items i
                     JOIN settlement_sessions s ON s.id = i.session_id
                     WHERE s.status = 'FINISHED' ORDER BY i.purchase_id`,
                );
                expect(items.map((row) => Number(row.purchase_id))).toEqual(inSnapshot);
            }
        });

        it("pagar una cuota mientras se termina no se traba", async () => {
            for (let round = 0; round < ROUNDS; round++) {
                await resetDatabase();
                ana = await createUser("Ana");
                entity = await createEntity(ana);
                const uno = await createExpense(ana, entity, { name: "Uno" });
                const dos = await createExpense(ana, entity, { name: "Dos" });
                await ana.post("/settlement/session");
                await mark(ana, uno);

                const responses = await Promise.all([
                    ana.post("/settlement/session/finish"),
                    ana.post(`/gastos/${dos}/settle-quota`),
                    ana.post(`/gastos/${uno}/settle-quota`),
                ]);

                expect(responses.map((r) => r.status)).not.toContain(500);
                expect(responses[0].status).toBe(200);
            }
        });
    });

    describe("historial para gráficos", () => {
        it("devuelve las sesiones cerradas con sus gastos confirmados y las categorías guardadas", async () => {
            const categoria = await ana.post("/categorias", { name: "Hogar", color: "#123456" });
            const otraEntidad = await createEntity(ana, "Tarjeta");
            const uno = await createExpense(ana, entity, { name: "Uno", category_ids: [categoria.data.id] });
            const dos = await createExpense(ana, otraEntidad, { name: "Dos", amount: 50, number_of_quotas: 1 });
            await ana.post("/settlement/session");
            await mark(ana, uno);
            await mark(ana, dos);
            await ana.post("/settlement/session/finish");
            await executeQuery("DELETE FROM purchases_categories");

            const todo = await ana.get("/settlement/chart-history");
            const deEntidad = await ana.get(`/settlement/chart-history?entity_id=${otraEntidad}`);

            expect(todo.status).toBe(200);
            expect(todo.data.next_before).toBeNull();
            expect(todo.data.sessions).toHaveLength(1);
            const items = todo.data.sessions[0].items;
            expect(items.map((it) => Number(it.purchase_id)).sort((a, b) => a - b)).toEqual([uno, dos].sort((a, b) => a - b));
            const conCategoria = items.find((it) => Number(it.purchase_id) === uno);
            expect(conCategoria.categories.map((c) => c.name)).toEqual(["Hogar"]);
            expect(deEntidad.data.sessions[0].items.map((it) => Number(it.purchase_id))).toEqual([dos]);
        });

        it("pagina de la sesión más nueva a la más vieja", async () => {
            for (let i = 0; i < 3; i++) {
                const gasto = await createExpense(ana, entity, { name: `Gasto ${i}` });
                await ana.post("/settlement/session");
                await mark(ana, gasto);
                await ana.post("/settlement/session/finish");
            }

            const primera = await ana.get("/settlement/chart-history?limit=2");
            const segunda = await ana.get(`/settlement/chart-history?limit=2&before=${primera.data.next_before}`);

            expect(primera.data.sessions).toHaveLength(2);
            expect(primera.data.sessions[0].id).toBeGreaterThan(primera.data.sessions[1].id);
            expect(segunda.data.sessions).toHaveLength(1);
            expect(segunda.data.next_before).toBeNull();
        });

        it("rechaza parámetros que no son enteros", async () => {
            const response = await ana.get("/settlement/chart-history?limit=abc");

            expect(response.status).toBe(400);
        });
    });

    it("el pago en lote exige una sesión abierta", async () => {
        const gasto = await createExpense(ana, entity);

        const response = await ana.post("/gastos/settle-lote", { purchase_ids: [gasto] });

        expect(response).toMatchObject({ status: 409, code: ErrorCode.SETTLEMENT_REQUIRED });
        expect(await countMovements(gasto, "PAYMENT")).toBe(0);
    });
});

describe("pago parcial de una entidad", () => {
    const parcial = (user, body) => user.put("/settlement/session/partials", body);

    it("paga las cuotas completas y deja el resto en un gasto nuevo de la entidad con la sesión", async () => {
        const uno = await createExpense(ana, entity, { name: "Uno", amount: 600, number_of_quotas: 1 });
        const dos = await createExpense(ana, entity, { name: "Dos", amount: 1200, number_of_quotas: 3 });
        await ana.post("/settlement/session");
        await mark(ana, uno);
        await mark(ana, dos);

        const saved = await parcial(ana, { entity_id: entity, currency: "ARS", amount: 700, name: "Saldo Banco" });
        expect(saved.status).toBe(200);
        expect(saved.data.partials).toEqual([
            { entity_id: entity, currency: "ARS", paid_amount: 700, remainder_name: "Saldo Banco" },
        ]);

        const finished = await ana.post("/settlement/session/finish");

        expect(finished.status).toBe(200);
        expect(await paidQuotas(ana, uno)).toBe(1);
        expect(await paidQuotas(ana, dos)).toBe(1);
        expect(finished.data.totals.byCurrency.ARS).toMatchObject({ egreso: 1000, remanente: 300 });
        const [partial] = finished.data.partials;
        expect(partial).toMatchObject({ entity_id: entity, total_amount: 1000, paid_amount: 700, remainder_amount: 300 });

        const remanente = await ana.get(`/gastos/${partial.remainder_purchase_id}`);
        expect(remanente.data).toMatchObject({
            name: "Saldo Banco",
            financial_entity_id: String(entity),
            number_of_quotas: "1",
            currency_type: "ARS",
            type: "EGRESO",
            fixed_expense: false,
            remainder_of_session_id: finished.data.session_id,
        });
        expect(Number(remanente.data.amount)).toBe(300);
        expect(remanente.data.remainder_snapshot.id).toBe(finished.data.id);

        const snapshot = await ana.get(`/settlement/snapshots/${finished.data.id}`);
        expect(snapshot.data.partials).toHaveLength(1);
    });

    it("sin nada marcado, marca los egresos de la entidad y toma el total de todos", async () => {
        const uno = await createExpense(ana, entity, { amount: 600, number_of_quotas: 1 });
        const luz = await createExpense(ana, entity, {
            name: "Luz",
            amount: 400,
            number_of_quotas: 1,
            fixed_expense: true,
            variable_amount: true,
        });
        const cobro = await createExpense(ana, entity, { amount: 50, number_of_quotas: 1, type: "INGRESO" });
        await ana.post("/settlement/session");

        const saved = await parcial(ana, { entity_id: entity, currency: "ARS", amount: 900, name: "Saldo" });

        expect(saved.status).toBe(200);
        const marcados = new Map(saved.data.items.map((it) => [Number(it.purchase_id), it]));
        expect([...marcados.keys()].sort()).toEqual([uno, luz].sort());
        expect(Number(marcados.get(luz).amount)).toBe(400);
        expect(marcados.has(cobro)).toBe(false);

        const finished = await ana.post("/settlement/session/finish");
        expect(finished.data.partials[0]).toMatchObject({ total_amount: 1000, paid_amount: 900, remainder_amount: 100 });
    });

    it("al desmarcar todos los egresos de la entidad se quita su pago parcial", async () => {
        const uno = await createExpense(ana, entity, { amount: 600, number_of_quotas: 1 });
        const dos = await createExpense(ana, entity, { amount: 400, number_of_quotas: 1 });
        await ana.post("/settlement/session");
        await parcial(ana, { entity_id: entity, currency: "ARS", amount: 700, name: "Saldo" });

        const parcialmente = await ana.put("/settlement/session/items", { purchase_ids: [uno], checked: false });
        expect(parcialmente.data.partials).toHaveLength(1);

        const revertido = await ana.put("/settlement/session/items", { purchase_ids: [dos], checked: false });
        expect(revertido.data.items).toEqual([]);
        expect(revertido.data.partials).toEqual([]);

        await mark(ana, uno);
        const finished = await ana.post("/settlement/session/finish");
        expect(finished.data.partials).toEqual([]);
        expect(finished.data.totals.byCurrency.ARS.remanente).toBe(0);
    });

    it("al borrar el último egreso marcado de la entidad se quita su pago parcial", async () => {
        const uno = await createExpense(ana, entity, { amount: 600, number_of_quotas: 1 });
        await ana.post("/settlement/session");
        await parcial(ana, { entity_id: entity, currency: "ARS", amount: 100, name: "Saldo" });

        await ana.delete(`/gastos/${uno}`);

        const session = await ana.get("/settlement/session");
        expect(session.data.partials).toEqual([]);
    });

    it("rechaza una entidad sin egresos para pagar", async () => {
        await createExpense(ana, entity, { amount: 50, number_of_quotas: 1, type: "INGRESO" });
        await ana.post("/settlement/session");

        const response = await parcial(ana, { entity_id: entity, currency: "ARS", amount: 10, name: "Saldo" });

        expect(response).toMatchObject({ status: 409, code: ErrorCode.PARTIAL_PAYMENT_NOTHING_TO_PAY });
        const session = await ana.get("/settlement/session");
        expect(session.data.items).toEqual([]);
    });

    it("rechaza un monto que cubre el total marcado", async () => {
        const uno = await createExpense(ana, entity, { amount: 600, number_of_quotas: 1 });
        await ana.post("/settlement/session");
        await mark(ana, uno);

        const response = await parcial(ana, { entity_id: entity, currency: "ARS", amount: 600, name: "Saldo" });

        expect(response).toMatchObject({ status: 400, code: ErrorCode.PARTIAL_PAYMENT_NOT_LESS });
    });

    it("no se permite en una entidad ajena", async () => {
        const uno = await createExpense(ana, entity, { amount: 600, number_of_quotas: 1 });
        await ana.post("/settlement/session");
        await mark(ana, uno);
        await beto.post("/settlement/session");

        const response = await parcial(beto, { entity_id: entity, currency: "ARS", amount: 100, name: "Saldo" });

        expect(response).toMatchObject({ status: 404, code: ErrorCode.ENTITY_NOT_FOUND });
    });

    it("no se permite con un gasto compartido marcado", async () => {
        const { ownerEntity, ownerExpense } = await createSharedExpense(ana, beto, { amount: 600, number_of_quotas: 1 });
        await executeQuery("UPDATE financial_entities SET linked_user_id = NULL WHERE id = $1", [ownerEntity]);
        await ana.post("/settlement/session");
        await mark(ana, ownerExpense);

        const response = await parcial(ana, { entity_id: ownerEntity, currency: "ARS", amount: 100, name: "Saldo" });

        expect(response).toMatchObject({ status: 409, code: ErrorCode.PARTIAL_PAYMENT_SHARED });
    });

    it("descartar la sesión borra el pago parcial", async () => {
        const uno = await createExpense(ana, entity, { amount: 600, number_of_quotas: 1 });
        await ana.post("/settlement/session");
        await mark(ana, uno);
        await parcial(ana, { entity_id: entity, currency: "ARS", amount: 100, name: "Saldo" });

        await ana.delete("/settlement/session");

        const [row] = await executeQuery("SELECT count(*)::int AS total FROM settlement_session_partials");
        expect(row.total).toBe(0);
    });

    it("eliminar la cuenta borra los pagos parciales y suelta los remanentes", async () => {
        const uno = await createExpense(ana, entity, { amount: 600, number_of_quotas: 1 });
        await ana.post("/settlement/session");
        await mark(ana, uno);
        await parcial(ana, { entity_id: entity, currency: "ARS", amount: 100, name: "Saldo" });
        await ana.post("/settlement/session/finish");
        await ana.post("/settlement/session");
        await mark(ana, uno);

        await executeQuery("UPDATE users SET password = $2 WHERE id = $1", [ana.id, await bcrypt.hash("secreta123", 4)]);
        const response = await ana.delete("/user", { password: "secreta123" });

        expect(response.status).toBe(200);
        const [row] = await executeQuery("SELECT count(*)::int AS total FROM purchases WHERE remainder_of_session_id IS NOT NULL");
        expect(row.total).toBe(0);
    });
});
