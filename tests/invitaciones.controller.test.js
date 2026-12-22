import { describe, it, expect, vi, beforeEach } from "vitest";
import { InvitacionesController } from "../controller/invitaciones.controller.js";
import { ErrorCode, customError } from "../utils/errors.js";

vi.mock("../utils/logs-custom.js", () => ({ logRed: vi.fn(), logYellow: vi.fn() }));

const makeRes = () => {
    const res = {};
    res.status = vi.fn(() => res);
    res.json = vi.fn(() => res);
    return res;
};

const makeReq = ({ params = {}, body = {}, userId = 1 } = {}) => ({ params, body, session: { userId } });

describe("InvitacionesController", () => {
    let service;
    let controller;

    beforeEach(() => {
        service = {
            invitar: vi.fn(),
            reenviar: vi.fn(),
            cancelar: vi.fn(),
            verPorToken: vi.fn(),
        };
        controller = new InvitacionesController(service);
    });

    it("invitar responde 201 con el link, tomando el usuario de la sesión", async () => {
        const data = { pending_invitation: { email: "nuevo@test.com" }, invitation_url: "https://web/invitacion/abc" };
        service.invitar.mockResolvedValue(data);
        const res = makeRes();

        await controller.invitar(makeReq({ params: { id: "7" }, body: { email: "nuevo@test.com", userId: 99 } }), res);

        expect(service.invitar).toHaveBeenCalledWith("7", 1, "nuevo@test.com");
        expect(res.status).toHaveBeenCalledWith(201);
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ data }));
    });

    it.each([[undefined], [""], ["sin-arroba"], [123]])("invitar responde 400 con el email %s", async (email) => {
        const res = makeRes();

        await controller.invitar(makeReq({ params: { id: "7" }, body: { email } }), res);

        expect(res.status).toHaveBeenCalledWith(400);
        expect(service.invitar).not.toHaveBeenCalled();
    });

    it("reenviar y cancelar pasan la entidad y el usuario de la sesión", async () => {
        await controller.reenviar(makeReq({ params: { id: "7" } }), makeRes());
        await controller.cancelar(makeReq({ params: { id: "7" } }), makeRes());

        expect(service.reenviar).toHaveBeenCalledWith("7", 1);
        expect(service.cancelar).toHaveBeenCalledWith("7", 1);
    });

    it("verPorToken devuelve el email y quien invita", async () => {
        service.verPorToken.mockResolvedValue({ email: "nuevo@test.com", inviter_name: "Ana" });
        const res = makeRes();

        await controller.verPorToken({ params: { token: "abc" }, headers: {}, ip: "203.0.113.7" }, res);

        expect(service.verPorToken).toHaveBeenCalledWith("abc", { clientIp: "203.0.113.7" });
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ data: { email: "nuevo@test.com", inviter_name: "Ana" } }));
    });

    it("verPorToken responde 410 si la invitación venció", async () => {
        service.verPorToken.mockRejectedValue(customError(ErrorCode.INVITATION_EXPIRED));
        const res = makeRes();

        await controller.verPorToken({ params: { token: "abc" } }, res);

        expect(res.status).toHaveBeenCalledWith(410);
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: ErrorCode.INVITATION_EXPIRED }));
    });
});
