import { afterCommitInOrder } from "../db.js";
import { logRed } from "./logs-custom.js";

const describir = (logs) => logs.map((log) => `${log.movementType} en ${log.entidadId}`).join(", ");

export function registrarHistorialEntidad(movementsRepository, entidadId, movementType, detail = null) {
    if (!entidadId) return undefined;
    return afterCommitInOrder(async () => {
        try {
            await movementsRepository.createEntidadLog(entidadId, movementType, detail);
        } catch (err) {
            logRed(`[historial entidad ${entidadId}] no se pudo registrar ${movementType}: ${err.message}`);
        }
    });
}

export function registrarHistorialEntidades(movementsRepository, logs) {
    const validos = logs.filter((log) => log.entidadId);
    if (!validos.length) return undefined;
    return afterCommitInOrder(async () => {
        try {
            await movementsRepository.createEntidadLogs(validos);
        } catch (err) {
            logRed(`[historial entidad] no se pudo registrar ${describir(validos)}: ${err.message}`);
        }
    });
}
