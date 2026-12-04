import { ExpenseStatus, MovementType } from "../utils/enums.js";
import { customError, ErrorCode } from "../utils/errors.js";
import { logRed } from "../utils/logs_custom.js";
import { bestEffort } from "../db.js";

const isFullyPaid = ({ fixed_expense, payed_quotas, number_of_quotas }) =>
    !fixed_expense && Number(payed_quotas ?? 0) >= Number(number_of_quotas ?? 1);

export const isPaused = (gasto) => Boolean(gasto?.deleted && gasto?.is_paused);

export async function assertPausable(gastos, movementsRepository) {
    if (gastos.some((g) => g.status !== ExpenseStatus.ACTIVE)) throw customError(ErrorCode.GASTO_NO_ACTIVO);
    if (gastos.some(isFullyPaid)) throw customError(ErrorCode.GASTO_PAGADO_NO_PAUSABLE);
    if (gastos.some((g) => Number(g.pending_quotas) > 0)) throw customError(ErrorCode.GASTO_PAGOS_EN_CURSO);
    const reversiones = await movementsRepository.getPendingReversalIds(gastos.map((g) => g.id));
    if (reversiones.length) throw customError(ErrorCode.GASTO_PAGOS_EN_CURSO);
}

async function logEntidad(movementsRepository, entidadId, type, detail) {
    if (!entidadId) return;
    try {
        await bestEffort(() => movementsRepository.createEntidadLog(entidadId, type, detail));
    } catch (err) {
        logRed(`[historial entidad ${entidadId}] no se pudo registrar ${type}: ${err.message}`);
    }
}

export async function aplicarPausa(
    { gastosRepository, movementsRepository, settlementRepository },
    gasto,
    { paused, userId = null },
) {
    const [row] = paused ? await gastosRepository.pause(gasto.id) : await gastosRepository.resume(gasto.id);
    if (!row) throw customError(paused ? ErrorCode.GASTO_NOT_FOUND : ErrorCode.GASTO_NO_PAUSADO);

    if (paused && settlementRepository) await settlementRepository.removeFromOpenSessions([gasto.id]);

    const type = paused ? MovementType.PAUSED : MovementType.RESUMED;
    await movementsRepository.createGastoLog(gasto.id, type, null, null, userId);
    await logEntidad(
        movementsRepository,
        gasto.financial_entity_id,
        type,
        `${paused ? "Gasto pausado" : "Gasto reanudado"}: "${gasto.name}"`,
    );

    if (paused && gasto.is_postponed) {
        await movementsRepository.createGastoLog(gasto.id, MovementType.UNPOSTPONED, null, null, userId);
        await logEntidad(
            movementsRepository,
            gasto.financial_entity_id,
            MovementType.UNPOSTPONED,
            `Postergación quitada al pausar: "${gasto.name}"`,
        );
    }

    return row;
}
