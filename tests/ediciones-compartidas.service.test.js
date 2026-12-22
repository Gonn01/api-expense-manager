import { describe, it, expect, vi, beforeEach } from "vitest";
import { ErrorCode } from "../utils/errors.js";

vi.mock("../utils/pusher.js", () => ({ triggerCompartidos: vi.fn() }));
vi.mock("../db.js", () => ({ withTransaction: (fn) => fn(), afterCommitInOrder: (fn) => fn() }));

const { EdicionesCompartidasService } = await import(
    "../services/ediciones-compartidas.service.js"
);
const { normalizarCambios } = await import("../utils/ediciones-compartidas.js");
const { PausaGastosService } = await import("../services/pausa-gastos.service.js");
const { triggerCompartidos } = await import("../utils/pusher.js");
const { PusherEvent } = await import("../utils/enums.js");

const EMISOR = 1;
const RECEPTOR = 2;
const base = {
    name: "Cena",
    amount: 1000,
    currency_type: "ARS",
    type: "EGRESO",
    fixed_expense: false,
    number_of_quotas: 2,
    payed_quotas: 0,
    pending_quotas: 0,
    status: "ACTIVE",
    financial_entity_id: 7,
};
const GASTO = { ...base, id: 10 };
const COPIA = { ...base, id: 20, shared_from_id: 10, financial_entity_id: 8 };
const PENDIENTE = {
    id: 5,
    purchase_id: 10,
    sibling_purchase_id: 20,
    requested_by_user_id: EMISOR,
    counterparty_user_id: RECEPTOR,
    changes: { amount: 1500 },
    status: "PENDING",
};

