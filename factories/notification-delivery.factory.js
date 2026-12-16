import { NotificacionesRepository } from "../repositories/notificaciones.repository.js";
import { UserRepository } from "../repositories/user.repository.js";
import { createNotificationRecorder } from "../utils/notifications.js";
import { createPushSender } from "../utils/push-notifications.js";
import { makePlanesService } from "./planes.factory.js";

const makeNotificationsAccess = () => {
    const planesService = makePlanesService();
    return (userId) => planesService.incluyeNotificaciones(userId);
};

export function makeNotificationRecorder() {
    return createNotificationRecorder(new NotificacionesRepository(), makeNotificationsAccess());
}

export function makePushSender() {
    return createPushSender(new UserRepository(), makeNotificationsAccess());
}
