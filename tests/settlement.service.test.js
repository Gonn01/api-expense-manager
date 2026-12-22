import { describe, it, expect, vi, beforeEach } from "vitest";
import { SettlementService } from "../services/settlement.service.js";
import { customError, ErrorCode } from "../utils/errors.js";

const USER = 1;
const SESSION = { id: 5, user_id: USER, status: "OPEN" };

describe("SettlementService: marcar gastos en la sesión", () => {
    let settlementRepository;
    let gastosService;
    let service;

    beforeEach(() => {
        settlementRepository = {
            getOpenSession: vi.fn(async () => SESSION),
            getSessionItems: vi.fn(async () => []),
            getPartials: vi.fn(async () => []),
            upsertItem: vi.fn(),
            removeItem: vi.fn(),
            addItems: vi.fn(),
            removeItems: vi.fn(),
        };
        gastosService = { assertOwnedAll: vi.fn(async () => {}), montoDeMarcado: vi.fn(async () => null) };
        service = new SettlementService({ settlementRepository, gastosService, runInTransaction: (fn) => fn() });
    });

    const ajeno = () => gastosService.assertOwnedAll.mockRejectedValue(customError(ErrorCode.NOT_AUTHORIZED));

    describe("setItem", () => {
        it("marca un gasto propio", async () => {
            await service.setItem(USER, 10, true);

            expect(gastosService.assertOwnedAll).toHaveBeenCalledWith([10], USER);
            expect(settlementRepository.upsertItem).toHaveBeenCalledWith(SESSION.id, 10, null);
        });

        it("marca un gasto de monto variable con el monto escrito", async () => {
            gastosService.montoDeMarcado.mockResolvedValue(4200);

            await service.setItem(USER, 10, true, "4200");

            expect(gastosService.montoDeMarcado).toHaveBeenCalledWith(10, USER, "4200");
            expect(settlementRepository.upsertItem).toHaveBeenCalledWith(SESSION.id, 10, 4200);
        });

        it("no marca un gasto ajeno", async () => {
            ajeno();

            await expect(service.setItem(USER, 99, true)).rejects.toMatchObject({ code: ErrorCode.NOT_AUTHORIZED, status: 403 });
            expect(settlementRepository.upsertItem).not.toHaveBeenCalled();
        });

        it("desmarca sin verificar pertenencia", async () => {
            await service.setItem(USER, 10, false);

            expect(gastosService.assertOwnedAll).not.toHaveBeenCalled();
            expect(settlementRepository.removeItem).toHaveBeenCalledWith(SESSION.id, 10);
        });

        it("exige una sesión abierta", async () => {
            settlementRepository.getOpenSession.mockResolvedValue(null);

            await expect(service.setItem(USER, 10, true)).rejects.toMatchObject({ code: ErrorCode.SETTLEMENT_REQUIRED });
            expect(settlementRepository.upsertItem).not.toHaveBeenCalled();
        });
    });

    describe("setItemsBulk", () => {
        it("marca un lote de gastos propios", async () => {
            await service.setItemsBulk(USER, [10, "11"], true);

            expect(gastosService.assertOwnedAll).toHaveBeenCalledWith([10, 11], USER);
            expect(settlementRepository.addItems).toHaveBeenCalledWith(SESSION.id, [10, 11]);
        });

        it("no marca nada si el lote incluye un gasto ajeno", async () => {
            ajeno();

            await expect(service.setItemsBulk(USER, [10, 99], true)).rejects.toMatchObject({ code: ErrorCode.NOT_AUTHORIZED });
            expect(settlementRepository.addItems).not.toHaveBeenCalled();
        });

        it("desmarca un lote sin verificar pertenencia", async () => {
            await service.setItemsBulk(USER, [10, 11], false);

            expect(gastosService.assertOwnedAll).not.toHaveBeenCalled();
            expect(settlementRepository.removeItems).toHaveBeenCalledWith(SESSION.id, [10, 11]);
        });
    });

    describe("finishSession", () => {
        beforeEach(() => {
            Object.assign(settlementRepository, {
                getSnapshotSourceItems: vi.fn(async () => []),
                insertSnapshot: vi.fn(async (data) => ({ id: 1, ...data })),
                finishSession: vi.fn(),
                releasePostponedForUser: vi.fn(),
            });
            Object.assign(settlementRepository, { upsertItems: vi.fn() });
            Object.assign(gastosService, {
                effectSettlementBatch: vi.fn(async (ids) => ({ kept: ids.map(Number), discarded: [] })),
            });
        });

        it("no guarda un resumen si no hay gastos marcados", async () => {
            await expect(service.finishSession(USER)).rejects.toMatchObject({ code: ErrorCode.SETTLEMENT_EMPTY, status: 409 });
            expect(settlementRepository.insertSnapshot).not.toHaveBeenCalled();
            expect(settlementRepository.finishSession).not.toHaveBeenCalled();
        });

        it("no guarda un resumen si la limpieza sacó todos los marcados", async () => {
            settlementRepository.getSessionItems.mockResolvedValue([{ purchase_id: 10 }]);
            gastosService.effectSettlementBatch.mockResolvedValue({ kept: [], discarded: [10] });

            await expect(service.finishSession(USER)).rejects.toMatchObject({ code: ErrorCode.SETTLEMENT_EMPTY });
            expect(settlementRepository.removeItems).toHaveBeenCalledWith(SESSION.id, [10]);
            expect(settlementRepository.insertSnapshot).not.toHaveBeenCalled();
            expect(settlementRepository.finishSession).not.toHaveBeenCalled();
        });

        it("paga todos los marcados en una sola llamada y relee sus cuotas", async () => {
            settlementRepository.getSessionItems.mockResolvedValue([{ purchase_id: 10 }, { purchase_id: 11 }]);
            settlementRepository.getSnapshotSourceItems.mockResolvedValue([
                { purchase_id: 10, amount_per_quota: "100", currency_type: "ARS", type: "EGRESO", entity_id: 3 },
                { purchase_id: 11, amount_per_quota: "50", currency_type: "ARS", type: "EGRESO", entity_id: 3 },
            ]);

            await service.finishSession(USER);

            expect(gastosService.effectSettlementBatch).toHaveBeenCalledTimes(1);
            expect(gastosService.effectSettlementBatch).toHaveBeenCalledWith([10, 11], USER, expect.any(Date), new Map());
            expect(settlementRepository.upsertItems).toHaveBeenCalledWith(SESSION.id, [10, 11]);
        });

        it("paga los gastos de monto variable con el monto escrito al marcarlos", async () => {
            settlementRepository.getSessionItems.mockResolvedValue([
                { purchase_id: 10, amount: "4200.50" },
                { purchase_id: 11, amount: null },
            ]);
            settlementRepository.getSnapshotSourceItems.mockResolvedValue([
                { purchase_id: 10, amount_per_quota: "4200.50", currency_type: "ARS", type: "EGRESO", entity_id: 3, variable_amount: true },
            ]);

            const snapshot = await service.finishSession(USER);

            expect(gastosService.effectSettlementBatch).toHaveBeenCalledWith(
                [10, 11],
                USER,
                expect.any(Date),
                new Map([[10, 4200.5]]),
            );
            expect(snapshot.items[0]).toMatchObject({ amount_per_quota: 4200.5, variable_amount: true });
        });

        it("guarda el resumen y cierra la sesión si hay gastos", async () => {
            settlementRepository.getSnapshotSourceItems.mockResolvedValue([
                { purchase_id: 10, amount_per_quota: "100", currency_type: "ARS", type: "EGRESO", entity_id: 3 },
            ]);

            const snapshot = await service.finishSession(USER);

            expect(snapshot.totals.items).toBe(1);
            expect(settlementRepository.finishSession).toHaveBeenCalledWith(SESSION.id);
        });

        it("exige una sesión abierta", async () => {
            settlementRepository.getOpenSession.mockResolvedValue(null);

            await expect(service.finishSession(USER)).rejects.toMatchObject({ code: ErrorCode.NO_OPEN_SESSION });
        });

        it("registra en el historial del gasto y de la entidad cada postergación que libera", async () => {
            const movementsRepository = { createGastoLogs: vi.fn(), createEntidadLogs: vi.fn() };
            service = new SettlementService({
                settlementRepository,
                gastosService,
                movementsRepository,
                runInTransaction: (fn) => fn(),
            });
            settlementRepository.getSnapshotSourceItems.mockResolvedValue([
                { purchase_id: 10, amount_per_quota: "100", currency_type: "ARS", type: "EGRESO", entity_id: 3 },
            ]);
            settlementRepository.releasePostponedForUser.mockResolvedValue([
                { id: 20, name: "Gimnasio", financial_entity_id: 3 },
            ]);

            await service.finishSession(USER);

            expect(movementsRepository.createGastoLogs).toHaveBeenCalledWith([
                { gastoId: 20, movementType: "UNPOSTPONED" },
            ]);
            expect(movementsRepository.createEntidadLogs).toHaveBeenCalledWith([
                {
                    entidadId: 3,
                    movementType: "UNPOSTPONED",
                    detail: 'Postergación quitada al finalizar la sesión de pago: "Gimnasio"',
                },
            ]);
        });

        it("si no había postergados no registra nada", async () => {
            const movementsRepository = { createGastoLogs: vi.fn(), createEntidadLogs: vi.fn() };
            service = new SettlementService({
                settlementRepository,
                gastosService,
                movementsRepository,
                runInTransaction: (fn) => fn(),
            });
            settlementRepository.getSnapshotSourceItems.mockResolvedValue([
                { purchase_id: 10, amount_per_quota: "100", currency_type: "ARS", type: "EGRESO", entity_id: 3 },
            ]);
            settlementRepository.releasePostponedForUser.mockResolvedValue([]);

            await service.finishSession(USER);

            expect(movementsRepository.createGastoLogs).not.toHaveBeenCalled();
            expect(movementsRepository.createEntidadLogs).not.toHaveBeenCalled();
        });
    });
});

