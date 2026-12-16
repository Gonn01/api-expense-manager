import { beforeEach, describe, expect, it, vi } from "vitest";
import { NotificacionesService } from "../services/notificaciones.service.js";
import { createNotificationRecorder, datosDeNotificacion, debeNotificar } from "../utils/notifications.js";
import { ErrorCode } from "../utils/errors.js";

vi.mock("../db.js", () => ({ executeQuery: vi.fn(), withTransaction: (fn) => fn() }));
vi.mock("../utils/logs-custom.js", () => ({ logRed: vi.fn() }));
vi.mock("../utils/pusher.js", () => ({ triggerCompartidos: vi.fn() }));

describe("NotificacionesService", () => {
    let notificacionesRepository;
    let service;

    beforeEach(() => {
        notificacionesRepository = {
            listar: vi.fn(async () => []),
            contarNoLeidas: vi.fn(async () => 2),
            marcarLeida: vi.fn(async () => [{ id: 1 }]),
            marcarTodasLeidas: vi.fn(async () => []),
        };
        service = new NotificacionesService({ notificacionesRepository });
    });

    it("el plan Gratis no tiene bandeja de notificaciones", async () => {
        const planesService = {
            assertIncluyeNotificaciones: vi.fn(async () => {
                throw Object.assign(new Error("plan"), { code: ErrorCode.PLAN_NOTIFICATIONS_NOT_INCLUDED });
            }),
        };
        service = new NotificacionesService({ notificacionesRepository, planesService });

        for (const accion of [
            () => service.listar(7),
            () => service.marcarLeida("1", 7),
            () => service.marcarTodasLeidas(7),
            () => service.responderEliminacion("1", 7, true),
        ]) {
            await expect(accion()).rejects.toMatchObject({ code: ErrorCode.PLAN_NOTIFICATIONS_NOT_INCLUDED });
        }
        expect(notificacionesRepository.listar).not.toHaveBeenCalled();
        expect(notificacionesRepository.marcarTodasLeidas).not.toHaveBeenCalled();
    });

    it("pide una fila extra e informa el cursor si hay más", async () => {
        notificacionesRepository.listar.mockResolvedValue([
            { id: "3", data: { actorName: "Ana" } },
            { id: "2", data: "{\"actorName\":\"Beto\"}" },
            { id: "1", data: {} },
        ]);

        const result = await service.listar(5, { limit: "2" });

        expect(notificacionesRepository.listar).toHaveBeenCalledWith(5, 3, null);
        expect(result.items).toHaveLength(2);
        expect(result.items[1].data).toEqual({ actorName: "Beto" });
        expect(result.next_before).toBe("2");
        expect(result.unread_count).toBe(2);
    });

    it("no informa cursor en la última página y limita el tamaño", async () => {
        const result = await service.listar(5, { limit: "9999" });

        expect(notificacionesRepository.listar).toHaveBeenCalledWith(5, 101, null);
        expect(result.next_before).toBeNull();
    });

    it("rechaza un cursor inválido", async () => {
        await expect(service.listar(5, { before: "abc" })).rejects.toMatchObject({ code: ErrorCode.VALIDATION_ERROR });
        expect(notificacionesRepository.listar).not.toHaveBeenCalled();
    });

    it("marca solo notificaciones del usuario y devuelve el contador", async () => {
        await expect(service.marcarLeida("7", 5)).resolves.toEqual({ unread_count: 2 });
        expect(notificacionesRepository.marcarLeida).toHaveBeenCalledWith("7", 5);
    });

    it("rechaza un id inválido al marcar", async () => {
        await expect(service.marcarLeida("x", 5)).rejects.toMatchObject({ code: ErrorCode.VALIDATION_ERROR });
    });

    it("marcar todas deja el contador en cero", async () => {
        await expect(service.marcarTodasLeidas(5)).resolves.toEqual({ unread_count: 0 });
    });
});

