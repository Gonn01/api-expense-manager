import { describe, it, expect, vi, beforeEach } from "vitest";
import { ErrorCode } from "../utils/errors.js";

vi.mock("../utils/pusher.js", () => ({ triggerCompartidos: vi.fn() }));
vi.mock("../db.js", () => ({ withTransaction: (fn) => fn(), bestEffort: (fn) => fn() }));

const { CompartidosService } = await import("../services/compartidos.service.js");

const RECEPTOR = 1;
const EMISOR = 2;
const GASTO = { id: 30, name: "Cena", status: "PENDING_APPROVAL", receiver_user_id: RECEPTOR, shared_from_id: 20 };

describe("CompartidosService.aprobar: vínculo con el emisor", () => {
    let gastosRepository;
    let entidadesFinancierasRepository;
    let movementsRepository;
    let service;

    const entidad = (linked_user_id) => [{ id: 7, user_id: RECEPTOR, linked_user_id }];

    beforeEach(() => {
        gastosRepository = {
            getById: vi.fn(async () => [GASTO]),
            lockPurchases: vi.fn(),
            getEntityOwnerByPurchaseId: vi.fn(async () => [{ user_id: EMISOR }]),
            aprobarGasto: vi.fn(async () => [{ ...GASTO, financial_entity_id: 7 }]),
            getCopyNotificationData: vi.fn(async () => []),
            updateStatus: vi.fn(),
            getUserName: vi.fn(async () => [{ name: "Juan" }]),
        };
        entidadesFinancierasRepository = {
            lockEntities: vi.fn().mockResolvedValue([]),
            lockLinksOf: vi.fn().mockResolvedValue([]),
            create: vi.fn(async () => [{ id: 9 }]),
            getById: vi.fn(async () => entidad(null)),
            findByLinkedUser: vi.fn(async () => []),
            vincularUsuario: vi.fn(),
        };
        movementsRepository = { createEntidadLog: vi.fn(), createGastoLog: vi.fn(), createGastoLogs: vi.fn() };
        service = new CompartidosService({
            gastosRepository,
            entidadesFinancierasRepository,
            movementsRepository,
            runInTransaction: (fn) => fn(),
        });
    });

    it("al aprobar deja la línea en el historial de los dos gastos", async () => {
        await service.aprobar(GASTO.id, RECEPTOR, 7, null);

        expect(movementsRepository.createGastoLogs).toHaveBeenCalledWith([
            { gastoId: GASTO.id, movementType: "SHARED_APPROVED", createdByUserId: RECEPTOR },
            { gastoId: GASTO.shared_from_id, movementType: "SHARED_APPROVED", createdByUserId: RECEPTOR },
        ]);
    });

    it("vincula al emisor una entidad existente sin vínculo", async () => {
        await service.aprobar(GASTO.id, RECEPTOR, 7, null);

        expect(entidadesFinancierasRepository.vincularUsuario).toHaveBeenCalledWith(7, RECEPTOR, EMISOR);
        expect(movementsRepository.createEntidadLog).toHaveBeenCalledWith(7, "LINK", expect.stringContaining("Juan"));
    });

    it("no toca una entidad ya vinculada", async () => {
        entidadesFinancierasRepository.getById.mockResolvedValue(entidad(EMISOR));

        await service.aprobar(GASTO.id, RECEPTOR, 7, null);

        expect(entidadesFinancierasRepository.vincularUsuario).not.toHaveBeenCalled();
    });

    it("no vincula si otra entidad ya está vinculada al emisor", async () => {
        entidadesFinancierasRepository.findByLinkedUser.mockResolvedValue([{ id: 8, name: "Juan" }]);

        await service.aprobar(GASTO.id, RECEPTOR, 7, null);

        expect(entidadesFinancierasRepository.vincularUsuario).not.toHaveBeenCalled();
    });

    it("al aprobar no escribe otro CREATION en el historial del gasto", async () => {
        await service.aprobar(GASTO.id, RECEPTOR, 7, null);

        expect(movementsRepository.createGastoLog).not.toHaveBeenCalledWith(expect.anything(), "CREATION");
    });

    it("al aprobar registra PURCHASE_CREATED en la entidad del receptor y activa el original", async () => {
        await service.aprobar(GASTO.id, RECEPTOR, 7, null);

        expect(movementsRepository.createEntidadLog).toHaveBeenCalledWith(
            7,
            "PURCHASE_CREATED",
            expect.stringContaining(GASTO.name),
        );
        expect(gastosRepository.updateStatus).toHaveBeenCalledWith(GASTO.shared_from_id, "ACTIVE");
    });

    it("vincula la entidad nueva una sola vez", async () => {
        entidadesFinancierasRepository.getById.mockResolvedValue([{ id: 9, user_id: RECEPTOR, linked_user_id: EMISOR }]);

        await service.aprobar(GASTO.id, RECEPTOR, null, "Juan");

        expect(entidadesFinancierasRepository.vincularUsuario).toHaveBeenCalledTimes(1);
        expect(entidadesFinancierasRepository.vincularUsuario).toHaveBeenCalledWith(9, RECEPTOR, EMISOR);
    });

    it("con entidad nueva registra creación, vinculación y gasto en ese orden", async () => {
        entidadesFinancierasRepository.getById.mockResolvedValue([{ id: 9, user_id: RECEPTOR, linked_user_id: EMISOR }]);

        await service.aprobar(GASTO.id, RECEPTOR, null, "Juan");

        expect(movementsRepository.createEntidadLog.mock.calls.map(([id, type]) => [id, type])).toEqual([
            [9, "CREATION"],
            [9, "LINK"],
            [9, "PURCHASE_CREATED"],
        ]);
    });
});

