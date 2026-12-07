import {
    ExpenseStatus,
    MovementType,
    PusherEvent,
} from "../utils/enums.js";
import { customError, ErrorCode } from "../utils/errors.js";
import { computeEditLocks } from "../utils/gasto-edit-locks.js";
import { logRed } from "../utils/logs-custom.js";
import { triggerCompartidos } from "../utils/pusher.js";
import { bestEffort, withTransaction } from "../db.js";
import {
    cambiosParaContraparte,
    describirCambios,
    esPausa,
    invalid,
    modo,
    normalizarCambios,
    parseChanges,
} from "../utils/ediciones-compartidas.js";
import { isPaused } from "../utils/gasto-pausa.js";

export class EdicionesCompartidasService {
    constructor({
        edicionesRepository,
        gastosRepository,
        movementsRepository,
        pausaGastosService,
        runInTransaction = withTransaction,
    }) {
        this.edicionesRepository = edicionesRepository;
        this.gastosRepository = gastosRepository;
        this.movementsRepository = movementsRepository;
        this.pausaGastosService = pausaGastosService;
        this.tx = runInTransaction;
    }

    async #assertPausaAplicable(paused, gasto, copia) {
        if (!paused) {
            if (!isPaused(gasto) || !isPaused(copia)) throw customError(ErrorCode.EXPENSE_NOT_PAUSED);
            return;
        }
        if (gasto.status !== ExpenseStatus.ACTIVE || copia.status !== ExpenseStatus.ACTIVE) {
            throw customError(ErrorCode.SHARED_EXPENSE_NOT_PAUSABLE);
        }
        await this.pausaGastosService.assertPausable([gasto, copia]);
    }

    async #nombreDe(userId) {
        const [row] = (await this.gastosRepository.getUserName(userId)) ?? [];
        return row?.name ?? null;
    }

    #assertAplicable(changes, gasto) {
        if (gasto.status !== ExpenseStatus.ACTIVE) throw customError(ErrorCode.EXPENSE_NOT_ACTIVE);

        const locks = computeEditLocks(gasto, { ignoreShared: true });
        const fixed = changes.fixed_expense ?? Boolean(gasto.fixed_expense);
        const quotas = changes.number_of_quotas ?? gasto.number_of_quotas;
        const cambiaModo = modo(gasto.fixed_expense, gasto.number_of_quotas) !== modo(fixed, quotas);
        const cambiados = {
            amount: changes.amount !== undefined,
            currency_type: changes.currency_type !== undefined,
            type: changes.type !== undefined,
            mode: cambiaModo,
            number_of_quotas: !fixed && changes.number_of_quotas !== undefined,
            variable_amount: fixed && Boolean(gasto.fixed_expense) && changes.variable_amount !== undefined,
        };
        for (const [field, cambio] of Object.entries(cambiados)) {
            if (cambio && locks[field]) {
                throw customError(ErrorCode.EXPENSE_FIELD_NOT_EDITABLE, { message: locks[field], details: { field } });
            }
        }

        const comprometidas = (Number(gasto.payed_quotas) || 0) + (Number(gasto.pending_quotas) || 0);
        if (!fixed && Number(quotas) < comprometidas) {
            throw invalid(
                "number_of_quotas",
                "La cantidad de cuotas no puede ser menor que las cuotas ya pagadas o pendientes.",
            );
        }
    }

    #logAmbos(request, changes, type, userId, gasto, copia) {
        const detalleGasto = gasto ? describirCambios(changes, gasto) : null;
        const detalleCopia = copia ? describirCambios(cambiosParaContraparte(changes), copia) : null;
        return Promise.all([
            this.movementsRepository.createGastoLog(request.purchase_id, type, null, null, userId, detalleGasto),
            this.movementsRepository.createGastoLog(request.sibling_purchase_id, type, null, null, userId, detalleCopia),
        ]);
    }

    #gastoYCopia(request) {
        const options = { includePaused: request.changes?.paused === false };
        return Promise.all([
            this.gastosRepository.getById(request.purchase_id, options),
            this.gastosRepository.getById(request.sibling_purchase_id, options),
        ]);
    }

    async #logRenombre(gasto, nuevoNombre) {
        if (!nuevoNombre || !gasto.financial_entity_id || gasto.name === nuevoNombre) return;
        try {
            await bestEffort(() =>
                this.movementsRepository.createEntidadLog(
                    gasto.financial_entity_id,
                    MovementType.EDITED,
                    `Gasto renombrado: "${gasto.name}" → "${nuevoNombre}"`,
                ),
            );
        } catch (err) {
            logRed(`[historial entidad ${gasto.financial_entity_id}] no se pudo registrar el renombre: ${err.message}`);
        }
    }

    async #pendiente(id) {
        if (!/^\d+$/.test(String(id))) throw customError(ErrorCode.EDIT_REQUEST_NOT_FOUND);
        const [request] = await this.edicionesRepository.getById(id);
        if (!request || request.status !== "PENDING") throw customError(ErrorCode.EDIT_REQUEST_NOT_FOUND);
        return request;
    }

    async #pendienteBloqueada(id, assertActor) {
        const inicial = await this.#pendiente(id);
        assertActor(inicial);
        await this.gastosRepository.lockPurchases([inicial.purchase_id, inicial.sibling_purchase_id]);
        const request = await this.#pendiente(id);
        return { ...request, changes: parseChanges(request.changes) };
    }

    #assertContraparte(userId) {
        return (request) => {
            if (String(request.counterparty_user_id) !== String(userId)) throw customError(ErrorCode.NOT_AUTHORIZED);
        };
    }

    async listar(userId) {
        const rows = await this.edicionesRepository.getPendingForUser(userId);
        const ediciones = { porConfirmar: [], esperando: [] };
        for (const row of rows) {
            const item = { ...row, changes: parseChanges(row.changes) };
            if (String(row.requested_by_user_id) === String(userId)) ediciones.esperando.push(item);
            else ediciones.porConfirmar.push({ ...item, changes: cambiosParaContraparte(item.changes) });
        }
        return ediciones;
    }

    async solicitar(gastoId, userId, input = {}) {
        if (!/^\d+$/.test(String(gastoId))) throw customError(ErrorCode.EXPENSE_NOT_FOUND);
        return this.tx(async () => {
            const [owned] = await this.gastosRepository.getByIdsWithOwner([String(gastoId)], userId);
            if (!owned) throw customError(ErrorCode.EXPENSE_NOT_FOUND);
            if (!owned.owned) throw customError(ErrorCode.NOT_AUTHORIZED);

            const [sibling] = await this.gastosRepository.getSharedSibling(gastoId);
            if (!sibling?.counterparty_user_id) throw customError(ErrorCode.NO_LINKED_SHARED_EXPENSE);
            await this.gastosRepository.lockPurchases([gastoId, sibling.sibling_id]);

            const [[gasto], [copia], [existente]] = await Promise.all([
                this.gastosRepository.getById(gastoId),
                this.gastosRepository.getById(sibling.sibling_id),
                this.edicionesRepository.getPendingByPurchase(gastoId),
            ]);
            if (!gasto || !copia) throw customError(ErrorCode.EXPENSE_NOT_FOUND);
            if (existente) throw customError(ErrorCode.EDIT_ALREADY_REQUESTED);

            const changes = normalizarCambios(input, gasto);
            if (!Object.keys(changes).length) throw customError(ErrorCode.EDIT_WITHOUT_CHANGES);

            this.#assertAplicable(changes, gasto);
            this.#assertAplicable(changes, copia);

            const [request] = await this.edicionesRepository.create({
                purchaseId: gasto.id,
                siblingPurchaseId: copia.id,
                requestedByUserId: userId,
                counterpartyUserId: sibling.counterparty_user_id,
                changes,
            });
            const [actorName] = await Promise.all([
                this.#nombreDe(userId),
                this.#logAmbos(request, changes, MovementType.EDIT_REQUESTED, userId, gasto, copia),
            ]);
            await triggerCompartidos(sibling.counterparty_user_id, PusherEvent.EDICION_SOLICITADA, {
                purchaseId: copia.id,
                actorName,
                gastoName: gasto.name,
            });
            return { ...request, changes };
        });
    }

    async solicitarPausa(gastoId, userId, paused) {
        if (!/^\d+$/.test(String(gastoId))) throw customError(ErrorCode.EXPENSE_NOT_FOUND);
        return this.tx(async () => {
            const options = { includePaused: !paused };
            const [owned] = await this.gastosRepository.getByIdsWithOwner([String(gastoId)], userId, options);
            if (!owned) throw customError(ErrorCode.EXPENSE_NOT_FOUND);
            if (!owned.owned) throw customError(ErrorCode.NOT_AUTHORIZED);

            const [sibling] = await this.gastosRepository.getSharedSibling(gastoId, {
                ...options,
                includePendingApproval: true,
            });
            if (!sibling?.counterparty_user_id) throw customError(ErrorCode.NO_LINKED_SHARED_EXPENSE);
            await this.gastosRepository.lockPurchases([gastoId, sibling.sibling_id]);

            const [[gasto], [copia], [existente]] = await Promise.all([
                this.gastosRepository.getById(gastoId, options),
                this.gastosRepository.getById(sibling.sibling_id, options),
                this.edicionesRepository.getPendingByPurchase(gastoId),
            ]);
            if (!gasto || !copia) throw customError(ErrorCode.EXPENSE_NOT_FOUND);
            if (existente) throw customError(ErrorCode.EDIT_ALREADY_REQUESTED);
            await this.#assertPausaAplicable(paused, gasto, copia);

            const changes = { paused };
            const [request] = await this.edicionesRepository.create({
                purchaseId: gasto.id,
                siblingPurchaseId: copia.id,
                requestedByUserId: userId,
                counterpartyUserId: sibling.counterparty_user_id,
                changes,
            });
            const [actorName] = await Promise.all([
                this.#nombreDe(userId),
                this.#logAmbos(request, changes, MovementType.EDIT_REQUESTED, userId, gasto, copia),
            ]);
            await triggerCompartidos(sibling.counterparty_user_id, PusherEvent.EDICION_SOLICITADA, {
                purchaseId: copia.id,
                actorName,
                gastoName: gasto.name,
                paused,
            });
            return { ...request, changes };
        });
    }

    async #aprobarPausa(request, userId) {
        const { paused } = request.changes;
        const [[gasto], [copia]] = await this.#gastoYCopia(request);
        if (!gasto || !copia) throw customError(ErrorCode.EXPENSE_NOT_FOUND);
        await this.#assertPausaAplicable(paused, gasto, copia);

        const [resolved, actorName] = await Promise.all([
            this.edicionesRepository.resolve(request.id, "APPROVED", userId),
            this.#nombreDe(userId),
            this.#logAmbos(request, request.changes, MovementType.EDIT_APPROVED, userId, gasto, copia),
        ]);
        await this.pausaGastosService.aplicar(gasto, { paused, userId });
        await this.pausaGastosService.aplicar(copia, { paused, userId });

        const aviso = { actorId: userId, actorName, gastoName: gasto.name, paused };
        await Promise.all([
            triggerCompartidos(request.requested_by_user_id, PusherEvent.EDICION_APROBADA, {
                purchaseId: gasto.id,
                ...aviso,
            }),
            triggerCompartidos(request.counterparty_user_id, PusherEvent.EDICION_APROBADA, {
                purchaseId: copia.id,
                ...aviso,
            }),
        ]);
        return resolved[0];
    }

    async aprobar(id, userId) {
        return this.tx(async () => {
            const request = await this.#pendienteBloqueada(id, this.#assertContraparte(userId));
            if (esPausa(request.changes)) return await this.#aprobarPausa(request, userId);
            const [[gasto], [copia]] = await this.#gastoYCopia(request);
            if (!gasto || !copia) throw customError(ErrorCode.EXPENSE_NOT_FOUND);

            this.#assertAplicable(request.changes, gasto);
            this.#assertAplicable(request.changes, copia);

            const [resolved, , , actorName] = await Promise.all([
                this.edicionesRepository.resolve(request.id, "APPROVED", userId),
                this.gastosRepository.update(gasto.id, { ...gasto, ...request.changes }),
                this.gastosRepository.update(copia.id, { ...copia, ...cambiosParaContraparte(request.changes) }),
                this.#nombreDe(userId),
                this.#logAmbos(request, request.changes, MovementType.EDIT_APPROVED, userId, gasto, copia),
            ]);
            await this.#logRenombre(gasto, request.changes.name);
            await this.#logRenombre(copia, request.changes.name);
            const aviso = { actorId: userId, actorName, gastoName: gasto.name };
            await Promise.all([
                triggerCompartidos(request.requested_by_user_id, PusherEvent.EDICION_APROBADA, {
                    purchaseId: gasto.id,
                    ...aviso,
                }),
                triggerCompartidos(request.counterparty_user_id, PusherEvent.EDICION_APROBADA, {
                    purchaseId: copia.id,
                    ...aviso,
                }),
            ]);
            return resolved[0];
        });
    }

    async rechazar(id, userId) {
        return this.tx(async () => {
            const request = await this.#pendienteBloqueada(id, this.#assertContraparte(userId));
            const [[gasto], [copia]] = await this.#gastoYCopia(request);
            const [resolved, actorName] = await Promise.all([
                this.edicionesRepository.resolve(request.id, "REJECTED", userId),
                this.#nombreDe(userId),
                this.#logAmbos(request, request.changes, MovementType.EDIT_REJECTED, userId, gasto, copia),
            ]);
            await triggerCompartidos(request.requested_by_user_id, PusherEvent.EDICION_RECHAZADA, {
                purchaseId: request.purchase_id,
                actorName,
                gastoName: gasto?.name ?? null,
                ...(esPausa(request.changes) ? { paused: request.changes.paused } : {}),
            });
            return resolved[0];
        });
    }

    async cancelar(id, userId) {
        return this.tx(async () => {
            const request = await this.#pendienteBloqueada(id, (r) => {
                if (String(r.requested_by_user_id) !== String(userId)) throw customError(ErrorCode.NOT_AUTHORIZED);
            });
            const [[gasto], [copia]] = await this.#gastoYCopia(request);
            const [resolved, actorName] = await Promise.all([
                this.edicionesRepository.resolve(request.id, "CANCELLED", userId),
                this.#nombreDe(userId),
                this.#logAmbos(request, request.changes, MovementType.EDIT_CANCELLED, userId, gasto, copia),
            ]);
            await triggerCompartidos(request.counterparty_user_id, PusherEvent.EDICION_CANCELADA, {
                purchaseId: request.sibling_purchase_id,
                actorName,
                gastoName: gasto?.name ?? null,
                ...(esPausa(request.changes) ? { paused: request.changes.paused } : {}),
            });
            return resolved[0];
        });
    }
}
