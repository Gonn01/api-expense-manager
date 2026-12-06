import Pusher from "pusher";
import { afterCommit } from "../db.js";
import { PUSHER_APP_ID, PUSHER_CLUSTER, PUSHER_KEY, PUSHER_SECRET } from "../config/env.js";
import { NOTIFICACION_NUEVA_EVENT } from "./enums.js";
import { realtimePayload } from "./realtime-payload.js";
import { logRed } from "./logs-custom.js";
import { makeNotificationRecorder, makePushSender } from "../factories/notification-delivery.factory.js";

const registrarNotificacion = makeNotificationRecorder();
const sendPush = makePushSender();

export const pusher = new Pusher({
    appId: PUSHER_APP_ID,
    key: PUSHER_KEY,
    secret: PUSHER_SECRET,
    cluster: PUSHER_CLUSTER,
    useTLS: true,
});

const isRealtimeConfigured = () => Boolean(PUSHER_APP_ID && PUSHER_KEY && PUSHER_SECRET && PUSHER_CLUSTER);

const publish = async (channel, event, data) => {
    if (!isRealtimeConfigured()) return;
    try {
        await pusher.trigger(channel, event, realtimePayload(data));
    } catch (err) {
        logRed(`Pusher error [${event}]:`, err.message);
    }
};

export const userChannel = (userId) => `private-notificaciones-${userId}`;

export const authorizePusherChannel = (socketId, channelName) => pusher.authorizeChannel(socketId, channelName);

export const triggerCompartidos = (userId, event, data = {}) =>
    afterCommit(async () => {
        const channel = userChannel(userId);
        const notificacion = await registrarNotificacion(userId, event, data);
        await Promise.all([
            publish(channel, event, data),
            notificacion ? publish(channel, NOTIFICACION_NUEVA_EVENT, { id: notificacion.id }) : null,
            sendPush(userId, event, data),
        ]);
    });
