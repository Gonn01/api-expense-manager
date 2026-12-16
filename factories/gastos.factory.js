import { GastosController } from "../controller/gastos.controller.js";
import { GastosRepository } from "../repositories/gastos.repository.js";
import { MovementsRepository } from "../repositories/movements.repository.js";
import { EntidadesFinancierasRepository } from "../repositories/entidades-financieras.repository.js";
import { CategoriasRepository } from "../repositories/categorias.repository.js";
import { SettlementRepository } from "../repositories/settlement.repository.js";
import { EdicionesCompartidasRepository } from "../repositories/ediciones-compartidas.repository.js";
import { GastosService } from "../services/gastos.service.js";
import { PagosCompartidosService } from "../services/pagos-compartidos.service.js";
import { EdicionesCompartidasService } from "../services/ediciones-compartidas.service.js";
import { PausaGastosService } from "../services/pausa-gastos.service.js";
import { makePlanesService } from "./planes.factory.js";

export function makeGastosService() {
    const gastosRepository = new GastosRepository();
    const movementsRepository = new MovementsRepository();
    const entidadesFinancierasRepository = new EntidadesFinancierasRepository();
    const categoriasRepository = new CategoriasRepository();
    const settlementRepository = new SettlementRepository();
    const edicionesRepository = new EdicionesCompartidasRepository();

    const pausaGastosService = new PausaGastosService({ gastosRepository, movementsRepository, settlementRepository });

    const pagosCompartidosService = new PagosCompartidosService({
        gastosRepository,
        movementsRepository,
        settlementRepository,
        edicionesRepository,
    });

    const edicionesCompartidasService = new EdicionesCompartidasService({
        edicionesRepository,
        gastosRepository,
        movementsRepository,
        pausaGastosService,
    });

    return new GastosService({
        gastosRepository,
        movementsRepository,
        entidadesFinancierasRepository,
        categoriasRepository,
        settlementRepository,
        pagosCompartidosService,
        edicionesRepository,
        edicionesCompartidasService,
        pausaGastosService,
        planesService: makePlanesService(),
    });
}

export function makeGastosController() {
    return new GastosController(makeGastosService());
}
