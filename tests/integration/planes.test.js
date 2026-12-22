import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
    createEntity,
    createExpense,
    createUser,
    executeQuery,
    resetDatabase,
    sentEvents,
    settleNotifications,
    startApi,
    stopApi,
} from "./support/harness.js";
import { ErrorCode } from "../../utils/errors.js";
import { INVITADOS_POR_MES, LIMITES_GRATIS } from "../../utils/planes.js";

let ana;

beforeAll(startApi);
afterAll(stopApi);

beforeEach(async () => {
    await resetDatabase();
    ana = await createUser("Ana", { plan: "GRATIS" });
});

async function crearEntidades(user, cantidad) {
    const ids = [];
    for (let i = 0; i < cantidad; i += 1) ids.push(await createEntity(user, `Entidad ${i}`));
    return ids;
}

describe("plan Gratis", () => {
    it("GET /user/plan informa el plan, los límites y el uso", async () => {
        const entidad = await createEntity(ana);
        await createExpense(ana, entidad);

        const response = await ana.get("/user/plan");

        expect(response.status).toBe(200);
        expect(response.data).toEqual({
            plan: "GRATIS",
            bonus: false,
            limits: LIMITES_GRATIS,
            usage: { entities: 1, active_expenses: 1, categories: 0, linked_people: 0 },
            referrals: {
                effective: 0,
                per_reward: INVITADOS_POR_MES,
                next_reward_at: INVITADOS_POR_MES,
                remaining: INVITADOS_POR_MES,
                bonus_until: null,
                banked_months: 0,
            },
        });
    });

    it("no deja crear más entidades que el límite", async () => {
        await crearEntidades(ana, LIMITES_GRATIS.entities);

        const response = await ana.post("/entidades-financieras", { name: "Una más" });

        expect(response.status).toBe(403);
        expect(response.code).toBe(ErrorCode.PLAN_ENTITY_LIMIT);
    });

    it("no deja crear más gastos activos que el límite", async () => {
        const entidad = await createEntity(ana);
        await executeQuery(
            `INSERT INTO purchases (amount, number_of_quotas, currency_type, name, financial_entity_id, fixed_expense, type)
             SELECT 100, 1, 'ARS', 'Fijo ' || n, $1, true, 'EGRESO' FROM generate_series(1, $2::int) n`,
            [entidad, LIMITES_GRATIS.active_expenses],
        );

        const response = await ana.post("/gastos", {
            financial_entity_id: entidad,
            name: "Otro",
            amount: 100,
            number_of_quotas: 1,
            currency_type: "ARS",
            fixed_expense: false,
            type: "EGRESO",
        });

        expect(response.status).toBe(403);
        expect(response.code).toBe(ErrorCode.PLAN_EXPENSE_LIMIT);
    });

    it("no deja crear más categorías propias que el límite", async () => {
        for (let i = 0; i < LIMITES_GRATIS.categories; i += 1) {
            expect((await ana.post("/categorias", { name: `Cat ${i}` })).status).toBe(201);
        }

        const response = await ana.post("/categorias", { name: "Otra" });

        expect(response.status).toBe(403);
        expect(response.code).toBe(ErrorCode.PLAN_CATEGORY_LIMIT);
    });

    it("no deja vincular más personas que el límite, pero sí cambiar la persona de una entidad ya vinculada", async () => {
        const limite = LIMITES_GRATIS.linked_people;
        const personas = [];
        for (let i = 0; i < limite + 2; i += 1) personas.push(await createUser(`Persona${i}`));
        const entidades = await crearEntidades(ana, limite + 1);
        for (let i = 0; i < limite; i += 1) {
            const vinculo = await ana.put(`/entidades-financieras/${entidades[i]}/vincular-usuario`, { email: personas[i].email });
            expect(vinculo.status).toBe(200);
        }

        const unaMas = await ana.put(`/entidades-financieras/${entidades[limite]}/vincular-usuario`, {
            email: personas[limite].email,
        });
        const creadaVinculada = await ana.post("/entidades-financieras", { name: "Nueva", email: personas[limite].email });
        const cambio = await ana.put(`/entidades-financieras/${entidades[0]}/vincular-usuario`, {
            email: personas[limite + 1].email,
        });

        expect(LIMITES_GRATIS.linked_people).toBe(6);
        expect(unaMas.code).toBe(ErrorCode.PLAN_LINK_LIMIT);
        expect(creadaVinculada.code).toBe(ErrorCode.PLAN_LINK_LIMIT);
        expect(cambio.status).toBe(200);
    });

    it("deja restaurar gastos y entidades eliminadas", async () => {
        const entidad = await createEntity(ana);
        const gasto = await createExpense(ana, entidad);
        await ana.delete(`/gastos/${gasto}`);
        const otra = await createEntity(ana, "Otra");
        await ana.delete(`/entidades-financieras/${otra}`);

        const gastoRestaurado = await ana.post(`/gastos/${gasto}/restaurar`);
        const entidadRestaurada = await ana.put(`/entidades-financieras/${otra}/restaurar`);

        expect(gastoRestaurado.status).toBe(200);
        expect(entidadRestaurada.status).toBe(200);
    });

    it("no tiene notificaciones, pero sí las solicitudes de compartidos", async () => {
        const beto = await createUser("Beto");
        const entidad = await createEntity(beto, "Con Ana");
        await beto.put(`/entidades-financieras/${entidad}/vincular-usuario`, { email: ana.email });
        await createExpense(beto, entidad);
        await settleNotifications();

        const bandeja = await ana.get("/notificaciones");
        const pendientes = await ana.get("/notificaciones/pendientes");
        const [{ total }] = await executeQuery(
            "SELECT count(*)::int AS total FROM notifications WHERE user_id = $1",
            [ana.id],
        );

        expect(sentEvents.some((e) => e.userId === Number(ana.id))).toBe(true);
        expect(bandeja.code).toBe(ErrorCode.PLAN_NOTIFICATIONS_NOT_INCLUDED);
        expect(pendientes.status).toBe(200);
        expect(total).toBe(0);
    });

    it("solo muestra los cierres de los últimos 3 meses", async () => {
        const [viejo, reciente] = await executeQuery(
            `INSERT INTO settlement_snapshots (user_id, month, started_at, finished_at, items, totals)
             VALUES ($1, '2020-01', now() - interval '5 months', now() - interval '5 months', '[]', '{}'),
                    ($1, '2026-12', now(), now(), '[]', '{}')
             RETURNING id`,
            [ana.id],
        );

        const listado = await ana.get("/settlement/snapshots");
        const detalleViejo = await ana.get(`/settlement/snapshots/${viejo.id}`);

        expect(listado.data.items.map((s) => Number(s.id))).toEqual([Number(reciente.id)]);
        expect(detalleViejo.code).toBe(ErrorCode.PLAN_HISTORY_LIMIT);
    });
});

describe("plan Pago", () => {
    it("no tiene límites y puede restaurar", async () => {
        await executeQuery("UPDATE users SET plan = 'PAGO' WHERE id = $1", [ana.id]);
        await crearEntidades(ana, LIMITES_GRATIS.entities);
        const extra = await createEntity(ana, "Extra");
        await ana.delete(`/entidades-financieras/${extra}`);

        const restaurada = await ana.put(`/entidades-financieras/${extra}/restaurar`);
        const plan = await ana.get("/user/plan");

        expect(restaurada.status).toBe(200);
        expect(plan.data.plan).toBe("PAGO");
        expect(plan.data.limits).toBeNull();
    });
});
