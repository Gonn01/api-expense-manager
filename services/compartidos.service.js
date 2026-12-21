import { MovementType, ExpenseStatus, PusherEvent } from "../utils/enums.js";
import { triggerCompartidos } from "../utils/pusher.js";
import { customError, ErrorCode } from "../utils/errors.js";
import { logRed } from "../utils/logs-custom.js";
import { withTransaction, bestEffort } from "../db.js";
import { computeEditLocks } from "../utils/gasto-edit-locks.js";

const conDatosDeEdicion = (emitido) => ({
    ...emitido,
    edit_locks: computeEditLocks(emitido),
    shared_edit_locks: null,
    shared_partner_name: emitido.receiver_name ?? null,
});

export class CompartidosService {
    constructor({
        gastosRepository,
        entidadesFinancierasRepository,
        movementsRepository,
        pagosCompartidosService,
        settlementRepository,
        edicionesCompartidasService,
        notificacionesRepository = null,
        runInTransaction = withTransaction,
    }) {
        this.gastosRepository = gastosRepository;
        this.entidadesFinancierasRepository = entidadesFinancierasRepository;
        this.movementsRepository = movementsRepository;
        this.pagosCompartidosService = pagosCompartidosService;
        this.settlementRepository = settlementRepository;
        this.edicionesCompartidasService = edicionesCompartidasService;
        this.notificacionesRepository = notificacionesRepository;
        this.tx = runInTransaction;
    }

    async getCompartidos(userId) {
        const [recibidos, emitidos, pagosRows, reversionesRows, ediciones, bajas] = await Promise.all([
            this.gastosRepository.getCompartidosRecibidos(userId),
            this.gastosRepository.getCompartidosEmitidos(userId),
            this.gastosRepository.getPagosCompartidos(userId),
            this.gastosRepository.getReversionesCompartidas(userId),
            this.edicionesCompartidasService?.listar(userId) ?? { porConfirmar: [], esperando: [] },
            this.notificacionesRepository?.listarBajasPorResponder(userId) ?? [],
        ]);

        const pagos = { porConfirmar: [], esperando: [] };
        for (const r of pagosRows) {
            if (String(r.created_by_user_id) === String(userId)) pagos.esperando.push(r);
            else pagos.porConfirmar.push(r);
        }

        const reversiones = { porConfirmar: [], esperando: [] };
        for (const r of reversionesRows) {
            if (String(r.reversal_requested_by_user_id) === String(userId)) reversiones.esperando.push(r);
            else reversiones.porConfirmar.push(r);
        }

        return { recibidos, emitidos: emitidos.map(conDatosDeEdicion), pagos, reversiones, ediciones, bajas };
    }

    async solicitarEdicion(gastoId, userId, input) {
        return this.edicionesCompartidasService.solicitar(gastoId, userId, input);
    }

    async aprobarEdicion(id, userId) {
        return this.edicionesCompartidasService.aprobar(id, userId);
    }

    async rechazarEdicion(id, userId) {
        return this.edicionesCompartidasService.rechazar(id, userId);
    }

    async cancelarEdicion(id, userId) {
        return this.edicionesCompartidasService.cancelar(id, userId);
    }

    async confirmarPago(movementId, userId) {
        return this.pagosCompartidosService.confirmar(movementId, userId);
    }

    async rechazarPago(movementId, userId) {
        return this.pagosCompartidosService.rechazar(movementId, userId);
    }

    async retirarPago(movementId, userId) {
        return this.pagosCompartidosService.retirar(movementId, userId);
    }

    async aceptarReversion(movementId, userId) {
        return this.pagosCompartidosService.aceptarReversion(movementId, userId);
    }

    async rechazarReversion(movementId, userId) {
        return this.pagosCompartidosService.rechazarReversion(movementId, userId);
    }

    async cancelarReversion(movementId, userId) {
        return this.pagosCompartidosService.cancelarReversion(movementId, userId);
    }

