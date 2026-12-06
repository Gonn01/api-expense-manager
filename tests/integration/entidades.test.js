import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createEntity, createUser, executeQuery, resetDatabase, startApi, stopApi } from "./support/harness.js";
import { ErrorCode } from "../../utils/errors.js";

let ana;
let beto;

beforeAll(startApi);
afterAll(stopApi);

beforeEach(async () => {
    await resetDatabase();
    ana = await createUser("Ana");
    beto = await createUser("Beto");
});

async function entidadesDe(user) {
    return executeQuery("SELECT id, name, linked_user_id FROM financial_entities WHERE user_id = $1", [user.id]);
}

describe("crear una entidad vinculada", () => {
    it("crea y vincula en una sola operación", async () => {
        const response = await ana.post("/entidades-financieras", { name: "Cuenta Beto", email: beto.email });

        expect(response.status).toBe(201);
        expect(Number(response.data.linked_user_id)).toBe(beto.id);
        expect(response.data.linked_user_email).toBe(beto.email);
        const [entidad] = await entidadesDe(ana);
        expect(Number(entidad.linked_user_id)).toBe(beto.id);
    });

    it("si ya hay otra entidad vinculada a ese usuario no crea nada", async () => {
        const primera = await createEntity(ana, "Primera");
        await ana.put(`/entidades-financieras/${primera}/vincular-usuario`, { email: beto.email });

        const response = await ana.post("/entidades-financieras", { name: "Segunda", email: beto.email });

        expect(response.status).toBe(400);
        expect(response.code).toBe(ErrorCode.ENTITY_ALREADY_LINKED);
        expect((await entidadesDe(ana)).map((e) => e.name)).toEqual(["Primera"]);
    });

    it("si el email no existe o es el propio no crea nada", async () => {
        const inexistente = await ana.post("/entidades-financieras", { name: "Banco", email: "nadie@test.com" });
        const propia = await ana.post("/entidades-financieras", { name: "Banco", email: ana.email });

        expect([inexistente.status, inexistente.code]).toEqual([404, ErrorCode.USER_EMAIL_NOT_FOUND]);
        expect([propia.status, propia.code]).toEqual([400, ErrorCode.CANNOT_LINK_OWN_ACCOUNT]);
        expect(await entidadesDe(ana)).toEqual([]);
    });

    it("después de un vínculo fallido se puede crear sin vincular o con otro usuario", async () => {
        const carla = await createUser("Carla");
        await ana.post("/entidades-financieras", { name: "Banco", email: "nadie@test.com" });

        const otra = await ana.post("/entidades-financieras", { name: "Banco", email: carla.email });
        const sinVincular = await ana.post("/entidades-financieras", { name: "Billetera" });

        expect(otra.status).toBe(201);
        expect(Number(otra.data.linked_user_id)).toBe(carla.id);
        expect(sinVincular.status).toBe(201);
        expect(sinVincular.data.linked_user_id).toBeNull();
    });
});
