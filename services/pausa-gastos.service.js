import { ExpenseStatus, MovementType } from "../utils/enums.js";
import { customError, ErrorCode } from "../utils/errors.js";
import { logRed } from "../utils/logs-custom.js";
import { bestEffort } from "../db.js";

const isFullyPaid = ({ fixed_expense, payed_quotas, number_of_quotas }) =>
    !fixed_expense && Number(payed_quotas ?? 0) >= Number(number_of_quotas ?? 1);

export class PausaGastosService {
    constructor({ gastosRepository, movementsRepository, settlementRepository }) {
        this.gastosRepository = gastosRepository;
        this.movementsRepository = movementsRepository;
        this.settlementRepository = settlementRepository;
    }

    async assertPausable(gastos) {
        if (gastos.some((g) => g.status !== ExpenseStatus.ACTIVE)) throw customError(ErrorCode.GASTO_NO_ACTIVO);
        if (gastos.some(isFullyPaid)) throw customError(ErrorCode.GASTO_PAGADO_NO_PAUSABLE);
        if (gastos.some((g) => Number(g.pending_quotas) > 0)) throw customError(ErrorCode.GASTO_PAGOS_EN_CURSO);
        const reversiones = await this.movementsRepository.getPendingReversalIds(gastos.map((g) => g.id));
        if (reversiones.length) throw customError(ErrorCode.GASTO_PAGOS_EN_CURSO);
    }

    async aplicar(gasto, { paused, userId = null }) {
        const [row] = paused
            ? await this.gastosRepository.pause(gasto.id)
            : await this.gastosRepository.resume(gasto.id);
        if (!row) throw customError(paused ? ErrorCode.GASTO_NOT_FOUND : ErrorCode.GASTO_NO_PAUSADO);

        if (paused && this.settlementRepository) await this.settlementRepository.removeFromOpenSessions([gasto.id]);

        const type = paused ? MovementType.PAUSED : MovementType.RESUMED;
        await this.movementsRepository.createGastoLog(gasto.id, type, null, null, userId);
        await this.#logEntidad(
            gasto.financial_entity_id,
            type,
            `${paused ? "Gasto pausado" : "Gasto reanudado"}: "${gasto.name}"`,
        );

        if (paused && gasto.is_postponed) {
            await this.movementsRepository.createGastoLog(gasto.id, MovementType.UNPOSTPONED, null, null, userId);
            await this.#logEntidad(
                gasto.financial_entity_id,
                MovementType.UNPOSTPONED,
                `Postergación quitada al pausar: "${gasto.name}"`,
            );
        }

        return row;
    }

    async #logEntidad(entidadId, type, detail) {
        if (!entidadId) return;
        try {
            await bestEffort(() => this.movementsRepository.createEntidadLog(entidadId, type, detail));
        } catch (err) {
            logRed(`[historial entidad ${entidadId}] no se pudo registrar ${type}: ${err.message}`);
        }
    }
}
