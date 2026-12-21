import { describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({ WEB_PROXY_SECRET: "secreto-del-proxy" }));
vi.mock("../config/env.js", () => env);

import { getClientIp } from "../utils/client-ip.js";

const request = (headers = {}) => ({ ip: "9.9.9.9", headers });

describe("getClientIp", () => {
    it("usa la IP que manda la web cuando el secreto coincide", () => {
        expect(getClientIp(request({
            "x-web-proxy-secret": "secreto-del-proxy",
            "x-web-client-ip": "1.2.3.4",
        }))).toBe("1.2.3.4");
    });

    it("ignora la IP declarada sin el secreto o con uno incorrecto", () => {
        expect(getClientIp(request({ "x-web-client-ip": "1.2.3.4" }))).toBe("9.9.9.9");
        expect(getClientIp(request({ "x-web-proxy-secret": "otro", "x-web-client-ip": "1.2.3.4" }))).toBe("9.9.9.9");
    });

    it("ignora un valor que no es una IP", () => {
        expect(getClientIp(request({
            "x-web-proxy-secret": "secreto-del-proxy",
            "x-web-client-ip": "cualquier-cosa",
        }))).toBe("9.9.9.9");
        expect(getClientIp(request({ "x-web-proxy-secret": "secreto-del-proxy" }))).toBe("9.9.9.9");
    });
});
