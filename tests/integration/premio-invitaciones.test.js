import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createEntity, createUser, executeQuery, requestWithToken, resetDatabase, sentEvents, settleNotifications, startApi, stopApi } from "./support/harness.js";
import { PlanesRepository } from "../../repositories/planes.repository.js";
import { PusherEvent } from "../../utils/enums.js";

let ana;

beforeAll(startApi);
afterAll(stopApi);

beforeEach(async () => {
    await resetDatabase();
    ana = await createUser("Ana");
});

async function publico(method, path, body) {
    const response = await requestWithToken(method, path, "", body);
    const json = await response.json().catch(() => null);
    return { status: response.status, data: json?.data, code: json?.code };
}

const emailDe = (nombre) => `${nombre.toLowerCase()}@invitada.test`;

async function invitar(nombre, de = ana) {
    const response = await de.post("/entidades-financieras", { name: nombre, email: emailDe(nombre), invitar: true });
    if (response.status !== 201) throw new Error(`No se pudo invitar a ${nombre}: ${response.status} ${response.code}`);
    return Number(response.data.id);
}

const registrar = (nombre) =>
    publico("POST", "/auth/register", { name: nombre, email: emailDe(nombre), password: "secreta1" });

const entrar = (nombre) => publico("POST", "/auth/login", { email: emailDe(nombre), password: "secreta1" });

async function registrarYEntrar(nombre) {
    await registrar(nombre);
    return entrar(nombre);
}

async function invitarYAceptar(nombres) {
    for (const nombre of nombres) await invitar(nombre);
    for (const nombre of nombres) await registrarYEntrar(nombre);
    await settleNotifications();
}

const pasarA = (plan, user = ana) => executeQuery("UPDATE users SET plan = $2 WHERE id = $1", [user.id, plan]);

async function estado(user = ana) {
    const [row] = await executeQuery(
        "SELECT plan, plan_bonus_until, referral_months_granted, plan_bonus_months_banked FROM users WHERE id = $1",
        [user.id],
    );
    return row;
}

async function premioCercaDe(intervalo, user = ana) {
    const [row] = await executeQuery(
        `SELECT plan_bonus_until BETWEEN now() + $2::interval - interval '5 minutes' AND now() + $2::interval AS ok
         FROM users WHERE id = $1`,
        [user.id, intervalo],
    );
    return row.ok;
}

async function extendidoDesde(base, intervalo, user = ana) {
    const [row] = await executeQuery(
        `SELECT plan_bonus_until::text AS real, ($2::text::timestamptz + $3::interval)::text AS esperado,
                (plan_bonus_until - $2::text::timestamptz)::text AS diferencia,
                referral_months_granted, plan_bonus_months_banked, plan, current_setting('TimeZone') AS tz
         FROM users WHERE id = $1`,
        [user.id, base, intervalo],
    );
    return row;
}

async function premioEn(intervalo, user = ana) {
    const [row] = await executeQuery(
        "UPDATE users SET plan_bonus_until = now() + $2::interval WHERE id = $1 RETURNING plan_bonus_until::text AS plan_bonus_until",
        [user.id, intervalo],
    );
    return row.plan_bonus_until;
}

async function aceptadaPreviamente(invitado, { cuentaNueva = true } = {}) {
    const entidad = await createEntity(ana, `Previa ${invitado.id}`);
    await executeQuery(
        `INSERT INTO entity_invitations (entity_id, inviter_id, token_hash, status, accepted_user_id, accepted_at, created_at)
         SELECT $1, $2, md5(random()::text), 'ACCEPTED', u.id, now(),
                CASE WHEN $4 THEN u.created_at - interval '1 day' ELSE u.created_at + interval '1 day' END
         FROM users u WHERE u.id = $3`,
        [entidad, ana.id, invitado.id, cuentaNueva],
    );
}

const premios = () => sentEvents.filter((e) => e.event === PusherEvent.PLAN_PREMIO_GANADO && e.userId === ana.id);

