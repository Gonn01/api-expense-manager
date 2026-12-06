import bcrypt from "bcrypt";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
    countMovements,
    createEntity,
    createExpense,
    createSharedExpense,
    createUser,
    executeQuery,
    resetDatabase,
    sentEvents,
    settleNotifications,
    startApi,
    stopApi,
} from "./support/harness.js";
import { ErrorCode } from "../../utils/errors.js";

const PASSWORD = "secreta123";

let ana;
let beto;
let shared;

beforeAll(startApi);
afterAll(stopApi);

const countRows = async (sql, params) => {
    const [row] = await executeQuery(`SELECT count(*)::int AS total FROM ${sql}`, params);
    return row.total;
};

beforeEach(async () => {
    await resetDatabase();
    ana = await createUser("Ana");
    beto = await createUser("Beto");
    await executeQuery("UPDATE users SET password = $2 WHERE id = $1", [ana.id, await bcrypt.hash(PASSWORD, 4)]);

    shared = await createSharedExpense(ana, beto);
    const propia = await createEntity(ana, "Propia");
    await createExpense(ana, propia);
    await ana.post("/categorias", { name: "Comida" });
    await ana.post("/settlement/session");
    sentEvents.length = 0;
});

describe("eliminar la cuenta", () => {
    it("con la contraseña incorrecta no borra nada", async () => {
        const response = await ana.delete("/user", { password: "otra" });

        expect(response.status).toBe(400);
        expect(response.code).toBe(ErrorCode.INCORRECT_PASSWORD);
        expect(await countRows("users WHERE id = $1", [ana.id])).toBe(1);
    });

    it("borra al usuario y todos sus datos", async () => {
        const response = await ana.delete("/user", { password: PASSWORD });

        expect(response.status).toBe(200);
        expect(response.data).toEqual({ deleted: true });
        expect(await countRows("users WHERE id = $1", [ana.id])).toBe(0);
        expect(await countRows("financial_entities WHERE user_id = $1", [ana.id])).toBe(0);
        expect(await countRows("user_categories WHERE user_id = $1", [ana.id])).toBe(0);
        expect(await countRows("settlement_sessions WHERE user_id = $1", [ana.id])).toBe(0);
        expect(await countRows("purchases WHERE id = $1", [shared.ownerExpense])).toBe(0);
    });

    it("la otra persona conserva su copia, ya sin vínculo", async () => {
        await ana.delete("/user", { password: PASSWORD });

        const [copia] = await executeQuery("SELECT deleted, shared_from_id FROM purchases WHERE id = $1", [
            shared.copyId,
        ]);
        expect(copia).toMatchObject({ deleted: false, shared_from_id: null });
        expect(await countMovements(shared.copyId, "UNSHARED")).toBe(1);
        expect(await countRows("financial_entities WHERE linked_user_id = $1", [ana.id])).toBe(0);

        const detalle = await beto.get(`/gastos/${shared.copyId}`);
        expect(detalle.status).toBe(200);
    });

    it("avisa a la otra persona que se eliminó la entidad vinculada", async () => {
        await ana.delete("/user", { password: PASSWORD });
        await settleNotifications();

        expect(sentEvents.filter((e) => e.userId === beto.id).map((e) => e.event)).toContain("entidad.eliminada");
    });

    it("la sesión de la cuenta eliminada deja de servir", async () => {
        await ana.delete("/user", { password: PASSWORD });

        const response = await ana.get("/dashboard");

        expect(response.status).toBe(401);
    });
});
