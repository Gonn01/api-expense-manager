import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
    countMovements,
    createEntity,
    createExpense,
    createSharedExpense,
    createUser,
    executeQuery,
    latestMovement,
    paidQuotas,
    resetDatabase,
    sentEvents,
    startApi,
    stopApi,
} from "./support/harness.js";
import { ErrorCode } from "../../utils/errors.js";

let ana;
let beto;
let carla;
let shared;

beforeAll(startApi);
afterAll(stopApi);

async function seedSharedExpense() {
    await resetDatabase();
    ana = await createUser("Ana");
    beto = await createUser("Beto");
    carla = await createUser("Carla");
    shared = await createSharedExpense(ana, beto);
    sentEvents.length = 0;
}

beforeEach(seedSharedExpense);

async function payAsAna() {
    await ana.post(`/gastos/${shared.ownerExpense}/settle-quota`, { direct: true });
    return latestMovement(shared.ownerExpense, "PENDING_PAYMENT");
}

async function confirmedPayment() {
    const pending = await payAsAna();
    await beto.post(`/notificaciones/pendientes/pagos/${pending.id}/confirmar`);
    return pending;
}

describe("aprobación", () => {
    it("deja activas las dos copias", async () => {
        const rows = await executeQuery("SELECT status FROM purchases ORDER BY id");

        expect(rows.map((r) => r.status)).toEqual(["ACTIVE", "ACTIVE"]);
    });

    it("con entidad nueva el historial queda creación, vinculación y gasto", async () => {
        const [row] = await executeQuery("SELECT financial_entity_id FROM purchases WHERE id = $1", [shared.copyId]);

        const historial = await beto.get(`/entidades-financieras/${row.financial_entity_id}/movements`);
        const tipos = historial.data.items.map((m) => m.movement_type).reverse();

        expect(tipos).toEqual(["CREATION", "LINK", "PURCHASE_CREATED"]);
    });

    it("al aceptar un gasto con cuotas pagas las confirma sin pasos aparte", async () => {
        const expense = await createExpense(ana, shared.ownerEntity, { name: "Con pagos", payed_quotas: 2 });
        const [row] = await executeQuery("SELECT id FROM purchases WHERE shared_from_id = $1", [expense]);
        const copy = Number(row.id);

        const pendientes = await beto.get("/notificaciones/pendientes");
        const recibido = pendientes.data.recibidos.find((r) => Number(r.id) === copy);
        expect(recibido.pending_payments).toBe(2);
        expect(pendientes.data.pagos.porConfirmar).toHaveLength(0);

        const [entidadDeBeto] = await executeQuery("SELECT financial_entity_id FROM purchases WHERE id = $1", [
            shared.copyId,
        ]);
        const aprobado = await beto.post(`/notificaciones/pendientes/${copy}/aprobar`, {
            financial_entity_id: Number(entidadDeBeto.financial_entity_id),
        });

        expect(aprobado.status).toBe(200);
        expect(aprobado.data.confirmed_payments).toBe(2);
        expect(await countMovements(expense, "PENDING_PAYMENT")).toBe(0);
        expect(await countMovements(expense, "PAYMENT")).toBe(2);
        expect(await countMovements(copy, "PAYMENT")).toBe(2);
        expect(await paidQuotas(beto, copy)).toBe(2);
        const despues = await beto.get("/notificaciones/pendientes");
        expect(despues.data.pagos.porConfirmar).toHaveLength(0);
    });

    it("un tercero no puede aprobar", async () => {
        const otro = await createSharedExpense(ana, carla);
        await executeQuery("UPDATE purchases SET status = 'PENDING_APPROVAL' WHERE id = $1", [otro.copyId]);

        const response = await beto.post(`/notificaciones/pendientes/${otro.copyId}/aprobar`, { new_entity_name: "X" });

        expect(response.status).toBe(403);
    });

    describe("con solicitudes simultáneas", () => {
        const RONDAS = 8;

        async function pendingCopy(name) {
            const expense = await createExpense(ana, shared.ownerEntity, { name });
            const [row] = await executeQuery("SELECT id FROM purchases WHERE shared_from_id = $1", [expense]);
            return { expense, copy: Number(row.id) };
        }

        const countSharedLogs = async (purchaseId) =>
            (await countMovements(purchaseId, "SHARED_APPROVED")) + (await countMovements(purchaseId, "SHARED_REJECTED"));

        it("dos aprobaciones crean una sola entidad y un solo aviso", async () => {
            for (let ronda = 0; ronda < RONDAS; ronda += 1) {
                const { expense, copy } = await pendingCopy(`Doble ${ronda}`);
                const entityName = `Nueva ${ronda}`;
                await executeQuery("UPDATE financial_entities SET linked_user_id = NULL WHERE user_id = $1", [beto.id]);
                sentEvents.length = 0;

                const responses = await Promise.all([
                    beto.post(`/notificaciones/pendientes/${copy}/aprobar`, { new_entity_name: entityName }),
                    beto.post(`/notificaciones/pendientes/${copy}/aprobar`, { new_entity_name: entityName }),
                ]);

                const [entities] = await executeQuery(
                    "SELECT count(*)::int AS total FROM financial_entities WHERE name = $1",
                    [entityName],
                );
                expect(responses.map((r) => r.status).sort()).toEqual([200, 400]);
                expect(entities.total).toBe(1);
                expect(await countSharedLogs(copy)).toBe(1);
                expect(await countSharedLogs(expense)).toBe(1);
                expect(sentEvents.filter((e) => e.event === "compartido.aprobado")).toHaveLength(1);
            }
        });

        it("aprobar y rechazar a la vez deja un único resultado en las dos copias", async () => {
            for (let ronda = 0; ronda < RONDAS; ronda += 1) {
                const { expense, copy } = await pendingCopy(`Cruce ${ronda}`);
                sentEvents.length = 0;

                const [aprobado, rechazado] = await Promise.all([
                    beto.post(`/notificaciones/pendientes/${copy}/aprobar`, { new_entity_name: `Cruce ${ronda}` }),
                    beto.post(`/notificaciones/pendientes/${copy}/rechazar`),
                ]);

                const rows = await executeQuery("SELECT status FROM purchases WHERE id IN ($1, $2)", [expense, copy]);
                const esperado = aprobado.status === 200 ? "ACTIVE" : "REJECTED";
                expect([aprobado.status, rechazado.status].sort()).toEqual([200, 400]);
                expect(rows.map((r) => r.status)).toEqual([esperado, esperado]);
                expect(await countSharedLogs(copy)).toBe(1);
                expect(await countSharedLogs(expense)).toBe(1);
                expect(
                    sentEvents.filter((e) => ["compartido.aprobado", "compartido.rechazado"].includes(e.event)),
                ).toHaveLength(1);
            }
        });
    });
});