describe("invitaciones efectivas", () => {
    it("una cuenta nueva que entra por la invitación suma", async () => {
        await invitarYAceptar(["Caro"]);

        const plan = await ana.get("/user/plan");

        expect(plan.data.referrals).toMatchObject({
            effective: 1,
            per_reward: 3,
            next_reward_at: 3,
            remaining: 2,
            banked_months: 0,
        });
        expect(plan.data.referrals.bonus_until).toBeNull();
    });

    it("una cuenta que ya existía cuando se creó la invitación no suma", async () => {
        await invitar("Caro");
        await registrar("Caro");
        await executeQuery("UPDATE entity_invitations SET created_at = now() + interval '1 second'");
        await entrar("Caro");

        const [invitacion] = await executeQuery("SELECT status FROM entity_invitations");
        expect(invitacion.status).toBe("ACCEPTED");
        expect((await ana.get("/user/plan")).data.referrals.effective).toBe(0);
    });

    it("los alias con + y los puntos de Gmail cuentan como una sola persona", async () => {
        const alias = ["ana+1@gmail.com", "ana+2@gmail.com", "a.na@gmail.com"];
        for (const [i, email] of alias.entries()) {
            const response = await ana.post("/entidades-financieras", { name: `Alias ${i}`, email, invitar: true });
            expect(response.status).toBe(201);
        }
        await pasarA("GRATIS");
        for (const [i, email] of alias.entries()) {
            await publico("POST", "/auth/register", { name: `Alias ${i}`, email, password: "secreta1" });
            expect((await publico("POST", "/auth/login", { email, password: "secreta1" })).status).toBe(200);
        }

        expect(await executeQuery("SELECT id FROM entity_invitations WHERE status = 'ACCEPTED'")).toHaveLength(3);
        expect((await ana.get("/user/plan")).data.referrals.effective).toBe(1);
        expect((await estado()).referral_months_granted).toBe(0);
    });

    it("la misma persona aceptada dos veces suma una sola", async () => {
        await invitarYAceptar(["Caro"]);
        const [caro] = await executeQuery("SELECT id FROM users WHERE email = $1", [emailDe("Caro")]);
        await aceptadaPreviamente({ id: Number(caro.id) });

        expect(await executeQuery("SELECT id FROM entity_invitations WHERE status = 'ACCEPTED'")).toHaveLength(2);
        expect((await ana.get("/user/plan")).data.referrals.effective).toBe(1);
    });
});

describe("premio para un usuario Gratis", () => {
    it("con 3 invitaciones efectivas gana 1 mes: pasa a Pago por invitaciones y recibe el aviso", async () => {
        await invitar("Caro");
        await invitar("Dani");
        await invitar("Eli");
        await pasarA("GRATIS");
        for (const nombre of ["Caro", "Dani", "Eli"]) await registrarYEntrar(nombre);
        await settleNotifications();

        const plan = await ana.get("/user/plan");

        expect(plan.data).toMatchObject({ plan: "PAGO", bonus: true, limits: null });
        expect(plan.data.referrals).toMatchObject({ effective: 3, next_reward_at: 6, remaining: 3 });
        expect(plan.data.referrals.bonus_until).not.toBeNull();
        expect(await premioCercaDe("1 month")).toBe(true);
        expect((await estado()).referral_months_granted).toBe(1);
        expect(premios()).toHaveLength(1);
        const [notificacion] = await executeQuery("SELECT data FROM notifications WHERE user_id = $1 AND event = $2", [
            ana.id,
            PusherEvent.PLAN_PREMIO_GANADO,
        ]);
        expect(Number(notificacion.data.months)).toBe(1);
    });

    it("con 6 invitaciones efectivas suma 2 meses, uno por cada 3", async () => {
        const nombres = ["Caro", "Dani", "Eli", "Fede", "Gabi", "Hugo"];
        for (const nombre of nombres) await invitar(nombre);
        await pasarA("GRATIS");
        for (const nombre of nombres) await registrarYEntrar(nombre);
        await settleNotifications();

        expect(await premioCercaDe("2 months")).toBe(true);
        expect((await estado()).referral_months_granted).toBe(2);
        expect(premios()).toHaveLength(2);
    });

    it("un premio sobre otro vigente extiende la fecha desde su vencimiento", async () => {
        for (const nombre of ["Caro", "Dani", "Eli"]) await invitar(nombre);
        await pasarA("GRATIS");
        const vigente = await premioEn("10 days");
        for (const nombre of ["Caro", "Dani", "Eli"]) await registrarYEntrar(nombre);

        const fila = await extendidoDesde(vigente, "1 month");
        expect(fila.referral_months_granted).toBe(1);
        expect(fila.real).toBe(fila.esperado);
    });

    it("un premio vencido no cuenta: el mes nuevo corre desde ahora", async () => {
        for (const nombre of ["Caro", "Dani", "Eli"]) await invitar(nombre);
        await pasarA("GRATIS");
        await premioEn("-10 days");
        expect((await ana.get("/user/plan")).data).toMatchObject({ plan: "GRATIS", bonus: false });

        for (const nombre of ["Caro", "Dani", "Eli"]) await registrarYEntrar(nombre);

        expect(await premioCercaDe("1 month")).toBe(true);
    });

    it("dos aceptaciones al mismo tiempo no dan el premio dos veces", async () => {
        const previas = [await createUser("Previa1"), await createUser("Previa2")];
        for (const invitado of previas) await aceptadaPreviamente(invitado);
        await invitar("Caro");
        await invitar("Dani");
        await pasarA("GRATIS");
        await Promise.all([registrar("Caro"), registrar("Dani")]);

        const logins = await Promise.all([entrar("Caro"), entrar("Dani")]);
        await settleNotifications();

        expect(logins.map((l) => l.status)).toEqual([200, 200]);
        expect((await ana.get("/user/plan")).data.referrals.effective).toBe(4);
        expect((await estado()).referral_months_granted).toBe(1);
        expect(await premioCercaDe("1 month")).toBe(true);
        expect(premios()).toHaveLength(1);
    });

    it("el login devuelve el plan efectivo", async () => {
        await registrar("Lu");
        await executeQuery(
            "UPDATE users SET plan = 'GRATIS', plan_bonus_until = now() + interval '1 month' WHERE email = $1",
            [emailDe("Lu")],
        );

        const login = await entrar("Lu");

        expect(login.data.user.plan).toBe("PAGO");
    });
});

