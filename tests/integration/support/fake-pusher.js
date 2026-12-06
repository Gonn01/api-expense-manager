import { afterCommit } from "../../../db.js";
import { makeNotificationRecorder } from "../../../factories/notification-delivery.factory.js";

const registrarNotificacion = makeNotificationRecorder();

export const sentEvents = [];

const pendingNotifications = new Set();

export const settleNotifications = async () => {
    await Promise.all([...pendingNotifications]);
};

export const pusher = { trigger: async () => {} };

export const userChannel = (userId) => `private-notificaciones-${userId}`;

export const authorizePusherChannel = (socketId, channelName) => ({ auth: `fake:${socketId}:${channelName}` });

export const triggerCompartidos = (userId, event, data = {}) =>
    afterCommit(async () => {
        sentEvents.push({ userId: Number(userId), event, data });
        const saving = registrarNotificacion(userId, event, data).finally(() =>
            pendingNotifications.delete(saving),
        );
        pendingNotifications.add(saving);
        await saving;
    });