describe("pago compartido", () => {
    it("queda pendiente hasta que la otra persona confirma", async () => {
        const pending = await payAsAna();

        expect(pending).toBeTruthy();
        expect(await countMovements(shared.ownerExpense, "PAYMENT")).toBe(0);
        expect(await countMovements(shared.copyId, "PAYMENT")).toBe(0);
    });

    it("al confirmarse registra el pago en las dos copias y los vincula", async () => {
        const pending = await payAsAna();

        const response = await beto.post(`/notificaciones/pendientes/pagos/${pending.id}/confirmar`);

        const own = await latestMovement(shared.ownerExpense, "PAYMENT");
        const mirror = await latestMovement(shared.copyId, "PAYMENT");
        expect(response.status).toBe(200);
        expect(await paidQuotas(ana, shared.ownerExpense)).toBe(1);
        expect(await paidQuotas(beto, shared.copyId)).toBe(1);
        expect(Number(own.paired_movement_id)).toBe(Number(mirror.id));
        expect(Number(mirror.paired_movement_id)).toBe(Number(own.id));
        expect(sentEvents.map((e) => e.event)).toContain("pago.confirmado");
    });

    it("cada persona ve el pago pendiente con el tipo de su propia copia", async () => {
        await payAsAna();

        const deAna = await ana.get("/notificaciones/pendientes");
        const deBeto = await beto.get("/notificaciones/pendientes");

        expect(deAna.data.pagos.esperando[0].type).toBe("EGRESO");
        expect(deBeto.data.pagos.porConfirmar[0].type).toBe("INGRESO");
    });

    it("quien pagó no puede confirmar su propio pago", async () => {
        const pending = await payAsAna();

        const response = await ana.post(`/notificaciones/pendientes/pagos/${pending.id}/confirmar`);

        expect(response.status).toBe(403);
        expect(await countMovements(shared.ownerExpense, "PAYMENT")).toBe(0);
    });

    it("un tercero no puede confirmar", async () => {
        const pending = await payAsAna();

        const response = await carla.post(`/notificaciones/pendientes/pagos/${pending.id}/confirmar`);

        expect(response.status).toBe(403);
        expect(await countMovements(shared.ownerExpense, "PAYMENT")).toBe(0);
    });

    it("dos confirmaciones simultáneas registran un solo pago", async () => {
        const pending = await payAsAna();

        await Promise.all([
            beto.post(`/notificaciones/pendientes/pagos/${pending.id}/confirmar`),
            beto.post(`/notificaciones/pendientes/pagos/${pending.id}/confirmar`),
        ]);

        expect(await countMovements(shared.ownerExpense, "PAYMENT")).toBe(1);
        expect(await countMovements(shared.copyId, "PAYMENT")).toBe(1);
    });

    it("pagos simultáneos de quien pagó dejan un solo pendiente en la última cuota", async () => {
        const unaCuota = await createSharedExpense(ana, carla, { amount: 100, number_of_quotas: 1 });

        await Promise.all(
            Array.from({ length: 5 }, () =>
                ana.post(`/gastos/${unaCuota.ownerExpense}/settle-quota`, { direct: true }),
            ),
        );

        expect(await countMovements(unaCuota.ownerExpense, "PENDING_PAYMENT")).toBe(1);
    });

    it("si las dos personas pagan a la vez la cuota queda confirmada una sola vez", async () => {
        const unaCuota = await createSharedExpense(ana, carla, { amount: 100, number_of_quotas: 1 });

        await Promise.all([
            ana.post(`/gastos/${unaCuota.ownerExpense}/settle-quota`, { direct: true }),
            carla.post(`/gastos/${unaCuota.copyId}/settle-quota`, { direct: true }),
        ]);

        expect(await countMovements(unaCuota.ownerExpense, "PAYMENT")).toBe(1);
        expect(await countMovements(unaCuota.copyId, "PAYMENT")).toBe(1);
        expect(await countMovements(unaCuota.ownerExpense, "PENDING_PAYMENT")).toBe(0);
        expect(await countMovements(unaCuota.copyId, "PENDING_PAYMENT")).toBe(0);
    });

    it("rechazarlo conserva el historial sin sumar cuotas", async () => {
        const pending = await payAsAna();

        await beto.post(`/notificaciones/pendientes/pagos/${pending.id}/rechazar`);

        expect(await countMovements(shared.ownerExpense, "PAYMENT_REJECTED")).toBe(1);
        expect(await countMovements(shared.ownerExpense, "PENDING_PAYMENT")).toBe(0);
        expect(await paidQuotas(ana, shared.ownerExpense)).toBe(0);
    });

    it("quien pagó puede retirarlo y la otra persona no", async () => {
        const pending = await payAsAna();

        const denied = await beto.post(`/notificaciones/pendientes/pagos/${pending.id}/retirar`);
        const allowed = await ana.post(`/notificaciones/pendientes/pagos/${pending.id}/retirar`);

        expect(denied.status).toBe(403);
        expect(allowed.status).toBe(200);
        expect(await countMovements(shared.ownerExpense, "PAYMENT_WITHDRAWN")).toBe(1);
    });
});

