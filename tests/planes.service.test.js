import { describe, it, expect, vi, beforeEach } from "vitest";
import { PlanesService } from "../services/planes.service.js";
import { ErrorCode } from "../utils/errors.js";
import { LIMITES_GRATIS, inicioDelHistorial, laterDate } from "../utils/planes.js";

const USER = 1;
const USO_VACIO = { entities: 0, active_expenses: 0, categories: 0, linked_people: 0 };

describe("PlanesService", () => {
    let planesRepository;
    let service;

    const conPlan = (plan, uso = {}) => {
        planesRepository.getPlan.mockResolvedValue(plan);
        planesRepository.getUsage.mockResolvedValue({ ...USO_VACIO, ...uso });
    };

    beforeEach(() => {
        planesRepository = { getPlan: vi.fn(), getUsage: vi.fn() };
        service = new PlanesService({ planesRepository });
    });

    describe("resumen", () => {
        it("devuelve los límites del plan Gratis y el uso", async () => {
            conPlan("GRATIS", { entities: 3 });

            const resumen = await service.resumen(USER);

            expect(resumen).toEqual({ plan: "GRATIS", limits: LIMITES_GRATIS, usage: { ...USO_VACIO, entities: 3 } });
        });

        it("el plan Pago no tiene límites", async () => {
            conPlan("PAGO");

            expect((await service.resumen(USER)).limits).toBeNull();
        });
    });

    const limites = [
        ["assertPuedeCrearEntidad", "entities", ErrorCode.PLAN_ENTITY_LIMIT],
        ["assertPuedeCrearGasto", "active_expenses", ErrorCode.PLAN_EXPENSE_LIMIT],
        ["assertPuedeCrearCategoria", "categories", ErrorCode.PLAN_CATEGORY_LIMIT],
        ["assertPuedeVincular", "linked_people", ErrorCode.PLAN_LINK_LIMIT],
    ];

    describe.each(limites)("%s", (metodo, campo, code) => {
        it("deja pasar por debajo del límite", async () => {
            conPlan("GRATIS", { [campo]: LIMITES_GRATIS[campo] - 1 });

            await expect(service[metodo](USER)).resolves.toBeUndefined();
            expect(planesRepository.getPlan).toHaveBeenCalledWith(USER, { forUpdate: true });
        });

        it("rechaza al llegar al límite", async () => {
            conPlan("GRATIS", { [campo]: LIMITES_GRATIS[campo] });

            await expect(service[metodo](USER)).rejects.toMatchObject({
                code,
                status: 403,
                details: { limit: LIMITES_GRATIS[campo] },
            });
        });

        it("el plan Pago no tiene límite ni cuenta el uso", async () => {
            conPlan("PAGO", { [campo]: 1000 });

            await expect(service[metodo](USER)).resolves.toBeUndefined();
            expect(planesRepository.getUsage).not.toHaveBeenCalled();
        });
    });

    it("volver a vincular una entidad ya vinculada no suma una persona", async () => {
        conPlan("GRATIS", { linked_people: LIMITES_GRATIS.linked_people });

        await expect(service.assertPuedeVincular(USER, true)).resolves.toBeUndefined();
        expect(planesRepository.getPlan).not.toHaveBeenCalled();
    });

    it("las notificaciones son solo del plan Pago", async () => {
        conPlan("GRATIS");
        expect(await service.incluyeNotificaciones(USER)).toBe(false);
        await expect(service.assertIncluyeNotificaciones(USER)).rejects.toMatchObject({
            code: ErrorCode.PLAN_NOTIFICATIONS_NOT_INCLUDED,
        });

        conPlan("PAGO");
        expect(await service.incluyeNotificaciones(USER)).toBe(true);
        await expect(service.assertIncluyeNotificaciones(USER)).resolves.toBeUndefined();
    });

    it("el historial del plan Gratis empieza 3 meses atrás y el de Pago no tiene inicio", async () => {
        const ahora = new Date("2026-12-15T12:00:00Z");

        conPlan("GRATIS");
        expect(await service.inicioDelHistorial(USER, ahora)).toEqual(new Date("2026-09-15T12:00:00Z"));

        conPlan("PAGO");
        expect(await service.inicioDelHistorial(USER, ahora)).toBeNull();
    });
});

describe("utils de planes", () => {
    it("inicioDelHistorial resta meses", () => {
        expect(inicioDelHistorial(3, new Date("2026-03-10T00:00:00Z"))).toEqual(new Date("2025-12-10T00:00:00Z"));
    });

    it("laterDate elige la fecha más reciente e ignora la que falta", () => {
        const a = new Date("2026-01-01");
        const b = new Date("2026-02-01");
        expect(laterDate(a, b)).toEqual(b);
        expect(laterDate(null, b)).toBe(b);
        expect(laterDate(a, null)).toBe(a);
    });
});
