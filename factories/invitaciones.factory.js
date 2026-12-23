import { InvitacionesController } from "../controller/invitaciones.controller.js";
import { AuthRepository } from "../repositories/auth.repository.js";
import { EntidadesFinancierasRepository } from "../repositories/entidades-financieras.repository.js";
import { GastosRepository } from "../repositories/gastos.repository.js";
import { InvitacionesRepository } from "../repositories/invitaciones.repository.js";
import { MovementsRepository } from "../repositories/movements.repository.js";
import { InvitacionesService } from "../services/invitaciones.service.js";
import { VinculosEntidadService } from "../services/vinculos-entidad.service.js";
import { makeAuthRateLimitService } from "./auth-rate-limit.factory.js";
import { makePlanesService } from "./planes.factory.js";

export function makeInvitacionesService() {
    const entidadesFinancierasRepository = new EntidadesFinancierasRepository();

    return new InvitacionesService({
        invitacionesRepository: new InvitacionesRepository(),
        entidadesFinancierasRepository,
        authRepository: new AuthRepository(),
        vinculosEntidadService: new VinculosEntidadService({
            entidadesFinancierasRepository,
            gastosRepository: new GastosRepository(),
            movementsRepository: new MovementsRepository(),
        }),
        rateLimitService: makeAuthRateLimitService(),
        planesService: makePlanesService(),
    });
}

export function makeInvitacionesController() {
    return new InvitacionesController(makeInvitacionesService());
}
