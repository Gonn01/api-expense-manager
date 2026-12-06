import { NotificacionesRepository } from "../repositories/notificaciones.repository.js";
import { UserRepository } from "../repositories/user.repository.js";
import { createNotificationRecorder } from "../utils/notifications.js";
import { createPushSender } from "../utils/push-notifications.js";

export function makeNotificationRecorder() {
    return createNotificationRecorder(new NotificacionesRepository());
}

export function makePushSender() {
    return createPushSender(new UserRepository());
}
