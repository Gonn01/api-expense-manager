import { EntidadesFinancierasController } from "../controller/entidades-financieras.controller.js";
import { EntidadesFinancierasRepository } from "../repositories/entidades-financieras.repository.js";
import { GastosRepository } from "../repositories/gastos.repository.js";
import { MovementsRepository } from "../repositories/movements.repository.js";
import { AuthRepository } from "../repositories/auth.repository.js";
import { SettlementRepository } from "../repositories/settlement.repository.js";
import { EntidadesFinancierasService } from "../services/entidades-financieras.service.js";
import { PagosCompartidosService } from "../services/pagos-compartidos.service.js";
import { EdicionesCompartidasRepository } from "../repositories/ediciones-compartidas.repository.js";
import { makePlanesService } from "./planes.factory.js";
import { makeInvitacionesService } from "./invitaciones.factory.js";

export function makeEntidadesFinancierasService() {
    const gastosRepository = new GastosRepository();
    const entidadesFinancierasRepository = new EntidadesFinancierasRepository();
    const movementsRepository = new MovementsRepository();
    const authRepository = new AuthRepository();
    const settlementRepository = new SettlementRepository();

    const pagosCompartidosService = new PagosCompartidosService({
        gastosRepository,
        movementsRepository,
        settlementRepository,
        edicionesRepository: new EdicionesCompartidasRepository(),
    });

    return new EntidadesFinancierasService({
        entidadesFinancierasRepository,
        gastosRepository,
        movementsRepository,
        authRepository,
        settlementRepository,
        pagosCompartidosService,
        planesService: makePlanesService(),
        invitacionesService: makeInvitacionesService(),
    });
}

export function makeEntidadesFinancierasController() {
    return new EntidadesFinancierasController(makeEntidadesFinancierasService());
}