describe("SettlementService: pagos compartidos en el resumen", () => {
    let settlementRepository;
    let gastosService;
    let movementsRepository;
    let service;

    beforeEach(() => {
        settlementRepository = {
            getOpenSession: vi.fn(async () => SESSION),
            getSessionItems: vi.fn(async () => [{ purchase_id: 10 }, { purchase_id: 11 }]),
            getPartials: vi.fn(async () => []),
            upsertItem: vi.fn(),
            addItems: vi.fn(),
            removeItems: vi.fn(),
            upsertItems: vi.fn(),
            getSnapshotSourceItems: vi.fn(async () => [
                { purchase_id: 10, amount_per_quota: "100", currency_type: "ARS", type: "EGRESO", entity_id: 3 },
                { purchase_id: 11, amount_per_quota: "50", currency_type: "ARS", type: "EGRESO", entity_id: 3 },
            ]),
            insertSnapshot: vi.fn(async (data) => ({ id: 1, ...data })),
            finishSession: vi.fn(),
            releasePostponedForUser: vi.fn(),
            getSnapshot: vi.fn(),
        };
        gastosService = {
            assertOwnedAll: vi.fn(async () => {}),
            errorDeMarcado: vi.fn(async () => new Map()),
            montoDeMarcado: vi.fn(async () => null),
            effectSettlementBatch: vi.fn(async () => ({
                kept: [10, 11],
                discarded: [],
                payments: {
                    10: { movement_id: 70, shared: false, role: "pago", counterparty_name: null },
                    11: { movement_id: 71, shared: true, role: "pago", counterparty_name: "Juan" },
                },
            })),
        };
        movementsRepository = {
            getMovementsByIds: vi.fn(async () => [
                { id: 70, movement_type: "PAYMENT" },
                { id: 71, movement_type: "PENDING_PAYMENT" },
            ]),
        };
        service = new SettlementService({
            settlementRepository,
            gastosService,
            movementsRepository,
            runInTransaction: (fn) => fn(),
        });
    });

    it("no marca un gasto cuyas cuotas ya tienen pagos esperando confirmación", async () => {
        gastosService.errorDeMarcado.mockResolvedValue(new Map([[10, ErrorCode.EXPENSE_QUOTAS_COVERED]]));

        await expect(service.setItem(USER, 10, true)).rejects.toMatchObject({ code: ErrorCode.EXPENSE_QUOTAS_COVERED });
        expect(settlementRepository.upsertItem).not.toHaveBeenCalled();
    });

    it("al marcar un lote deja afuera los que no se pueden marcar", async () => {
        gastosService.errorDeMarcado.mockResolvedValue(new Map([[10, ErrorCode.EXPENSE_QUOTAS_COVERED]]));

        await service.setItemsBulk(USER, [10, 11], true);

        expect(settlementRepository.addItems).toHaveBeenCalledWith(SESSION.id, [11]);
    });

    it("cada ítem guarda su pago y el estado se calcula al leerlo", async () => {
        const snapshot = await service.finishSession(USER);

        const [luz, alquiler] = snapshot.items;
        expect(luz).toMatchObject({ movement_id: 70, shared: false, payment_status: "pagado" });
        expect(alquiler).toMatchObject({
            movement_id: 71,
            shared: true,
            payment_role: "pago",
            counterparty_name: "Juan",
            payment_status: "pendiente",
        });
        expect(snapshot.totals.byCurrency.ARS.egreso).toBe(150);
        expect(snapshot.totals.confirmed.byCurrency.ARS.egreso).toBe(100);
    });

    it("traduce cada movimiento a su estado", async () => {
        const item = (movement_id, shared = true) => ({
            movement_id, shared, amount_per_quota: 10, currency: "ARS", type: "EGRESO",
        });
        settlementRepository.getSnapshot.mockResolvedValue({
            id: 1,
            totals: { byCurrency: {} },
            items: [item(1), item(2), item(3), item(4), item(5), item(6), item(7, false), { ...item(null), movement_id: null }],
        });
        movementsRepository.getMovementsByIds.mockResolvedValue([
            { id: 1, movement_type: "PENDING_PAYMENT" },
            { id: 2, movement_type: "PAYMENT" },
            { id: 3, movement_type: "PAYMENT_REJECTED" },
            { id: 4, movement_type: "PAYMENT_WITHDRAWN" },
            { id: 5, movement_type: "PAYMENT", reversal_requested_by_user_id: 9 },
            { id: 6, movement_type: "PAYMENT_REVERTED" },
        ]);

        const snapshot = await service.getSnapshot(USER, 1);

        expect(snapshot.items.map((it) => it.payment_status)).toEqual([
            "pendiente", "aprobado", "rechazado", "retirado", "reversion_pendiente", "revertido", "revertido", null,
        ]);
        expect(snapshot.totals.confirmed.items).toBe(3);
    });
});

