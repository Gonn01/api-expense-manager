import { PusherEvent } from "./enums.js";

export const PUSH_LANGUAGES = Object.freeze(["es", "en"]);

const DEFAULT_LANGUAGE = "es";

const CATALOG = Object.freeze({
    es: {
        title: "Notificaciones",
        otherPerson: "La otra persona",
        aUser: "Un usuario",
        unsharedConfirmed: "Tus pagos pendientes quedaron confirmados.",
        deleteOffer: (who) => `${who} eliminó un gasto compartido. ¿Querés eliminarlo vos también? Respondé en Compartidos.`,
        entityDeleteOffer: (who) => `${who} eliminó una entidad compartida con vos. ¿Querés eliminar la tuya y sus gastos también? Respondé en Compartidos.`,
        paymentPendingAnonymous: "Tenés un pago para confirmar en Compartidos",
        severalPayments: {
            [PusherEvent.PAGO_PENDIENTE]: (who, count) => `${who} registró ${count} pagos. Confirmalos en Compartidos`,
            [PusherEvent.PAGO_CONFIRMADO]: (who, count) => `${who} confirmó ${count} pagos tuyos`,
        },
        events: {
            [PusherEvent.COMPARTIDO_NUEVO]: () => "Recibiste un nuevo gasto compartido",
            [PusherEvent.COMPARTIDO_APROBADO]: (who) => `${who} ha aceptado tu gasto`,
            [PusherEvent.COMPARTIDO_RECHAZADO]: (who) => `${who} rechazó tu gasto`,
            [PusherEvent.COMPARTIDO_DESCARTADO]: (who) => `${who} descartó un gasto que habías rechazado`,
            [PusherEvent.COMPARTIDO_DESVINCULADO]: (who) => `${who} eliminó un gasto: ya no es un gasto compartido.`,
            [PusherEvent.COMPARTIDO_RETIRADO]: (who) => `${who} retiró un gasto compartido que tenías para aceptar`,
            [PusherEvent.COMPARTIDO_EDITADO]: (who) => `${who} modificó un gasto compartido que todavía no aceptaste`,
            [PusherEvent.PAGO_PENDIENTE]: (who) => `${who} registró un pago. Confirmalo en Compartidos`,
            [PusherEvent.PAGO_CONFIRMADO]: (who) => `${who} confirmó tu pago`,
            [PusherEvent.PAGO_RECHAZADO]: (who) => `${who} rechazó tu pago`,
            [PusherEvent.PAGO_RETIRADO]: (who) => `${who} retiró un pago que tenías para confirmar`,
            [PusherEvent.PAGO_REVERSION_SOLICITADA]: (who) => `${who} pidió revertir un pago. Respondé en Compartidos`,
            [PusherEvent.PAGO_REVERSION_CANCELADA]: (who) => `${who} canceló el pedido de reversión de un pago`,
            [PusherEvent.PAGO_REVERSION_ACEPTADA]: (who) => `${who} aceptó revertir el pago`,
            [PusherEvent.PAGO_REVERSION_RECHAZADA]: (who) => `${who} rechazó revertir el pago`,
            [PusherEvent.EDICION_SOLICITADA]: (who) => `${who} pidió editar un gasto. Respondé en Compartidos`,
            [PusherEvent.EDICION_CANCELADA]: (who) => `${who} canceló un pedido de edición`,
            [PusherEvent.EDICION_APROBADA]: (who) => `${who} aprobó la edición`,
            [PusherEvent.EDICION_RECHAZADA]: (who) => `${who} rechazó la edición`,
            [PusherEvent.ENTIDAD_VINCULADA]: (who) => `${who} te vinculó a una de sus entidades`,
            [PusherEvent.ENTIDAD_DESVINCULADA]: (who) => `${who} dejó de tener su entidad vinculada con vos`,
            [PusherEvent.ENTIDAD_ELIMINADA]: (who) => `${who} eliminó una entidad que tenía vinculada con vos`,
            [PusherEvent.INVITACION_ACEPTADA]: (who) => `${who} aceptó tu invitación`,
            [PusherEvent.PLAN_PREMIO_GANADO]: (months) =>
                months > 1
                    ? `¡Ganaste ${months} meses de plan pago gratis por tus invitaciones!`
                    : "¡Ganaste un mes de plan pago gratis por invitar a 3 personas!",
        },
        pauseEvents: {
            [PusherEvent.EDICION_SOLICITADA]: (who, paused) =>
                paused
                    ? `${who} pidió pausar un gasto compartido. Respondé en Compartidos`
                    : `${who} pidió reanudar un gasto compartido. Respondé en Compartidos`,
            [PusherEvent.EDICION_CANCELADA]: (who, paused) =>
                paused
                    ? `${who} canceló el pedido para pausar un gasto`
                    : `${who} canceló el pedido para reanudar un gasto`,
            [PusherEvent.EDICION_APROBADA]: (who, paused) =>
                paused ? `${who} aceptó pausar el gasto` : `${who} aceptó reanudar el gasto`,
            [PusherEvent.EDICION_RECHAZADA]: (who, paused) =>
                paused ? `${who} rechazó pausar el gasto` : `${who} rechazó reanudar el gasto`,
        },
    },
    en: {
        title: "Notifications",
        otherPerson: "The other person",
        aUser: "A user",
        unsharedConfirmed: "Your pending payments were confirmed.",
        deleteOffer: (who) => `${who} deleted a shared expense. Do you want to delete it too? Reply in Shared.`,
        entityDeleteOffer: (who) => `${who} deleted an entity shared with you. Do you want to delete yours and its expenses too? Reply in Shared.`,
        paymentPendingAnonymous: "You have a payment to confirm in Shared",
        severalPayments: {
            [PusherEvent.PAGO_PENDIENTE]: (who, count) => `${who} recorded ${count} payments. Confirm them in Shared`,
            [PusherEvent.PAGO_CONFIRMADO]: (who, count) => `${who} confirmed ${count} of your payments`,
        },
        events: {
            [PusherEvent.COMPARTIDO_NUEVO]: () => "You received a new shared expense",
            [PusherEvent.COMPARTIDO_APROBADO]: (who) => `${who} accepted your expense`,
            [PusherEvent.COMPARTIDO_RECHAZADO]: (who) => `${who} rejected your expense`,
            [PusherEvent.COMPARTIDO_DESCARTADO]: (who) => `${who} discarded an expense you had rejected`,
            [PusherEvent.COMPARTIDO_DESVINCULADO]: (who) => `${who} deleted an expense: it is no longer a shared expense.`,
            [PusherEvent.COMPARTIDO_RETIRADO]: (who) => `${who} withdrew a shared expense you had to accept`,
            [PusherEvent.COMPARTIDO_EDITADO]: (who) => `${who} changed a shared expense you have not accepted yet`,
            [PusherEvent.PAGO_PENDIENTE]: (who) => `${who} recorded a payment. Confirm it in Shared`,
            [PusherEvent.PAGO_CONFIRMADO]: (who) => `${who} confirmed your payment`,
            [PusherEvent.PAGO_RECHAZADO]: (who) => `${who} rejected your payment`,
            [PusherEvent.PAGO_RETIRADO]: (who) => `${who} withdrew a payment you had to confirm`,
            [PusherEvent.PAGO_REVERSION_SOLICITADA]: (who) => `${who} asked to revert a payment. Reply in Shared`,
            [PusherEvent.PAGO_REVERSION_CANCELADA]: (who) => `${who} cancelled a payment reversal request`,
            [PusherEvent.PAGO_REVERSION_ACEPTADA]: (who) => `${who} agreed to revert the payment`,
            [PusherEvent.PAGO_REVERSION_RECHAZADA]: (who) => `${who} refused to revert the payment`,
            [PusherEvent.EDICION_SOLICITADA]: (who) => `${who} asked to edit an expense. Reply in Shared`,
            [PusherEvent.EDICION_CANCELADA]: (who) => `${who} cancelled an edit request`,
            [PusherEvent.EDICION_APROBADA]: (who) => `${who} approved the edit`,
            [PusherEvent.EDICION_RECHAZADA]: (who) => `${who} rejected the edit`,
            [PusherEvent.ENTIDAD_VINCULADA]: (who) => `${who} linked you to one of their entities`,
            [PusherEvent.ENTIDAD_DESVINCULADA]: (who) => `${who} no longer has their entity linked to you`,
            [PusherEvent.ENTIDAD_ELIMINADA]: (who) => `${who} deleted an entity that was linked to you`,
            [PusherEvent.INVITACION_ACEPTADA]: (who) => `${who} accepted your invitation`,
            [PusherEvent.PLAN_PREMIO_GANADO]: (months) =>
                months > 1
                    ? `You earned ${months} free months of the paid plan for your invitations!`
                    : "You earned a free month of the paid plan for inviting 3 people!",
        },
        pauseEvents: {
            [PusherEvent.EDICION_SOLICITADA]: (who, paused) =>
                paused
                    ? `${who} asked to pause a shared expense. Reply in Shared`
                    : `${who} asked to resume a shared expense. Reply in Shared`,
            [PusherEvent.EDICION_CANCELADA]: (who, paused) =>
                paused
                    ? `${who} cancelled the request to pause an expense`
                    : `${who} cancelled the request to resume an expense`,
            [PusherEvent.EDICION_APROBADA]: (who, paused) =>
                paused ? `${who} agreed to pause the expense` : `${who} agreed to resume the expense`,
            [PusherEvent.EDICION_RECHAZADA]: (who, paused) =>
                paused ? `${who} refused to pause the expense` : `${who} refused to resume the expense`,
        },
    },
});