describe("reversión", () => {
    async function requestReversal() {
        await confirmedPayment();
        const payment = await latestMovement(shared.ownerExpense, "PAYMENT");
        const response = await ana.post(`/gastos/${shared.ownerExpense}/pagos/${payment.id}/revertir`);
        return { payment, response };
    }

    it("solicitarla no cambia las cuotas", async () => {
        const { response } = await requestReversal();

        expect(response.status).toBe(200);
        expect(await paidQuotas(ana, shared.ownerExpense)).toBe(1);
        expect(await paidQuotas(beto, shared.copyId)).toBe(1);
    });

    it("cada persona ve la solicitud con el tipo de su propia copia", async () => {
        await requestReversal();

        const deAna = await ana.get("/notificaciones/pendientes");
        const deBeto = await beto.get("/notificaciones/pendientes");

        expect(deAna.data.reversiones.esperando[0].type).toBe("EGRESO");
        expect(deBeto.data.reversiones.porConfirmar[0].type).toBe("INGRESO");
    });

    it("aceptarla devuelve la cuota en las dos copias y deja un REFUND", async () => {
        const { payment } = await requestReversal();

        const response = await beto.post(`/notificaciones/pendientes/pagos/${payment.id}/reversion/aceptar`);

        expect(response.status).toBe(200);
        expect(await paidQuotas(ana, shared.ownerExpense)).toBe(0);
        expect(await paidQuotas(beto, shared.copyId)).toBe(0);
        expect(await countMovements(shared.ownerExpense, "REFUND")).toBe(1);
        expect(await countMovements(shared.copyId, "REFUND")).toBe(1);
    });

    it("quien la pidió no puede aceptarla", async () => {
        const { payment } = await requestReversal();

        const response = await ana.post(`/notificaciones/pendientes/pagos/${payment.id}/reversion/aceptar`);

        expect(response.status).toBe(403);
        expect(await paidQuotas(ana, shared.ownerExpense)).toBe(1);
    });

    it("rechazarla mantiene el pago", async () => {
        const { payment } = await requestReversal();

        await beto.post(`/notificaciones/pendientes/pagos/${payment.id}/reversion/rechazar`);

        const current = await latestMovement(shared.ownerExpense, "PAYMENT");
        expect(current.reversal_requested_by_user_id).toBeNull();
        expect(await paidQuotas(ana, shared.ownerExpense)).toBe(1);
    });

    describe("con respuestas simultáneas", () => {
        const RONDAS = 8;

        const countReversalOutcomes = async (purchaseId) =>
            (await countMovements(purchaseId, "REFUND")) +
            (await countMovements(purchaseId, "REVERSAL_CANCELLED")) +
            (await countMovements(purchaseId, "REVERSAL_REJECTED"));

        async function expectSingleOutcome(payment, aceptada, otra) {
            expect([aceptada.status, otra.status].filter((status) => status === 200)).toHaveLength(1);
            const [row] = await executeQuery(
                "SELECT movement_type, reversal_requested_by_user_id FROM purchases_movements WHERE id = $1",
                [payment.id],
            );
            expect(row.movement_type).toBe(aceptada.status === 200 ? "PAYMENT_REVERTED" : "PAYMENT");
            expect(row.reversal_requested_by_user_id).toBeNull();
            expect(await paidQuotas(ana, shared.ownerExpense)).toBe(aceptada.status === 200 ? 0 : 1);
            expect(await countReversalOutcomes(shared.ownerExpense)).toBe(1);
        }

        async function freshReversal() {
            await seedSharedExpense();
            return (await requestReversal()).payment;
        }

        it("aceptar y cancelar a la vez no revierte una solicitud cancelada", async () => {
            for (let ronda = 0; ronda < RONDAS; ronda += 1) {
                const payment = await freshReversal();

                const [aceptada, cancelada] = await Promise.all([
                    beto.post(`/notificaciones/pendientes/pagos/${payment.id}/reversion/aceptar`),
                    ana.post(`/notificaciones/pendientes/pagos/${payment.id}/reversion/cancelar`),
                ]);

                await expectSingleOutcome(payment, aceptada, cancelada);
            }
        });

        it("aceptar y rechazar a la vez deja un solo resultado", async () => {
            for (let ronda = 0; ronda < RONDAS; ronda += 1) {
                const payment = await freshReversal();

                const [aceptada, rechazada] = await Promise.all([
                    beto.post(`/notificaciones/pendientes/pagos/${payment.id}/reversion/aceptar`),
                    beto.post(`/notificaciones/pendientes/pagos/${payment.id}/reversion/rechazar`),
                ]);

                await expectSingleOutcome(payment, aceptada, rechazada);
            }
        });

        it("dos solicitudes simultáneas registran una sola", async () => {
            await confirmedPayment();
            const payment = await latestMovement(shared.ownerExpense, "PAYMENT");

            const responses = await Promise.all([
                ana.post(`/gastos/${shared.ownerExpense}/pagos/${payment.id}/revertir`),
                beto.post(`/gastos/${shared.copyId}/pagos/${payment.paired_movement_id}/revertir`),
            ]);

            expect(responses.filter((r) => r.status === 200)).toHaveLength(1);
            expect(await countMovements(shared.ownerExpense, "REVERSAL_REQUESTED")).toBe(1);
        });
    });
});