describe("SettlementService: historial para gráficos", () => {
    let settlementRepository;
    let movementsRepository;
    let service;

    const item = (overrides) => ({
        purchase_id: 1,
        name: "Gasto",
        entity_id: 7,
        entity_name: "Banco",
        amount_per_quota: 100,
        currency: "ARS",
        type: "EGRESO",
        fixed_expense: false,
        movement_id: null,
        ...overrides,
    });

    beforeEach(() => {
        settlementRepository = {
            listSnapshotsForCharts: vi.fn(async () => []),
            getCurrentCategories: vi.fn(async () => []),
        };
        movementsRepository = { getMovementsByIds: vi.fn(async () => []) };
        service = new SettlementService({ settlementRepository, movementsRepository, runInTransaction: (fn) => fn() });
    });

    it("lista el historial de a páginas, con el cursor de la siguiente", async () => {
        settlementRepository.listSnapshots = vi.fn(async () => [
            { id: 9, totals: '{"items":2}' },
            { id: 8, totals: null },
        ]);

        const page = await service.listSnapshots(USER, { limit: 1, before: 12 });

        expect(settlementRepository.listSnapshots).toHaveBeenCalledWith(USER, { before: 12, from: null, to: null, limit: 2 });
        expect(page).toEqual({ items: [{ id: 9, totals: { items: 2 } }], next_before: 9 });
    });

    it("pide una sesión más que la página para saber si hay anteriores", async () => {
        settlementRepository.listSnapshotsForCharts.mockResolvedValue([
            { id: 9, month: "2026-11", finished_at: "f9", items: [] },
            { id: 8, month: "2026-10", finished_at: "f8", items: [] },
            { id: 7, month: "2026-09", finished_at: "f7", items: [] },
        ]);

        const result = await service.getChartHistory(USER, { limit: 2, before: 10 });

        expect(settlementRepository.listSnapshotsForCharts).toHaveBeenCalledWith(USER, { limit: 3, before: 10, since: null });
        expect(result.sessions.map((s) => s.id)).toEqual([9, 8]);
        expect(result.next_before).toBe(8);
    });

    it("no ofrece más páginas cuando no quedan sesiones", async () => {
        settlementRepository.listSnapshotsForCharts.mockResolvedValue([{ id: 3, month: "2026-11", finished_at: "f", items: [] }]);

        const result = await service.getChartHistory(USER);

        expect(settlementRepository.listSnapshotsForCharts).toHaveBeenCalledWith(USER, { limit: 7, before: null, since: null });
        expect(result.next_before).toBeNull();
    });

    it("cuenta solo los pagos confirmados", async () => {
        settlementRepository.listSnapshotsForCharts.mockResolvedValue([
            {
                id: 3,
                month: "2026-11",
                finished_at: "f",
                items: JSON.stringify([
                    item({ purchase_id: 1, movement_id: 11, categories: [] }),
                    item({ purchase_id: 2, movement_id: 12, categories: [] }),
                    item({ purchase_id: 3, movement_id: 13, shared: true, categories: [] }),
                    item({ purchase_id: 4, movement_id: 14, shared: true, categories: [] }),
                ]),
            },
        ]);
        movementsRepository.getMovementsByIds.mockResolvedValue([
            { id: 11, movement_type: "PAYMENT" },
            { id: 12, movement_type: "PAYMENT_REVERTED" },
            { id: 13, movement_type: "PENDING_PAYMENT" },
            { id: 14, movement_type: "PAYMENT_REJECTED" },
        ]);

        const { sessions } = await service.getChartHistory(USER);

        expect(sessions[0].items.map((it) => it.purchase_id)).toEqual([1]);
    });

    it("filtra por entidad", async () => {
        settlementRepository.listSnapshotsForCharts.mockResolvedValue([
            {
                id: 3,
                month: "2026-11",
                finished_at: "f",
                items: [item({ purchase_id: 1, entity_id: 7, categories: [] }), item({ purchase_id: 2, entity_id: 8, categories: [] })],
            },
        ]);

        const { sessions } = await service.getChartHistory(USER, { entityId: 8 });

        expect(sessions[0].items.map((it) => it.purchase_id)).toEqual([2]);
    });

    it("usa las categorías guardadas y completa con las actuales las de sesiones viejas", async () => {
        const guardada = [{ id: 1, name: "Hogar", color: "#000" }];
        const actual = [{ id: 2, name: "Ocio", color: "#fff" }];
        settlementRepository.listSnapshotsForCharts.mockResolvedValue([
            {
                id: 3,
                month: "2026-11",
                finished_at: "f",
                items: [item({ purchase_id: 1, categories: guardada }), item({ purchase_id: 2 })],
            },
        ]);
        settlementRepository.getCurrentCategories.mockResolvedValue([{ purchase_id: 2, categories: JSON.stringify(actual) }]);

        const { sessions } = await service.getChartHistory(USER);

        expect(settlementRepository.getCurrentCategories).toHaveBeenCalledWith([2]);
        expect(sessions[0].items.map((it) => it.categories)).toEqual([guardada, actual]);
    });

    it("limita el tamaño de la página", async () => {
        await service.getChartHistory(USER, { limit: 500 });

        expect(settlementRepository.listSnapshotsForCharts).toHaveBeenCalledWith(USER, { limit: 25, before: null, since: null });
    });
});

