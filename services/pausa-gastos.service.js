import { ExpenseStatus, MovementType } from "../utils/enums.js";
import { customError, ErrorCode } from "../utils/errors.js";
import { registrarHistorialEntidad } from "../utils/historial-entidad.js";

const isFullyPaid = ({ fixed_expense, payed_quotas, number_of_quotas }) =>
    !fixed_expense && Number(payed_quotas ?? 0) >= Number(number_of_quotas ?? 1);

export class PausaGastosService {
    constructor({ gastosRepository, movementsRepository, settlementRepository }) {
        this.gastosRepository = gastosRepository;
        this.movementsRepository = movementsRepository;
        this.settlementRepository = settlementRepository;
    }

    async assertPausable(gastos) {
        if (gastos.some((g) => g.status !== ExpenseStatus.ACTIVE)) throw customError(ErrorCode.EXPENSE_NOT_ACTIVE);
        if (gastos.some(isFullyPaid)) throw customError(ErrorCode.PAID_EXPENSE_NOT_PAUSABLE);
        if (gastos.some((g) => Number(g.pending_quotas) > 0)) throw customError(ErrorCode.EXPENSE_PAYMENTS_IN_PROGRESS);
        const reversiones = await this.movementsRepository.getPendingReversalIds(gastos.map((g) => g.id));
        if (reversiones.length) throw customError(ErrorCode.EXPENSE_PAYMENTS_IN_PROGRESS);
    }

    async aplicar(gasto, { paused, userId = null }) {
        const [row] = paused
            ? await this.gastosRepository.pause(gasto.id)
            : await this.gastosRepository.resume(gasto.id);
        if (!row) throw customError(paused ? ErrorCode.EXPENSE_NOT_FOUND : ErrorCode.EXPENSE_NOT_PAUSED);

        const type = paused ? MovementType.PAUSED : MovementType.RESUMED;
        await Promise.all([
            paused && this.settlementRepository ? this.settlementRepository.removeFromOpenSessions([gasto.id]) : null,
            this.movementsRepository.createGastoLog(gasto.id, type, null, null, userId),
        ]);
        this.#logEntidad(
            gasto.financial_entity_id,
            type,
            `${paused ? "Gasto pausado" : "Gasto reanudado"}: "${gasto.name}"`,
        );

        if (paused && gasto.is_postponed) {
            await this.movementsRepository.createGastoLog(gasto.id, MovementType.UNPOSTPONED, null, null, userId);
            this.#logEntidad(
                gasto.financial_entity_id,
                MovementType.UNPOSTPONED,
                `Postergación quitada al pausar: "${gasto.name}"`,
            );
        }

        return row;
    }

    #logEntidad(entidadId, type, detail) {
        return registrarHistorialEntidad(this.movementsRepository, entidadId, type, detail);
    }
}