describe("baja de un gasto compartido", () => {
    it("confirma el pago pendiente de la otra persona, le avisa y no se puede restaurar", async () => {
        await beto.post(`/gastos/${shared.copyId}/settle-quota`, { direct: true });
        sentEvents.length = 0;

        expect((await ana.delete(`/gastos/${shared.ownerExpense}`)).status).toBe(200);

        expect(await countMovements(shared.copyId, "PENDING_PAYMENT")).toBe(0);
        expect(await countMovements(shared.copyId, "PAYMENT")).toBe(1);
        expect(await countMovements(shared.ownerExpense, "PAYMENT")).toBe(1);
        expect(JSON.stringify(sentEvents)).toContain("compartido.desvinculado");

        const copia = await beto.get(`/gastos/${shared.copyId}`);
        expect(copia.data.shared_counterparty).toBeNull();
        expect(copia.data.was_shared).toBe(true);
        expect(copia.data.can_share).toBe(false);

        const restored = await ana.post(`/gastos/${shared.ownerExpense}/restaurar`);
        expect(restored.status).toBe(409);
        expect(restored.code).toBe(ErrorCode.SHARED_EXPENSE_NOT_RESTORABLE);

        const eliminados = await ana.get(`/entidades-financieras/${shared.ownerEntity}/gastos?estado=eliminados`);
        expect(eliminados.data.items[0].can_restore).toBe(false);
    });

    it("retira los pagos propios sin confirmar de quien elimina", async () => {
        await payAsAna();

        await ana.delete(`/gastos/${shared.ownerExpense}`);

        expect(await countMovements(shared.ownerExpense, "PENDING_PAYMENT")).toBe(0);
        expect(await countMovements(shared.ownerExpense, "PAYMENT_WITHDRAWN")).toBe(1);
        expect(await countMovements(shared.copyId, "PAYMENT")).toBe(0);
    });
});

