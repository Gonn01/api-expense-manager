import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
    createEntity,
    createSharedExpense,
    createUser,
    resetDatabase,
    settleNotifications,
    startApi,
    stopApi,
} from "./support/harness.js";
import { ErrorCode } from "../../utils/errors.js";

let ana;
let beto;
let carla;

beforeAll(startApi);
afterAll(stopApi);

beforeEach(async () => {
    await resetDatabase();
    ana = await createUser("Ana");
    beto = await createUser("Beto");
    carla = await createUser("Carla");
});

async function feed(user, query = "") {
    await settleNotifications();
    const response = await user.get(`/notificaciones${query}`);
    expect(response.status).toBe(200);
    return response.data;
}

const events = (data) => data.items.map((item) => item.event);

describe("notificaciones", () => {
    it("guarda el gasto recibido con quién lo envió y su nombre", async () => {
        const entity = await createEntity(ana, "Con Beto");
        await ana.put(`/entidades-financieras/${entity}/vincular-usuario`, { email: beto.email });
        await ana.post("/gastos", {
            financial_entity_id: entity,
            name: "Alquiler",
            amount: 300,
            number_of_quotas: 1,
            currency_type: "ARS",
            fixed_expense: false,
            type: "EGRESO",
        });

        const data = await feed(beto);

        expect(events(data)).toEqual(["compartido.nuevo", "entidad.vinculada"]);
        expect(data.items[0].data).toMatchObject({ actorName: "Ana", gastoName: "Alquiler" });
        expect(data.unread_count).toBe(2);
    });

    it("guarda en cada notificación el gasto propio de quien la recibe", async () => {
        const { ownerExpense, copyId } = await createSharedExpense(ana, beto);

        const recibida = (await feed(beto)).items.find((item) => item.event === "compartido.nuevo");
        expect(String(recibida.data.ownGastoId)).toBe(String(copyId));

        const pedido = await ana.post(`/notificaciones/pendientes/gastos/${ownerExpense}/edicion`, {
            name: "Nuevo nombre",
        });
        await beto.post(`/notificaciones/pendientes/ediciones/${pedido.data.id}/aprobar`);

        const aprobada = (await feed(ana)).items.find((item) => item.event === "edicion.aprobada");
        expect(String(aprobada.data.ownGastoId)).toBe(String(ownerExpense));
    });

    it("avisa la baja de una entidad vinculada e indica la entidad propia de quien recibe", async () => {
        const { ownerEntity } = await createSharedExpense(ana, beto);
        const inicial = await feed(beto);
        const entityDeBeto = (await beto.get("/entidades-financieras")).data.find(
            (e) => Number(e.linked_user_id) === ana.id,
        );

        await ana.delete(`/entidades-financieras/${ownerEntity}`);
        const data = await feed(beto);
        const aviso = data.items.find((item) => item.event === "entidad.eliminada");

        expect(data.items.length).toBeGreaterThan(inicial.items.length);
        expect(data.items.filter((item) => item.event === "compartido.desvinculado")).toHaveLength(0);
        expect(aviso.data).toMatchObject({ actorName: "Ana", offerDelete: true });
        expect(String(aviso.data.entityId)).toBe(String(entityDeBeto.id));
    });

    it("renombrar un gasto compartido pide aprobación y al aprobarse cambia en las dos copias", async () => {
        const { ownerExpense, copyId } = await createSharedExpense(ana, beto);

        const directo = await ana.put(`/gastos/${ownerExpense}`, { name: "Nuevo nombre" });
        expect(directo.status).toBe(409);
        expect(directo.code).toBe(ErrorCode.EXPENSE_FIELD_NOT_EDITABLE);

        const pedido = await ana.post(`/notificaciones/pendientes/gastos/${ownerExpense}/edicion`, {
            name: "Nuevo nombre",
        });
        expect(pedido.status).toBe(200);
        expect((await ana.get(`/gastos/${ownerExpense}`)).data.name).toBe("Gasto");
        expect(events(await feed(beto))[0]).toBe("edicion.solicitada");

        const aprobado = await beto.post(`/notificaciones/pendientes/ediciones/${pedido.data.id}/aprobar`);
        expect(aprobado.status).toBe(200);
        expect((await ana.get(`/gastos/${ownerExpense}`)).data.name).toBe("Nuevo nombre");
        expect((await beto.get(`/gastos/${copyId}`)).data.name).toBe("Nuevo nombre");
        expect(events(await feed(ana))[0]).toBe("edicion.aprobada");
    });

    it("postergar un gasto compartido no le avisa a la otra persona ni cambia su copia", async () => {
        const { ownerExpense, copyId } = await createSharedExpense(ana, beto);
        const antes = await feed(beto);

        await ana.put(`/gastos/${ownerExpense}/postergar`, { postponed: true });
        await ana.put(`/gastos/${ownerExpense}/postergar`, { postponed: false });

        expect((await feed(beto)).items).toHaveLength(antes.items.length);
        expect((await beto.get(`/gastos/${copyId}`)).data.is_postponed).toBe(false);
    });

    it("pagar varias cuotas juntas y confirmarlas juntas avisa una sola vez a cada persona", async () => {
        const { ownerExpense, copyId } = await createSharedExpense(ana, beto);

        await ana.post(`/gastos/${ownerExpense}/settle-quota`, { quotas: 2 });
        const pendientes = (await feed(beto)).items.filter((item) => item.event === "pago.pendiente");
        expect(pendientes).toHaveLength(1);
        expect(pendientes[0].data).toMatchObject({ actorName: "Ana", paymentsCount: 2 });

        await beto.post(`/gastos/${copyId}/settle-quota`, { quotas: 2 });
        const confirmados = (await feed(ana)).items.filter((item) => item.event === "pago.confirmado");
        expect(confirmados).toHaveLength(1);
        expect(confirmados[0].data).toMatchObject({ actorName: "Beto", paymentsCount: 2 });
    });

    it("no notifica a quien hizo la acción", async () => {
        const { ownerExpense } = await createSharedExpense(ana, beto);
        const antes = await feed(ana);

        await ana.delete(`/gastos/${ownerExpense}`);

        expect((await feed(ana)).items).toHaveLength(antes.items.length);
    });

    it("cada usuario ve y marca solo sus notificaciones", async () => {
        await createSharedExpense(ana, beto);
        const { items, unread_count: noLeidas } = await feed(beto);

        expect((await feed(carla)).items).toHaveLength(0);
        await carla.post(`/notificaciones/${items[0].id}/leer`);
        expect((await feed(beto)).unread_count).toBe(noLeidas);

        const marcada = await beto.post(`/notificaciones/${items[0].id}/leer`);
        expect(marcada.data.unread_count).toBe(noLeidas - 1);

        await beto.post("/notificaciones/leer-todas");
        expect((await feed(beto)).unread_count).toBe(0);
    });

    it("pagina con el cursor sin repetir", async () => {
        const entity = await createEntity(ana, "Con Beto");
        await ana.put(`/entidades-financieras/${entity}/vincular-usuario`, { email: beto.email });
        await ana.delete(`/entidades-financieras/${entity}/vincular-usuario`);
        await ana.put(`/entidades-financieras/${entity}/vincular-usuario`, { email: beto.email });

        const primera = await feed(beto, "?limit=2");
        const segunda = await feed(beto, `?limit=2&before=${primera.next_before}`);

        expect(primera.items).toHaveLength(2);
        expect(segunda.items).toHaveLength(1);
        expect(segunda.next_before).toBeNull();
        expect(primera.items.map((i) => i.id)).not.toContain(segunda.items[0].id);
    });
});

