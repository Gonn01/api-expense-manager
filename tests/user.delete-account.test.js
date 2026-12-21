import { describe, it, expect, vi, beforeEach } from "vitest";
import bcrypt from "bcrypt";
import { UserController } from "../controller/user.controller.js";
import { UserService } from "../services/user.service.js";
import { REAUTH_MAX_AGE_SECONDS } from "../utils/reauthentication.js";
import { ErrorCode } from "../utils/errors.js";

vi.mock("../config/env.js", () => ({
    JWT_SECRET: "secreto-de-test",
    DATABASE_URL: "postgres://no-usar",
    DATABASE_SSL: undefined,
    BEAMS_INSTANCE_ID: undefined,
    BEAMS_SECRET_KEY: undefined,
    FIREBASE_PROJECT_ID: undefined,
    FIREBASE_WEB_API_KEY: undefined,
    FIREBASE_CLIENT_EMAIL: undefined,
    FIREBASE_PRIVATE_KEY: undefined,
    PUSHER_APP_ID: undefined,
    PUSHER_KEY: undefined,
    PUSHER_SECRET: undefined,
    PUSHER_CLUSTER: undefined,
}));
vi.mock("../utils/pusher.js", () => ({
    userChannel: (userId) => `private-notificaciones-${userId}`,
    authorizePusherChannel: vi.fn(),
    triggerCompartidos: vi.fn(),
}));

const NOW_MS = 1_764_400_000_000;
const nowSeconds = NOW_MS / 1000;

function makeRes() {
    const res = {};
    res.status = vi.fn().mockReturnValue(res);
    res.json = vi.fn().mockReturnValue(res);
    return res;
}