    #logEstadoCompartido(gastoIds, movementType, userId) {
        return this.movementsRepository.createGastoLogs(
            gastoIds
                .filter((gastoId) => gastoId != null)
                .map((gastoId) => ({ gastoId, movementType, createdByUserId: userId })),
        );
    }

    async #entidadVinculadaAlEmisor(userId, senderUserId) {
        await this.entidadesFinancierasRepository.lockLinksOf(userId);
        const [vinculada] = await this.entidadesFinancierasRepository.findByLinkedUser(userId, senderUserId);
        return vinculada ?? null;
    }

    async #vincularYRegistrar(entityId, userId, senderUserId) {
        await this.entidadesFinancierasRepository.vincularUsuario(entityId, userId, senderUserId);
        try {
            const [emisor] = await this.gastosRepository.getUserName(senderUserId);
            await bestEffort(() =>
                this.movementsRepository.createEntidadLog(
                    entityId,
                    MovementType.LINK,
                    `Vinculada a ${emisor?.name ?? "un usuario"} al aceptar un gasto compartido`,
                ),
            );
        } catch (err) {
            logRed(`[historial entidad ${entityId}] no se pudo registrar LINK: ${err.message}`);
        }
    }

    async #copiaPendienteBloqueada(gastoId, userId) {
        const [inicial] = await this.gastosRepository.getById(gastoId);
        if (!inicial) throw customError(ErrorCode.EXPENSE_NOT_FOUND);
        if (String(inicial.receiver_user_id) !== String(userId)) throw customError(ErrorCode.NOT_AUTHORIZED);

        await this.gastosRepository.lockPurchases([gastoId, inicial.shared_from_id]);

        const [gasto] = await this.gastosRepository.getById(gastoId);
        if (!gasto) throw customError(ErrorCode.EXPENSE_NOT_FOUND);
        if (gasto.status !== ExpenseStatus.PENDING_APPROVAL) throw customError(ErrorCode.EXPENSE_NOT_PENDING_APPROVAL);
        return gasto;
    }

    async aprobar(gastoId, userId, financialEntityId, newEntityName) {
        return this.tx(async () => {
            const gasto = await this.#copiaPendienteBloqueada(gastoId, userId);

            const [sender] = await this.gastosRepository.getEntityOwnerByPurchaseId(gasto.shared_from_id);
            const vinculada = sender ? await this.#entidadVinculadaAlEmisor(userId, sender.user_id) : null;
            let entityId = vinculada?.id ?? financialEntityId ?? null;

            if (!entityId && newEntityName) {
                const [newEntity] = await this.entidadesFinancierasRepository.create(newEntityName, userId);
                await this.movementsRepository.createEntidadLog(newEntity.id, MovementType.CREATION);
                entityId = newEntity.id;

                if (sender) await this.#vincularYRegistrar(entityId, userId, sender.user_id);
            }

            if (!entityId) throw customError(ErrorCode.ENTITY_OR_NAME_REQUIRED);

            const entidad = await this.entidadesFinancierasRepository.getById(entityId, userId);
            if (!entidad.length) throw customError(ErrorCode.ENTITY_NOT_FOUND_OR_NOT_OWNED);

            if (sender && !vinculada && financialEntityId && !entidad[0].linked_user_id) {
                await this.#vincularYRegistrar(entityId, userId, sender.user_id);
            }

            const [[updated], notifRows] = await Promise.all([
                this.gastosRepository.aprobarGasto(gastoId, entityId),
                this.gastosRepository.getCopyNotificationData(gastoId),
            ]);

            if (!updated) throw customError(ErrorCode.EXPENSE_NOT_PENDING_APPROVAL);

            const notif = notifRows[0];

            try {
                await bestEffort(() =>
                    this.movementsRepository.createEntidadLog(
                        entityId,
                        MovementType.PURCHASE_CREATED,
                        `Gasto compartido aceptado: "${gasto.name}"`,
                    ),
                );
            } catch (err) {
                logRed(`[historial entidad ${entityId}] no se pudo registrar PURCHASE_CREATED: ${err.message}`);
            }

            await Promise.all([
                this.gastosRepository.updateStatus(gasto.shared_from_id, ExpenseStatus.ACTIVE),
                this.#logEstadoCompartido([gastoId, gasto.shared_from_id], MovementType.SHARED_APPROVED, userId),
            ]);

            const confirmedPayments =
                (await this.pagosCompartidosService?.confirmarAlAceptar(gasto.shared_from_id, gastoId)) ?? 0;

            if (notif) {
                await triggerCompartidos(notif.sender_user_id, PusherEvent.COMPARTIDO_APROBADO, {
                    gastoId,
                    entityId: notif.sender_entity_id,
                    receiverName: notif.receiver_name,
                    gastoName: notif.gasto_name,
                });
            }

            return { ...updated, confirmed_payments: confirmedPayments };
        });
    }

    async #rechazarPagosPendientes(originalId) {
        const pendientes = await this.movementsRepository.getPendingPaymentsByPurchases([originalId]);
        await this.movementsRepository.closePendingPayments(
            pendientes.map((pend) => pend.id),
            MovementType.PAYMENT_REJECTED,
        );
    }

    async rechazar(gastoId, userId) {
        return this.tx(async () => {
            const gasto = await this.#copiaPendienteBloqueada(gastoId, userId);

            const [notif] = await this.gastosRepository.getCopyNotificationData(gastoId);

            const [updated] = await this.gastosRepository.updateStatusIfPendingApproval(
                gastoId,
                ExpenseStatus.REJECTED,
            );
            if (!updated) throw customError(ErrorCode.EXPENSE_NOT_PENDING_APPROVAL);

            await Promise.all([
                this.gastosRepository.updateStatus(gasto.shared_from_id, ExpenseStatus.REJECTED),
                this.#rechazarPagosPendientes(gasto.shared_from_id),
                this.#logEstadoCompartido([gastoId, gasto.shared_from_id], MovementType.SHARED_REJECTED, userId),
                notif && triggerCompartidos(notif.sender_user_id, PusherEvent.COMPARTIDO_RECHAZADO, {
                    gastoId,
                    entityId: notif.sender_entity_id,
                    receiverName: notif.receiver_name,
                    gastoName: notif.gasto_name,
                }),
            ]);

            return updated;
        });
    }

    async #rechazadoDelEmisor(gastoId, userId) {
        return this.#sinAceptarDelEmisor(gastoId, userId, ExpenseStatus.REJECTED, ErrorCode.SHARED_EXPENSE_NOT_REJECTED);
    }

    async #sinAceptarDelEmisor(gastoId, userId, estado, errorCode) {
        if (!/^\d+$/.test(String(gastoId))) throw customError(ErrorCode.EXPENSE_NOT_FOUND);

        const [originalRows, copyRows] = await Promise.all([
            this.gastosRepository.getById(gastoId),
            this.gastosRepository.getSharedCopyByOriginalId(gastoId),
        ]);
        if (!originalRows.length) throw customError(ErrorCode.EXPENSE_NOT_FOUND);

        const [entidad] = await this.entidadesFinancierasRepository.getById(
            originalRows[0].financial_entity_id,
            userId,
        );
        if (!entidad) throw customError(ErrorCode.NOT_AUTHORIZED);
        if (!copyRows.length) throw customError(ErrorCode.NO_LINKED_SHARED_EXPENSE);

        await this.gastosRepository.lockPurchases([gastoId, copyRows[0].id]);
        const [[original], [copy]] = await Promise.all([
            this.gastosRepository.getById(gastoId),
            this.gastosRepository.getSharedCopyByOriginalId(gastoId),
        ]);
        if (!original) throw customError(ErrorCode.EXPENSE_NOT_FOUND);
        if (!copy) throw customError(ErrorCode.NO_LINKED_SHARED_EXPENSE);
        if (copy.status !== estado || original.status !== estado) throw customError(errorCode);

        return { original, copy, entidad };
    }

    async reintentar(gastoId, userId) {
        return this.tx(async () => {
            const { copy, entidad } = await this.#rechazadoDelEmisor(gastoId, userId);

            if (String(entidad.linked_user_id) !== String(copy.receiver_user_id)) {
                throw customError(ErrorCode.SHARED_EXPENSE_UNLINKED);
            }

            const [[updated]] = await Promise.all([
                this.gastosRepository.updateStatus(copy.id, ExpenseStatus.PENDING_APPROVAL),
                this.gastosRepository.updateStatus(gastoId, ExpenseStatus.PENDING_APPROVAL),
                this.#logEstadoCompartido([gastoId, copy.id], MovementType.SHARED_RETRIED, userId),
                triggerCompartidos(copy.receiver_user_id, PusherEvent.COMPARTIDO_NUEVO, { gastoId }),
            ]);

            return updated;
        });
    }

    async descartar(gastoId, userId) {
        return this.tx(async () => {
            const { original, copy } = await this.#rechazadoDelEmisor(gastoId, userId);
            const [actor] = await this.gastosRepository.getUserName(userId);
            const aviso = { actorId: userId, actorName: actor?.name ?? null };

            await Promise.all([
                this.gastosRepository.delete(original.id),
                this.movementsRepository.createGastoLog(original.id, MovementType.DELETE),
                triggerCompartidos(copy.receiver_user_id, PusherEvent.COMPARTIDO_DESCARTADO, { gastoId: copy.id, ...aviso }),
                triggerCompartidos(userId, PusherEvent.COMPARTIDO_DESCARTADO, { gastoId: original.id, ...aviso }),
            ]);

            await this.#logBaja(original.financial_entity_id, original.name);

            return { id: original.id };
        });
    }

    async retirar(gastoId, userId) {
        return this.tx(async () => {
            const { original, copy } = await this.#sinAceptarDelEmisor(
                gastoId,
                userId,
                ExpenseStatus.PENDING_APPROVAL,
                ErrorCode.EXPENSE_NOT_PENDING_APPROVAL,
            );
            const [pendientes, [actor]] = await Promise.all([
                this.movementsRepository.getPendingPaymentsByPurchases([original.id]),
                this.gastosRepository.getUserName(userId),
            ]);
            const aviso = { actorId: userId, actorName: actor?.name ?? null, gastoName: original.name };

            await Promise.all([
                this.gastosRepository.deleteMany([original.id, copy.id]),
                this.movementsRepository.createGastoLogs(
                    [original.id, copy.id].map((id) => ({
                        gastoId: id,
                        movementType: MovementType.DELETE,
                        createdByUserId: userId,
                    })),
                ),
                this.movementsRepository.closePendingPayments(
                    pendientes.map((pend) => pend.id),
                    MovementType.PAYMENT_WITHDRAWN,
                ),
                this.settlementRepository?.removeFromOpenSessions([original.id]),
                triggerCompartidos(copy.receiver_user_id, PusherEvent.COMPARTIDO_RETIRADO, { gastoId: copy.id, ...aviso }),
                triggerCompartidos(userId, PusherEvent.COMPARTIDO_RETIRADO, { gastoId: original.id, ...aviso }),
            ]);

            await this.#logBaja(original.financial_entity_id, original.name);

            return { id: original.id };
        });
    }

    async #logBaja(entityId, nombre) {
        try {
            await bestEffort(() =>
                this.movementsRepository.createEntidadLog(
                    entityId,
                    MovementType.DELETE,
                    `Gasto eliminado: "${nombre}"`,
                ),
            );
        } catch (err) {
            logRed(`[historial entidad ${entityId}] no se pudo registrar DELETE: ${err.message}`);
        }
    }
}
