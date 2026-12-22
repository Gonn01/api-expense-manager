import { describe, it, expect, vi, beforeEach } from "vitest";
import { ErrorCode } from "../utils/errors.js";

vi.mock("../db.js", () => ({ withTransaction: (fn) => fn(), afterCommitInOrder: (fn) => fn() }));
vi.mock("../utils/pusher.js", () => ({ triggerCompartidos: vi.fn() }));

const { EntidadesFinancierasService } = await import("../services/entidades-financieras.service.js");
const { triggerCompartidos } = await import("../utils/pusher.js");

const USER = 1;
const ENTIDAD = 7;

describe("EntidadesFinancierasService: eliminar y restaurar en cascada", () => {
    let entidadesFinancierasRepository;
    let gastosRepository;
    let movementsRepository;
    let settlementRepository;
    let pagosCompartidosService;
    let service;

    beforeEach(() => {
        entidadesFinancierasRepository = {
            lockEntities: vi.fn().mockResolvedValue([]),
            lockLinksOf: vi.fn().mockResolvedValue([]),
            getById: vi.fn(async () => [{ id: ENTIDAD, user_id: USER }]),
            getByIds: vi.fn(async () => [{ id: ENTIDAD, user_id: USER }]),
            deleteMany: vi.fn(async () => [{ id: ENTIDAD }]),
            restaurar: vi.fn(async () => [{ id: ENTIDAD, deleted: false }]),
            findByName: vi.fn(async () => []),
            findByLinkedUser: vi.fn(async () => [{ id: 70 }]),
        };
        vi.mocked(triggerCompartidos).mockClear();
        gastosRepository = {
            getUserName: vi.fn(async () => [{ name: "Ana" }]),
            getIdsByEntidades: vi.fn(async () => [
                { id: 10, financial_entity_id: ENTIDAD },
                { id: 11, financial_entity_id: ENTIDAD },
            ]),
            deleteByEntidades: vi.fn(async () => [{ id: 10 }, { id: 11 }]),
            restoreByEntidad: vi.fn(async () => [{ id: 10 }]),
            detachShares: vi.fn(async () => []),
            getByIds: vi.fn(async (ids) => ids.map((id) => ({ id, financial_entity_id: 500 }))),
        };
        movementsRepository = {
            createGastoLogs: vi.fn(async () => []),
            createEntidadLog: vi.fn(async () => []),
            createEntidadLogs: vi.fn(async () => []),
        };
        settlementRepository = {
            getOpenSession: vi.fn(async () => ({ id: 99 })),
            removeItems: vi.fn(async () => []),
        };
        pagosCompartidosService = { cerrarCompartidos: vi.fn(async () => []) };
        service = new EntidadesFinancierasService({
            entidadesFinancierasRepository,
            gastosRepository,
            movementsRepository,
            settlementRepository,
            pagosCompartidosService,
            runInTransaction: (fn) => fn(),
        });
    });

    it("eliminar la entidad cancela su invitación pendiente", async () => {
        const invitacionesService = { cancelarDeEntidades: vi.fn(async () => []) };
        const conInvitaciones = new EntidadesFinancierasService({
            entidadesFinancierasRepository,
            gastosRepository,
            movementsRepository,
            settlementRepository,
            pagosCompartidosService,
            invitacionesService,
            runInTransaction: (fn) => fn(),
        });

        await conInvitaciones.eliminar(ENTIDAD, USER);

        expect(invitacionesService.cancelarDeEntidades).toHaveBeenCalledWith([ENTIDAD]);
    });

    it("elimina los gastos de la entidad, cierra los compartidos en lote y los quita de la sesión", async () => {
        const result = await service.eliminar(ENTIDAD, USER);

        expect(gastosRepository.deleteByEntidades).toHaveBeenCalledWith([ENTIDAD]);
        expect(pagosCompartidosService.cerrarCompartidos).toHaveBeenCalledTimes(1);
        expect(pagosCompartidosService.cerrarCompartidos).toHaveBeenCalledWith([10, 11], USER, { notificar: false });
        expect(movementsRepository.createGastoLogs).toHaveBeenCalledWith([
            { gastoId: 10, movementType: "DELETE" },
            { gastoId: 11, movementType: "DELETE" },
        ]);
        expect(settlementRepository.removeItems).toHaveBeenCalledWith(99, [10, 11]);
        expect(result).toEqual({ id: ENTIDAD, deleted_purchase_ids: ["10", "11"] });
    });

    it("registra la desvinculación al eliminar una entidad vinculada", async () => {
        entidadesFinancierasRepository.getByIds.mockResolvedValue([
            {
                id: ENTIDAD,
                user_id: USER,
                linked_user_id: 2,
                linked_user_name: "Beto",
                linked_user_email: "beto@test.com",
            },
        ]);

        await service.eliminar(ENTIDAD, USER);

        expect(movementsRepository.createEntidadLogs).toHaveBeenCalledWith([
            { entidadId: ENTIDAD, movementType: "UNLINK", detail: "Desvinculada de Beto (beto@test.com)" },
            { entidadId: ENTIDAD, movementType: "ENTITY_DELETED" },
        ]);
        expect(entidadesFinancierasRepository.findByLinkedUser).toHaveBeenCalledWith(2, USER);
        expect(triggerCompartidos).toHaveBeenCalledTimes(1);
        expect(triggerCompartidos).toHaveBeenCalledWith(2, "entidad.eliminada", {
            actorId: USER,
            actorName: "Ana",
            entityId: 70,
            entityName: null,
            confirmedPayments: 0,
            offerDelete: true,
        });
    });

    it("avisa solo a la persona vinculada, con los pagos que se le confirmaron", async () => {
        entidadesFinancierasRepository.getByIds.mockResolvedValue([{ id: ENTIDAD, user_id: USER, linked_user_id: 2 }]);
        entidadesFinancierasRepository.findByLinkedUser.mockResolvedValue([{ id: 70, name: "Ana" }]);
        pagosCompartidosService.cerrarCompartidos.mockResolvedValue([
            { purchaseId: 10, siblingId: 30, counterpartyUserId: 2, confirmedPayments: 1 },
            { purchaseId: 11, siblingId: 31, counterpartyUserId: 2, confirmedPayments: 2 },
            { purchaseId: 11, siblingId: 40, counterpartyUserId: 3, confirmedPayments: 5 },
        ]);

        await service.eliminar(ENTIDAD, USER);

        expect(triggerCompartidos).toHaveBeenCalledTimes(1);
        expect(triggerCompartidos).toHaveBeenCalledWith(2, "entidad.eliminada", {
            actorId: USER,
            actorName: "Ana",
            entityId: 70,
            entityName: "Ana",
            confirmedPayments: 3,
            offerDelete: true,
        });
    });

    it("no avisa a nadie si la entidad no estaba vinculada", async () => {
        pagosCompartidosService.cerrarCompartidos.mockResolvedValue([
            { purchaseId: 10, siblingId: 40, counterpartyUserId: 3, confirmedPayments: 0 },
        ]);

        await service.eliminar(ENTIDAD, USER);

        expect(triggerCompartidos).not.toHaveBeenCalled();
    });

    it("sin entidad propia que borrar, el aviso solo informa", async () => {
        entidadesFinancierasRepository.getByIds.mockResolvedValue([{ id: ENTIDAD, user_id: USER, linked_user_id: 2 }]);
        entidadesFinancierasRepository.findByLinkedUser.mockResolvedValue([]);

        await service.eliminar(ENTIDAD, USER);

        expect(triggerCompartidos.mock.calls[0][2]).not.toHaveProperty("offerDelete");
    });

    it("al eliminar en respuesta a otro aviso no avisa de vuelta", async () => {
        entidadesFinancierasRepository.getByIds.mockResolvedValue([{ id: ENTIDAD, user_id: USER, linked_user_id: 2 }]);

        await service.eliminar(ENTIDAD, USER, { avisar: false });

        expect(triggerCompartidos).not.toHaveBeenCalled();
        expect(movementsRepository.createEntidadLogs).toHaveBeenCalledWith([
            { entidadId: ENTIDAD, movementType: "UNLINK", detail: expect.any(String) },
            { entidadId: ENTIDAD, movementType: "ENTITY_DELETED" },
        ]);
    });

    it("eliminar no falla si no se puede preparar el aviso", async () => {
        entidadesFinancierasRepository.getByIds.mockResolvedValue([
            { id: ENTIDAD, user_id: USER, linked_user_id: 2 },
        ]);
        gastosRepository.getUserName.mockRejectedValue(new Error("db"));

        await expect(service.eliminar(ENTIDAD, USER)).resolves.toMatchObject({ id: ENTIDAD });
        expect(triggerCompartidos).not.toHaveBeenCalled();
    });

    it("no registra desvinculación si la entidad no estaba vinculada", async () => {
        await service.eliminar(ENTIDAD, USER);

        expect(movementsRepository.createEntidadLogs).toHaveBeenCalledWith([
            { entidadId: ENTIDAD, movementType: "ENTITY_DELETED" },
        ]);
    });

    it("registra la eliminación en el historial de la entidad, después de la desvinculación", async () => {
        entidadesFinancierasRepository.getByIds.mockResolvedValue([
            { id: ENTIDAD, user_id: USER, linked_user_id: 2, linked_user_name: "Beto" },
        ]);

        await service.eliminar(ENTIDAD, USER);

        expect(movementsRepository.createEntidadLogs.mock.calls[0][0].map((log) => log.movementType)).toEqual([
            "UNLINK",
            "ENTITY_DELETED",
        ]);
    });

    it("no toca la sesión si no hay una abierta", async () => {
        settlementRepository.getOpenSession.mockResolvedValue(null);

        await service.eliminar(ENTIDAD, USER);

        expect(settlementRepository.removeItems).not.toHaveBeenCalled();
    });

    it("rechaza una entidad que no existe sin borrar nada", async () => {
        entidadesFinancierasRepository.getByIds.mockResolvedValue([]);

        await expect(service.eliminar(ENTIDAD, USER)).rejects.toMatchObject({ code: ErrorCode.ENTITY_NOT_FOUND });
        expect(gastosRepository.deleteByEntidades).not.toHaveBeenCalled();
        expect(entidadesFinancierasRepository.deleteMany).not.toHaveBeenCalled();
    });

    it("elimina varias entidades en lote y avisa a cada vinculado solo con los pagos de sus gastos", async () => {
        entidadesFinancierasRepository.getByIds.mockResolvedValue([
            { id: ENTIDAD, user_id: USER, linked_user_id: 2 },
            { id: 8, user_id: USER, linked_user_id: 3 },
        ]);
        entidadesFinancierasRepository.deleteMany.mockResolvedValue([{ id: ENTIDAD }, { id: 8 }]);
        gastosRepository.getIdsByEntidades.mockResolvedValue([
            { id: 10, financial_entity_id: ENTIDAD },
            { id: 12, financial_entity_id: 8 },
        ]);
        pagosCompartidosService.cerrarCompartidos.mockResolvedValue([
            { purchaseId: 10, siblingId: 30, counterpartyUserId: 2, confirmedPayments: 1 },
            { purchaseId: 12, siblingId: 32, counterpartyUserId: 3, confirmedPayments: 4 },
        ]);

        const result = await service.eliminarVarias([ENTIDAD, 8], USER);

        expect(entidadesFinancierasRepository.deleteMany).toHaveBeenCalledTimes(1);
        expect(gastosRepository.deleteByEntidades).toHaveBeenCalledWith([ENTIDAD, 8]);
        expect(pagosCompartidosService.cerrarCompartidos).toHaveBeenCalledWith([10, 12], USER, { notificar: false });
        expect(movementsRepository.createEntidadLogs.mock.calls[0][0].map((log) => [log.entidadId, log.movementType])).toEqual([
            [ENTIDAD, "UNLINK"],
            [ENTIDAD, "ENTITY_DELETED"],
            [8, "UNLINK"],
            [8, "ENTITY_DELETED"],
        ]);
        expect(triggerCompartidos.mock.calls.map(([to, , data]) => [to, data.confirmedPayments])).toEqual([
            [2, 1],
            [3, 4],
        ]);
        expect(result).toEqual([
            { id: ENTIDAD, deleted_purchase_ids: ["10"] },
            { id: 8, deleted_purchase_ids: ["12"] },
        ]);
    });

    it("eliminarVarias sin entidades no toca nada", async () => {
        await expect(service.eliminarVarias([], USER)).resolves.toEqual([]);
        expect(entidadesFinancierasRepository.lockEntities).not.toHaveBeenCalled();
    });

    it("al restaurar trae de vuelta solo los gastos que se eliminaron con la entidad", async () => {
        const result = await service.restaurar(ENTIDAD, USER);

        expect(gastosRepository.restoreByEntidad).toHaveBeenCalledWith(ENTIDAD);
        expect(movementsRepository.createGastoLogs).toHaveBeenCalledWith([{ gastoId: 10, movementType: "RESTORE" }]);
        expect(result).toEqual([{ id: ENTIDAD, deleted: false }]);
    });

    it("al restaurar desarma el vínculo compartido de los gastos restaurados y lo registra en la entidad", async () => {
        await service.restaurar(ENTIDAD, USER);

        expect(gastosRepository.detachShares).toHaveBeenCalledWith([10]);
        expect(movementsRepository.createEntidadLog).toHaveBeenCalledWith(ENTIDAD, "ENTITY_RESTORED");
    });

    it("registra que dejó de ser compartido en los gastos de los dos lados que siguen activos", async () => {
        gastosRepository.detachShares.mockResolvedValue([{ copy_id: 20, original_id: 10 }]);
        gastosRepository.getByIds.mockResolvedValue([{ id: 10 }, { id: 20 }]);

        await service.restaurar(ENTIDAD, USER);

        expect(gastosRepository.getByIds).toHaveBeenCalledWith(["20", "10"]);
        expect(movementsRepository.createGastoLogs).toHaveBeenCalledWith([
            { gastoId: 10, movementType: "RESTORE" },
            { gastoId: 10, movementType: "UNSHARED", createdByUserId: USER },
            { gastoId: 20, movementType: "UNSHARED", createdByUserId: USER },
        ]);
    });

    it("no restaura una entidad si ya hay otra activa con el mismo nombre", async () => {
        entidadesFinancierasRepository.restaurar.mockResolvedValue([{ id: ENTIDAD, name: "Beto" }]);
        entidadesFinancierasRepository.findByName.mockResolvedValue([{ id: 99, name: "Beto" }]);

        await expect(service.restaurar(ENTIDAD, USER)).rejects.toMatchObject({
            code: ErrorCode.ENTITY_ALREADY_EXISTS,
            details: { entity_name: "Beto" },
        });
        expect(entidadesFinancierasRepository.findByName).toHaveBeenCalledWith(USER, "Beto", ENTIDAD);
        expect(gastosRepository.restoreByEntidad).not.toHaveBeenCalled();
    });

    it("restaurar una entidad inexistente o que no está eliminada responde ENTITY_NOT_FOUND", async () => {
        entidadesFinancierasRepository.restaurar.mockResolvedValue([]);

        await expect(service.restaurar(ENTIDAD, USER)).rejects.toMatchObject({ code: ErrorCode.ENTITY_NOT_FOUND });
        expect(gastosRepository.restoreByEntidad).not.toHaveBeenCalled();
    });
});

