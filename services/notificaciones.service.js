import { customError, ErrorCode } from "../utils/errors.js";
import { DeleteAnswer, PusherEvent } from "../utils/enums.js";
import { withTransaction } from "../db.js";
import { triggerCompartidos } from "../utils/pusher.js";

const LIMITE_POR_DEFECTO = 30;
const LIMITE_MAXIMO = 100;

const parseData = (value) => (typeof value === "string" ? JSON.parse(value) : (value ?? {}));

const idInvalido = (field) =>
    customError(ErrorCode.VALIDATION_ERROR, {
        message: "El identificador es inválido.",
        details: { field },
    });

function normalizarLimite(limit) {
    const value = Number(limit);
    if (!Number.isInteger(value) || value < 1) return LIMITE_POR_DEFECTO;
    return Math.min(value, LIMITE_MAXIMO);
}

function ofreceEliminar(event, data) {
    if (data.offerDelete !== true) return false;
    if (event === PusherEvent.COMPARTIDO_DESVINCULADO) return data.ownGastoId != null;
    if (event === PusherEvent.ENTIDAD_ELIMINADA) return data.entityId != null;
    return false;
}

export class NotificacionesService {
    constructor({
        notificacionesRepository,
        gastosService = null,
        entidadesService = null,
        planesService = null,
        runInTransaction = withTransaction,
    }) {
        this.notificacionesRepository = notificacionesRepository;
        this.gastosService = gastosService;
        this.entidadesService = entidadesService;
        this.planesService = planesService;
        this.tx = runInTransaction;
    }

    async listar(userId, { limit, before } = {}) {
        await this.planesService?.assertIncluyeNotificaciones(userId);
        if (before !== undefined && !/^\d+$/.test(String(before))) throw idInvalido("before");

        const limite = normalizarLimite(limit);
        const [rows, unreadCount] = await Promise.all([
            this.notificacionesRepository.listar(userId, limite + 1, before ?? null),
            this.notificacionesRepository.contarNoLeidas(userId),
        ]);
        const items = rows.slice(0, limite).map((row) => ({ ...row, data: parseData(row.data) }));

        return {
            items,
            unread_count: unreadCount,
            next_before: rows.length > limite ? items[items.length - 1].id : null,
        };
    }

    async marcarLeida(id, userId) {
        await this.planesService?.assertIncluyeNotificaciones(userId);
        if (!/^\d+$/.test(String(id))) throw idInvalido("id");
        await this.notificacionesRepository.marcarLeida(id, userId);
        return { unread_count: await this.notificacionesRepository.contarNoLeidas(userId) };
    }

    async responderEliminacion(id, userId, eliminar) {
        await this.planesService?.assertIncluyeNotificaciones(userId);
        if (!/^\d+$/.test(String(id))) throw idInvalido("id");
        if (typeof eliminar !== "boolean") {
            throw customError(ErrorCode.VALIDATION_ERROR, {
                message: "Indicá si querés eliminar el gasto.",
                details: { field: "eliminar" },
            });
        }

        const notification = await this.tx(async () => {
            const [row] = await this.notificacionesRepository.getForUpdate(id, userId);
            if (!row) throw customError(ErrorCode.NOTIFICATION_NOT_FOUND);

            const data = parseData(row.data);
            if (!ofreceEliminar(row.event, data)) throw customError(ErrorCode.NOTIFICATION_WITHOUT_ACTION);
            if (data.deleteAnswer) return { ...row, data };

            if (eliminar && row.event === PusherEvent.ENTIDAD_ELIMINADA) {
                await this.#eliminarEntidadPropia(data.entityId, userId);
            } else if (eliminar) {
                await this.#eliminarGastoPropio(data.ownGastoId, userId);
                await triggerCompartidos(userId, PusherEvent.COMPARTIDO_DESVINCULADO, {
                    gastoId: data.ownGastoId,
                    actorId: userId,
                });
            }

            const [updated] = await this.notificacionesRepository.guardarRespuestaEliminacion(
                id,
                userId,
                eliminar ? DeleteAnswer.DELETED : DeleteAnswer.KEPT,
            );
            return { ...updated, data: parseData(updated.data) };
        });

        return {
            notification,
            unread_count: await this.notificacionesRepository.contarNoLeidas(userId),
        };
    }

    async #eliminarEntidadPropia(entityId, userId) {
        try {
            await this.entidadesService.eliminar(entityId, userId, { avisar: false });
        } catch (err) {
            if (err?.code !== ErrorCode.ENTITY_NOT_FOUND) throw err;
        }
        await triggerCompartidos(userId, PusherEvent.ENTIDAD_ELIMINADA, { entityId, actorId: userId });
    }

    async #eliminarGastoPropio(gastoId, userId) {
        try {
            await this.gastosService.delete(gastoId, userId);
        } catch (err) {
            if (err?.code !== ErrorCode.EXPENSE_NOT_FOUND) throw err;
        }
    }

    async marcarTodasLeidas(userId) {
        await this.planesService?.assertIncluyeNotificaciones(userId);
        await this.notificacionesRepository.marcarTodasLeidas(userId);
        return { unread_count: 0 };
    }
}
