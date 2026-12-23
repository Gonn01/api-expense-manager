import { describe, expect, it } from "vitest";
import { PusherEvent } from "../utils/enums.js";
import { buildPushMessage, isOwnPushAction } from "../utils/push-messages.js";

describe("buildPushMessage", () => {
    it.each(Object.values(PusherEvent))("tiene texto en los dos idiomas para %s", (event) => {
        expect(buildPushMessage(event, { actorName: "Ana" }, "es")?.body).toBeTruthy();
        expect(buildPushMessage(event, { actorName: "Ana" }, "en")?.body).toBeTruthy();
    });

    it("usa el idioma pedido", () => {
        expect(buildPushMessage(PusherEvent.PAGO_CONFIRMADO, { actorName: "Ana" }, "en")).toEqual({
            title: "Notifications",
            body: "Ana confirmed your payment",
        });
    });

    it("usa español si el idioma no existe o no llegó", () => {
        expect(buildPushMessage(PusherEvent.PAGO_CONFIRMADO, { actorName: "Ana" }, "fr").title).toBe("Notificaciones");
        expect(buildPushMessage(PusherEvent.PAGO_CONFIRMADO, { actorName: "Ana" }).title).toBe("Notificaciones");
    });

    it("nombra a quien recibió el gasto al aprobarlo", () => {
        const message = buildPushMessage(PusherEvent.COMPARTIDO_APROBADO, { receiverName: "Luz" }, "es");
        expect(message.body).toBe("Luz ha aceptado tu gasto");
    });

    it("no incluye el nombre del gasto", () => {
        const message = buildPushMessage(
            PusherEvent.EDICION_SOLICITADA,
            { actorName: "Ana", gastoName: "Alquiler" },
            "es",
        );
        expect(message.body).not.toContain("Alquiler");
    });

    it("avisa los pagos confirmados al desvincular", () => {
        const message = buildPushMessage(
            PusherEvent.COMPARTIDO_DESVINCULADO,
            { actorName: "Ana", confirmedPayments: 2 },
            "es",
        );
        expect(message.body).toContain("Tus pagos pendientes quedaron confirmados.");
    });

    it("pregunta si quiere eliminar su gasto cuando se ofrece", () => {
        const message = buildPushMessage(
            PusherEvent.COMPARTIDO_DESVINCULADO,
            { actorName: "Juan", offerDelete: true },
            "es",
        );
        expect(message.body).toBe(
            "Juan eliminó un gasto compartido. ¿Querés eliminarlo vos también? Respondé en Compartidos.",
        );
    });

    it("pregunta por la entidad y sus gastos cuando se ofrece al eliminar una entidad", () => {
        const message = buildPushMessage(
            PusherEvent.ENTIDAD_ELIMINADA,
            { actorName: "Juan", offerDelete: true, confirmedPayments: 1 },
            "es",
        );
        expect(message.body).toBe(
            "Juan eliminó una entidad compartida con vos. ¿Querés eliminar la tuya y sus gastos también? Respondé en Compartidos. Tus pagos pendientes quedaron confirmados.",
        );
    });

    it("usa el texto anónimo de un pago pendiente sin actor", () => {
        expect(buildPushMessage(PusherEvent.PAGO_PENDIENTE, {}, "es").body).toBe(
            "Tenés un pago para confirmar en Compartidos",
        );
    });

    it("resume varios pagos en un solo texto", () => {
        const data = { actorName: "Ana", paymentsCount: 3 };
        expect(buildPushMessage(PusherEvent.PAGO_PENDIENTE, data, "es").body).toBe(
            "Ana registró 3 pagos. Confirmalos en Compartidos",
        );
        expect(buildPushMessage(PusherEvent.PAGO_CONFIRMADO, data, "en").body).toBe("Ana confirmed 3 of your payments");
    });

    it("distingue los pedidos de pausa y reanudación de una edición", () => {
        expect(buildPushMessage(PusherEvent.EDICION_SOLICITADA, { actorName: "Ana", paused: true }).body).toBe(
            "Ana pidió pausar un gasto compartido. Respondé en Compartidos",
        );
        expect(buildPushMessage(PusherEvent.EDICION_APROBADA, { actorName: "Ana", paused: false }, "en").body).toBe(
            "Ana agreed to resume the expense",
        );
    });

    it("avisa el premio por invitaciones sin nombrar a nadie", () => {
        expect(buildPushMessage(PusherEvent.PLAN_PREMIO_GANADO, { months: 1 }, "es").body).toBe(
            "¡Ganaste un mes de plan pago gratis por invitar a 3 personas!",
        );
    });

    it("con varios meses juntos los nombra en plural", () => {
        expect(buildPushMessage(PusherEvent.PLAN_PREMIO_GANADO, { months: 2 }, "es").body).toBe(
            "¡Ganaste 2 meses de plan pago gratis por tus invitaciones!",
        );
        expect(buildPushMessage(PusherEvent.PLAN_PREMIO_GANADO, { months: 3 }, "en").body).toBe(
            "You earned 3 free months of the paid plan for your invitations!",
        );
        expect(buildPushMessage(PusherEvent.PLAN_PREMIO_GANADO, {}, "en").body).toBe(
            "You earned a free month of the paid plan for inviting 3 people!",
        );
    });

    it("devuelve null para un evento desconocido", () => {
        expect(buildPushMessage("otro.evento", {}, "es")).toBeNull();
    });
});

describe("isOwnPushAction", () => {
    it("detecta la acción propia aunque cambie el tipo del id", () => {
        expect(isOwnPushAction(5, { actorId: "5" })).toBe(true);
    });

    it("no marca la acción de otra persona ni un evento sin actor", () => {
        expect(isOwnPushAction(5, { actorId: 6 })).toBe(false);
        expect(isOwnPushAction(5, {})).toBe(false);
    });
});