describe("CompartidosService.rechazar", () => {
    let gastosRepository;
    let movementsRepository;
    let service;

    beforeEach(async () => {
        const { triggerCompartidos } = await import("../utils/pusher.js");
        triggerCompartidos.mockClear();
        gastosRepository = {
            getById: vi.fn(async () => [GASTO]),
            lockPurchases: vi.fn(),
            getCopyNotificationData: vi.fn(async () => [
                { sender_user_id: EMISOR, sender_entity_id: 5, receiver_name: "Ana", gasto_name: "Cena" },
            ]),
            updateStatus: vi.fn(async (id, status) => [{ id, status }]),
            updateStatusIfPendingApproval: vi.fn(async (id, status) => [{ id, status }]),
        };
        movementsRepository = {
            createGastoLogs: vi.fn(),
            getPendingPaymentsByPurchases: vi.fn(async () => []),
            closePendingPayments: vi.fn(async (ids, type) => ids.map((id) => ({ id, movement_type: type }))),
        };
        service = new CompartidosService({
            gastosRepository,
            entidadesFinancierasRepository: {},
            movementsRepository,
            runInTransaction: (fn) => fn(),
        });
    });

    it("deja como rechazados los pagos pendientes que el emisor registró antes de la aprobación", async () => {
        movementsRepository.getPendingPaymentsByPurchases.mockResolvedValue([{ id: 501 }, { id: 502 }]);

        await service.rechazar(GASTO.id, RECEPTOR);

        expect(movementsRepository.getPendingPaymentsByPurchases).toHaveBeenCalledWith([GASTO.shared_from_id]);
        expect(movementsRepository.closePendingPayments).toHaveBeenCalledWith([501, 502], "PAYMENT_REJECTED");
    });

    it("rechaza las dos copias y le avisa al emisor quién rechazó qué gasto", async () => {
        const { triggerCompartidos } = await import("../utils/pusher.js");

        const updated = await service.rechazar(GASTO.id, RECEPTOR);

        expect(updated).toEqual({ id: GASTO.id, status: "REJECTED" });
        expect(gastosRepository.updateStatus).toHaveBeenCalledWith(GASTO.shared_from_id, "REJECTED");
        expect(movementsRepository.createGastoLogs).toHaveBeenCalledWith([
            { gastoId: GASTO.id, movementType: "SHARED_REJECTED", createdByUserId: RECEPTOR },
            { gastoId: GASTO.shared_from_id, movementType: "SHARED_REJECTED", createdByUserId: RECEPTOR },
        ]);
        expect(triggerCompartidos).toHaveBeenCalledWith(EMISOR, "compartido.rechazado", {
            gastoId: GASTO.id,
            entityId: 5,
            receiverName: "Ana",
            gastoName: "Cena",
        });
    });

    it("bloquea las dos copias y valida el estado después del bloqueo", async () => {
        gastosRepository.getById
            .mockResolvedValueOnce([GASTO])
            .mockResolvedValueOnce([{ ...GASTO, status: "ACTIVE" }]);

        await expect(service.rechazar(GASTO.id, RECEPTOR)).rejects.toMatchObject({
            code: ErrorCode.EXPENSE_NOT_PENDING_APPROVAL,
        });

        expect(gastosRepository.lockPurchases).toHaveBeenCalledWith([GASTO.id, GASTO.shared_from_id]);
        expect(gastosRepository.updateStatusIfPendingApproval).not.toHaveBeenCalled();
    });

    it("no registra nada si la escritura condicional no encuentra el gasto pendiente", async () => {
        gastosRepository.updateStatusIfPendingApproval.mockResolvedValue([]);

        await expect(service.rechazar(GASTO.id, RECEPTOR)).rejects.toMatchObject({
            code: ErrorCode.EXPENSE_NOT_PENDING_APPROVAL,
        });

        expect(gastosRepository.updateStatus).not.toHaveBeenCalled();
        expect(movementsRepository.createGastoLogs).not.toHaveBeenCalled();
    });

    it("no notifica si el gasto original ya no existe", async () => {
        const { triggerCompartidos } = await import("../utils/pusher.js");
        gastosRepository.getCopyNotificationData.mockResolvedValue([]);

        await service.rechazar(GASTO.id, RECEPTOR);

        expect(triggerCompartidos).not.toHaveBeenCalled();
    });
});

