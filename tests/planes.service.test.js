import { describe, it, expect, vi, beforeEach } from "vitest";
import { PlanesService } from "../services/planes.service.js";
import { ErrorCode } from "../utils/errors.js";
import {
    INVITADOS_POR_MES,
    LIMITES_GRATIS,
    inicioDelHistorial,
    laterDate,
    mesesPorInvitaciones,
    progresoDeInvitaciones,
} from "../utils/planes.js";

const USER = 1;
const USO_VACIO = { entities: 0, active_expenses: 0, categories: 0 };
const invitados = (cantidad) => Array.from({ length: cantidad }, (_, i) => `persona${i}@mail.com`);
const SIN_PREMIO = { plan: "GRATIS", bonus_until: null, months_granted: 0, banked_months: 0 };
const VENCE = "2027-02-22T12:00:00.000Z";

describe("PlanesService", () => {
    let planesRepository;
    let service;

    const conPlan = (plan, uso = {}) => {
        planesRepository.getPlan.mockResolvedValue(plan);
        planesRepository.getUsage.mockResolvedValue({ ...USO_VACIO, ...uso });
        planesRepository.getReferralState.mockResolvedValue({ ...SIN_PREMIO, plan });
    };

    const conInvitaciones = (efectivas, estado = {}) => {
        planesRepository.getEffectiveReferralEmails.mockResolvedValue(invitados(efectivas));
        planesRepository.getReferralState.mockResolvedValue({ ...SIN_PREMIO, ...estado });
    };

    beforeEach(() => {
        planesRepository = {
            getPlan: vi.fn(),
            getUsage: vi.fn(),
            getReferralState: vi.fn(async () => SIN_PREMIO),
            getEffectiveReferralEmails: vi.fn(async () => []),
            grantReferralMonths: vi.fn(async (userId, months) => [
                { plan: "GRATIS", bonus_until: VENCE, banked_months: 0, months },
            ]),
        };
        service = new PlanesService({ planesRepository });
    });

    describe("resumen", () => {
        it("devuelve los límites del plan Gratis y el uso", async () => {
            conPlan("GRATIS", { entities: 3 });

            const resumen = await service.resumen(USER);

            expect(resumen).toEqual({
                plan: "GRATIS",
                bonus: false,
                limits: LIMITES_GRATIS,
                usage: { ...USO_VACIO, entities: 3 },
                referrals: {
                    effective: 0,
                    per_reward: 3,
                    next_reward_at: 3,
                    remaining: 3,
                    bonus_until: null,
                    banked_months: 0,
                },
            });
        });

        it("con premio vigente el plan Gratis se ve como Pago por invitaciones, sin límites", async () => {
            conPlan("PAGO");
            conInvitaciones(4, { plan: "GRATIS", bonus_until: VENCE, months_granted: 1 });

            const resumen = await service.resumen(USER);

            expect(resumen).toMatchObject({ plan: "PAGO", bonus: true, limits: null });
            expect(resumen.referrals).toEqual({
                effective: 4,
                per_reward: 3,
                next_reward_at: 6,
                remaining: 2,
                bonus_until: VENCE,
                banked_months: 0,
            });
        });

        it("el plan Pago propio no es premio y muestra los meses guardados", async () => {
            conPlan("PAGO");
            conInvitaciones(3, { plan: "PAGO", months_granted: 1, banked_months: 1 });

            const resumen = await service.resumen(USER);

            expect(resumen.bonus).toBe(false);
            expect(resumen.referrals).toMatchObject({ effective: 3, next_reward_at: 6, banked_months: 1 });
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

    it("el plan Gratis no limita las personas vinculadas", () => {
        expect(LIMITES_GRATIS).not.toHaveProperty("linked_people");
        expect(service.assertPuedeVincular).toBeUndefined();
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
    describe("premiarInvitaciones", () => {
        it("bloquea la fila del usuario antes de contar", async () => {
            conInvitaciones(2);

            await expect(service.premiarInvitaciones(USER)).resolves.toBeNull();
            expect(planesRepository.getReferralState).toHaveBeenCalledWith(USER, { forUpdate: true });
            expect(planesRepository.grantReferralMonths).not.toHaveBeenCalled();
        });

        it.each([
            [3, 0, 1],
            [6, 0, 2],
            [6, 1, 1],
        ])("con %i efectivas y %i meses ya dados otorga %i", async (efectivas, dados, meses) => {
            conInvitaciones(efectivas, { months_granted: dados });

            const premio = await service.premiarInvitaciones(USER);

            expect(planesRepository.grantReferralMonths).toHaveBeenCalledWith(USER, meses);
            expect(premio).toMatchObject({ months: meses, banked: false, bonus_until: VENCE });
        });

        it("los alias con + y los puntos de Gmail cuentan como una sola persona", async () => {
            planesRepository.getReferralState.mockResolvedValue(SIN_PREMIO);
            planesRepository.getEffectiveReferralEmails.mockResolvedValue([
                "ana+1@gmail.com",
                "ana+2@gmail.com",
                "a.na@gmail.com",
            ]);

            await expect(service.premiarInvitaciones(USER)).resolves.toBeNull();
            expect((await service.resumen(USER)).referrals.effective).toBe(1);
        });

        it("no vuelve a dar un mes ya otorgado, ni quita meses si bajan las efectivas", async () => {
            conInvitaciones(5, { months_granted: 1 });
            await expect(service.premiarInvitaciones(USER)).resolves.toBeNull();

            conInvitaciones(2, { months_granted: 1 });
            await expect(service.premiarInvitaciones(USER)).resolves.toBeNull();

            expect(planesRepository.grantReferralMonths).not.toHaveBeenCalled();
        });

        it("a un usuario Pago le guarda el mes", async () => {
            conInvitaciones(3, { plan: "PAGO" });
            planesRepository.grantReferralMonths.mockResolvedValue([{ plan: "PAGO", bonus_until: null, banked_months: 1 }]);

            await expect(service.premiarInvitaciones(USER)).resolves.toEqual({
                months: 1,
                banked: true,
                bonus_until: null,
                banked_months: 1,
            });
        });

        it("sin usuario no hace nada", async () => {
            planesRepository.getReferralState.mockResolvedValue(null);

            await expect(service.premiarInvitaciones(USER)).resolves.toBeNull();
            expect(planesRepository.getEffectiveReferralEmails).not.toHaveBeenCalled();
        });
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

describe("progreso de invitaciones", () => {
    it.each([
        [0, 3, 3, 0],
        [2, 3, 1, 0],
        [3, 6, 3, 1],
        [7, 9, 2, 2],
    ])("con %i efectivas el próximo premio es a las %i, faltan %i y van %i meses", (efectivas, proximo, faltan, meses) => {
        expect(progresoDeInvitaciones(efectivas)).toEqual({
            effective: efectivas,
            per_reward: INVITADOS_POR_MES,
            next_reward_at: proximo,
            remaining: faltan,
        });
        expect(mesesPorInvitaciones(efectivas)).toBe(meses);
    });
});
