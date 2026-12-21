import { describe, it, expect, vi, beforeEach } from "vitest";
import { AuthController } from "../controller/auth.controller.js";
import { ErrorCode } from "../utils/errors.js";

function makeRes() {
    const res = {};
    res.status = vi.fn().mockReturnValue(res);
    res.json = vi.fn().mockReturnValue(res);
    return res;
}

function makeReq(overrides = {}) {
    return { body: {}, params: {}, headers: {}, ip: "1.2.3.4", ...overrides };
}

describe("AuthController", () => {
    let authService;
    let controller;

    beforeEach(() => {
        authService = {
            register: vi.fn(),
            login: vi.fn(),
            firebaseLogin: vi.fn(),
        };
        controller = new AuthController(authService);
    });

    describe("register", () => {
        it("responde 200 cuando el registro es exitoso", async () => {
            const req = makeReq({ body: { name: "Juan", email: "juan@test.com", password: "1234" } });
            const res = makeRes();
            authService.register.mockResolvedValue();

            await controller.register(req, res);

            expect(authService.register).toHaveBeenCalledWith("Juan", "juan@test.com", "1234", { clientIp: "1.2.3.4" });
            expect(res.json).toHaveBeenCalledWith({ message: "Usuario creado con éxito" });
        });

        it("ignora un firebaseId enviado por el cliente", async () => {
            const req = makeReq({ body: { name: "Juan", email: "juan@test.com", password: "1234", firebaseId: "fb123" } });
            const res = makeRes();
            authService.register.mockResolvedValue();

            await controller.register(req, res);

            expect(authService.register).toHaveBeenCalledWith("Juan", "juan@test.com", "1234", { clientIp: "1.2.3.4" });
        });

        it("responde 400 cuando faltan campos obligatorios", async () => {
            const req = makeReq({ body: { email: "juan@test.com" } });
            const res = makeRes();

            await controller.register(req, res);

            expect(res.status).toHaveBeenCalledWith(400);
            expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ error: "Faltan campos", code: ErrorCode.VALIDATION_ERROR }));
            expect(authService.register).not.toHaveBeenCalled();
        });

        it("responde 500 cuando el servicio lanza un error", async () => {
            const req = makeReq({ body: { name: "Juan", email: "juan@test.com", password: "1234" } });
            const res = makeRes();
            authService.register.mockRejectedValue(new Error("DB error"));

            await controller.register(req, res);

            expect(res.status).toHaveBeenCalledWith(500);
            expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ error: expect.stringContaining("Error en el servidor") }));
        });
    });

    describe("login", () => {
        it("responde con token cuando el login es exitoso", async () => {
            const req = makeReq({ body: { email: "juan@test.com", password: "1234" } });
            const res = makeRes();
            authService.login.mockResolvedValue({ token: "jwt-token" });

            await controller.login(req, res);

            expect(authService.login).toHaveBeenCalledWith("juan@test.com", "1234", { clientIp: "1.2.3.4" });
            expect(res.json).toHaveBeenCalledWith({ message: "Login exitoso", data: { token: "jwt-token" } });
        });

        it("responde 400 cuando faltan email o password", async () => {
            const req = makeReq({ body: { email: "juan@test.com" } });
            const res = makeRes();

            await controller.login(req, res);

            expect(res.status).toHaveBeenCalledWith(400);
            expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ error: "Faltan campos", code: ErrorCode.VALIDATION_ERROR }));
            expect(authService.login).not.toHaveBeenCalled();
        });

        it("responde 500 cuando el servicio lanza un error", async () => {
            const req = makeReq({ body: { email: "juan@test.com", password: "1234" } });
            const res = makeRes();
            authService.login.mockRejectedValue(new Error("DB error"));

            await controller.login(req, res);

            expect(res.status).toHaveBeenCalledWith(500);
            expect(res.json).toHaveBeenCalledWith({ error: "Error en el servidor" });
        });
    });

    describe("firebaseLogin", () => {
        it("responde con token cuando el login firebase es exitoso", async () => {
            const req = makeReq({ body: { idToken: "id-token", password: "1234", discardPassword: false } });
            const res = makeRes();
            authService.firebaseLogin.mockResolvedValue({ token: "jwt-token" });

            await controller.firebaseLogin(req, res);

            expect(authService.firebaseLogin).toHaveBeenCalledWith("id-token", { password: "1234", discardPassword: false }, { clientIp: "1.2.3.4" });
            expect(res.json).toHaveBeenCalledWith({ message: "Login exitoso", data: { token: "jwt-token" } });
        });

        it("responde 400 cuando solo llegan datos sin idToken", async () => {
            const req = makeReq({ body: { firebaseId: "fb123", name: "Juan", email: "juan@test.com" } });
            const res = makeRes();

            await controller.firebaseLogin(req, res);

            expect(res.status).toHaveBeenCalledWith(400);
            expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ error: "Token faltante", code: ErrorCode.VALIDATION_ERROR }));
            expect(authService.firebaseLogin).not.toHaveBeenCalled();
        });

        it("responde 500 cuando el servicio lanza un error", async () => {
            const req = makeReq({ body: { idToken: "id-token" } });
            const res = makeRes();
            authService.firebaseLogin.mockRejectedValue(new Error("DB error"));

            await controller.firebaseLogin(req, res);

            expect(res.status).toHaveBeenCalledWith(500);
            expect(res.json).toHaveBeenCalledWith({ error: "Error en el servidor" });
        });
    });
});
