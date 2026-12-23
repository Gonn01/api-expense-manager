import { describe, expect, it } from "vitest";
import { referralEmailKey } from "../utils/normalize-email.js";

describe("referralEmailKey", () => {
    it("los alias con + y los puntos de Gmail dan la misma casilla", () => {
        const claves = ["ana+1@gmail.com", "ana+2@gmail.com", "a.na@gmail.com", " Ana@GoogleMail.com "].map(
            referralEmailKey,
        );

        expect(new Set(claves)).toEqual(new Set(["ana@gmail.com"]));
    });

    it("en otros dominios saca el alias con + pero conserva los puntos", () => {
        expect(referralEmailKey("Juan.Perez+promo@Empresa.com.ar")).toBe("juan.perez@empresa.com.ar");
        expect(referralEmailKey("juanperez@empresa.com.ar")).not.toBe(referralEmailKey("juan.perez@empresa.com.ar"));
    });

    it("dominios o casillas distintas siguen siendo personas distintas", () => {
        expect(referralEmailKey("ana@gmail.com")).not.toBe(referralEmailKey("ana@hotmail.com"));
        expect(referralEmailKey("ana@gmail.com")).not.toBe(referralEmailKey("anita@gmail.com"));
    });
});
