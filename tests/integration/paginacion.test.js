import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
    createEntity,
    createExpense,
    createUser,
    executeQuery,
    resetDatabase,
    startApi,
    stopApi,
} from "./support/harness.js";
import { ErrorCode } from "../../utils/errors.js";

let ana;
let beto;
let entity;

beforeAll(startApi);
afterAll(stopApi);

beforeEach(async () => {
    await resetDatabase();
    ana = await createUser("Ana");
    beto = await createUser("Beto");
    entity = await createEntity(ana);
});

async function allPages(user, path, cursorParam, nextKey) {
    const pages = [];
    let cursor = null;
    do {
        const separator = path.includes("?") ? "&" : "?";
        const url = cursor == null ? path : `${path}${separator}${cursorParam}=${cursor}`;
        const response = await user.get(url);
        expect(response.status).toBe(200);
        pages.push(response.data);
        cursor = response.data[nextKey];
    } while (cursor != null);
    return pages;
}

const ids = (pages) => pages.flatMap((page) => page.items.map((item) => Number(item.id)));

describe("gastos de una entidad por pestaña", () => {
    let activos;
    let finalizado;
    let eliminado;

    beforeEach(async () => {
        activos = [];
        for (const name of ["Luz", "Agua", "Gas", "Luz del local", "Internet"]) {
            activos.push(await createExpense(ana, entity, { name, number_of_quotas: 3 }));
        }
        activos.push(await createExpense(ana, entity, { name: "Alquiler", fixed_expense: true, currency_type: "USD" }));
        finalizado = await createExpense(ana, entity, { name: "Luz vieja", number_of_quotas: 1 });
        await ana.post(`/gastos/${finalizado}/settle-quota`, { direct: true });
        eliminado = await createExpense(ana, entity, { name: "Borrado" });
        await ana.delete(`/gastos/${eliminado}`);
    });

    it("recorre los activos por páginas, del más viejo al más nuevo, sin repetir ni saltear", async () => {
        const pages = await allPages(ana, `/entidades-financieras/${entity}/gastos?estado=activos&limit=2`, "after", "next_after");

        expect(pages).toHaveLength(3);
        expect(ids(pages)).toEqual(activos);
        expect(pages[0].counts).toEqual({ activos: 6, finalizados: 1, eliminados: 1, pausados: 0 });
        expect(pages[1]).not.toHaveProperty("counts");
    });

    it("separa finalizados y eliminados, y el detalle trae los contadores sin las listas", async () => {
        const finalizados = await ana.get(`/entidades-financieras/${entity}/gastos?estado=finalizados`);
        const eliminados = await ana.get(`/entidades-financieras/${entity}/gastos?estado=eliminados`);
        const detalle = await ana.get(`/entidades-financieras/${entity}`);

        expect(finalizados.data.items.map((g) => Number(g.id))).toEqual([finalizado]);
        expect(eliminados.data.items.map((g) => Number(g.id))).toEqual([eliminado]);
        expect(eliminados.data.items[0].can_restore).toBe(true);
        expect(detalle.data.counts).toEqual({ activos: 6, finalizados: 1, eliminados: 1, pausados: 0 });
        expect(detalle.data.fixed_count).toBe(1);
        expect(detalle.data).not.toHaveProperty("gastos_activos");
        expect(detalle.data).not.toHaveProperty("movements");
    });

    it("la búsqueda y los filtros se aplican en el servidor sobre todas las páginas", async () => {
        const pages = await allPages(
            ana,
            `/entidades-financieras/${entity}/gastos?estado=activos&limit=1&q=LUZ&currency=ARS`,
            "after",
            "next_after",
        );

        expect(ids(pages)).toEqual([activos[0], activos[3]]);
        expect(pages[0].counts).toEqual({ activos: 2, finalizados: 1, eliminados: 0, pausados: 0 });
    });

    it("trata los comodines de la búsqueda como texto", async () => {
        const response = await ana.get(`/entidades-financieras/${entity}/gastos?estado=activos&q=%25`);

        expect(response.data.items).toEqual([]);
    });

    it("sin estado trae en una sola respuesta la primera página de cada pestaña", async () => {
        const response = await ana.get(`/entidades-financieras/${entity}/gastos?limit=2`);
        const idsDe = (page) => page.items.map((g) => Number(g.id));

        expect(idsDe(response.data.activos)).toEqual(activos.slice(0, 2));
        expect(Number(response.data.activos.next_after)).toBe(activos[1]);
        expect(idsDe(response.data.finalizados)).toEqual([finalizado]);
        expect(idsDe(response.data.eliminados)).toEqual([eliminado]);
        expect(response.data.counts).toEqual({ activos: 6, finalizados: 1, eliminados: 1, pausados: 0 });

        const siguiente = await ana.get(
            `/entidades-financieras/${entity}/gastos?estado=activos&limit=2&after=${response.data.activos.next_after}`,
        );
        expect(idsDe(siguiente.data)).toEqual(activos.slice(2, 4));
    });

    it("las facetas cuentan todos los gastos de las pestañas, sin filtros", async () => {
        const response = await ana.get(`/entidades-financieras/${entity}/gastos?fixed=true`);

        expect(response.data.activos.items.map((g) => Number(g.id))).toEqual([activos[5]]);
        expect(response.data.facets).toEqual({ total: 8, fixed: 1, variable: 7, currencies: { ARS: 7, USD: 1 } });
    });

    it("filtra por fecha de creación", async () => {
        await executeQuery("UPDATE purchases SET created_at = '2025-01-15T12:00:00Z' WHERE id = $1", [activos[1]]);

        const response = await ana.get(
            `/entidades-financieras/${entity}/gastos?estado=activos&created_from=2025-01-01T00:00:00Z&created_to=2025-01-31T23:59:59Z`,
        );

        expect(response.data.items.map((g) => Number(g.id))).toEqual([activos[1]]);
    });

    it("no muestra los gastos de una entidad ajena", async () => {
        const response = await beto.get(`/entidades-financieras/${entity}/gastos?estado=activos`);

        expect(response.status).toBe(404);
        expect(response.code).toBe(ErrorCode.ENTITY_NOT_FOUND);
    });
});