describe("SettlementService: pago parcial de una entidad", () => {
    let settlementRepository;
    let gastosService;
    let service;

    const ENTIDAD = { id: 3, name: "Visa", linked_user_id: null };
    const PARCIAL = {
        entity_id: 3,
        currency: "ARS",
        paid_amount: "800",
        remainder_name: "Remanente Visa",
        entity_name: "Visa",
        linked_user_id: null,
    };
    const fuente = (overrides = {}) => ({
        purchase_id: 10,
        amount_per_quota: "600",
        currency_type: "ARS",
        type: "EGRESO",
        entity_id: 3,
        entity_name: "Visa",
        ...overrides,
    });

    beforeEach(() => {
        settlementRepository = {
            getOpenSession: vi.fn(async () => SESSION),
            getSessionItems: vi.fn(async () => [{ purchase_id: 10 }, { purchase_id: 11 }]),
            getPartials: vi.fn(async () => []),
            getOwnedEntity: vi.fn(async () => ENTIDAD),
            getPartialUnmarked: vi.fn(async () => []),
            getPartialCandidates: vi.fn(async () => [
                { purchase_id: 10, amount: "600", shared: false },
                { purchase_id: 11, amount: "400", shared: false },
            ]),
            upsertPartial: vi.fn(),
            removePartial: vi.fn(),
            removeItems: vi.fn(),
            upsertItems: vi.fn(),
            getSnapshotSourceItems: vi.fn(async () => [fuente(), fuente({ purchase_id: 11, amount_per_quota: "400" })]),
            insertSnapshot: vi.fn(async (data) => ({ id: 1, ...data })),
            finishSession: vi.fn(),
            releasePostponedForUser: vi.fn(),
        };
        gastosService = {
            effectSettlementBatch: vi.fn(async () => ({
                kept: [10, 11],
                discarded: [],
                payments: {
                    10: { movement_id: 70, shared: false, role: "pago" },
                    11: { movement_id: 71, shared: false, role: "pago" },
                },
            })),
            crearRemanente: vi.fn(async () => ({ id: 99 })),
            errorDeMarcado: vi.fn(async () => new Map()),
        };
        service = new SettlementService({ settlementRepository, gastosService, runInTransaction: (fn) => fn() });
    });

    const cuerpo = (overrides = {}) => ({
        entity_id: 3,
        currency: "ars",
        amount: "800",
        name: "  Remanente Visa  ",
        ...overrides,
    });

    describe("setPartial", () => {
        it("guarda lo pagado y el nombre del remanente", async () => {
            settlementRepository.getPartials.mockResolvedValue([PARCIAL]);

            const result = await service.setPartial(USER, cuerpo());

            expect(settlementRepository.getPartialCandidates).toHaveBeenCalledWith(SESSION.id, 3, "ARS");
            expect(settlementRepository.upsertPartial).toHaveBeenCalledWith(SESSION.id, {
                entityId: 3,
                currency: "ARS",
                paidAmount: 800,
                remainderName: "Remanente Visa",
            });
            expect(result.partials).toEqual([
                { entity_id: 3, currency: "ARS", paid_amount: 800, remainder_name: "Remanente Visa" },
            ]);
        });

        it("marca los egresos de la entidad que faltan, con el monto estimado en los variables", async () => {
            settlementRepository.getPartialUnmarked.mockResolvedValue([
                { purchase_id: 12, variable_amount: false, estimate: "250" },
                { purchase_id: 13, variable_amount: true, estimate: "120.555" },
                { purchase_id: 14, variable_amount: false, estimate: "90" },
            ]);
            gastosService.errorDeMarcado.mockResolvedValue(new Map([[14, ErrorCode.EXPENSE_ALREADY_PAID]]));

            await service.setPartial(USER, cuerpo());

            const estimados = new Map([[13, 120.56]]);
            expect(gastosService.errorDeMarcado).toHaveBeenCalledWith([12, 13, 14], USER, estimados);
            expect(settlementRepository.upsertItems).toHaveBeenCalledWith(SESSION.id, [12, 13], estimados);
            expect(settlementRepository.getPartialCandidates).toHaveBeenCalledWith(SESSION.id, 3, "ARS");
        });

        it("sin monto quita el pago parcial y no marca nada", async () => {
            await service.setPartial(USER, cuerpo({ amount: null, name: undefined }));

            expect(settlementRepository.removePartial).toHaveBeenCalledWith(SESSION.id, 3, "ARS");
            expect(settlementRepository.upsertPartial).not.toHaveBeenCalled();
            expect(settlementRepository.getPartialUnmarked).not.toHaveBeenCalled();
        });

        it("rechaza un monto igual o mayor al total marcado", async () => {
            await expect(service.setPartial(USER, cuerpo({ amount: 1000 }))).rejects.toMatchObject({
                code: ErrorCode.PARTIAL_PAYMENT_NOT_LESS,
                details: { field: "amount", total: 1000 },
            });
            expect(settlementRepository.upsertPartial).not.toHaveBeenCalled();
        });

        it("rechaza una entidad sin gastos para pagar en esa moneda", async () => {
            settlementRepository.getPartialCandidates.mockResolvedValue([]);

            await expect(service.setPartial(USER, cuerpo())).rejects.toMatchObject({
                code: ErrorCode.PARTIAL_PAYMENT_NOTHING_TO_PAY,
            });
        });

        it("no se permite con gastos compartidos en la entidad", async () => {
            settlementRepository.getPartialCandidates.mockResolvedValue([{ purchase_id: 10, amount: "600", shared: true }]);

            await expect(service.setPartial(USER, cuerpo())).rejects.toMatchObject({ code: ErrorCode.PARTIAL_PAYMENT_SHARED });
        });

        it("no se permite en una entidad vinculada", async () => {
            settlementRepository.getOwnedEntity.mockResolvedValue({ ...ENTIDAD, linked_user_id: 8 });

            await expect(service.setPartial(USER, cuerpo())).rejects.toMatchObject({ code: ErrorCode.PARTIAL_PAYMENT_SHARED });
            expect(settlementRepository.getPartialCandidates).not.toHaveBeenCalled();
        });

        it("rechaza una entidad ajena", async () => {
            settlementRepository.getOwnedEntity.mockResolvedValue(null);

            await expect(service.setPartial(USER, cuerpo())).rejects.toMatchObject({ code: ErrorCode.ENTITY_NOT_FOUND });
        });

        it("exige el nombre del remanente", async () => {
            await expect(service.setPartial(USER, cuerpo({ name: "  " }))).rejects.toMatchObject({
                code: ErrorCode.VALIDATION_ERROR,
                details: { field: "name" },
            });
            expect(settlementRepository.getOpenSession).not.toHaveBeenCalled();
        });

        it("exige una sesión abierta", async () => {
            settlementRepository.getOpenSession.mockResolvedValue(null);

            await expect(service.setPartial(USER, cuerpo())).rejects.toMatchObject({ code: ErrorCode.SETTLEMENT_REQUIRED });
        });
    });

    describe("finishSession", () => {
        it("paga las cuotas completas y crea el remanente con la referencia a la sesión", async () => {
            settlementRepository.getPartials.mockResolvedValue([PARCIAL]);

            const snapshot = await service.finishSession(USER);

            expect(gastosService.crearRemanente).toHaveBeenCalledWith({
                entityId: 3,
                name: "Remanente Visa",
                amount: 200,
                currency: "ARS",
                sessionId: SESSION.id,
            });
            expect(snapshot.partials).toEqual([
                {
                    entity_id: 3,
                    entity_name: "Visa",
                    currency: "ARS",
                    total_amount: 1000,
                    paid_amount: 800,
                    remainder_amount: 200,
                    remainder_purchase_id: 99,
                    remainder_name: "Remanente Visa",
                },
            ]);
            expect(snapshot.totals.byCurrency.ARS).toMatchObject({ egreso: 1000, remanente: 200 });
            expect(snapshot.items.map((it) => it.amount_per_quota)).toEqual([600, 400]);
        });

        it("sin pagos parciales el remanente es 0", async () => {
            const snapshot = await service.finishSession(USER);

            expect(gastosService.crearRemanente).not.toHaveBeenCalled();
            expect(snapshot.partials).toEqual([]);
            expect(snapshot.totals.byCurrency.ARS.remanente).toBe(0);
        });

        it("no crea remanente si después de desmarcar lo pagado cubre el total", async () => {
            settlementRepository.getPartials.mockResolvedValue([{ ...PARCIAL, paid_amount: "600" }]);
            settlementRepository.getSnapshotSourceItems.mockResolvedValue([fuente()]);

            const snapshot = await service.finishSession(USER);

            expect(gastosService.crearRemanente).not.toHaveBeenCalled();
            expect(snapshot.partials).toEqual([]);
        });

        it("no cuenta los gastos descartados al pagar ni los de otra moneda", async () => {
            settlementRepository.getPartials.mockResolvedValue([{ ...PARCIAL, paid_amount: "500" }]);
            settlementRepository.getSnapshotSourceItems.mockResolvedValue([
                fuente(),
                fuente({ purchase_id: 11, amount_per_quota: "400" }),
                fuente({ purchase_id: 12, amount_per_quota: "30", currency_type: "USD" }),
            ]);
            gastosService.effectSettlementBatch.mockResolvedValue({
                kept: [10, 12],
                discarded: [11],
                payments: { 10: { movement_id: 70, shared: false }, 12: { movement_id: 72, shared: false } },
            });

            await service.finishSession(USER);

            expect(gastosService.crearRemanente).toHaveBeenCalledWith(expect.objectContaining({ amount: 100 }));
        });

        it("no termina la sesión si un gasto de la entidad quedó compartido", async () => {
            settlementRepository.getPartials.mockResolvedValue([PARCIAL]);
            gastosService.effectSettlementBatch.mockResolvedValue({
                kept: [10, 11],
                discarded: [],
                payments: { 10: { movement_id: 70, shared: true }, 11: { movement_id: 71, shared: false } },
            });

            await expect(service.finishSession(USER)).rejects.toMatchObject({ code: ErrorCode.PARTIAL_PAYMENT_SHARED });
            expect(gastosService.crearRemanente).not.toHaveBeenCalled();
            expect(settlementRepository.insertSnapshot).not.toHaveBeenCalled();
        });
    });
});

