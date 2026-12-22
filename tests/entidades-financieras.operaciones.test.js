import { beforeEach, describe, expect, it, vi } from "vitest";
import { ErrorCode } from "../utils/errors.js";

vi.mock("../db.js", () => ({ withTransaction: (fn) => fn(), afterCommitInOrder: (fn) => fn() }));
vi.mock("../utils/logs-custom.js", () => ({ logRed: vi.fn() }));
vi.mock("../utils/pusher.js", () => ({ triggerCompartidos: vi.fn() }));

const { EntidadesFinancierasService } = await import("../services/entidades-financieras.service.js");
const { triggerCompartidos } = await import("../utils/pusher.js");

const USER = 1;
const ENTIDAD = 7;
const entidad = (overrides = {}) => ({ id: ENTIDAD, name: "Banco", user_id: USER, ...overrides });

describe("EntidadesFinancierasService: operaciones", () => {
    let entidadesFinancierasRepository;
    let gastosRepository;
    let movementsRepository;
    let authRepository;
    let service;

    beforeEach(() => {
        entidadesFinancierasRepository = {
            lockEntities: vi.fn().mockResolvedValue([]),
            lockLinksOf: vi.fn().mockResolvedValue([]),
            getById: vi.fn(async () => [entidad()]),
            findByName: vi.fn(async () => []),
            findByLinkedUser: vi.fn(async () => []),
            create: vi.fn(async () => [entidad()]),
            update: vi.fn(async (id, name) => [entidad({ name })]),
            setFavorite: vi.fn(async (id, userId, value) => [entidad({ is_favorite: value })]),
            setMercadoPagoAlias: vi.fn(async (id, userId, alias) => [entidad({ mercado_pago_alias: alias })]),
            vincularUsuario: vi.fn(async () => [entidad({ linked_user_id: 2 })]),
            desvincularUsuario: vi.fn(async () => [entidad({ linked_user_id: null })]),
        };
        vi.mocked(triggerCompartidos).mockClear();
        gastosRepository = {
            getUserName: vi.fn(async () => [{ name: "Yo" }]),
            getPendingByEntidad: vi.fn(async () => []),
            countEntityExpenses: vi.fn(async () => []),
            getEntityExpensesPage: vi.fn(async () => []),
            getEntityExpenseFacets: vi.fn(async () => []),
        };
        movementsRepository = {
            getMovementsByEntidadPage: vi.fn(async () => []),
            createEntidadLog: vi.fn(async () => []),
        };
        authRepository = {
            findUserByEmail: vi.fn(async () => [{ id: 2, name: "Ana", email: "ana@test.com" }]),
        };
        service = new EntidadesFinancierasService({
            entidadesFinancierasRepository,
            gastosRepository,
            movementsRepository,
            authRepository,
            runInTransaction: (fn) => fn(),
        });
    });

    describe("obtenerPorId", () => {
        it("devuelve los pendientes y cuántos gastos hay en cada pestaña, sin las listas paginadas", async () => {
            gastosRepository.getPendingByEntidad.mockResolvedValue([{ id: 4 }]);
            gastosRepository.countEntityExpenses.mockResolvedValue([
                { estado: "activos", count: 2, fixed: 1 },
                { estado: "eliminados", count: "1", fixed: 1 },
                { estado: "pausados", count: 1, fixed: 1 },
            ]);

            const result = await service.obtenerPorId(ENTIDAD, USER);

            expect(result.counts).toEqual({ activos: 2, finalizados: 0, eliminados: 1, pausados: 1 });
            expect(result.fixed_count).toBe(1);
            expect(result.pending_count).toBe(1);
            expect(result).not.toHaveProperty("gastos_activos");
            expect(result).not.toHaveProperty("movements");
        });

        it("no lee los gastos de una entidad ajena", async () => {
            entidadesFinancierasRepository.getById.mockResolvedValue([]);

            await expect(service.obtenerPorId(ENTIDAD, USER)).rejects.toMatchObject({ code: ErrorCode.ENTITY_NOT_FOUND });
            expect(gastosRepository.getPendingByEntidad).not.toHaveBeenCalled();
        });
    });

    describe("listarGastos", () => {
        const filters = { query: "luz", currency: "ARS", type: null, fixed: null, from: null, to: null };

        it("pide una fila de más para saber si hay otra página y la devuelve con los contadores", async () => {
            gastosRepository.getEntityExpensesPage.mockResolvedValue([{ id: 1 }, { id: 2 }, { id: 3 }]);
            gastosRepository.countEntityExpenses.mockResolvedValue([{ estado: "activos", count: 3 }]);

            const page = await service.listarGastos(ENTIDAD, USER, { estado: "activos", limit: 2, filters });

            expect(gastosRepository.getEntityExpensesPage).toHaveBeenCalledWith(ENTIDAD, {
                estado: "activos",
                filters,
                after: null,
                limit: 3,
            });
            expect(gastosRepository.countEntityExpenses).toHaveBeenCalledWith(ENTIDAD, filters);
            expect(page).toEqual({
                items: [{ id: 1 }, { id: 2 }],
                next_after: 2,
                counts: { activos: 3, finalizados: 0, eliminados: 0, pausados: 0 },
            });
            expect(gastosRepository.getEntityExpenseFacets).not.toHaveBeenCalled();
        });

        it("sin estado devuelve en una sola respuesta la primera página de cada estado, los contadores y las facetas", async () => {
            const filas = { activos: [{ id: 1 }, { id: 2 }, { id: 3 }], finalizados: [{ id: 4 }], eliminados: [], pausados: [] };
            gastosRepository.getEntityExpensesPage.mockImplementation(async (_id, { estado }) => filas[estado]);
            gastosRepository.countEntityExpenses.mockResolvedValue([
                { estado: "activos", count: 3 },
                { estado: "finalizados", count: 1 },
            ]);
            gastosRepository.getEntityExpenseFacets.mockResolvedValue([
                { currency: "ARS", fixed_expense: false, count: 2 },
                { currency: "USD", fixed_expense: true, count: 1 },
            ]);

            const result = await service.listarGastos(ENTIDAD, USER, { limit: 2, filters });

            expect(gastosRepository.getEntityExpensesPage).toHaveBeenCalledTimes(4);
            expect(gastosRepository.countEntityExpenses).toHaveBeenCalledTimes(1);
            expect(gastosRepository.getEntityExpenseFacets).toHaveBeenCalledTimes(1);
            expect(result).toEqual({
                activos: { items: [{ id: 1 }, { id: 2 }], next_after: 2 },
                finalizados: { items: [{ id: 4 }], next_after: null },
                eliminados: { items: [], next_after: null },
                pausados: { items: [], next_after: null },
                counts: { activos: 3, finalizados: 1, eliminados: 0, pausados: 0 },
                facets: { total: 3, fixed: 1, variable: 2, currencies: { ARS: 2, USD: 1 } },
            });
        });

        it("en las páginas siguientes no vuelve a contar", async () => {
            gastosRepository.getEntityExpensesPage.mockResolvedValue([{ id: 3 }]);

            const page = await service.listarGastos(ENTIDAD, USER, { estado: "finalizados", limit: 2, after: 2 });

            expect(page).toEqual({ items: [{ id: 3 }], next_after: null });
            expect(gastosRepository.countEntityExpenses).not.toHaveBeenCalled();
            expect(gastosRepository.getEntityExpenseFacets).not.toHaveBeenCalled();
        });

        it("rechaza una entidad ajena", async () => {
            entidadesFinancierasRepository.getById.mockResolvedValue([]);

            await expect(service.listarGastos(ENTIDAD, USER, { estado: "activos" })).rejects.toMatchObject({
                code: ErrorCode.ENTITY_NOT_FOUND,
            });
        });
    });

    describe("listarMovements", () => {
        it("devuelve una página del historial con el cursor de la siguiente", async () => {
            movementsRepository.getMovementsByEntidadPage.mockResolvedValue([{ id: 9 }, { id: 8 }]);

            const page = await service.listarMovements(ENTIDAD, USER, { limit: 1 });

            expect(movementsRepository.getMovementsByEntidadPage).toHaveBeenCalledWith(ENTIDAD, {
                before: null,
                from: null,
                to: null,
                limit: 2,
            });
            expect(page).toEqual({ items: [{ id: 9 }], next_before: 9 });
        });

        it("rechaza una entidad ajena", async () => {
            entidadesFinancierasRepository.getById.mockResolvedValue([]);

            await expect(service.listarMovements(ENTIDAD, USER)).rejects.toMatchObject({ code: ErrorCode.ENTITY_NOT_FOUND });
        });
    });

    describe("crear", () => {
        it("crea la entidad y registra el movimiento", async () => {
            const result = await service.crear("Banco", USER);

            expect(result.id).toBe(ENTIDAD);
            expect(movementsRepository.createEntidadLog).toHaveBeenCalledWith(ENTIDAD, "CREATION");
        });

        it("rechaza un nombre repetido", async () => {
            entidadesFinancierasRepository.findByName.mockResolvedValue([entidad()]);

            await expect(service.crear("Banco", USER)).rejects.toMatchObject({ code: ErrorCode.ENTITY_ALREADY_EXISTS });
            expect(entidadesFinancierasRepository.create).not.toHaveBeenCalled();
        });
    });

    describe("actualizar", () => {
        it("registra el cambio de nombre", async () => {
            await service.actualizar(ENTIDAD, "Nuevo", USER);

            expect(movementsRepository.createEntidadLog).toHaveBeenCalledWith(
                ENTIDAD,
                "EDITED",
                'Nombre: "Banco" → "Nuevo"',
            );
        });

        it("no registra movimiento si el nombre no cambió", async () => {
            await service.actualizar(ENTIDAD, "Banco", USER);

            expect(movementsRepository.createEntidadLog).not.toHaveBeenCalled();
        });

        it("excluye a la propia entidad al buscar nombres repetidos", async () => {
            await service.actualizar(ENTIDAD, "Nuevo", USER);

            expect(entidadesFinancierasRepository.findByName).toHaveBeenCalledWith(USER, "Nuevo", ENTIDAD);
        });

        it("no modifica una entidad ajena", async () => {
            entidadesFinancierasRepository.getById.mockResolvedValue([]);

            await expect(service.actualizar(ENTIDAD, "Nuevo", USER)).rejects.toMatchObject({
                code: ErrorCode.ENTITY_NOT_FOUND,
            });
            expect(entidadesFinancierasRepository.update).not.toHaveBeenCalled();
        });

        it("no falla si no se puede registrar el historial", async () => {
            movementsRepository.createEntidadLog.mockRejectedValue(new Error("db"));

            await expect(service.actualizar(ENTIDAD, "Nuevo", USER)).resolves.toMatchObject({ name: "Nuevo" });
        });
    });

    describe("actualizarAliasMercadoPago", () => {
        it("guarda el alias y registra el cambio", async () => {
            const result = await service.actualizarAliasMercadoPago(ENTIDAD, "banco.demo", USER);

            expect(result.mercado_pago_alias).toBe("banco.demo");
            expect(entidadesFinancierasRepository.setMercadoPagoAlias).toHaveBeenCalledWith(ENTIDAD, USER, "banco.demo");
            expect(movementsRepository.createEntidadLog).toHaveBeenCalledWith(
                ENTIDAD,
                "EDITED",
                'Alias de Mercado Pago: sin alias → "banco.demo"',
            );
        });

        it("permite quitar el alias", async () => {
            entidadesFinancierasRepository.getById.mockResolvedValue([entidad({ mercado_pago_alias: "banco.demo" })]);

            await service.actualizarAliasMercadoPago(ENTIDAD, null, USER);

            expect(entidadesFinancierasRepository.setMercadoPagoAlias).toHaveBeenCalledWith(ENTIDAD, USER, null);
            expect(movementsRepository.createEntidadLog).toHaveBeenCalledWith(
                ENTIDAD,
                "EDITED",
                'Alias de Mercado Pago: "banco.demo" → sin alias',
            );
        });

        it("no escribe si el alias no cambió", async () => {
            entidadesFinancierasRepository.getById.mockResolvedValue([entidad({ mercado_pago_alias: "banco.demo" })]);

            await service.actualizarAliasMercadoPago(ENTIDAD, "banco.demo", USER);

            expect(entidadesFinancierasRepository.setMercadoPagoAlias).not.toHaveBeenCalled();
            expect(movementsRepository.createEntidadLog).not.toHaveBeenCalled();
        });

        it("no modifica una entidad ajena", async () => {
            entidadesFinancierasRepository.getById.mockResolvedValue([]);

            await expect(service.actualizarAliasMercadoPago(ENTIDAD, "banco.demo", USER)).rejects.toMatchObject({
                code: ErrorCode.ENTITY_NOT_FOUND,
            });
            expect(entidadesFinancierasRepository.setMercadoPagoAlias).not.toHaveBeenCalled();
        });
    });

    describe("marcarFavorito", () => {
        it("convierte el valor a booleano", async () => {
            await service.marcarFavorito(ENTIDAD, USER, 0);

            expect(entidadesFinancierasRepository.setFavorite).toHaveBeenCalledWith(ENTIDAD, USER, false);
        });

        it("no marca una entidad ajena", async () => {
            entidadesFinancierasRepository.getById.mockResolvedValue([]);

            await expect(service.marcarFavorito(ENTIDAD, USER, true)).rejects.toMatchObject({
                code: ErrorCode.ENTITY_NOT_FOUND,
            });
            expect(entidadesFinancierasRepository.setFavorite).not.toHaveBeenCalled();
        });
    });

    describe("vincularUsuario", () => {
        it("vincula y devuelve los datos del usuario", async () => {
            const result = await service.vincularUsuario(ENTIDAD, USER, "ana@test.com");

            expect(entidadesFinancierasRepository.vincularUsuario).toHaveBeenCalledWith(ENTIDAD, USER, 2);
            expect(result).toMatchObject({ linked_user_name: "Ana", linked_user_email: "ana@test.com" });
            expect(movementsRepository.createEntidadLog).toHaveBeenCalledWith(
                ENTIDAD,
                "LINK",
                "Vinculada a Ana (ana@test.com)",
            );
            expect(triggerCompartidos).toHaveBeenCalledWith(2, "entidad.vinculada", {
                actorId: USER,
                actorName: "Yo",
                entityId: null,
            });
        });

        it("avisa a la persona reemplazada al vincular a otra", async () => {
            entidadesFinancierasRepository.getById.mockResolvedValue([entidad({ linked_user_id: 3 })]);

            await service.vincularUsuario(ENTIDAD, USER, "ana@test.com");

            expect(triggerCompartidos).toHaveBeenCalledWith(3, "entidad.desvinculada", expect.any(Object));
            expect(triggerCompartidos).toHaveBeenCalledWith(2, "entidad.vinculada", expect.any(Object));
        });

        it("rechaza un email inexistente", async () => {
            authRepository.findUserByEmail.mockResolvedValue([]);

            await expect(service.vincularUsuario(ENTIDAD, USER, "x@test.com")).rejects.toMatchObject({
                code: ErrorCode.USER_EMAIL_NOT_FOUND,
            });
        });

        it("rechaza vincular la propia cuenta aunque el id venga como texto", async () => {
            authRepository.findUserByEmail.mockResolvedValue([{ id: String(USER), name: "Yo", email: "yo@test.com" }]);

            await expect(service.vincularUsuario(ENTIDAD, USER, "yo@test.com")).rejects.toMatchObject({
                code: ErrorCode.CANNOT_LINK_OWN_ACCOUNT,
            });
        });

        it("rechaza un usuario ya vinculado a otra entidad e indica cuál", async () => {
            entidadesFinancierasRepository.findByLinkedUser.mockResolvedValue([entidad({ id: 8, name: "Otra" })]);

            await expect(service.vincularUsuario(ENTIDAD, USER, "ana@test.com")).rejects.toMatchObject({
                code: ErrorCode.ENTITY_ALREADY_LINKED,
                message: expect.stringContaining("Otra"),
            });
            expect(entidadesFinancierasRepository.vincularUsuario).not.toHaveBeenCalled();
        });
    });

    describe("desvincularUsuario", () => {
        it("registra de quién se desvinculó", async () => {
            entidadesFinancierasRepository.getById.mockResolvedValue([
                entidad({ linked_user_id: 2, linked_user_name: "Ana", linked_user_email: "ana@test.com" }),
            ]);

            await service.desvincularUsuario(ENTIDAD, USER);

            expect(movementsRepository.createEntidadLog).toHaveBeenCalledWith(
                ENTIDAD,
                "UNLINK",
                "Desvinculada de Ana (ana@test.com)",
            );
            expect(triggerCompartidos).toHaveBeenCalledWith(2, "entidad.desvinculada", expect.any(Object));
        });

        it("no registra movimiento si no había nadie vinculado", async () => {
            await service.desvincularUsuario(ENTIDAD, USER);

            expect(movementsRepository.createEntidadLog).not.toHaveBeenCalled();
            expect(triggerCompartidos).not.toHaveBeenCalled();
        });
    });
});
