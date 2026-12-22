import { describe, it, expect, vi, beforeEach } from "vitest";
import { ErrorCode, customError } from "../utils/errors.js";
import { PusherEvent } from "../utils/enums.js";
import { hashInvitationToken } from "../utils/invitation-token.js";

vi.mock("../db.js", () => ({ withTransaction: (fn) => fn(), afterCommitInOrder: (fn) => fn() }));
vi.mock("../config/env.js", () => ({ WEB_APP_URL: "https://web.test" }));
vi.mock("../utils/pusher.js", () => ({ triggerCompartidos: vi.fn() }));
vi.mock("../utils/logs-custom.js", () => ({ logRed: vi.fn(), logYellow: vi.fn() }));

const { InvitacionesService } = await import("../services/invitaciones.service.js");
const { triggerCompartidos } = await import("../utils/pusher.js");

const ANA = 1;
const ENTIDAD = 7;
const TOKEN = "token-de-prueba";
const EXPIRA = "2027-03-22T12:00:00.000Z";

describe("InvitacionesService", () => {
    let invitacionesRepository;
    let entidadesFinancierasRepository;
    let authRepository;
    let vinculosEntidadService;
    let rateLimitService;
    let planesService;
    let service;

    beforeEach(() => {
        vi.mocked(triggerCompartidos).mockClear();
        invitacionesRepository = {
            getPendingOfEntity: vi.fn(async () => []),
            findPendingForEmail: vi.fn(async () => []),
            create: vi.fn(async ({ email }) => [{ id: 50, email, expires_at: EXPIRA }]),
            renew: vi.fn(async () => [{ id: 50, email: "nuevo@test.com", expires_at: EXPIRA }]),
            cancelPendingOfEntities: vi.fn(async () => [{ id: 50, entity_id: ENTIDAD }]),
            findByTokenHash: vi.fn(async () => []),
            listPendingForEmail: vi.fn(async () => []),
            getForUpdate: vi.fn(async (id) => [{ id, entity_id: ENTIDAD, inviter_id: ANA, status: "PENDING", vigente: true }]),
            markAccepted: vi.fn(async () => [{ id: 50 }]),
            markCancelled: vi.fn(async () => [{ id: 50 }]),
            purgeExpiredAndCancelled: vi.fn(async () => [{ id: 40 }, { id: 41 }]),
        };
        entidadesFinancierasRepository = {
            lockLinksOf: vi.fn(async () => []),
            getById: vi.fn(async (id) => [{ id, user_id: ANA, linked_user_id: null }]),
            findByLinkedUser: vi.fn(async () => []),
        };
        authRepository = { findUserByEmail: vi.fn(async () => []) };
        vinculosEntidadService = { aplicar: vi.fn(async (entidad) => ({ ...entidad, linked_user_id: 9 })) };
        rateLimitService = { consume: vi.fn(async () => {}) };
        planesService = { assertPuedeVincular: vi.fn(async () => {}), premiarInvitaciones: vi.fn(async () => null) };
        service = new InvitacionesService({
            invitacionesRepository,
            entidadesFinancierasRepository,
            authRepository,
            vinculosEntidadService,
            rateLimitService,
            planesService,
            runInTransaction: (fn) => fn(),
            newToken: () => TOKEN,
        });
    });

    describe("invitar", () => {
        it.each(["juan", "juan@gmail", ""])("crearParaEntidad rechaza el email mal escrito %j con VALIDATION_ERROR", async (email) => {
            await expect(
                service.crearParaEntidad({ id: ENTIDAD, linked_user_id: null }, ANA, email),
            ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_ERROR, details: { field: "email" } });
            expect(authRepository.findUserByEmail).not.toHaveBeenCalled();
            expect(invitacionesRepository.create).not.toHaveBeenCalled();
        });

        it("guarda solo el hash del token, en minúsculas el email, y devuelve el link", async () => {
            const result = await service.invitar(ENTIDAD, ANA, "  Nuevo@Test.com ");

            expect(invitacionesRepository.create).toHaveBeenCalledWith({
                entityId: ENTIDAD,
                inviterId: ANA,
                email: "nuevo@test.com",
                tokenHash: hashInvitationToken(TOKEN),
                validDays: 90,
            });
            expect(invitacionesRepository.create.mock.calls[0][0].tokenHash).not.toBe(TOKEN);
            expect(result).toEqual({
                pending_invitation: { email: "nuevo@test.com", expires_at: EXPIRA },
                invitation_url: `https://web.test/invitacion/${TOKEN}`,
            });
        });

        it("controla el límite del plan y el cupo diario antes de crear", async () => {
            await service.invitar(ENTIDAD, ANA, "nuevo@test.com");

            expect(planesService.assertPuedeVincular).toHaveBeenCalledWith(ANA, false);
            expect(rateLimitService.consume).toHaveBeenCalledWith([
                { key: `invitations:${ANA}`, limit: 20, windowSeconds: 86400 },
            ]);
        });

        it("no crea nada si el plan Gratis llegó al límite de personas", async () => {
            planesService.assertPuedeVincular.mockRejectedValue(customError(ErrorCode.PLAN_LINK_LIMIT));

            await expect(service.invitar(ENTIDAD, ANA, "nuevo@test.com")).rejects.toMatchObject({
                code: ErrorCode.PLAN_LINK_LIMIT,
            });
            expect(invitacionesRepository.create).not.toHaveBeenCalled();
        });

        it("no crea nada si se superó el cupo diario de invitaciones", async () => {
            rateLimitService.consume.mockRejectedValue(customError(ErrorCode.TOO_MANY_ATTEMPTS));

            await expect(service.invitar(ENTIDAD, ANA, "nuevo@test.com")).rejects.toMatchObject({
                code: ErrorCode.TOO_MANY_ATTEMPTS,
            });
            expect(invitacionesRepository.create).not.toHaveBeenCalled();
        });

        it("reemplaza la invitación pendiente de la misma entidad sin volver a contarla en el plan", async () => {
            invitacionesRepository.getPendingOfEntity.mockResolvedValue([{ id: 40, vigente: true }]);

            await service.invitar(ENTIDAD, ANA, "otro@test.com");

            expect(planesService.assertPuedeVincular).toHaveBeenCalledWith(ANA, true);
            expect(invitacionesRepository.cancelPendingOfEntities).toHaveBeenCalledWith([ENTIDAD]);
            expect(invitacionesRepository.create).toHaveBeenCalledTimes(1);
        });

        it("rechaza invitarse a uno mismo", async () => {
            authRepository.findUserByEmail.mockResolvedValue([{ id: ANA, email: "ana@test.com" }]);

            await expect(service.invitar(ENTIDAD, ANA, "ana@test.com")).rejects.toMatchObject({
                code: ErrorCode.CANNOT_LINK_OWN_ACCOUNT,
            });
            expect(invitacionesRepository.create).not.toHaveBeenCalled();
        });

        it("rechaza un email que ya tiene cuenta", async () => {
            authRepository.findUserByEmail.mockResolvedValue([{ id: 2, email: "beto@test.com" }]);

            await expect(service.invitar(ENTIDAD, ANA, "beto@test.com")).rejects.toMatchObject({
                code: ErrorCode.INVITED_EMAIL_REGISTERED,
            });
        });

        it("rechaza una segunda invitación pendiente al mismo email desde otra entidad", async () => {
            invitacionesRepository.findPendingForEmail.mockResolvedValue([{ id: 30, entity_id: 8 }]);

            await expect(service.invitar(ENTIDAD, ANA, "nuevo@test.com")).rejects.toMatchObject({
                code: ErrorCode.INVITATION_ALREADY_PENDING,
            });
            expect(invitacionesRepository.findPendingForEmail).toHaveBeenCalledWith(ANA, "nuevo@test.com", ENTIDAD);
        });

        it("rechaza invitar desde una entidad ya vinculada", async () => {
            entidadesFinancierasRepository.getById.mockResolvedValue([{ id: ENTIDAD, linked_user_id: 2 }]);

            await expect(service.invitar(ENTIDAD, ANA, "nuevo@test.com")).rejects.toMatchObject({
                code: ErrorCode.ENTITY_ALREADY_HAS_LINK,
            });
        });

        it("responde ENTITY_NOT_FOUND si la entidad no es del usuario", async () => {
            entidadesFinancierasRepository.getById.mockResolvedValue([]);

            await expect(service.invitar(ENTIDAD, ANA, "nuevo@test.com")).rejects.toMatchObject({
                code: ErrorCode.ENTITY_NOT_FOUND,
            });
        });
    });

    describe("limpieza de invitaciones vencidas y canceladas", () => {
        it("invitar elimina las vencidas y canceladas después de crear la nueva", async () => {
            await service.invitar(ENTIDAD, ANA, "nuevo@test.com");

            expect(invitacionesRepository.purgeExpiredAndCancelled).toHaveBeenCalledTimes(1);
            expect(invitacionesRepository.create.mock.invocationCallOrder[0]).toBeLessThan(
                invitacionesRepository.purgeExpiredAndCancelled.mock.invocationCallOrder[0],
            );
        });

        it("reenviar elimina las vencidas y canceladas después de renovar", async () => {
            invitacionesRepository.getPendingOfEntity.mockResolvedValue([{ id: 50, vigente: false }]);

            await service.reenviar(ENTIDAD, ANA);

            expect(invitacionesRepository.renew.mock.invocationCallOrder[0]).toBeLessThan(
                invitacionesRepository.purgeExpiredAndCancelled.mock.invocationCallOrder[0],
            );
        });

        it("si invitar falla antes de crear, no limpia nada", async () => {
            authRepository.findUserByEmail.mockResolvedValue([{ id: 3 }]);

            await expect(service.invitar(ENTIDAD, ANA, "registrado@test.com")).rejects.toBeDefined();
            expect(invitacionesRepository.purgeExpiredAndCancelled).not.toHaveBeenCalled();
        });

        it("limpiarVencidasYCanceladas devuelve cuántas eliminó", async () => {
            await expect(service.limpiarVencidasYCanceladas()).resolves.toBe(2);
        });
    });

    describe("reenviar y cancelar", () => {
        it("reenviar genera un token nuevo y renueva el vencimiento", async () => {
            invitacionesRepository.getPendingOfEntity.mockResolvedValue([{ id: 50, vigente: true }]);

            const result = await service.reenviar(ENTIDAD, ANA);

            expect(invitacionesRepository.renew).toHaveBeenCalledWith(ENTIDAD, hashInvitationToken(TOKEN), 90);
            expect(planesService.assertPuedeVincular).not.toHaveBeenCalled();
            expect(result.invitation_url).toBe(`https://web.test/invitacion/${TOKEN}`);
        });

        it("reenviar una vencida vuelve a controlar el límite del plan", async () => {
            invitacionesRepository.getPendingOfEntity.mockResolvedValue([{ id: 50, vigente: false }]);

            await service.reenviar(ENTIDAD, ANA);

            expect(planesService.assertPuedeVincular).toHaveBeenCalledWith(ANA);
        });

        it("reenviar sin invitación pendiente responde INVITATION_NOT_FOUND", async () => {
            await expect(service.reenviar(ENTIDAD, ANA)).rejects.toMatchObject({
                code: ErrorCode.INVITATION_NOT_FOUND,
            });
        });

        it("cancelar sin invitación pendiente responde INVITATION_NOT_FOUND", async () => {
            invitacionesRepository.cancelPendingOfEntities.mockResolvedValue([]);

            await expect(service.cancelar(ENTIDAD, ANA)).rejects.toMatchObject({
                code: ErrorCode.INVITATION_NOT_FOUND,
            });
        });
    });

    describe("verPorToken", () => {
        const invitacion = {
            id: 50,
            email: "nuevo@test.com",
            status: "PENDING",
            expires_at: EXPIRA,
            expired: false,
            entity_deleted: false,
            inviter_name: "Ana",
        };

        it("devuelve el email y el nombre de quien invita, buscando por el hash", async () => {
            invitacionesRepository.findByTokenHash.mockResolvedValue([invitacion]);

            await expect(service.verPorToken(TOKEN)).resolves.toEqual({
                email: "nuevo@test.com",
                inviter_name: "Ana",
                expires_at: EXPIRA,
            });
            expect(invitacionesRepository.findByTokenHash).toHaveBeenCalledWith(hashInvitationToken(TOKEN));
        });

        it("controla el límite por IP antes de buscar la invitación", async () => {
            invitacionesRepository.findByTokenHash.mockResolvedValue([invitacion]);

            await service.verPorToken(TOKEN, { clientIp: "203.0.113.7" });

            expect(rateLimitService.consume).toHaveBeenCalledWith([
                { key: "invitation-lookup-ip:203.0.113.7", limit: 30, windowSeconds: 900 },
            ]);
            expect(rateLimitService.consume.mock.invocationCallOrder[0]).toBeLessThan(
                invitacionesRepository.findByTokenHash.mock.invocationCallOrder[0],
            );
        });

        it("si se superó el límite por IP no busca la invitación", async () => {
            rateLimitService.consume.mockRejectedValue(customError(ErrorCode.TOO_MANY_ATTEMPTS));

            await expect(service.verPorToken(TOKEN, { clientIp: "203.0.113.7" })).rejects.toMatchObject({
                code: ErrorCode.TOO_MANY_ATTEMPTS,
            });
            expect(invitacionesRepository.findByTokenHash).not.toHaveBeenCalled();
        });

        it("responde INVITATION_EXPIRED si venció", async () => {
            invitacionesRepository.findByTokenHash.mockResolvedValue([{ ...invitacion, expired: true }]);

            await expect(service.verPorToken(TOKEN)).rejects.toMatchObject({ code: ErrorCode.INVITATION_EXPIRED });
        });

        it.each([
            ["no existe", []],
            ["fue cancelada", [{ ...invitacion, status: "CANCELLED" }]],
            ["ya fue aceptada", [{ ...invitacion, status: "ACCEPTED" }]],
            ["la entidad se eliminó", [{ ...invitacion, entity_deleted: true }]],
        ])("responde INVITATION_NOT_FOUND si %s", async (_, rows) => {
            invitacionesRepository.findByTokenHash.mockResolvedValue(rows);

            await expect(service.verPorToken(TOKEN)).rejects.toMatchObject({ code: ErrorCode.INVITATION_NOT_FOUND });
        });
    });

    describe("activarPendientes", () => {
        const nuevo = { id: 9, name: "Caro", email: "caro@test.com" };

        it("activa todas las invitaciones vigentes de ese email, de distintas personas", async () => {
            invitacionesRepository.listPendingForEmail.mockResolvedValue([
                { id: 50, entity_id: ENTIDAD, inviter_id: ANA },
                { id: 51, entity_id: 8, inviter_id: 2 },
            ]);
            invitacionesRepository.getForUpdate.mockImplementation(async (id) => [
                id === 50
                    ? { id, entity_id: ENTIDAD, inviter_id: ANA, status: "PENDING", vigente: true }
                    : { id, entity_id: 8, inviter_id: 2, status: "PENDING", vigente: true },
            ]);

            const aceptadas = await service.activarPendientes(nuevo);

            expect(aceptadas).toEqual([50, 51]);
            expect(invitacionesRepository.listPendingForEmail).toHaveBeenCalledWith("caro@test.com");
            expect(vinculosEntidadService.aplicar).toHaveBeenCalledTimes(2);
            expect(vinculosEntidadService.aplicar).toHaveBeenCalledWith(expect.objectContaining({ id: ENTIDAD }), ANA, nuevo);
            expect(invitacionesRepository.markAccepted).toHaveBeenCalledWith(50, 9);
            expect(invitacionesRepository.markAccepted).toHaveBeenCalledWith(51, 9);
            expect(triggerCompartidos).toHaveBeenCalledWith(ANA, PusherEvent.INVITACION_ACEPTADA, {
                actorId: 9,
                actorName: "Caro",
                entityId: ENTIDAD,
            });
            expect(triggerCompartidos).toHaveBeenCalledWith(2, PusherEvent.INVITACION_ACEPTADA, expect.any(Object));
        });

        it("al aceptar revisa el premio de quien invitó dentro de la transacción y avisa si lo ganó", async () => {
            invitacionesRepository.listPendingForEmail.mockResolvedValue([{ id: 50, entity_id: ENTIDAD, inviter_id: ANA }]);
            planesService.premiarInvitaciones.mockResolvedValue({ months: 1, banked: false });

            await expect(service.activarPendientes(nuevo)).resolves.toEqual([50]);

            expect(planesService.premiarInvitaciones).toHaveBeenCalledWith(ANA);
            expect(entidadesFinancierasRepository.lockLinksOf.mock.invocationCallOrder[0]).toBeLessThan(
                planesService.premiarInvitaciones.mock.invocationCallOrder[0],
            );
            expect(invitacionesRepository.markAccepted.mock.invocationCallOrder[0]).toBeLessThan(
                planesService.premiarInvitaciones.mock.invocationCallOrder[0],
            );
            expect(triggerCompartidos).toHaveBeenCalledWith(ANA, PusherEvent.PLAN_PREMIO_GANADO, { months: 1 });
        });

        it("sin premio no avisa plan.premio_ganado, y una invitación cancelada no revisa el premio", async () => {
            invitacionesRepository.listPendingForEmail.mockResolvedValue([{ id: 50, entity_id: ENTIDAD, inviter_id: ANA }]);

            await service.activarPendientes(nuevo);
            expect(triggerCompartidos).not.toHaveBeenCalledWith(ANA, PusherEvent.PLAN_PREMIO_GANADO, expect.anything());

            planesService.premiarInvitaciones.mockClear();
            entidadesFinancierasRepository.getById.mockResolvedValue([{ id: ENTIDAD, linked_user_id: 3 }]);
            await service.activarPendientes(nuevo);
            expect(planesService.premiarInvitaciones).not.toHaveBeenCalled();
        });

        it("cancela la invitación si la entidad ya está vinculada", async () => {
            invitacionesRepository.listPendingForEmail.mockResolvedValue([{ id: 50, entity_id: ENTIDAD, inviter_id: ANA }]);
            entidadesFinancierasRepository.getById.mockResolvedValue([{ id: ENTIDAD, linked_user_id: 3 }]);

            await expect(service.activarPendientes(nuevo)).resolves.toEqual([]);
            expect(invitacionesRepository.markCancelled).toHaveBeenCalledWith(50);
            expect(vinculosEntidadService.aplicar).not.toHaveBeenCalled();
        });

        it("cancela la invitación si la entidad fue eliminada", async () => {
            invitacionesRepository.listPendingForEmail.mockResolvedValue([{ id: 50, entity_id: ENTIDAD, inviter_id: ANA }]);
            entidadesFinancierasRepository.getById.mockResolvedValue([]);

            await service.activarPendientes(nuevo);

            expect(invitacionesRepository.markCancelled).toHaveBeenCalledWith(50);
        });

        it("cancela la invitación si quien invitó ya tiene otra entidad vinculada con esa persona", async () => {
            invitacionesRepository.listPendingForEmail.mockResolvedValue([{ id: 50, entity_id: ENTIDAD, inviter_id: ANA }]);
            entidadesFinancierasRepository.findByLinkedUser.mockResolvedValue([{ id: 12, name: "Otra" }]);

            await service.activarPendientes(nuevo);

            expect(entidadesFinancierasRepository.findByLinkedUser).toHaveBeenCalledWith(ANA, 9);
            expect(invitacionesRepository.markCancelled).toHaveBeenCalledWith(50);
            expect(triggerCompartidos).not.toHaveBeenCalled();
        });

        it("no toca una invitación que dejó de estar vigente o pendiente al bloquearla", async () => {
            invitacionesRepository.listPendingForEmail.mockResolvedValue([{ id: 50, entity_id: ENTIDAD, inviter_id: ANA }]);
            invitacionesRepository.getForUpdate.mockResolvedValue([{ id: 50, status: "CANCELLED", vigente: true }]);

            await expect(service.activarPendientes(nuevo)).resolves.toEqual([]);
            expect(invitacionesRepository.markCancelled).not.toHaveBeenCalled();
            expect(vinculosEntidadService.aplicar).not.toHaveBeenCalled();
        });

        it("si una invitación falla, sigue con las demás", async () => {
            invitacionesRepository.listPendingForEmail.mockResolvedValue([
                { id: 50, entity_id: ENTIDAD, inviter_id: ANA },
                { id: 51, entity_id: 8, inviter_id: 2 },
            ]);
            vinculosEntidadService.aplicar.mockRejectedValueOnce(new Error("fallo"));

            await expect(service.activarPendientes(nuevo)).resolves.toEqual([51]);
        });

        it("antes de activar elimina las invitaciones vencidas y canceladas", async () => {
            invitacionesRepository.listPendingForEmail.mockResolvedValue([{ id: 50, entity_id: ENTIDAD, inviter_id: ANA }]);

            await service.activarPendientes(nuevo);

            expect(invitacionesRepository.purgeExpiredAndCancelled.mock.invocationCallOrder[0]).toBeLessThan(
                invitacionesRepository.listPendingForEmail.mock.invocationCallOrder[0],
            );
        });

        it("si la limpieza falla, igual activa las pendientes", async () => {
            invitacionesRepository.purgeExpiredAndCancelled.mockRejectedValue(new Error("base caída"));
            invitacionesRepository.listPendingForEmail.mockResolvedValue([{ id: 50, entity_id: ENTIDAD, inviter_id: ANA }]);

            await expect(service.activarPendientes(nuevo)).resolves.toEqual([50]);
        });

        it("nunca lanza un error, aunque falle la búsqueda", async () => {
            invitacionesRepository.listPendingForEmail.mockRejectedValue(new Error("base caída"));

            await expect(service.activarPendientes(nuevo)).resolves.toEqual([]);
        });

        it("sin email no busca nada", async () => {
            await expect(service.activarPendientes({ id: 9 })).resolves.toEqual([]);
            expect(invitacionesRepository.listPendingForEmail).not.toHaveBeenCalled();
        });
    });
});