describe("compartir un gasto existente", () => {
    it("envía la copia con las cuotas pagas vinculadas y queda pendiente hasta que la acepten", async () => {
        const entity = await createEntity(ana, "Sin vincular");
        const gasto = await createExpense(ana, entity, { number_of_quotas: 3 });
        await ana.post(`/gastos/${gasto}/settle-quota`, { direct: true });

        expect((await ana.post(`/gastos/${gasto}/compartir`)).code).toBe(ErrorCode.EXPENSE_NOT_SHAREABLE);

        await ana.put(`/entidades-financieras/${entity}/vincular-usuario`, { email: carla.email });
        const detalle = await ana.get(`/gastos/${gasto}`);
        expect(detalle.data.can_share).toBe(true);

        const response = await ana.post(`/gastos/${gasto}/compartir`);
        expect(response.status).toBe(200);
        expect(response.data.status).toBe("PENDING_APPROVAL");
        expect(response.data.was_shared).toBe(true);
        expect(response.data.can_share).toBe(false);

        const [copia] = await executeQuery("SELECT id, status FROM purchases WHERE shared_from_id = $1", [gasto]);
        expect(copia.status).toBe("PENDING_APPROVAL");
        const pagoOriginal = await latestMovement(gasto, "PAYMENT");
        const pagoCopia = await latestMovement(copia.id, "PAYMENT");
        expect(Number(pagoCopia.paired_movement_id)).toBe(Number(pagoOriginal.id));
        expect(Number(pagoOriginal.paired_movement_id)).toBe(Number(pagoCopia.id));

        const aprobado = await carla.post(`/notificaciones/pendientes/${copia.id}/aprobar`, { new_entity_name: "De Ana" });
        expect(aprobado.status).toBe(200);
        expect(await paidQuotas(carla, copia.id)).toBe(1);
        expect((await ana.get(`/gastos/${gasto}`)).data.status).toBe("ACTIVE");
        expect((await ana.post(`/gastos/${gasto}/compartir`)).code).toBe(ErrorCode.EXPENSE_NOT_SHAREABLE);
    });

    it("un usuario ajeno no puede compartirlo", async () => {
        const entity = await createEntity(ana, "Ajena");
        const gasto = await createExpense(ana, entity);

        expect((await beto.post(`/gastos/${gasto}/compartir`)).status).toBe(403);
    });
});