describe("historiales", () => {
    it("el de la entidad se recorre por páginas, del más nuevo al más viejo", async () => {
        for (let i = 0; i < 4; i += 1) await createExpense(ana, entity, { name: `Gasto ${i}` });
        const [{ total }] = await executeQuery(
            "SELECT count(*)::int AS total FROM financial_entities_movements WHERE financial_entity_id = $1",
            [entity],
        );

        const pages = await allPages(ana, `/entidades-financieras/${entity}/movements?limit=2`, "before", "next_before");

        expect(ids(pages)).toHaveLength(total);
        expect(new Set(ids(pages)).size).toBe(total);
        expect(pages.flatMap((p) => p.items).at(-1).movement_type).toBe("CREATION");
    });

    it("el del gasto numera las cuotas y el detalle trae solo el último pago", async () => {
        const gasto = await createExpense(ana, entity, { number_of_quotas: 3 });
        for (let i = 0; i < 3; i += 1) await ana.post(`/gastos/${gasto}/settle-quota`, { direct: true });

        const pages = await allPages(ana, `/gastos/${gasto}/movements?limit=2`, "before", "next_before");
        const detalle = await ana.get(`/gastos/${gasto}`);
        const pagos = pages.flatMap((p) => p.items).filter((m) => m.movement_type === "PAYMENT");

        expect(pages).toHaveLength(2);
        expect(new Set(ids(pages)).size).toBe(4);
        expect(pagos.map((m) => m.payment_number).sort()).toEqual([1, 2, 3]);
        expect(detalle.data).not.toHaveProperty("movements");
        expect(detalle.data.last_payment.payment_number).toBe(3);
    });

    it("no muestra el historial de un gasto ajeno", async () => {
        const gasto = await createExpense(ana, entity);

        const response = await beto.get(`/gastos/${gasto}/movements`);

        expect(response.status).toBe(403);
    });

    it("el de sesiones de pago se recorre por páginas", async () => {
        const gasto = await createExpense(ana, entity, { number_of_quotas: 5 });
        for (let i = 0; i < 3; i += 1) {
            await ana.post("/settlement/session");
            await ana.put("/settlement/session/items", { purchase_id: gasto, checked: true });
            await ana.post("/settlement/session/finish");
        }

        const pages = await allPages(ana, "/settlement/snapshots?limit=2", "before", "next_before");

        expect(pages).toHaveLength(2);
        expect(new Set(ids(pages)).size).toBe(3);
        expect(pages[0].items[0].totals).toEqual(expect.any(Object));

        const [primera] = await executeQuery("SELECT id FROM settlement_snapshots ORDER BY id LIMIT 1");
        await executeQuery("UPDATE settlement_snapshots SET finished_at = '2025-01-10T12:00:00Z' WHERE id = $1", [primera.id]);
        const enero = await ana.get("/settlement/snapshots?from=2025-01-01T00:00:00Z&to=2025-01-31T23:59:59Z");
        expect(enero.data.items.map((s) => Number(s.id))).toEqual([Number(primera.id)]);
    });
});