describe("NotificacionesService.responderEliminacion", () => {
    const OFERTA = {
        id: "7",
        event: "compartido.desvinculado",
        data: { actorName: "Juan", offerDelete: true, ownGastoId: 40 },
        read_at: null,
    };
    let notificacionesRepository;
    let gastosService;
    let service;

    beforeEach(() => {
        notificacionesRepository = {
            getForUpdate: vi.fn(async () => [OFERTA]),
            guardarRespuestaEliminacion: vi.fn(async (id, userId, answer) => [
                { ...OFERTA, read_at: "2026-11-28", data: { ...OFERTA.data, deleteAnswer: answer } },
            ]),
            contarNoLeidas: vi.fn(async () => 0),
        };
        gastosService = { delete: vi.fn(async () => ({ id: 40 })) };
        service = new NotificacionesService({
            notificacionesRepository,
            gastosService,
            runInTransaction: (fn) => fn(),
        });
    });

    it("al aceptar elimina el gasto propio y guarda la respuesta", async () => {
        const result = await service.responderEliminacion("7", 5, true);

        expect(gastosService.delete).toHaveBeenCalledWith(40, 5);
        expect(notificacionesRepository.guardarRespuestaEliminacion).toHaveBeenCalledWith("7", 5, "DELETED");
        expect(result.notification.data.deleteAnswer).toBe("DELETED");
        expect(result.unread_count).toBe(0);
    });

    it("al rechazar conserva el gasto y guarda la respuesta", async () => {
        await service.responderEliminacion("7", 5, false);

        expect(gastosService.delete).not.toHaveBeenCalled();
        expect(notificacionesRepository.guardarRespuestaEliminacion).toHaveBeenCalledWith("7", 5, "KEPT");
    });

    it("si el gasto ya no existe igual registra la respuesta", async () => {
        gastosService.delete.mockRejectedValue(Object.assign(new Error("x"), { code: ErrorCode.EXPENSE_NOT_FOUND }));

        await expect(service.responderEliminacion("7", 5, true)).resolves.toBeTruthy();
        expect(notificacionesRepository.guardarRespuestaEliminacion).toHaveBeenCalledWith("7", 5, "DELETED");
    });

    it("una notificación ya respondida no se vuelve a aplicar", async () => {
        notificacionesRepository.getForUpdate.mockResolvedValue([
            { ...OFERTA, data: { ...OFERTA.data, deleteAnswer: "KEPT" } },
        ]);

        const result = await service.responderEliminacion("7", 5, true);

        expect(gastosService.delete).not.toHaveBeenCalled();
        expect(notificacionesRepository.guardarRespuestaEliminacion).not.toHaveBeenCalled();
        expect(result.notification.data.deleteAnswer).toBe("KEPT");
    });

    it("rechaza una notificación ajena o inexistente", async () => {
        notificacionesRepository.getForUpdate.mockResolvedValue([]);

        await expect(service.responderEliminacion("7", 5, true)).rejects.toMatchObject({
            code: ErrorCode.NOTIFICATION_NOT_FOUND,
        });
    });

    it("rechaza una notificación que no ofrece eliminar", async () => {
        notificacionesRepository.getForUpdate.mockResolvedValue([
            { ...OFERTA, data: { actorName: "Juan", ownGastoId: 40 } },
        ]);

        await expect(service.responderEliminacion("7", 5, true)).rejects.toMatchObject({
            code: ErrorCode.NOTIFICATION_WITHOUT_ACTION,
        });
        expect(gastosService.delete).not.toHaveBeenCalled();
    });

    it("al aceptar la baja de una entidad elimina la entidad propia sin avisar de vuelta", async () => {
        const entidadesService = { eliminar: vi.fn(async () => ({ id: 70 })) };
        service = new NotificacionesService({
            notificacionesRepository,
            gastosService,
            entidadesService,
            runInTransaction: (fn) => fn(),
        });
        notificacionesRepository.getForUpdate.mockResolvedValue([
            {
                id: "8",
                event: "entidad.eliminada",
                data: { actorName: "Juan", offerDelete: true, entityId: 70 },
            },
        ]);

        await service.responderEliminacion("8", 5, true);

        expect(entidadesService.eliminar).toHaveBeenCalledWith(70, 5, { avisar: false });
        expect(gastosService.delete).not.toHaveBeenCalled();
        expect(notificacionesRepository.guardarRespuestaEliminacion).toHaveBeenCalledWith("8", 5, "DELETED");
    });

    it("la baja de una entidad sin nada que borrar no tiene respuesta", async () => {
        notificacionesRepository.getForUpdate.mockResolvedValue([
            { id: "8", event: "entidad.eliminada", data: { actorName: "Juan" } },
        ]);

        await expect(service.responderEliminacion("8", 5, true)).rejects.toMatchObject({
            code: ErrorCode.NOTIFICATION_WITHOUT_ACTION,
        });
    });

    it("exige una respuesta booleana", async () => {
        await expect(service.responderEliminacion("7", 5, "si")).rejects.toMatchObject({
            code: ErrorCode.VALIDATION_ERROR,
        });
    });
});

describe("reglas de notificación", () => {
    it("no notifica la acción propia ni un evento desconocido", () => {
        expect(debeNotificar(5, "edicion.aprobada", { actorId: "5" })).toBe(false);
        expect(debeNotificar(5, "otro.evento", {})).toBe(false);
        expect(debeNotificar(5, "edicion.aprobada", { actorId: 6 })).toBe(true);
    });

    it("no guarda avisos de un usuario sin notificaciones en su plan", async () => {
        const repository = { create: vi.fn(async () => [{ id: 9 }]), getGastoContext: vi.fn(async () => []) };
        const gratis = createNotificationRecorder(repository, async () => false);
        const pago = createNotificationRecorder(repository, async () => true);

        expect(await gratis(5, "edicion.aprobada", { actorId: 6 })).toBeNull();
        expect(repository.create).not.toHaveBeenCalled();
        expect(await pago(5, "edicion.aprobada", { actorId: 6 })).toEqual({ id: 9 });
    });

    it("guarda solo los campos conocidos y sin nulos", () => {
        expect(
            datosDeNotificacion({ actorName: "Ana", entityId: null, gastoId: 8, secreto: "x", confirmedPayments: 0 }),
        ).toEqual({ actorName: "Ana", confirmedPayments: 0 });
    });
});