describe("ofrecer eliminar el gasto que la otra persona eliminó", () => {
    async function ofertaDeBeto() {
        const shared = await createSharedExpense(ana, beto);
        await ana.delete(`/gastos/${shared.ownerExpense}`);
        const oferta = (await feed(beto)).items.find((item) => item.event === "compartido.desvinculado");
        return { shared, oferta };
    }

    it("al aceptar elimina el gasto propio y no se puede responder dos veces", async () => {
        const { shared, oferta } = await ofertaDeBeto();
        expect(oferta.data).toMatchObject({ offerDelete: true, actorName: "Ana" });
        expect(String(oferta.data.ownGastoId)).toBe(String(shared.copyId));

        const respuesta = await beto.post(`/notificaciones/${oferta.id}/eliminar-gasto`, { eliminar: true });
        expect(respuesta.status).toBe(200);
        expect(respuesta.data.notification.data.deleteAnswer).toBe("DELETED");
        expect(respuesta.data.notification.read_at).not.toBeNull();
        expect((await beto.get(`/gastos/${shared.copyId}`)).status).toBe(404);

        const otra = await beto.post(`/notificaciones/${oferta.id}/eliminar-gasto`, { eliminar: false });
        expect(otra.data.notification.data.deleteAnswer).toBe("DELETED");
    });

    it("al rechazar conserva el gasto propio", async () => {
        const { shared, oferta } = await ofertaDeBeto();

        const respuesta = await beto.post(`/notificaciones/${oferta.id}/eliminar-gasto`, { eliminar: false });

        expect(respuesta.data.notification.data.deleteAnswer).toBe("KEPT");
        expect((await beto.get(`/gastos/${shared.copyId}`)).status).toBe(200);
    });

    it("la pregunta queda en Compartidos hasta que se responde", async () => {
        const { shared, oferta } = await ofertaDeBeto();

        const { bajas } = (await beto.get("/notificaciones/pendientes")).data;
        expect(bajas).toHaveLength(1);
        expect(bajas[0]).toMatchObject({
            id: oferta.id,
            event: "compartido.desvinculado",
            actor_name: "Ana",
            gasto_name: "Gasto",
        });
        expect(Number(bajas[0].gasto_id)).toBe(shared.copyId);
        expect((await ana.get("/notificaciones/pendientes")).data.bajas).toEqual([]);

        await beto.post(`/notificaciones/${oferta.id}/eliminar-gasto`, { eliminar: false });
        expect((await beto.get("/notificaciones/pendientes")).data.bajas).toEqual([]);
    });

    it("la pregunta por la entidad desaparece si la otra persona vuelve a vincularse", async () => {
        const shared = await createSharedExpense(ana, beto);
        await ana.delete(`/entidades-financieras/${shared.ownerEntity}`);
        await settleNotifications();
        const [baja] = (await beto.get("/notificaciones/pendientes")).data.bajas;
        expect(baja).toMatchObject({ event: "entidad.eliminada", entity_name: `De ${ana.email}`, gasto_id: null });

        const nueva = await createEntity(ana, "Beto otra vez");
        await ana.put(`/entidades-financieras/${nueva}/vincular-usuario`, { email: beto.email });

        expect((await beto.get("/notificaciones/pendientes")).data.bajas).toEqual([]);
    });

    it("otro usuario no puede responder", async () => {
        const { oferta } = await ofertaDeBeto();

        const respuesta = await carla.post(`/notificaciones/${oferta.id}/eliminar-gasto`, { eliminar: true });

        expect(respuesta.status).toBe(404);
        expect(respuesta.code).toBe(ErrorCode.NOTIFICATION_NOT_FOUND);
    });

    it("al eliminar una entidad ofrece una sola vez eliminar la entidad propia con sus gastos", async () => {
        const shared = await createSharedExpense(ana, beto);
        await ana.delete(`/entidades-financieras/${shared.ownerEntity}`);

        const avisos = (await feed(beto)).items.filter((item) =>
            ["entidad.eliminada", "compartido.desvinculado"].includes(item.event),
        );
        expect(avisos).toHaveLength(1);
        const [oferta] = avisos;
        expect(oferta.data.offerDelete).toBe(true);

        const respuesta = await beto.post(`/notificaciones/${oferta.id}/eliminar-gasto`, { eliminar: true });

        expect(respuesta.status).toBe(200);
        expect(respuesta.data.notification.data.deleteAnswer).toBe("DELETED");
        expect((await beto.get(`/gastos/${shared.copyId}`)).status).toBe(404);
        expect((await beto.get(`/entidades-financieras/${oferta.data.entityId}`)).status).toBe(404);
        const avisosDeAna = (await feed(ana)).items.filter((item) => item.event === "entidad.eliminada");
        expect(avisosDeAna).toHaveLength(0);
    });
});
