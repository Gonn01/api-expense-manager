import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
    createEntity,
    createUser,
    executeQuery,
    requestWithToken,
    resetDatabase,
    sentEvents,
    settleNotifications,
    startApi,
    stopApi,
} from "./support/harness.js";
import { PusherEvent } from "../../utils/enums.js";
import { ErrorCode } from "../../utils/errors.js";
import { LIMITES_GRATIS } from "../../utils/planes.js";

const INVITADA = "caro@test.com";

let ana;

beforeAll(startApi);
afterAll(stopApi);

beforeEach(async () => {
    await resetDatabase();
    ana = await createUser("Ana");
});

const tokenDe = (url) => url.split("/invitacion/")[1];

async function publico(method, path, body) {
    const response = await requestWithToken(method, path, "", body);
    const json = await response.json().catch(() => null);
    return { status: response.status, data: json?.data, code: json?.code };
}

async function crearConInvitacion(user, name, email = INVITADA) {
    return user.post("/entidades-financieras", { name, email, invitar: true });
}

async function registrarYEntrar(name, email) {
    await publico("POST", "/auth/register", { name, email, password: "secreta1" });
    return publico("POST", "/auth/login", { email, password: "secreta1" });
}

const invitaciones = () => executeQuery("SELECT * FROM entity_invitations ORDER BY id");

