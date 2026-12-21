import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";

vi.mock("../config/env.js", () => ({ JWT_SECRET: "secreto-de-test", WEB_PROXY_SECRET: undefined }));
vi.mock("../utils/logs-custom.js", () => ({ logRed: vi.fn() }));

import { AuthController } from "../controller/auth.controller.js";
import { UserController } from "../controller/user.controller.js";
import { createVerifyToken } from "../middleware/verify-token.js";
import { signSessionToken } from "../utils/session-token.js";

const WEB = { "X-Web-Client": "1" };
const HTTPS = { "X-Forwarded-Proto": "https" };

let server;
let baseUrl;
let tokenVersion;

const issue = () => signSessionToken({ id: 7, token_version: tokenVersion });

const call = async (method, path, headers = {}, body = {}) => {
    const response = await fetch(`${baseUrl}${path}`, {
        method,
        headers: { "Content-Type": "application/json", ...headers },
        body: method === "GET" ? undefined : JSON.stringify(body),
    });
    return {
        status: response.status,
        body: await response.json(),
        setCookie: response.headers.get("set-cookie"),
    };
};

const login = async (headers = WEB) => {
    const response = await call("POST", "/login", headers, { email: "a@test.com", password: "secreta1" });
    return {
        ...response,
        cookie: response.setCookie?.split(";")[0],
        sessionId: response.body.data.session_id,
    };
};

const asWeb = ({ cookie, sessionId }) => ({ ...WEB, Cookie: cookie, "X-Session-Id": sessionId });

beforeAll(async () => {
    const auth = new AuthController({ login: async () => ({ user: { id: 7 }, token: issue() }) });
    const user = new UserController({
        updatePassword: async () => {
            tokenVersion += 1;
            return { has_password: true, token: issue() };
        },
        revokeSessions: async () => ({ revoked: true }),
        deleteAccount: async () => ({ deleted: true }),
    });
    const app = express();
    app.set("trust proxy", 1);
    app.use(express.json());
    app.post("/login", auth.login);
    app.post("/logout", auth.logout);
    app.use(createVerifyToken({ getTokenVersion: async () => [{ token_version: tokenVersion }] }));
    app.get("/me", (req, res) => res.json({ userId: req.session.userId }));
    app.put("/password", user.updatePassword);
    app.post("/revoke", user.revokeSessions);
    app.delete("/account", user.deleteAccount);
    await new Promise((resolve) => {
        server = app.listen(0, "127.0.0.1", resolve);
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(() => new Promise((resolve) => server.close(resolve)));

beforeEach(() => {
    tokenVersion = 0;
});

describe("sesión de la web en una cookie HttpOnly", () => {
    it("entrega el token en la cookie y no en el cuerpo", async () => {
        const { body, setCookie, sessionId } = await login({ ...WEB, ...HTTPS });

        expect(body.data).toEqual({ user: { id: 7 }, session_id: expect.any(String) });
        expect(sessionId).not.toHaveLength(0);
        expect(setCookie).toMatch(/^__Host-session=/);
        expect(setCookie).toContain("HttpOnly");
        expect(setCookie).toContain("Secure");
        expect(setCookie).toContain("SameSite=Strict");
        expect(setCookie).toContain("Path=/");
        expect(setCookie).toContain("Max-Age=604800");
        expect(setCookie).not.toContain("Domain");
    });

    it("sigue entregando el token en el cuerpo a los demás clientes, sin cookie", async () => {
        const { body, setCookie } = await login({});

        expect(body.data.token).toEqual(expect.any(String));
        expect(setCookie).toBeNull();
        const me = await call("GET", "/me", { Authorization: `Bearer ${body.data.token}` });
        expect(me.status).toBe(200);
    });

    it("acepta la cookie acompañada de su identificador de sesión", async () => {
        const session = await login();

        const me = await call("GET", "/me", asWeb(session));

        expect(me).toMatchObject({ status: 200, body: { userId: 7 } });
    });

    it("rechaza la cookie sola, como la mandaría otro sitio", async () => {
        const session = await login();

        expect((await call("GET", "/me", { Cookie: session.cookie })).status).toBe(401);
        expect((await call("GET", "/me", { ...WEB, Cookie: session.cookie })).status).toBe(401);
    });

    it("rechaza a una pestaña que quedó con la sesión anterior", async () => {
        const old = await login();
        const current = await login();

        const response = await call("GET", "/me", asWeb({ cookie: current.cookie, sessionId: old.sessionId }));

        expect(response.status).toBe(401);
    });

    it("no lee por HTTPS una cookie sin el prefijo __Host-", async () => {
        const session = await login();

        expect(session.cookie).toMatch(/^session=/);
        expect((await call("GET", "/me", { ...asWeb(session), ...HTTPS })).status).toBe(401);
    });

    it("cambiar la contraseña renueva la cookie e invalida la anterior", async () => {
        const session = await login();

        const changed = await call("PUT", "/password", asWeb(session), { new_password: "secreta2" });

        expect(changed.body.data).toEqual({ has_password: true, session_id: expect.any(String) });
        expect(changed.body.data.session_id).not.toBe(session.sessionId);
        const renewed = { cookie: changed.setCookie.split(";")[0], sessionId: changed.body.data.session_id };
        expect((await call("GET", "/me", asWeb(renewed))).status).toBe(200);
        expect((await call("GET", "/me", asWeb(session))).status).toBe(401);
    });

    it.each([
        ["cerrar sesión", "POST", "/logout"],
        ["cerrar todas las sesiones", "POST", "/revoke"],
        ["eliminar la cuenta", "DELETE", "/account"],
    ])("%s borra la cookie", async (_name, method, path) => {
        const session = await login();

        const response = await call(method, path, asWeb(session));

        expect(response.status).toBe(200);
        expect(response.setCookie).toMatch(/^session=;/);
        expect(response.setCookie).toContain("Expires=Thu, 01 Jan 1970");
    });

    it("cerrar sesión no borra la cookie de otra sesión y responde bien sin cookie", async () => {
        const old = await login();
        const current = await login();

        const stale = await call("POST", "/logout", asWeb({ cookie: current.cookie, sessionId: old.sessionId }));
        const empty = await call("POST", "/logout", WEB);

        expect(stale).toMatchObject({ status: 200, setCookie: null });
        expect(empty).toMatchObject({ status: 200, setCookie: null });
    });
});