const RECEIVER_EVENTS = new Set([PusherEvent.COMPARTIDO_APROBADO, PusherEvent.COMPARTIDO_RECHAZADO]);

export const isOwnPushAction = (userId, data = {}) =>
    data.actorId !== undefined && data.actorId !== null && String(data.actorId) === String(userId);

export function buildPushMessage(event, data = {}, language = DEFAULT_LANGUAGE) {
    const texts = CATALOG[language] ?? CATALOG[DEFAULT_LANGUAGE];
    const render = texts.events[event];
    if (!render) return null;

    const renderSeveral = data.paymentsCount > 1 ? texts.severalPayments[event] : null;
    if (renderSeveral) {
        return { title: texts.title, body: renderSeveral(data.actorName || texts.otherPerson, data.paymentsCount) };
    }

    if (event === PusherEvent.PLAN_PREMIO_GANADO) {
        return { title: texts.title, body: render(Number(data.months) || 1) };
    }

    if (event === PusherEvent.PAGO_PENDIENTE && !data.actorName) {
        return { title: texts.title, body: texts.paymentPendingAnonymous };
    }

    const who = RECEIVER_EVENTS.has(event)
        ? data.receiverName || texts.aUser
        : data.actorName || texts.otherPerson;
    const offer = data.offerDelete === true;
    const renderPause = typeof data.paused === "boolean" ? texts.pauseEvents[event] : null;
    const body = renderPause
        ? renderPause(who, data.paused)
        : offer && event === PusherEvent.COMPARTIDO_DESVINCULADO
            ? texts.deleteOffer(who)
            : offer && event === PusherEvent.ENTIDAD_ELIMINADA
              ? texts.entityDeleteOffer(who)
              : render(who);
    const confirmed =
        (event === PusherEvent.COMPARTIDO_DESVINCULADO || event === PusherEvent.ENTIDAD_ELIMINADA) &&
        data.confirmedPayments > 0;

    return { title: texts.title, body: confirmed ? `${body} ${texts.unsharedConfirmed}` : body };
}