describe("invitar a una persona sin cuenta", () => {
    it("sin invitar, un email sin cuenta responde USER_EMAIL_NOT_FOUND y no crea la entidad", async () => {
        const response = await ana.post("/entidades-financieras", { name: "Caro", email: INVITADA });

        expect(response.status).toBe(404);
        expect(response.code).toBe(ErrorCode.USER_EMAIL_NOT_FOUND);
        expect(await executeQuery("SELECT id FROM financial_entities")).toHaveLength(0);
    });

    it("con un email mal escrito responde VALIDATION_ERROR y no crea la entidad ni la invitación, aunque pida invitar", async () => {
        const response = await ana.post("/entidades-financieras", { name: "Juan", email: "juan", invitar: true });
        const entidad = await createEntity(ana, "Otra");
        const vincular = await ana.put(`/entidades-financieras/${entidad}/vincular-usuario`, { email: "juan@gmail" });

        expect(response.status).toBe(400);
        expect(response.code).toBe(ErrorCode.VALIDATION_ERROR);
        expect(vincular.status).toBe(400);
        expect(vincular.code).toBe(ErrorCode.VALIDATION_ERROR);
        expect(await executeQuery("SELECT id FROM financial_entities WHERE name = 'Juan'")).toHaveLength(0);
        expect(await invitaciones()).toHaveLength(0);
    });

    it("con invitar, crea la entidad con la invitación pendiente y guarda solo el hash del token", async () => {
        const response = await crearConInvitacion(ana, "Caro");

        expect(response.status).toBe(201);
        expect(response.data.pending_invitation.email).toBe(INVITADA);
        const token = tokenDe(response.data.invitation_url);
        const [fila] = await invitaciones();
        expect(fila.status).toBe("PENDING");
        expect(fila.token_hash).not.toBe(token);
        expect(new Date(fila.expires_at) - new Date(fila.created_at)).toBeCloseTo(90 * 24 * 60 * 60 * 1000, -5);

        const listado = await ana.get("/entidades-financieras");
        expect(listado.data[0].pending_invitation.email).toBe(INVITADA);
        const detalle = await ana.get(`/entidades-financieras/${response.data.id}`);
        expect(detalle.data.pending_invitation.email).toBe(INVITADA);
    });

    it("GET /invitaciones/:token es público y devuelve el email y quien invita", async () => {
        const creada = await crearConInvitacion(ana, "Caro");

        const response = await publico("GET", `/invitaciones/${tokenDe(creada.data.invitation_url)}`);

        expect(response.status).toBe(200);
        expect(response.data).toMatchObject({ email: INVITADA, inviter_name: "Ana" });
    });

    it("no deja dos invitaciones pendientes al mismo email desde entidades distintas", async () => {
        await crearConInvitacion(ana, "Caro");
        const otra = await createEntity(ana, "Otra");

        const response = await ana.post(`/entidades-financieras/${otra}/invitacion`, { email: INVITADA });

        expect(response.status).toBe(409);
        expect(response.code).toBe(ErrorCode.INVITATION_ALREADY_PENDING);
    });

    it("no deja invitarse a uno mismo", async () => {
        const entidad = await createEntity(ana, "Yo");

        const response = await ana.post(`/entidades-financieras/${entidad}/invitacion`, { email: ana.email });

        expect(response.code).toBe(ErrorCode.CANNOT_LINK_OWN_ACCOUNT);
    });

    it("invitar de nuevo desde la misma entidad cancela y elimina la anterior (cambiar email)", async () => {
        const creada = await crearConInvitacion(ana, "Caro");
        const tokenViejo = tokenDe(creada.data.invitation_url);

        const response = await ana.post(`/entidades-financieras/${creada.data.id}/invitacion`, { email: "otra@test.com" });

        expect(response.status).toBe(201);
        expect((await invitaciones()).map((i) => [i.status, i.email])).toEqual([["PENDING", "otra@test.com"]]);
        expect((await publico("GET", `/invitaciones/${tokenViejo}`)).code).toBe(ErrorCode.INVITATION_NOT_FOUND);
    });

    it("reenviar da un link nuevo y el anterior deja de servir", async () => {
        const creada = await crearConInvitacion(ana, "Caro");
        const tokenViejo = tokenDe(creada.data.invitation_url);

        const reenviada = await ana.post(`/entidades-financieras/${creada.data.id}/invitacion/reenviar`);

        expect(reenviada.status).toBe(200);
        const tokenNuevo = tokenDe(reenviada.data.invitation_url);
        expect(tokenNuevo).not.toBe(tokenViejo);
        expect((await publico("GET", `/invitaciones/${tokenViejo}`)).code).toBe(ErrorCode.INVITATION_NOT_FOUND);
        expect((await publico("GET", `/invitaciones/${tokenNuevo}`)).status).toBe(200);
    });

    it("una invitación cancelada no se ve ni se activa", async () => {
        const creada = await crearConInvitacion(ana, "Caro");

        const cancelada = await ana.delete(`/entidades-financieras/${creada.data.id}/invitacion`);
        const [filaCancelada] = await invitaciones();
        expect(filaCancelada).toMatchObject({ status: "CANCELLED", email: null });
        const login = await registrarYEntrar("Caro", INVITADA);

        expect(cancelada.status).toBe(200);
        expect(await invitaciones()).toHaveLength(0);
        expect((await publico("GET", `/invitaciones/${tokenDe(creada.data.invitation_url)}`)).code).toBe(
            ErrorCode.INVITATION_NOT_FOUND,
        );
        expect(login.status).toBe(200);
        const [entidad] = await executeQuery("SELECT linked_user_id FROM financial_entities WHERE id = $1", [creada.data.id]);
        expect(entidad.linked_user_id).toBeNull();
    });

    it("una invitación vencida responde INVITATION_EXPIRED y no se activa", async () => {
        const creada = await crearConInvitacion(ana, "Caro");
        await executeQuery("UPDATE entity_invitations SET expires_at = now() - interval '1 day'");

        const vista = await publico("GET", `/invitaciones/${tokenDe(creada.data.invitation_url)}`);
        await registrarYEntrar("Caro", INVITADA);

        expect(vista.status).toBe(410);
        expect(vista.code).toBe(ErrorCode.INVITATION_EXPIRED);
        expect(await invitaciones()).toHaveLength(0);
        const [entidad] = await executeQuery("SELECT linked_user_id FROM financial_entities WHERE id = $1", [creada.data.id]);
        expect(entidad.linked_user_id).toBeNull();
    });

    it("crear otra invitación elimina las vencidas y canceladas de cualquier persona", async () => {
        const beto = await createUser("Beto");
        await crearConInvitacion(beto, "Vencida", "vencida@test.com");
        const cancelable = await crearConInvitacion(beto, "Cancelada", "cancelada@test.com");
        await ana.post("/entidades-financieras", { name: "Vigente", email: "vigente@test.com", invitar: true });
        await executeQuery("UPDATE entity_invitations SET expires_at = now() - interval '1 day' WHERE email = $1", [
            "vencida@test.com",
        ]);
        await beto.delete(`/entidades-financieras/${cancelable.data.id}/invitacion`);

        await crearConInvitacion(ana, "Caro");

        expect((await invitaciones()).map((i) => i.email)).toEqual(["vigente@test.com", INVITADA]);
    });

    it("GET /invitaciones/:token corta por IP después de 30 consultas en 15 minutos", async () => {
        const creada = await crearConInvitacion(ana, "Caro");
        const path = `/invitaciones/${tokenDe(creada.data.invitation_url)}`;

        for (let i = 0; i < 30; i += 1) {
            expect((await publico("GET", path)).status).toBe(200);
        }
        const bloqueada = await publico("GET", path);

        expect(bloqueada.status).toBe(429);
        expect(bloqueada.code).toBe(ErrorCode.TOO_MANY_ATTEMPTS);
    });

    it("al entrar con ese email se activan todas las invitaciones pendientes, de distintas personas", async () => {
        const beto = await createUser("Beto");
        const deAna = await crearConInvitacion(ana, "Caro");
        const deBeto = await crearConInvitacion(beto, "Caro de Beto");

        const login = await registrarYEntrar("Caro", INVITADA);
        await settleNotifications();

        expect(login.status).toBe(200);
        const caroId = Number(login.data.user.id);
        const entidades = await executeQuery(
            "SELECT id, linked_user_id FROM financial_entities WHERE id IN ($1, $2) ORDER BY id",
            [deAna.data.id, deBeto.data.id],
        );
        expect(entidades.map((e) => Number(e.linked_user_id))).toEqual([caroId, caroId]);
        expect((await invitaciones()).map((i) => [i.status, Number(i.accepted_user_id), i.email])).toEqual([
            ["ACCEPTED", caroId, null],
            ["ACCEPTED", caroId, null],
        ]);
        const aceptadas = sentEvents.filter((e) => e.event === PusherEvent.INVITACION_ACEPTADA);
        expect(aceptadas.map((e) => e.userId).sort()).toEqual([ana.id, beto.id].sort());
        const [notificacion] = await executeQuery(
            "SELECT data FROM notifications WHERE user_id = $1 AND event = $2",
            [ana.id, PusherEvent.INVITACION_ACEPTADA],
        );
        expect(notificacion.data.actorName).toBe("Caro");
        expect(Number(notificacion.data.entityId)).toBe(Number(deAna.data.id));
    });

    it("eliminar la entidad cancela su invitación", async () => {
        const creada = await crearConInvitacion(ana, "Caro");

        await ana.delete(`/entidades-financieras/${creada.data.id}`);

        const [fila] = await invitaciones();
        expect(fila).toMatchObject({ status: "CANCELLED", email: null });
    });
});

