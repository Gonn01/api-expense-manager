import PushNotifications from "@pusher/push-notifications-server";
import { BEAMS_INSTANCE_ID, BEAMS_SECRET_KEY } from "../config/env.js";
import { buildPushMessage, isOwnPushAction } from "./push-messages.js";
import { logRed } from "./logs-custom.js";

const ANDROID_CHANNEL_ID = "shared_activity";
const OPEN_SHARED_ROUTE = "notificaciones";

let client = null;

export const isPushConfigured = () => Boolean(BEAMS_INSTANCE_ID && BEAMS_SECRET_KEY);

const getClient = () => {
    client ??= new PushNotifications({
        instanceId: BEAMS_INSTANCE_ID,
        secretKey: BEAMS_SECRET_KEY,
    });
    return client;
};

export const generatePushToken = (userId) => getClient().generateToken(String(userId));

export async function removePushUser(userId) {
    if (!isPushConfigured()) return;
    try {
        await getClient().deleteUser(String(userId));
    } catch (err) {
        logRed("Push delete user error:", err.message);
    }
}

const pushLanguageOf = async (userRepository, userId) => {
    try {
        const [row] = await userRepository.getPushLanguage(userId);
        return row?.push_language;
    } catch (err) {
        logRed("Push language error:", err.message);
        return undefined;
    }
};

const todoIncluido = async () => true;

export const createPushSender = (userRepository, incluyeNotificaciones = todoIncluido) =>
    async function sendPush(userId, event, data = {}) {
        if (!isPushConfigured() || isOwnPushAction(userId, data)) return;
        try {
            if (!(await incluyeNotificaciones(userId))) return;
            const message = buildPushMessage(event, data, await pushLanguageOf(userRepository, userId));
            if (!message) return;
            await getClient().publishToUsers([String(userId)], {
                fcm: {
                    priority: "high",
                    notification: { ...message, android_channel_id: ANDROID_CHANNEL_ID },
                    data: { em_route: OPEN_SHARED_ROUTE, event },
                },
            });
        } catch (err) {
            logRed(`Push error [${event}]:`, err.message);
        }
    };