describe("eliminar la cuenta", () => {
    let userRepository;
    let movementsRepository;
    let entidadesService;
    let rateLimitService;
    let verifyIdToken;
    let removePushDevices;
    let identity;

    const makeService = (overrides = {}) =>
        new UserService({
            userRepository,
            rateLimitService,
            entidadesService,
            movementsRepository,
            verifyIdToken,
            removePushDevices,
            identity,
            runInTransaction: (fn) => fn(),
            now: () => NOW_MS,
            ...overrides,
        });

    beforeEach(() => {
        userRepository = {
            getPasswordInfo: vi.fn(),
            lockForDeletion: vi
                .fn()
                .mockResolvedValue([{ id: 1, name: "Ana", email: "ana@test.com", firebase_user_id: "fb-ana" }]),
            getActiveEntityIds: vi.fn().mockResolvedValue([{ id: 10 }, { id: 11 }]),
            detachSharesWithOthers: vi.fn().mockResolvedValue([{ id: 99 }]),
            unlinkFromOthers: vi.fn().mockResolvedValue([
                { id: 50, deleted: false },
                { id: 51, deleted: true },
            ]),
            deleteAccountData: vi.fn().mockResolvedValue([{ id: 1 }]),
        };
        movementsRepository = {
            createGastoLogs: vi.fn().mockResolvedValue([]),
            createEntidadLogs: vi.fn().mockResolvedValue([]),
        };
        entidadesService = { eliminarVarias: vi.fn().mockResolvedValue([]) };
        rateLimitService = { consume: vi.fn().mockResolvedValue(), reset: vi.fn().mockResolvedValue() };
        verifyIdToken = vi.fn();
        removePushDevices = vi.fn().mockResolvedValue();
        identity = null;
    });

    describe("cuenta con contraseña", () => {
        beforeEach(async () => {
            userRepository.getPasswordInfo.mockResolvedValue([
                { password: await bcrypt.hash("actual", 4), email: "ana@test.com", firebase_user_id: null },
            ]);
        });

        it("rechaza sin contraseña o con una incorrecta y no borra nada", async () => {
            const service = makeService();

            await expect(service.deleteAccount(1, {})).rejects.toMatchObject({ code: ErrorCode.INCORRECT_PASSWORD });
            await expect(service.deleteAccount(1, { password: "mal" })).rejects.toMatchObject({
                code: ErrorCode.INCORRECT_PASSWORD,
            });
            expect(userRepository.deleteAccountData).not.toHaveBeenCalled();
        });

        it("con la contraseña correcta elimina en un lote las entidades activas y después los datos", async () => {
            await expect(makeService().deleteAccount(1, { password: "actual" })).resolves.toEqual({ deleted: true });

            expect(entidadesService.eliminarVarias.mock.calls).toEqual([[[10, 11], 1]]);
            expect(userRepository.deleteAccountData).toHaveBeenCalledWith(1);
            expect(removePushDevices).toHaveBeenCalledWith(1);
        });

        it("registra la baja del vínculo en los gastos y entidades de los demás", async () => {
            await makeService().deleteAccount(1, { password: "actual" });

            expect(movementsRepository.createGastoLogs).toHaveBeenCalledWith([
                { gastoId: 99, movementType: "UNSHARED" },
            ]);
            expect(movementsRepository.createEntidadLogs).toHaveBeenCalledWith([
                { entidadId: 50, movementType: "UNLINK", detail: "Desvinculada de Ana (ana@test.com)" },
            ]);
        });

        it("limita los intentos con la contraseña", async () => {
            rateLimitService.consume.mockRejectedValue(Object.assign(new Error("limite"), { code: ErrorCode.TOO_MANY_ATTEMPTS }));

            await expect(makeService().deleteAccount(1, { password: "actual" })).rejects.toMatchObject({
                code: ErrorCode.TOO_MANY_ATTEMPTS,
            });
            expect(userRepository.deleteAccountData).not.toHaveBeenCalled();
        });
    });

    describe("cuenta solo con Google", () => {
        beforeEach(() => {
            userRepository.getPasswordInfo.mockResolvedValue([
                { password: null, email: "ana@test.com", firebase_user_id: "fb-ana" },
            ]);
        });

        it("exige un inicio de sesión con Google", async () => {
            await expect(makeService().deleteAccount(1, {})).rejects.toMatchObject({ code: ErrorCode.REAUTHENTICATION_REQUIRED });
            expect(verifyIdToken).not.toHaveBeenCalled();
        });

        it("rechaza un inicio de sesión viejo", async () => {
            verifyIdToken.mockResolvedValue({
                firebaseId: "fb-ana",
                authTime: nowSeconds - REAUTH_MAX_AGE_SECONDS - 1,
            });

            await expect(makeService().deleteAccount(1, { idToken: "token" })).rejects.toMatchObject({
                code: ErrorCode.REAUTHENTICATION_REQUIRED,
            });
            expect(userRepository.deleteAccountData).not.toHaveBeenCalled();
        });

        it("rechaza el token de otra cuenta de Google", async () => {
            verifyIdToken.mockResolvedValue({ firebaseId: "fb-otro", authTime: nowSeconds });

            await expect(makeService().deleteAccount(1, { idToken: "token" })).rejects.toMatchObject({
                code: ErrorCode.REAUTHENTICATION_REQUIRED,
            });
        });

        it("con un inicio de sesión reciente de la misma cuenta la elimina", async () => {
            verifyIdToken.mockResolvedValue({ firebaseId: "fb-ana", authTime: nowSeconds - 30 });

            await expect(makeService().deleteAccount(1, { idToken: "token" })).resolves.toEqual({ deleted: true });
            expect(verifyIdToken).toHaveBeenCalledWith("token");
        });
    });

    it("con Firebase configurado borra también la cuenta de Firebase", async () => {
        userRepository.getPasswordInfo.mockResolvedValue([
            { password: null, email: "ana@test.com", firebase_user_id: "fb-ana" },
        ]);
        identity = {
            isConfigured: true,
            hasPasswordProvider: vi.fn().mockResolvedValue(true),
            signInWithPassword: vi.fn().mockResolvedValue({ idToken: "x", uid: "fb-ana" }),
            deleteUser: vi.fn().mockResolvedValue(true),
        };

        await makeService().deleteAccount(1, { password: "actual" });

        expect(identity.signInWithPassword).toHaveBeenCalledWith("ana@test.com", "actual");
        expect(identity.deleteUser).toHaveBeenCalledWith({ uid: "fb-ana", email: "ana@test.com" });
    });

    it("si falla el borrado en Firebase no da por eliminada la cuenta", async () => {
        userRepository.getPasswordInfo.mockResolvedValue([
            { password: null, email: "ana@test.com", firebase_user_id: "fb-ana" },
        ]);
        identity = {
            isConfigured: true,
            hasPasswordProvider: vi.fn().mockResolvedValue(true),
            signInWithPassword: vi.fn().mockResolvedValue({ idToken: "x", uid: "fb-ana" }),
            deleteUser: vi.fn().mockRejectedValue(new Error("firebase caído")),
        };

        await expect(makeService().deleteAccount(1, { password: "actual" })).rejects.toThrow("firebase caído");
        expect(removePushDevices).not.toHaveBeenCalled();
    });

    it("el controller pasa la contraseña y el token de Google al servicio", async () => {
        const userService = { deleteAccount: vi.fn().mockResolvedValue({ deleted: true }) };
        const res = makeRes();

        await new UserController(userService).deleteAccount(
            { headers: {}, body: { password: "p", id_token: "t" }, session: { userId: 7 } },
            res,
        );

        expect(userService.deleteAccount).toHaveBeenCalledWith(7, { password: "p", idToken: "t" });
        expect(res.json).toHaveBeenCalledWith({ message: "Cuenta eliminada", data: { deleted: true } });
    });
});