describe("invitaciones y el plan Gratis", () => {
    let gratis;

    beforeEach(async () => {
        gratis = await createUser("Gina", { plan: "GRATIS" });
    });

    it("las invitaciones pendientes cuentan como personas vinculadas y respetan el límite", async () => {
        for (let i = 0; i < LIMITES_GRATIS.linked_people; i += 1) {
            const ok = await crearConInvitacion(gratis, `Persona ${i}`, `persona${i}@test.com`);
            expect(ok.status).toBe(201);
        }

        const extra = await crearConInvitacion(gratis, "Una más", "extra@test.com");
        const plan = await gratis.get("/user/plan");

        expect(extra.code).toBe(ErrorCode.PLAN_LINK_LIMIT);
        expect(plan.data.usage.linked_people).toBe(LIMITES_GRATIS.linked_people);
        expect(await executeQuery("SELECT id FROM financial_entities WHERE name = 'Una más'")).toHaveLength(0);
    });

    it("no cuentan las invitaciones vencidas ni las de entidades eliminadas", async () => {
        const primera = await crearConInvitacion(gratis, "Vencida", "vencida@test.com");
        const segunda = await crearConInvitacion(gratis, "Borrada", "borrada@test.com");
        await executeQuery("UPDATE entity_invitations SET expires_at = now() - interval '1 day' WHERE entity_id = $1", [
            primera.data.id,
        ]);
        await executeQuery("UPDATE financial_entities SET deleted = true WHERE id = $1", [segunda.data.id]);

        const plan = await gratis.get("/user/plan");

        expect(plan.data.usage.linked_people).toBe(0);
    });
});