describe("EdicionesCompartidasService", () => {
    let edicionesRepository;
    let gastosRepository;
    let movementsRepository;
    let service;

    beforeEach(() => {
        vi.clearAllMocks();
        edicionesRepository = {
            getById: vi.fn(async () => [PENDIENTE]),
            getPendingByPurchase: vi.fn(async () => []),
            create: vi.fn(async ({ changes }) => [{ ...PENDIENTE, changes }]),
            resolve: vi.fn(async (id, status) => [{ ...PENDIENTE, status }]),
            getPendingForUser: vi.fn(async () => []),
        };
        gastosRepository = {
            getByIdsWithOwner: vi.fn(async () => [{ ...GASTO, owned: true }]),
            getSharedSibling: vi.fn(async () => [{ sibling_id: 20, counterparty_user_id: RECEPTOR }]),
            lockPurchases: vi.fn(),
            getById: vi.fn(async (id) => [Number(id) === 10 ? GASTO : COPIA]),
            update: vi.fn(async (id) => [{ id }]),
            getUserName: vi.fn(async () => [{ name: "Ana" }]),
        };
        movementsRepository = { createGastoLog: vi.fn(), createEntidadLog: vi.fn() };
        service = new EdicionesCompartidasService({
            edicionesRepository,
            gastosRepository,
            movementsRepository,
            pausaGastosService: new PausaGastosService({ gastosRepository, movementsRepository }),
            runInTransaction: (fn) => fn(),
        });
    });

    it("normalizarCambios devuelve solo lo que cambia", () => {
        expect(normalizarCambios({ amount: 1000, number_of_quotas: 3 }, GASTO)).toEqual({ number_of_quotas: 3 });
    });

    it("solicitar no modifica el gasto, registra en ambos y avisa a la otra persona", async () => {
        await service.solicitar(10, EMISOR, { amount: 1500 });

        expect(gastosRepository.update).not.toHaveBeenCalled();
        expect(movementsRepository.createGastoLog).toHaveBeenCalledTimes(2);
        expect(triggerCompartidos).toHaveBeenCalledWith(
            RECEPTOR,
            PusherEvent.EDICION_SOLICITADA,
            expect.objectContaining({ purchaseId: 20 }),
        );
    });

    it("no permite dos solicitudes pendientes", async () => {
        edicionesRepository.getPendingByPurchase.mockResolvedValue([PENDIENTE]);

        await expect(service.solicitar(10, EMISOR, { amount: 1500 })).rejects.toMatchObject({
            code: ErrorCode.EDIT_ALREADY_REQUESTED,
        });
    });

    it("rechaza una solicitud sin cambios", async () => {
        await expect(service.solicitar(10, EMISOR, { amount: 1000 })).rejects.toMatchObject({
            code: ErrorCode.EDIT_WITHOUT_CHANGES,
        });
    });

    it("no permite cambiar la moneda si la copia ya tiene pagos", async () => {
        gastosRepository.getById.mockImplementation(async (id) => [
            Number(id) === 10 ? GASTO : { ...COPIA, payed_quotas: 1 },
        ]);

        await expect(service.solicitar(10, EMISOR, { currency_type: "USD" })).rejects.toMatchObject({
            code: ErrorCode.EXPENSE_FIELD_NOT_EDITABLE,
        });
    });

    it("al aprobar aplica el cambio a los dos gastos conservando la entidad de cada uno", async () => {
        await service.aprobar(5, RECEPTOR);

        expect(gastosRepository.update).toHaveBeenCalledWith(
            10,
            expect.objectContaining({ amount: 1500, financial_entity_id: 7 }),
        );
        expect(gastosRepository.update).toHaveBeenCalledWith(
            20,
            expect.objectContaining({ amount: 1500, financial_entity_id: 8 }),
        );
        expect(edicionesRepository.resolve).toHaveBeenCalledWith(5, "APPROVED", RECEPTOR);
    });

    it("al aprobar un cambio de tipo deja a cada parte con el tipo opuesto", async () => {
        edicionesRepository.getById.mockResolvedValue([{ ...PENDIENTE, changes: { type: "INGRESO" } }]);
        gastosRepository.getById.mockImplementation(async (id) => [
            Number(id) === 10 ? GASTO : { ...COPIA, type: "INGRESO" },
        ]);

        await service.aprobar(5, RECEPTOR);

        expect(gastosRepository.update).toHaveBeenCalledWith(10, expect.objectContaining({ type: "INGRESO" }));
        expect(gastosRepository.update).toHaveBeenCalledWith(20, expect.objectContaining({ type: "EGRESO" }));
        expect(movementsRepository.createGastoLog).toHaveBeenCalledWith(
            20, "EDIT_APPROVED", null, null, RECEPTOR, "Tipo: Ingreso → Egreso",
        );
    });

    it("muestra el cambio de tipo desde el punto de vista de quien debe aprobarlo", async () => {
        edicionesRepository.getPendingForUser.mockResolvedValue([
            { ...PENDIENTE, requested_by_user_id: EMISOR, changes: { type: "INGRESO" } },
        ]);

        const { porConfirmar } = await service.listar(RECEPTOR);

        expect(porConfirmar[0].changes).toEqual({ type: "EGRESO" });
    });

    it("pide el cambio de nombre sin modificar el gasto", async () => {
        const result = await service.solicitar(10, EMISOR, { name: "  Almuerzo  " });

        expect(result.changes).toEqual({ name: "Almuerzo" });
        expect(gastosRepository.update).not.toHaveBeenCalled();
        expect(movementsRepository.createGastoLog).toHaveBeenCalledWith(
            10,
            "EDIT_REQUESTED",
            null,
            null,
            EMISOR,
            'Nombre: "Cena" → "Almuerzo"',
        );
    });

    it("rechaza un nombre vacío y no cuenta espacios como cambio", async () => {
        await expect(service.solicitar(10, EMISOR, { name: "   " })).rejects.toMatchObject({
            code: ErrorCode.VALIDATION_ERROR,
        });
        await expect(service.solicitar(10, EMISOR, { name: " Cena " })).rejects.toMatchObject({
            code: ErrorCode.EDIT_WITHOUT_CHANGES,
        });
    });

    it("al aprobar un nombre lo aplica a los dos y lo registra en cada entidad", async () => {
        edicionesRepository.getById.mockResolvedValue([{ ...PENDIENTE, changes: { name: "Almuerzo" } }]);

        await service.aprobar(5, RECEPTOR);

        expect(gastosRepository.update).toHaveBeenCalledWith(10, expect.objectContaining({ name: "Almuerzo" }));
        expect(gastosRepository.update).toHaveBeenCalledWith(20, expect.objectContaining({ name: "Almuerzo" }));
        for (const entidad of [7, 8]) {
            expect(movementsRepository.createEntidadLog).toHaveBeenCalledWith(
                entidad,
                "EDITED",
                'Gasto renombrado: "Cena" → "Almuerzo"',
            );
        }
    });

    it("quien pidió la edición no puede aprobarla, pero sí cancelarla", async () => {
        await expect(service.aprobar(5, EMISOR)).rejects.toMatchObject({ code: ErrorCode.NOT_AUTHORIZED });

        await service.cancelar(5, EMISOR);

        expect(edicionesRepository.resolve).toHaveBeenCalledWith(5, "CANCELLED", EMISOR);
    });

    it("al rechazar no modifica ningún gasto", async () => {
        await service.rechazar(5, RECEPTOR);

        expect(gastosRepository.update).not.toHaveBeenCalled();
        expect(edicionesRepository.resolve).toHaveBeenCalledWith(5, "REJECTED", RECEPTOR);
    });

    describe("pausa compartida", () => {
        const PAUSADO = { deleted: true, is_paused: true };

        beforeEach(() => {
            gastosRepository.pause = vi.fn(async (id) => [{ id }]);
            gastosRepository.resume = vi.fn(async (id) => [{ id }]);
            movementsRepository.getPendingReversalIds = vi.fn(async () => []);
            service.pausaGastosService.settlementRepository = { removeFromOpenSessions: vi.fn(async () => []) };
        });

        it("pedir la pausa no pausa nada y avisa a la otra persona", async () => {
            const request = await service.solicitarPausa(10, EMISOR, true);

            expect(request.changes).toEqual({ paused: true });
            expect(gastosRepository.pause).not.toHaveBeenCalled();
            expect(movementsRepository.createGastoLog).toHaveBeenCalledWith(
                10, "EDIT_REQUESTED", null, null, EMISOR, "Pausar el gasto",
            );
            expect(triggerCompartidos).toHaveBeenCalledWith(
                RECEPTOR,
                PusherEvent.EDICION_SOLICITADA,
                expect.objectContaining({ purchaseId: 20, paused: true }),
            );
        });

        it("no pide la pausa si la otra persona todavía no aceptó el gasto", async () => {
            gastosRepository.getById.mockImplementation(async (id) => [
                Number(id) === 10 ? GASTO : { ...COPIA, status: "PENDING_APPROVAL" },
            ]);

            await expect(service.solicitarPausa(10, EMISOR, true)).rejects.toMatchObject({
                code: ErrorCode.SHARED_EXPENSE_NOT_PAUSABLE,
            });
        });

        it("no pide la pausa con pagos por confirmar en cualquiera de los dos lados", async () => {
            gastosRepository.getById.mockImplementation(async (id) => [
                Number(id) === 10 ? GASTO : { ...COPIA, pending_quotas: 1 },
            ]);

            await expect(service.solicitarPausa(10, EMISOR, true)).rejects.toMatchObject({
                code: ErrorCode.EXPENSE_PAYMENTS_IN_PROGRESS,
            });
        });

        it("al aprobar la pausa pausa los dos gastos y les quita la postergación", async () => {
            edicionesRepository.getById.mockResolvedValue([{ ...PENDIENTE, changes: { paused: true } }]);
            gastosRepository.getById.mockImplementation(async (id) => [
                Number(id) === 10 ? { ...GASTO, is_postponed: true } : COPIA,
            ]);

            await service.aprobar(5, RECEPTOR);

            expect(gastosRepository.getById).toHaveBeenCalledWith(10, { includePaused: false });
            expect(gastosRepository.pause).toHaveBeenCalledWith(10);
            expect(gastosRepository.pause).toHaveBeenCalledWith(20);
            expect(gastosRepository.update).not.toHaveBeenCalled();
            expect(service.pausaGastosService.settlementRepository.removeFromOpenSessions).toHaveBeenCalledWith([10]);
            expect(service.pausaGastosService.settlementRepository.removeFromOpenSessions).toHaveBeenCalledWith([20]);
            expect(movementsRepository.createGastoLog).toHaveBeenCalledWith(10, "UNPOSTPONED", null, null, RECEPTOR);
            expect(edicionesRepository.resolve).toHaveBeenCalledWith(5, "APPROVED", RECEPTOR);
            expect(triggerCompartidos).toHaveBeenCalledWith(
                EMISOR,
                PusherEvent.EDICION_APROBADA,
                expect.objectContaining({ purchaseId: 10, paused: true }),
            );
        });

        it("al aprobar la reanudación reanuda los dos gastos", async () => {
            edicionesRepository.getById.mockResolvedValue([{ ...PENDIENTE, changes: { paused: false } }]);
            gastosRepository.getById.mockImplementation(async (id) => [
                Number(id) === 10 ? { ...GASTO, ...PAUSADO } : { ...COPIA, ...PAUSADO },
            ]);

            await service.aprobar(5, RECEPTOR);

            expect(gastosRepository.resume).toHaveBeenCalledWith(10);
            expect(gastosRepository.resume).toHaveBeenCalledWith(20);
        });

        it("no pide reanudar si alguno de los dos no está pausado", async () => {
            gastosRepository.getById.mockImplementation(async (id) => [
                Number(id) === 10 ? { ...GASTO, ...PAUSADO } : COPIA,
            ]);

            await expect(service.solicitarPausa(10, EMISOR, false)).rejects.toMatchObject({
                code: ErrorCode.EXPENSE_NOT_PAUSED,
            });
        });
    });
});
