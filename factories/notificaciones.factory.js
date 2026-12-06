import { NotificacionesController } from "../controller/notificaciones.controller.js";
import { NotificacionesRepository } from "../repositories/notificaciones.repository.js";
import { NotificacionesService } from "../services/notificaciones.service.js";
import { makeGastosService } from "./gastos.factory.js";
import { makeEntidadesFinancierasService } from "./entidades-financieras.factory.js";

export function makeNotificacionesController() {
    const notificacionesService = new NotificacionesService({
        notificacionesRepository: new NotificacionesRepository(),
        gastosService: makeGastosService(),
        entidadesService: makeEntidadesFinancierasService(),
    });
    return new NotificacionesController(notificacionesService);
}