describe("premio para un usuario Pago", () => {
    it("guarda el mes sin tocar la fecha y lo informa en el resumen", async () => {
        await invitarYAceptar(["Caro", "Dani", "Eli"]);

        const fila = await estado();
        const plan = await ana.get("/user/plan");

        expect(fila).toMatchObject({ plan: "PAGO", plan_bonus_until: null, referral_months_granted: 1, plan_bonus_months_banked: 1 });
        expect(plan.data).toMatchObject({ plan: "PAGO", bonus: false });
        expect(plan.data.referrals).toMatchObject({ banked_months: 1, bonus_until: null });
        expect(premios()).toHaveLength(1);
    });

    it("pasar a Gratis con plan:set activa los meses guardados", async () => {
        await executeQuery("UPDATE users SET plan_bonus_months_banked = 2 WHERE id = $1", [ana.id]);

        const [fila] = await new PlanesRepository().setPlanByEmail(ana.email, "GRATIS");

        expect(fila.plan).toBe("GRATIS");
        expect(fila.activated_months).toBe(2);
        expect(await premioCercaDe("2 months")).toBe(true);
        expect((await estado()).plan_bonus_months_banked).toBe(0);
        expect((await ana.get("/user/plan")).data).toMatchObject({ plan: "PAGO", bonus: true });
    });

    it("los meses guardados se suman después de un premio vigente", async () => {
        await executeQuery("UPDATE users SET plan_bonus_months_banked = 1 WHERE id = $1", [ana.id]);
        const vigente = await premioEn("10 days");

        const [cambio] = await new PlanesRepository().setPlanByEmail(ana.email, "GRATIS");

        const fila = await extendidoDesde(vigente, "1 month");
        expect(cambio.activated_months).toBe(1);
        expect(fila.real).toBe(fila.esperado);
    });

    it("sin meses guardados, plan:set no cambia el premio", async () => {
        const [gratis] = await new PlanesRepository().setPlanByEmail(ana.email, "GRATIS");

        expect(gratis.activated_months).toBe(0);
        expect((await estado()).plan_bonus_until).toBeNull();

        await executeQuery("UPDATE users SET plan_bonus_months_banked = 1 WHERE id = $1", [ana.id]);
        const [pago] = await new PlanesRepository().setPlanByEmail(ana.email, "PAGO");

        expect(pago.activated_months).toBe(0);
        expect((await estado()).plan_bonus_months_banked).toBe(1);
    });
});
