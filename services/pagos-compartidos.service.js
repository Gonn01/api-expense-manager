import { ExpenseStatus, MovementType, PusherEvent } from "../utils/enums.js";
import { triggerCompartidos } from "../utils/pusher.js";
import { agruparAvisosDePago } from "../utils/avisos-de-pago.js";
import { customError, ErrorCode } from "../utils/errors.js";
import { withTransaction } from "../db.js";

const DETALLE_PAGO_CONFIRMADO = "Pago confirmado de gasto compartido";

export class PagosCompartidosService {
    constructor({
        gastosRepository,
        movementsRepository,
        settlementRepository,
        edicionesRepository,
        runInTransaction = withTransaction,
    }) {
        this.edicionesRepository = edicionesRepository;
        this.gastosRepository = gastosRepository;
        this.movementsRepository = movementsRepository;
        this.settlementRepository = settlementRepository;
        this.tx = runInTransaction;
    }

    async #actorName(userId) {
        const [actor] = await this.gastosRepository.getUserName(userId);
        return actor?.name ?? null;
    }

    async #notificar(userId, event, purchaseId, actorUserId, known = {}) {
        if (userId == null) return;
        await triggerCompartidos(userId, event, {
            purchaseId,
            actorName: known.actorName !== undefined ? known.actorName : await this.#actorName(actorUserId),
        });
    }

    async #getOpenSession(userId) {
        if (!this.settlementRepository) return null;
        return await this.settlementRepository.getOpenSession(userId);
    }

    async #inicioRespuesta(movementId, userId) {
        const [pend, actorName, session] = await Promise.all([
            this.#getPendiente(movementId),
            this.#actorName(userId),
            this.#getOpenSession(userId),
        ]);
        return { pend, actorName, session };
    }

    async #assertContraparteDelPendiente(pend, userId) {
        if (String(pend.created_by_user_id) === String(userId)) {
            throw customError(ErrorCode.NOT_AUTHORIZED);
        }
        const [sibling] = await this.gastosRepository.getSharedSibling(pend.purchase_id);
        if (!sibling || String(sibling.counterparty_user_id) !== String(userId)) {
            throw customError(ErrorCode.NOT_AUTHORIZED);
        }
        return sibling;
    }

    async #getPendiente(movementId) {
        const [pend] = await this.movementsRepository.getPendingPaymentById(movementId);
        if (!pend) throw customError(ErrorCode.PENDING_PAYMENT_NOT_FOUND);
        return pend;
    }

    #copiaSaldada(copia) {
        return !copia.fixed_expense && (Number(copia.payed_quotas) || 0) >= Number(copia.number_of_quotas);
    }

    #montoEnCopia(copia, pend) {
        return copia.variable_amount && pend.amount != null ? pend.amount : copia.amount_per_quota;
    }

    async #registrarPagoEnCopia(copia, pend, comment = pend.comment ?? null) {
        if (!copia || this.#copiaSaldada(copia)) return null;

        const [mirror] = await this.movementsRepository.createGastoLog(
            copia.id,
            MovementType.PAYMENT,
            this.#montoEnCopia(copia, pend),
            pend.payment_date,
            pend.created_by_user_id,
            DETALLE_PAGO_CONFIRMADO,
            comment,
        );
        return mirror ?? null;
    }

    async #confirmarPendientes(items, comment = null) {
        if (!items.length) return;

        const pendIds = items.map(({ pend }) => pend.id);
        const copiaIds = [...new Set(items.map(({ copiaId }) => String(copiaId)))];
        const [confirmados, copias] = await Promise.all([
            this.movementsRepository.confirmPendingPayments(pendIds),
            this.gastosRepository.getByIds(copiaIds),
        ]);
        if (confirmados.length !== pendIds.length) throw customError(ErrorCode.PENDING_PAYMENT_NOT_FOUND);

        const copiaPorId = new Map(copias.map((c) => [String(c.id), { ...c }]));
        const logs = [];
        for (const { pend, copiaId } of items) {
            const copia = copiaPorId.get(String(copiaId));
            if (!copia || this.#copiaSaldada(copia)) continue;
            copia.payed_quotas = (Number(copia.payed_quotas) || 0) + 1;
            logs.push({
                gastoId: copia.id,
                movementType: MovementType.PAYMENT,
                amount: this.#montoEnCopia(copia, pend),
                paymentDate: pend.payment_date,
                createdByUserId: pend.created_by_user_id,
                detail: DETALLE_PAGO_CONFIRMADO,
                comment: comment ?? pend.comment ?? null,
                pairedMovementId: pend.id,
            });
        }

        const mirrors = await this.movementsRepository.createGastoLogs(logs);
        const afectados = [...new Set(items.flatMap(({ pend, copiaId }) => [String(pend.purchase_id), String(copiaId)]))];
        await Promise.all([
            this.movementsRepository.setPairedMovements(mirrors.map((m) => [m.paired_movement_id, m.id])),
            this.gastosRepository.clearFavoritesIfFinalized(afectados),
        ]);
    }

    async #confirmarPendiente(pend, copiaId, alCerrar = [], comment = pend.comment ?? null) {
        const [[confirmed], [copia]] = await Promise.all([
            this.movementsRepository.confirmPendingPayment(pend.id),
            this.gastosRepository.getById(copiaId),
        ]);
        if (!confirmed) throw customError(ErrorCode.PENDING_PAYMENT_NOT_FOUND);

        const mirror = await this.#registrarPagoEnCopia(copia, pend, comment);

        await Promise.all([
            mirror && this.movementsRepository.setPairedMovement(pend.id, mirror.id),
            mirror && this.movementsRepository.setPairedMovement(mirror.id, pend.id),
            this.gastosRepository.clearFavoriteIfFinalized(pend.purchase_id),
            this.gastosRepository.clearFavoriteIfFinalized(copiaId),
            ...alCerrar.map((run) => run()),
        ]);
        return { confirmed, mirror };
    }

    #desmarcarDeSesion(session, purchaseId) {
        if (!session) return null;
        return this.settlementRepository.removeItem(session.id, purchaseId);
    }

    async confirmar(movementId, userId) {
        return this.tx(async () => {
            const { pend, actorName, session } = await this.#inicioRespuesta(movementId, userId);
            const sibling = await this.#assertContraparteDelPendiente(pend, userId);
            await this.gastosRepository.lockPurchases([pend.purchase_id, sibling.sibling_id]);

            const { confirmed } = await this.#confirmarPendiente(pend, sibling.sibling_id, [
                () => this.#desmarcarDeSesion(session, sibling.sibling_id),
            ]);
            await this.#notificar(pend.created_by_user_id, PusherEvent.PAGO_CONFIRMADO, pend.purchase_id, userId, {
                actorName,
            });
            return confirmed;
        });
    }

    async confirmarDesdeCopias(items, userId, { comment = null } = {}) {
        if (!items.length) return;
        const [, actorName] = await Promise.all([
            this.#confirmarPendientes(items, comment),
            this.#actorName(userId),
        ]);
        const avisos = agruparAvisosDePago(
            items
                .filter(({ pend }) => pend.created_by_user_id != null)
                .map(({ pend }) => ({ userId: pend.created_by_user_id, purchaseId: pend.purchase_id })),
        );
        await Promise.all(
            avisos.map(({ userId: destinatarioId, ...aviso }) =>
                triggerCompartidos(destinatarioId, PusherEvent.PAGO_CONFIRMADO, { ...aviso, actorName }),
            ),
        );
    }

    async confirmarAlAceptar(originalId, copiaId) {
        const pendientes = await this.movementsRepository.getPendingPaymentsByPurchases([originalId]);
        await this.#confirmarPendientes(pendientes.map((pend) => ({ pend, copiaId })));
        return pendientes.length;
    }

    async rechazar(movementId, userId) {
        return this.tx(async () => {
            const { pend, actorName, session } = await this.#inicioRespuesta(movementId, userId);
            const sibling = await this.#assertContraparteDelPendiente(pend, userId);
            await this.gastosRepository.lockPurchases([pend.purchase_id, sibling.sibling_id]);

            const [[rejected]] = await Promise.all([
                this.movementsRepository.closePendingPayment(pend.id, MovementType.PAYMENT_REJECTED),
                this.#desmarcarDeSesion(session, sibling.sibling_id),
            ]);
            if (!rejected) throw customError(ErrorCode.PENDING_PAYMENT_NOT_FOUND);

            await this.#notificar(pend.created_by_user_id, PusherEvent.PAGO_RECHAZADO, pend.purchase_id, userId, {
                actorName,
            });
            return rejected;
        });
    }

    async retirar(movementId, userId) {
        return this.tx(async () => {
            const pend = await this.#getPendiente(movementId);
            if (String(pend.created_by_user_id) !== String(userId)) {
                throw customError(ErrorCode.NOT_AUTHORIZED);
            }
            const [sibling] = await this.gastosRepository.getSharedSibling(pend.purchase_id);
            await this.gastosRepository.lockPurchases([pend.purchase_id, sibling?.sibling_id]);

            const [withdrawn] = await this.movementsRepository.closePendingPayment(
                pend.id,
                MovementType.PAYMENT_WITHDRAWN,
            );
            if (!withdrawn) throw customError(ErrorCode.PENDING_PAYMENT_NOT_FOUND);

            await this.#notificar(sibling?.counterparty_user_id, PusherEvent.PAGO_RETIRADO, pend.purchase_id, userId);
            return withdrawn;
        });
    }

    async cerrarCompartido(gastoId, userId, opciones = {}) {
        const [cierre] = await this.cerrarCompartidos([gastoId], userId, opciones);
        return cierre ?? null;
    }

    async cerrarCompartidos(gastoIds, userId, { ofrecerEliminar = false, notificar = true } = {}) {
        const iniciales = await this.#estadosConOtraParte(gastoIds);
        if (!iniciales.length) return [];

        await this.gastosRepository.lockPurchases(iniciales.flatMap((e) => [e.purchase_id, e.sibling_id]));
        const estados = await this.#estadosConOtraParte(iniciales.map((e) => e.purchase_id));
        if (!estados.length) return [];

        const activos = estados.filter((e) => e.sibling_status === ExpenseStatus.ACTIVE);
        const sinAceptar = estados.filter((e) => e.sibling_status !== ExpenseStatus.ACTIVE);
        const confirmadosPorGasto = await this.#resolverPagosAlCerrar(activos, userId);
        await this.#darDeBajaCopiasSinAceptar(sinAceptar.map((e) => e.sibling_id));
        await this.#cancelarEdicionesAlCerrar(estados.map((e) => e.purchase_id), userId);

        const cierres = estados.map((estado) => ({
            estado,
            confirmedPayments: confirmadosPorGasto.get(String(estado.purchase_id)) ?? 0,
        }));
        const aNotificar = notificar ? cierres.filter(({ estado }) => estado.counterparty_user_id != null) : [];
        const actorName = aNotificar.length ? await this.#actorName(userId) : null;
        await Promise.all(
            aNotificar.map(({ estado, confirmedPayments }) =>
                triggerCompartidos(estado.counterparty_user_id, PusherEvent.COMPARTIDO_DESVINCULADO, {
                    gastoId: estado.sibling_id,
                    gastoName: estado.gasto_name,
                    actorId: userId,
                    actorName,
                    confirmedPayments,
                    ...(ofrecerEliminar && estado.sibling_status === ExpenseStatus.ACTIVE
                        ? { offerDelete: true }
                        : {}),
                }),
            ),
        );
        return cierres.map(({ estado, confirmedPayments }) => ({
            purchaseId: estado.purchase_id,
            siblingId: estado.sibling_id,
            counterpartyUserId: estado.counterparty_user_id ?? null,
            confirmedPayments,
        }));
    }

    async #estadosConOtraParte(gastoIds) {
        const estados = await this.gastosRepository.getSharedStates(gastoIds);
        return estados.filter((e) => e.sibling_id);
    }

    async #resolverPagosAlCerrar(activos, userId) {
        const confirmadosPorGasto = new Map();
        if (!activos.length) return confirmadosPorGasto;

        const gastoPorCopia = new Map(activos.map((e) => [String(e.sibling_id), e.purchase_id]));
        const involucrados = activos.flatMap((e) => [e.purchase_id, e.sibling_id]);
        const [pendientes, reversiones] = await Promise.all([
            this.movementsRepository.getPendingPaymentsByPurchases(involucrados),
            this.movementsRepository.getPendingReversalIds(involucrados),
        ]);

        const delOtro = pendientes.filter((p) => gastoPorCopia.has(String(p.purchase_id)));
        const propios = pendientes.filter((p) => !gastoPorCopia.has(String(p.purchase_id)));

        await this.movementsRepository.closePendingPayments(
            propios.map((p) => p.id),
            MovementType.PAYMENT_WITHDRAWN,
        );
        const items = delOtro.map((pend) => ({ pend, copiaId: gastoPorCopia.get(String(pend.purchase_id)) }));
        await this.#confirmarPendientes(items);
        for (const { copiaId } of items) {
            const key = String(copiaId);
            confirmadosPorGasto.set(key, (confirmadosPorGasto.get(key) ?? 0) + 1);
        }

        const reversionIds = reversiones.map((r) => r.id);
        if (reversionIds.length) {
            await Promise.all([
                this.movementsRepository.clearReversalRequest(reversionIds),
                this.movementsRepository.logPaymentEvent(reversionIds, MovementType.REVERSAL_CANCELLED, userId),
            ]);
        }
        return confirmadosPorGasto;
    }

    async #darDeBajaCopiasSinAceptar(copiaIds) {
        if (!copiaIds.length) return;
        await Promise.all([
            this.gastosRepository.deleteMany(copiaIds),
            this.movementsRepository.createGastoLogs(
                copiaIds.map((gastoId) => ({ gastoId, movementType: MovementType.DELETE })),
            ),
        ]);
    }

    async #cancelarEdicionesAlCerrar(gastoIds, userId) {
        if (!this.edicionesRepository) return;
        const ediciones = await this.edicionesRepository.getPendingByPurchases(gastoIds);
        if (!ediciones.length) return;
        await Promise.all([
            this.edicionesRepository.resolveMany(ediciones.map((e) => e.id), "CANCELLED", userId),
            this.movementsRepository.createGastoLogs(
                ediciones.flatMap((e) =>
                    [e.purchase_id, e.sibling_purchase_id].map((gastoId) => ({
                        gastoId,
                        movementType: MovementType.EDIT_CANCELLED,
                        createdByUserId: userId,
                    })),
                ),
            ),
        ]);
    }

    async #getPagoConPartes(movementId, userId) {
        const [pago] = await this.movementsRepository.getPaymentById(movementId);
        if (!pago || pago.movement_type !== MovementType.PAYMENT) {
            throw customError(ErrorCode.PAYMENT_NOT_FOUND);
        }

        const [[row], [sibling], [owner]] = await Promise.all([
            this.gastosRepository.getByIdsWithOwner([String(pago.purchase_id)], userId),
            this.gastosRepository.getSharedSibling(pago.purchase_id),
            this.gastosRepository.getEntityOwnerByPurchaseId(pago.purchase_id),
        ]);
        if (!row || !sibling) throw customError(ErrorCode.PAYMENT_NOT_FOUND);

        const isOwner = Boolean(row.owned);
        const isCounterparty = String(sibling.counterparty_user_id) === String(userId);
        if (!isOwner && !isCounterparty) throw customError(ErrorCode.NOT_AUTHORIZED);

        const otherUserId = isOwner ? sibling.counterparty_user_id : owner?.user_id;
        return { pago, sibling, otherUserId };
    }

    async #pagoBloqueado(movementId, userId) {
        const partes = await this.#getPagoConPartes(movementId, userId);
        await this.gastosRepository.lockPurchases([partes.pago.purchase_id, partes.sibling.sibling_id]);

        const [pago] = await this.movementsRepository.getPaymentById(partes.pago.id);
        if (!pago || pago.movement_type !== MovementType.PAYMENT) {
            throw customError(ErrorCode.PAYMENT_NOT_FOUND);
        }
        return { ...partes, pago };
    }

    async #cerrarSolicitudReversion(pago, movementType, userId) {
        const ids = this.#idsDelPar(pago);
        const rows = await this.movementsRepository.clearReversalRequest(ids);
        if (!rows.length) throw customError(ErrorCode.REVERSAL_NOT_FOUND);

        await this.movementsRepository.logPaymentEvent(ids, movementType, userId);
        return rows.find((r) => String(r.id) === String(pago.id)) ?? rows[0];
    }

    #idsDelPar(pago) {
        return [pago.id, pago.paired_movement_id].filter((id) => id != null);
    }

    async solicitarReversion(movementId, userId) {
        return this.tx(async () => {
            const { pago, otherUserId } = await this.#pagoBloqueado(movementId, userId);
            if (pago.reversal_requested_by_user_id != null) {
                throw customError(ErrorCode.REVERSAL_ALREADY_REQUESTED);
            }

            const ids = this.#idsDelPar(pago);
            const rows = await this.movementsRepository.setReversalRequest(ids, userId);
            if (!rows.length) throw customError(ErrorCode.REVERSAL_ALREADY_REQUESTED);

            await this.movementsRepository.logPaymentEvent(ids, MovementType.REVERSAL_REQUESTED, userId);
            await this.#notificar(otherUserId, PusherEvent.PAGO_REVERSION_SOLICITADA, pago.purchase_id, userId);
            return rows.find((r) => String(r.id) === String(pago.id)) ?? rows[0];
        });
    }

    async cancelarReversion(movementId, userId) {
        return this.tx(async () => {
            const { pago, otherUserId } = await this.#pagoBloqueado(movementId, userId);
            if (pago.reversal_requested_by_user_id == null) throw customError(ErrorCode.REVERSAL_NOT_FOUND);
            if (String(pago.reversal_requested_by_user_id) !== String(userId)) {
                throw customError(ErrorCode.NOT_AUTHORIZED);
            }

            const cerrado = await this.#cerrarSolicitudReversion(pago, MovementType.REVERSAL_CANCELLED, userId);
            await this.#notificar(otherUserId, PusherEvent.PAGO_REVERSION_CANCELADA, pago.purchase_id, userId);
            return cerrado;
        });
    }

    async aceptarReversion(movementId, userId) {
        return this.tx(async () => {
            const { pago } = await this.#pagoBloqueado(movementId, userId);
            this.#assertPuedeResponder(pago, userId);

            const reverted = await this.movementsRepository.revertRequestedPayments(this.#idsDelPar(pago));
            if (!reverted.length) throw customError(ErrorCode.REVERSAL_NOT_FOUND);

            const fecha = new Date();
            await this.movementsRepository.createGastoLogs(
                reverted.map((row) => ({
                    gastoId: row.purchase_id,
                    movementType: MovementType.REFUND,
                    amount: row.amount,
                    paymentDate: fecha,
                    detail: "Reversión de pago compartido aceptada",
                })),
            );

            await this.#notificar(
                pago.reversal_requested_by_user_id,
                PusherEvent.PAGO_REVERSION_ACEPTADA,
                pago.purchase_id,
                userId,
            );
            return reverted;
        });
    }

    async rechazarReversion(movementId, userId) {
        return this.tx(async () => {
            const { pago } = await this.#pagoBloqueado(movementId, userId);
            this.#assertPuedeResponder(pago, userId);

            const cerrado = await this.#cerrarSolicitudReversion(pago, MovementType.REVERSAL_REJECTED, userId);
            await this.#notificar(
                pago.reversal_requested_by_user_id,
                PusherEvent.PAGO_REVERSION_RECHAZADA,
                pago.purchase_id,
                userId,
            );
            return cerrado;
        });
    }

    #assertPuedeResponder(pago, userId) {
        if (pago.reversal_requested_by_user_id == null) throw customError(ErrorCode.REVERSAL_NOT_FOUND);
        if (String(pago.reversal_requested_by_user_id) === String(userId)) {
            throw customError(ErrorCode.NOT_AUTHORIZED);
        }
    }
}
