import { describe, it, expect, vi, beforeEach } from "vitest";
import { ErrorCode } from "../utils/errors.js";

vi.mock("../db.js", () => ({ withTransaction: (fn) => fn(), afterCommitInOrder: (fn) => fn() }));
vi.mock("../utils/pusher.js", () => ({ triggerCompartidos: vi.fn() }));

const { EntidadesFinancierasService } = await import("../services/entidades-financieras.service.js");

const ANA = 1;
const ENTIDAD = 7;
const INVITACION = {
    pending_invitation: { email: "nuevo@test.com", expires_at: "2027-03-22T12:00:00.000Z" },
    invitation_url: "https://web.test/invitacion/abc",
};

describe("EntidadesFinancierasService: invitar a una persona sin cuenta", () => {
    let entidadesFinancierasRepository;
    let authRepository;
    let invitacionesService;
    let vinculosEntidadService;
    let planesService;
    let service;

    beforeEach(() => {
        entidadesFinancierasRepository = {
            findByName: vi.fn(async () => []),
            lockLinksOf: vi.fn(async () => []),
            create: vi.fn(async (name) => [{ id: ENTIDAD, name, linked_user_id: null }]),
            getById: vi.fn(async () => [{ id: ENTIDAD, linked_user_id: null, pending_invitation: null }]),
            findByLinkedUser: vi.fn(async () => []),
        };
        authRepository = { findUserByEmail: vi.fn(async () => []) };
        invitacionesService = {
            crearParaEntidad: vi.fn(async () => INVITACION),
            cancelarDeEntidades: vi.fn(async () => []),
        };
        vinculosEntidadService = { aplicar: vi.fn(async (entidad, _userId, user) => ({ ...entidad, linked_user_id: user.id })) };
        planesService = { assertPuedeCrearEntidad: vi.fn(async () => {}), assertPuedeVincular: vi.fn(async () => {}) };
        service = new EntidadesFinancierasService({
            entidadesFinancierasRepository,
            gastosRepository: {},
            movementsRepository: { createEntidadLog: vi.fn(async () => []) },
            authRepository,
            planesService,
            invitacionesService,
            vinculosEntidadService,
            runInTransaction: (fn) => fn(),
        });
    });

    it("sin invitar, un email sin cuenta sigue respondiendo USER_EMAIL_NOT_FOUND y no crea nada", async () => {
        await expect(service.crear("Caro", ANA, "nuevo@test.com")).rejects.toMatchObject({
            code: ErrorCode.USER_EMAIL_NOT_FOUND,
        });
        expect(entidadesFinancierasRepository.create).not.toHaveBeenCalled();
        expect(invitacionesService.crearParaEntidad).not.toHaveBeenCalled();
    });

    it("con invitar, crea la entidad y la invitación en la misma operación y devuelve el link", async () => {
        const result = await service.crear("Caro", ANA, "nuevo@test.com", { invitar: true });

        expect(entidadesFinancierasRepository.create).toHaveBeenCalledWith("Caro", ANA);
        expect(planesService.assertPuedeVincular).toHaveBeenCalledWith(ANA);
        expect(invitacionesService.crearParaEntidad).toHaveBeenCalledWith(
            expect.objectContaining({ id: ENTIDAD }),
            ANA,
            "nuevo@test.com",
            { planVerificado: true },
        );
        expect(result).toEqual({ id: ENTIDAD, name: "Caro", linked_user_id: null, ...INVITACION });
    });

    it("con invitar y un email que sí tiene cuenta, vincula sin crear invitación", async () => {
        authRepository.findUserByEmail.mockResolvedValue([{ id: 2, name: "Beto", email: "beto@test.com" }]);

        await service.crear("Beto", ANA, "beto@test.com", { invitar: true });

        expect(vinculosEntidadService.aplicar).toHaveBeenCalled();
        expect(invitacionesService.crearParaEntidad).not.toHaveBeenCalled();
    });

    it("con invitar, otros errores de vinculación no crean la entidad", async () => {
        authRepository.findUserByEmail.mockResolvedValue([{ id: ANA, email: "ana@test.com" }]);

        await expect(service.crear("Yo", ANA, "ana@test.com", { invitar: true })).rejects.toMatchObject({
            code: ErrorCode.CANNOT_LINK_OWN_ACCOUNT,
        });
        expect(entidadesFinancierasRepository.create).not.toHaveBeenCalled();
    });

    it("vincular una entidad con invitación pendiente la cancela y no la vuelve a contar en el plan", async () => {
        entidadesFinancierasRepository.getById.mockResolvedValue([
            { id: ENTIDAD, linked_user_id: null, pending_invitation: { email: "nuevo@test.com" } },
        ]);
        authRepository.findUserByEmail.mockResolvedValue([{ id: 2, name: "Beto", email: "beto@test.com" }]);

        await service.vincularUsuario(ENTIDAD, ANA, "beto@test.com");

        expect(planesService.assertPuedeVincular).toHaveBeenCalledWith(ANA, true);
        expect(invitacionesService.cancelarDeEntidades).toHaveBeenCalledWith([ENTIDAD]);
        expect(vinculosEntidadService.aplicar).toHaveBeenCalled();
    });

    it("el detalle incluye la invitación pendiente", async () => {
        entidadesFinancierasRepository.getById.mockResolvedValue([
            { id: ENTIDAD, name: "Caro", pending_invitation: INVITACION.pending_invitation },
        ]);
        service.gastosRepository = {
            getPendingByEntidad: vi.fn(async () => []),
            countEntityExpenses: vi.fn(async () => []),
        };

        const detalle = await service.obtenerPorId(ENTIDAD, ANA);

        expect(detalle.pending_invitation).toEqual(INVITACION.pending_invitation);
    });
});