describe("EntidadesFinancierasService: crear con vínculo", () => {
    const BETO = { id: 2, name: "Beto", email: "beto@test.com" };
    let entidadesFinancierasRepository;
    let movementsRepository;
    let authRepository;
    let service;

    beforeEach(() => {
        entidadesFinancierasRepository = {
            findByName: vi.fn(async () => []),
            lockLinksOf: vi.fn(async () => []),
            findByLinkedUser: vi.fn(async () => []),
            create: vi.fn(async (name) => [{ id: ENTIDAD, name, user_id: USER, linked_user_id: null }]),
            vincularUsuario: vi.fn(async () => [{ id: ENTIDAD, name: "Banco", user_id: USER, linked_user_id: BETO.id }]),
        };
        movementsRepository = { createEntidadLog: vi.fn(async () => []) };
        authRepository = { findUserByEmail: vi.fn(async () => [BETO]) };
        vi.mocked(triggerCompartidos).mockClear();
        service = new EntidadesFinancierasService({
            entidadesFinancierasRepository,
            gastosRepository: { getUserName: vi.fn(async () => [{ name: "Ana" }]) },
            movementsRepository,
            authRepository,
            runInTransaction: (fn) => fn(),
        });
    });

    it("sin email crea la entidad sin vincular y no busca usuarios", async () => {
        const result = await service.crear("Banco", USER);

        expect(result).toMatchObject({ id: ENTIDAD, linked_user_id: null });
        expect(authRepository.findUserByEmail).not.toHaveBeenCalled();
        expect(entidadesFinancierasRepository.vincularUsuario).not.toHaveBeenCalled();
    });

    it("con un email válido crea y vincula en la misma operación", async () => {
        const result = await service.crear("Banco", USER, BETO.email);

        expect(entidadesFinancierasRepository.create).toHaveBeenCalledWith("Banco", USER);
        expect(entidadesFinancierasRepository.vincularUsuario).toHaveBeenCalledWith(ENTIDAD, USER, BETO.id);
        expect(result).toMatchObject({
            id: ENTIDAD,
            linked_user_id: BETO.id,
            linked_user_name: "Beto",
            linked_user_email: "beto@test.com",
        });
        expect(triggerCompartidos).toHaveBeenCalledWith(BETO.id, "entidad.vinculada", expect.objectContaining({ actorId: USER }));
    });

    it("si ya hay otra entidad vinculada a ese usuario no crea nada", async () => {
        entidadesFinancierasRepository.findByLinkedUser.mockResolvedValue([{ id: 70, name: "Cuenta Beto" }]);

        await expect(service.crear("Banco", USER, BETO.email)).rejects.toMatchObject({
            code: ErrorCode.ENTITY_ALREADY_LINKED,
            message: 'Ya tenés la entidad "Cuenta Beto" vinculada a ese usuario',
            details: { entity_name: "Cuenta Beto" },
        });
        expect(entidadesFinancierasRepository.create).not.toHaveBeenCalled();
        expect(movementsRepository.createEntidadLog).not.toHaveBeenCalled();
    });

    it("si no existe un usuario con ese email no crea nada", async () => {
        authRepository.findUserByEmail.mockResolvedValue([]);

        await expect(service.crear("Banco", USER, "nadie@test.com")).rejects.toMatchObject({
            code: ErrorCode.USER_EMAIL_NOT_FOUND,
        });
        expect(entidadesFinancierasRepository.create).not.toHaveBeenCalled();
    });

    it("si el email es de la propia cuenta no crea nada", async () => {
        authRepository.findUserByEmail.mockResolvedValue([{ id: USER, name: "Ana", email: "ana@test.com" }]);

        await expect(service.crear("Banco", USER, "ana@test.com")).rejects.toMatchObject({
            code: ErrorCode.CANNOT_LINK_OWN_ACCOUNT,
        });
        expect(entidadesFinancierasRepository.create).not.toHaveBeenCalled();
    });

    it("si el vínculo falla después de crear, el error corta la transacción", async () => {
        entidadesFinancierasRepository.vincularUsuario.mockRejectedValue(new Error("db caída"));
        const runInTransaction = vi.fn((fn) => fn());
        service = new EntidadesFinancierasService({
            entidadesFinancierasRepository,
            gastosRepository: { getUserName: vi.fn(async () => [{ name: "Ana" }]) },
            movementsRepository,
            authRepository,
            runInTransaction,
        });

        await expect(service.crear("Banco", USER, BETO.email)).rejects.toThrow("db caída");
        expect(runInTransaction).toHaveBeenCalledTimes(1);
        expect(entidadesFinancierasRepository.create).toHaveBeenCalled();
    });

    it("con un nombre repetido no consulta el vínculo", async () => {
        entidadesFinancierasRepository.findByName.mockResolvedValue([{ id: 3 }]);

        await expect(service.crear("Banco", USER, BETO.email)).rejects.toMatchObject({
            code: ErrorCode.ENTITY_ALREADY_EXISTS,
        });
        expect(authRepository.findUserByEmail).not.toHaveBeenCalled();
    });
});