describe("CompartidosService: gasto rechazado del emisor", () => {
    const ORIGINAL = { id: 20, name: "Cena", status: "REJECTED", financial_entity_id: 5 };
    const COPIA = { id: 30, status: "REJECTED", receiver_user_id: RECEPTOR, shared_from_id: 20 };

    let gastosRepository;
    let entidadesFinancierasRepository;
    let movementsRepository;
    let settlementRepository;
    let service;
    let triggerCompartidos;

    const conOriginal = (original) => {
        gastosRepository.getById.mockImplementation(async (id) => {
            if (String(id) === String(original.id)) return [original];
            return [];
        });
    };

    beforeEach(async () => {
        ({ triggerCompartidos } = await import("../utils/pusher.js"));
        triggerCompartidos.mockClear();
        gastosRepository = {
            getById: vi.fn(),
            getSharedCopyByOriginalId: vi.fn(async () => [COPIA]),
            lockPurchases: vi.fn(),
            updateStatus: vi.fn(async (id, status) => [{ id, status }]),
            delete: vi.fn(async (id) => [{ id }]),
            getUserName: vi.fn(async () => [{ name: "Beto" }]),
        };
        conOriginal(ORIGINAL);
        entidadesFinancierasRepository = {
            lockEntities: vi.fn().mockResolvedValue([]),
            lockLinksOf: vi.fn().mockResolvedValue([]),
            getById: vi.fn(async () => [{ id: 5, user_id: EMISOR, linked_user_id: RECEPTOR }]),
        };
        movementsRepository = { createGastoLog: vi.fn(), createGastoLogs: vi.fn(), createEntidadLog: vi.fn() };
        settlementRepository = {
            getOpenSession: vi.fn(async () => ({ id: 77 })),
            removeItems: vi.fn(),
        };
        service = new CompartidosService({
            gastosRepository,
            entidadesFinancierasRepository,
            movementsRepository,
            settlementRepository,
            runInTransaction: (fn) => fn(),
        });
    });

    describe("reintentar", () => {
        it("vuelve a pendiente y le avisa al receptor si el vínculo sigue", async () => {
            await service.reintentar(ORIGINAL.id, EMISOR);

            expect(gastosRepository.updateStatus).toHaveBeenCalledWith(COPIA.id, "PENDING_APPROVAL");
            expect(gastosRepository.updateStatus).toHaveBeenCalledWith(ORIGINAL.id, "PENDING_APPROVAL");
            expect(movementsRepository.createGastoLogs).toHaveBeenCalledWith([
                { gastoId: ORIGINAL.id, movementType: "SHARED_RETRIED", createdByUserId: EMISOR },
                { gastoId: COPIA.id, movementType: "SHARED_RETRIED", createdByUserId: EMISOR },
            ]);
            expect(triggerCompartidos).toHaveBeenCalledWith(RECEPTOR, "compartido.nuevo", { gastoId: ORIGINAL.id });
        });

        it.each([null, 99])("no reenvía si la entidad quedó vinculada a %s", async (linked_user_id) => {
            entidadesFinancierasRepository.getById.mockResolvedValue([{ id: 5, linked_user_id }]);

            await expect(service.reintentar(ORIGINAL.id, EMISOR)).rejects.toMatchObject({
                code: ErrorCode.SHARED_EXPENSE_UNLINKED,
            });
            expect(gastosRepository.updateStatus).not.toHaveBeenCalled();
            expect(triggerCompartidos).not.toHaveBeenCalled();
        });
    });

    describe("descartar", () => {
        it("da de baja solo el original y les avisa a las dos partes", async () => {
            const result = await service.descartar(ORIGINAL.id, EMISOR);

            expect(gastosRepository.delete).toHaveBeenCalledTimes(1);
            expect(gastosRepository.delete).toHaveBeenCalledWith(ORIGINAL.id);
            expect(settlementRepository.removeItems).not.toHaveBeenCalled();
            expect(movementsRepository.createGastoLog).toHaveBeenCalledWith(ORIGINAL.id, "DELETE");
            expect(triggerCompartidos).toHaveBeenCalledWith(RECEPTOR, "compartido.descartado", {
                gastoId: COPIA.id,
                actorId: EMISOR,
                actorName: "Beto",
            });
            expect(triggerCompartidos).toHaveBeenCalledWith(EMISOR, "compartido.descartado", {
                gastoId: ORIGINAL.id,
                actorId: EMISOR,
                actorName: "Beto",
            });
            expect(result).toEqual({ id: ORIGINAL.id });
        });

        it("no descarta un gasto que no está rechazado", async () => {
            gastosRepository.getSharedCopyByOriginalId.mockResolvedValue([{ ...COPIA, status: "PENDING_APPROVAL" }]);

            await expect(service.descartar(ORIGINAL.id, EMISOR)).rejects.toMatchObject({
                code: ErrorCode.SHARED_EXPENSE_NOT_REJECTED,
            });
            expect(gastosRepository.delete).not.toHaveBeenCalled();
        });

        it("no deja descartar a quien no es dueño de la entidad", async () => {
            entidadesFinancierasRepository.getById.mockResolvedValue([]);

            await expect(service.descartar(ORIGINAL.id, RECEPTOR)).rejects.toMatchObject({ code: ErrorCode.NOT_AUTHORIZED });
            expect(gastosRepository.delete).not.toHaveBeenCalled();
        });
    });
});
