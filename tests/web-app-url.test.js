import { describe, it, expect } from "vitest";
import { resolveWebAppUrl } from "../utils/web-app-url.js";

describe("resolveWebAppUrl", () => {
    it("usa la dirección configurada sin la barra final", () => {
        expect(resolveWebAppUrl("https://web.test/", "production")).toBe("https://web.test");
    });

    it("en producción sin WEB_APP_URL corta el arranque con un error claro", () => {
        expect(() => resolveWebAppUrl(undefined, "production")).toThrow(/WEB_APP_URL/);
        expect(() => resolveWebAppUrl("  ", "production")).toThrow(/WEB_APP_URL/);
    });

    it("en desarrollo y en tests usa el servidor de Vite por defecto", () => {
        expect(resolveWebAppUrl(undefined, "development")).toBe("http://localhost:5173");
        expect(resolveWebAppUrl(undefined, "test")).toBe("http://localhost:5173");
        expect(resolveWebAppUrl(undefined, undefined)).toBe("http://localhost:5173");
    });
});