describe("SettlementService: historial según el plan", () => {
    const desde = new Date("2026-09-15T00:00:00Z");
    let settlementRepository;
    let service;

    beforeEach(() => {
        settlementRepository = {
            listSnapshots: vi.fn(async () => []),
            listSnapshotsForCharts: vi.fn(async () => []),
            getSnapshot: vi.fn(),
        };
        service = new SettlementService({
            settlementRepository,
            gastosService: {},
            planesService: { inicioDelHistorial: vi.fn(async () => desde) },
            runInTransaction: (fn) => fn(),
        });
    });

    it("el listado del plan Gratis empieza en el inicio de su historial", async () => {
        await service.listSnapshots(USER, { from: "2026-01-01T00:00:00Z" });

        expect(settlementRepository.listSnapshots).toHaveBeenCalledWith(USER, expect.objectContaining({ from: desde }));
    });

    it("respeta un filtro posterior al inicio del historial", async () => {
        const from = new Date("2026-11-01T00:00:00Z");
        await service.listSnapshots(USER, { from });

        expect(settlementRepository.listSnapshots).toHaveBeenCalledWith(USER, expect.objectContaining({ from }));
    });

    it("el historial para gráficos también se corta", async () => {
        await service.getChartHistory(USER);

        expect(settlementRepository.listSnapshotsForCharts).toHaveBeenCalledWith(USER, expect.objectContaining({ since: desde }));
    });

    it("un cierre anterior al inicio del historial se rechaza", async () => {
        settlementRepository.getSnapshot.mockResolvedValue({ id: 1, finished_at: "2026-06-01T00:00:00Z" });

        await expect(service.getSnapshot(USER, 1)).rejects.toMatchObject({ code: ErrorCode.PLAN_HISTORY_LIMIT });
    });
});