describe("baja de una entidad compartida", () => {
    it("confirma los pagos pendientes de la contraparte y restaura el gasto como individual", async () => {
        await beto.post(`/gastos/${shared.copyId}/settle-quota`, { direct: true });

        const [row] = await executeQuery(
            "SELECT financial_entity_id FROM purchases WHERE id = $1",
            [shared.ownerExpense],
        );
        await ana.delete(`/entidades-financieras/${row.financial_entity_id}`);

        expect(await countMovements(shared.copyId, "PENDING_PAYMENT")).toBe(0);
        expect(await countMovements(shared.copyId, "PAYMENT_REJECTED")).toBe(0);
        expect(await countMovements(shared.copyId, "PAYMENT")).toBe(1);
        expect(await countMovements(shared.ownerExpense, "PAYMENT")).toBe(1);

        await ana.put(`/entidades-financieras/${row.financial_entity_id}/restaurar`);
        const [gasto] = await executeQuery(
            "SELECT deleted, status FROM purchases WHERE id = $1",
            [shared.ownerExpense],
        );
        expect(gasto.deleted).toBe(false);
        expect(gasto.status).toBe("ACTIVE");
        const [copia] = await executeQuery(
            "SELECT shared_from_id, deleted FROM purchases WHERE id = $1",
            [shared.copyId],
        );
        expect(copia.shared_from_id).toBeNull();
        expect(copia.deleted).toBe(false);

        const detalle = await ana.get(`/gastos/${shared.ownerExpense}`);
        expect(detalle.data.was_shared).toBe(false);
        expect(detalle.data.shared_partner_name).toBeNull();
        expect(await countMovements(shared.ownerExpense, "PAYMENT")).toBe(1);
    });

    it("registra la baja y la restauración en el historial de la entidad", async () => {
        await ana.delete(`/entidades-financieras/${shared.ownerEntity}`);
        await ana.put(`/entidades-financieras/${shared.ownerEntity}/restaurar`);

        const historial = await ana.get(`/entidades-financieras/${shared.ownerEntity}/movements`);
        const tipos = historial.data.items.map((m) => m.movement_type);
        expect(tipos.slice(0, 3)).toEqual(["ENTITY_RESTORED", "ENTITY_DELETED", "UNLINK"]);
    });

    it("al restaurar deja en los dos gastos la línea de que dejó de ser compartido", async () => {
        await ana.delete(`/entidades-financieras/${shared.ownerEntity}`);
        await ana.put(`/entidades-financieras/${shared.ownerEntity}/restaurar`);

        expect(await countMovements(shared.ownerExpense, "UNSHARED")).toBe(1);
        expect(await countMovements(shared.copyId, "UNSHARED")).toBe(1);
    });

    it("desvincula la entidad al eliminarla y la restaura sin vínculo", async () => {
        await ana.delete(`/entidades-financieras/${shared.ownerEntity}`);

        const [eliminada] = await executeQuery(
            "SELECT linked_user_id FROM financial_entities WHERE id = $1",
            [shared.ownerEntity],
        );
        expect(eliminada.linked_user_id).toBeNull();

        await ana.put(`/entidades-financieras/${shared.ownerEntity}/restaurar`);

        const [restaurada] = await executeQuery(
            "SELECT deleted, linked_user_id FROM financial_entities WHERE id = $1",
            [shared.ownerEntity],
        );
        expect(restaurada.deleted).toBe(false);
        expect(restaurada.linked_user_id).toBeNull();
        const movimientos = await executeQuery(
            "SELECT id FROM financial_entities_movements WHERE financial_entity_id = $1 AND movement_type = 'UNLINK'",
            [shared.ownerEntity],
        );
        expect(movimientos).toHaveLength(1);
    });

    it("cierra en lote gastos compartidos en distintos estados", async () => {
        const copyOf = async (expense) => {
            const [row] = await executeQuery("SELECT id FROM purchases WHERE shared_from_id = $1", [expense]);
            return Number(row.id);
        };
        const sinAceptar = await createExpense(ana, shared.ownerEntity, { name: "Sin aceptar" });
        const copiaSinAceptar = await copyOf(sinAceptar);
        const pagadoPorAna = await createExpense(ana, shared.ownerEntity, { name: "Pagado por Ana" });
        const copiaPagadoPorAna = await copyOf(pagadoPorAna);
        await executeQuery(
            `UPDATE purchases
             SET status = 'ACTIVE',
                 financial_entity_id = (SELECT financial_entity_id FROM purchases WHERE id = $1)
             WHERE id = $2`,
            [shared.copyId, copiaPagadoPorAna],
        );
        await executeQuery("UPDATE purchases SET status = 'ACTIVE' WHERE id = $1", [pagadoPorAna]);
        await beto.post(`/gastos/${shared.copyId}/settle-quota`, { direct: true });
        await ana.post(`/gastos/${pagadoPorAna}/settle-quota`, { direct: true });
        sentEvents.length = 0;

        const response = await ana.delete(`/entidades-financieras/${shared.ownerEntity}`);

        expect(response.status).toBe(200);
        const pagoBeto = await latestMovement(shared.copyId, "PAYMENT");
        const pagoEspejo = await latestMovement(shared.ownerExpense, "PAYMENT");
        expect(Number(pagoBeto.paired_movement_id)).toBe(Number(pagoEspejo.id));
        expect(Number(pagoEspejo.paired_movement_id)).toBe(Number(pagoBeto.id));
        expect(await countMovements(shared.copyId, "PENDING_PAYMENT")).toBe(0);
        expect(await countMovements(pagadoPorAna, "PENDING_PAYMENT")).toBe(0);
        expect(await countMovements(pagadoPorAna, "PAYMENT_WITHDRAWN")).toBe(1);
        const [copia] = await executeQuery("SELECT deleted FROM purchases WHERE id = $1", [copiaSinAceptar]);
        expect(copia.deleted).toBe(true);
        expect(await countMovements(copiaSinAceptar, "DELETE")).toBe(1);
        expect(sentEvents.filter((e) => e.event === "compartido.desvinculado")).toHaveLength(0);
        expect(sentEvents.filter((e) => e.event === "entidad.eliminada")).toHaveLength(1);
    });
});

