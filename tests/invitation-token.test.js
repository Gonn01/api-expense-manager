import { describe, it, expect, vi } from "vitest";

vi.mock("../config/env.js", () => ({ WEB_APP_URL: "https://web.test" }));

const { hashInvitationToken, invitationUrl, newInvitationToken } = await import("../utils/invitation-token.js");

describe("token de invitación", () => {
    it("genera tokens aleatorios de 32 bytes, aptos para una URL", () => {
        const token = newInvitationToken();

        expect(Buffer.from(token, "base64url")).toHaveLength(32);
        expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
        expect(newInvitationToken()).not.toBe(token);
    });

    it("el hash es sha256 en hexadecimal, estable y distinto del token", () => {
        const hash = hashInvitationToken("abc");

        expect(hash).toMatch(/^[0-9a-f]{64}$/);
        expect(hashInvitationToken("abc")).toBe(hash);
        expect(hash).not.toBe("abc");
    });

    it("arma el link con la URL de la web configurada", () => {
        expect(invitationUrl("abc")).toBe("https://web.test/invitacion/abc");
        expect(invitationUrl("abc", "http://localhost:5173")).toBe("http://localhost:5173/invitacion/abc");
    });
});