describe("pausa de un gasto compartido", () => {
    async function pauseState() {
        const rows = await executeQuery(
            "SELECT id, deleted, is_paused FROM purchases WHERE id IN ($1, $2) ORDER BY id",
            [shared.ownerExpense, shared.copyId],
        );
        return rows.map((r) => ({ deleted: r.deleted, is_paused: r.is_paused }));
    }

    it("pausar pide confirmación y al aprobarla se pausan los dos lados", async () => {
        const pedido = await ana.post(`/gastos/${shared.ownerExpense}/pausar`);
        expect(pedido.status).toBe(200);
        expect(pedido.data.requested).toBe(true);
        expect(pedido.data.edit_request.changes).toEqual({ paused: true });
        expect(await pauseState()).toEqual([
            { deleted: false, is_paused: false },
            { deleted: false, is_paused: false },
        ]);

        const pendientes = await beto.get("/notificaciones/pendientes");
        expect(JSON.stringify(pendientes.data)).toContain('"paused":true');

        const aprobado = await beto.post(`/notificaciones/pendientes/ediciones/${pedido.data.edit_request.id}/aprobar`);
        expect(aprobado.status).toBe(200);
        expect(await pauseState()).toEqual([
            { deleted: true, is_paused: true },
            { deleted: true, is_paused: true },
        ]);
        expect(await countMovements(shared.ownerExpense, "PAUSED")).toBe(1);
        expect(await countMovements(shared.copyId, "PAUSED")).toBe(1);

        const pausados = await ana.get(`/entidades-financieras/${shared.ownerEntity}/gastos?estado=pausados`);
        expect(pausados.data.items[0].paused_counterparty_name).toBe("Beto");
        expect(pausados.data.items[0].pending_resume_request).toBeNull();
    });

    it("reanudar también pide confirmación", async () => {
        const pausa = await ana.post(`/gastos/${shared.ownerExpense}/pausar`);
        await beto.post(`/notificaciones/pendientes/ediciones/${pausa.data.edit_request.id}/aprobar`);

        const pedido = await beto.post(`/gastos/${shared.copyId}/reanudar`);
        expect(pedido.status).toBe(200);
        expect(pedido.data.requested).toBe(true);

        const pausados = await ana.get(`/entidades-financieras/${shared.ownerEntity}/gastos?estado=pausados`);
        expect(pausados.data.items[0].pending_resume_request).toMatchObject({ requested_by_me: false });

        const aprobado = await ana.post(`/notificaciones/pendientes/ediciones/${pedido.data.edit_request.id}/aprobar`);
        expect(aprobado.status).toBe(200);
        expect(await pauseState()).toEqual([
            { deleted: false, is_paused: false },
            { deleted: false, is_paused: false },
        ]);
        expect((await ana.get(`/gastos/${shared.ownerExpense}`)).data.was_shared).toBe(true);
    });

    it("rechazar la pausa deja los dos gastos activos", async () => {
        const pedido = await ana.post(`/gastos/${shared.ownerExpense}/pausar`);

        await beto.post(`/notificaciones/pendientes/ediciones/${pedido.data.edit_request.id}/rechazar`);

        expect(await pauseState()).toEqual([
            { deleted: false, is_paused: false },
            { deleted: false, is_paused: false },
        ]);
    });

    it("no se pide la pausa con un pago por confirmar", async () => {
        await payAsAna();

        expect((await ana.post(`/gastos/${shared.ownerExpense}/pausar`)).code).toBe(ErrorCode.EXPENSE_PAYMENTS_IN_PROGRESS);
    });

    it("eliminar un lado pausado cierra el compartido y cancela el pedido de reanudación", async () => {
        const pausa = await ana.post(`/gastos/${shared.ownerExpense}/pausar`);
        await beto.post(`/notificaciones/pendientes/ediciones/${pausa.data.edit_request.id}/aprobar`);
        const pedido = await beto.post(`/gastos/${shared.copyId}/reanudar`);

        expect((await ana.delete(`/gastos/${shared.ownerExpense}`)).status).toBe(200);

        const [request] = await executeQuery("SELECT status FROM purchase_edit_requests WHERE id = $1", [
            pedido.data.edit_request.id,
        ]);
        expect(request.status).toBe("CANCELLED");

        const reanudado = await beto.post(`/gastos/${shared.copyId}/reanudar`);
        expect(reanudado.status).toBe(200);
        expect(reanudado.data.requested).toBe(false);
    });
});

describe("gasto compartido que la otra persona todavía no aceptó", () => {
    let entidad;
    let gasto;
    let copia;

    beforeEach(async () => {
        entidad = await createEntity(ana, "Con Carla");
        await ana.put(`/entidades-financieras/${entidad}/vincular-usuario`, { email: carla.email });
        gasto = await createExpense(ana, entidad, { name: "Cena", amount: 300, number_of_quotas: 3 });
        [copia] = await executeQuery("SELECT id FROM purchases WHERE shared_from_id = $1", [gasto]);
        sentEvents.length = 0;
    });

    it("quien lo envió lo edita y el cambio llega a la copia sin pedir aprobación", async () => {
        const response = await ana.put(`/gastos/${gasto}`, { name: "Cena con amigos", amount: 450 });

        expect(response.status).toBe(200);
        const [original, enCopia] = await executeQuery(
            "SELECT name, amount, type, status FROM purchases WHERE id IN ($1, $2) ORDER BY id",
            [gasto, copia.id],
        );
        expect(original).toMatchObject({ name: "Cena con amigos", status: "PENDING_APPROVAL" });
        expect(Number(original.amount)).toBe(450);
        expect(enCopia).toMatchObject({ name: "Cena con amigos", status: "PENDING_APPROVAL" });
        expect(Number(enCopia.amount)).toBe(450);
        expect(enCopia.type).not.toBe(original.type);
        expect(sentEvents.some((e) => e.event === "compartido.editado")).toBe(true);
    });

    it("quien lo envió lo retira: se dan de baja las dos copias y no queda pendiente para la otra persona", async () => {
        const response = await ana.post(`/notificaciones/pendientes/${gasto}/retirar`);

        expect(response.status).toBe(200);
        const rows = await executeQuery("SELECT deleted FROM purchases WHERE id IN ($1, $2)", [gasto, copia.id]);
        expect(rows.every((r) => r.deleted)).toBe(true);
        const pendientes = await carla.get("/notificaciones/pendientes");
        expect(pendientes.data.recibidos).toEqual([]);
        expect(sentEvents.some((e) => e.event === "compartido.retirado")).toBe(true);
    });

    it("la otra persona no puede retirarlo ni editarlo", async () => {
        expect((await carla.post(`/notificaciones/pendientes/${gasto}/retirar`)).status).toBe(403);
        expect((await carla.put(`/gastos/${copia.id}`, { name: "Otro" })).status).toBe(403);
    });

    it("ya aceptado no se puede retirar", async () => {
        await carla.post(`/notificaciones/pendientes/${copia.id}/aprobar`, { new_entity_name: "De Ana" });

        expect((await ana.post(`/notificaciones/pendientes/${gasto}/retirar`)).code).toBe(
            ErrorCode.EXPENSE_NOT_PENDING_APPROVAL,
        );
    });
});
