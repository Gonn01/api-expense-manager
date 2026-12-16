import {
    MovementType,
    ExpenseStatus,
    ExpenseType,
    PusherEvent,
    oppositeExpenseType,
} from "../utils/enums.js";
import { triggerCompartidos } from "../utils/pusher.js";
import { customError, ErrorCode } from "../utils/errors.js";
import { computeEditLocks, esOriginalSinAceptar } from "../utils/gasto-edit-locks.js";
import { cambiosParaContraparte, describirCambios, normalizarCambios } from "../utils/ediciones-compartidas.js";
import { logRed } from "../utils/logs-custom.js";
import { withTransaction, bestEffort } from "../db.js";
import {
    compareHistory,
    eventDate,
    inInstantRange,
    lastPayment,
    withPaymentNumbers,
} from "../utils/movement-history.js";
import { pageSize, takePage } from "../utils/pagination.js";
import { isPaused } from "../utils/gasto-pausa.js";
import {
    invalidField,
    parseAmount,
    parseCurrency,
    parsePaidAmount,
    parsePaidAmounts,
    parsePaymentComment,
    parsePaymentQuotas,
    parseQuotas,
} from "../utils/gasto-input.js";

const ESTADOS_SIN_ACEPTAR = new Set([ExpenseStatus.REJECTED]);

export class GastosService {
    constructor({
        gastosRepository,
        movementsRepository,
        entidadesFinancierasRepository,
        categoriasRepository,
        settlementRepository,
        pagosCompartidosService,
        edicionesRepository,
        edicionesCompartidasService,
        pausaGastosService,
        planesService = null,
        runInTransaction = withTransaction,
    }) {
        this.planesService = planesService;
        this.pausaGastosService = pausaGastosService;
        this.edicionesRepository = edicionesRepository;
        this.edicionesCompartidasService = edicionesCompartidasService;
        this.gastosRepository = gastosRepository;
        this.movementsRepository = movementsRepository;
        this.entidadesFinancierasRepository = entidadesFinancierasRepository;
        this.categoriasRepository = categoriasRepository;
        this.settlementRepository = settlementRepository;
        this.pagosCompartidosService = pagosCompartidosService;
        this.tx = runInTransaction;
    }

    async #logEntidad(entidadId, type, detail = null) {
        if (!entidadId) return;
        try {
            await bestEffort(() => this.movementsRepository.createEntidadLog(entidadId, type, detail));
        } catch (err) {
            logRed(`[historial entidad ${entidadId}] no se pudo registrar ${type}: ${err.message}`);
        }
    }

    async #avisarContraparte(gastoId, userId, event, data = {}) {
        try {
            await bestEffort(async () => {
                const [sibling] = await this.gastosRepository.getSharedSibling(gastoId);
                if (!sibling?.counterparty_user_id) return;
                if (String(sibling.counterparty_user_id) === String(userId)) return;
                await triggerCompartidos(sibling.counterparty_user_id, event, {
                    gastoId: sibling.sibling_id,
                    actorId: userId,
                    actorName: await this.#nombreDe(userId),
                    ...data,
                });
            });
        } catch (err) {
            logRed(`[notificaciones] no se pudo avisar ${event}: ${err.message}`);
        }
    }

    async requireSettlementSession(userId, options) {
        if (!this.settlementRepository) return null;
        if (!userId) throw customError(ErrorCode.SETTLEMENT_REQUIRED);
        const session = await this.settlementRepository.getOpenSession(userId, options);
        if (!session) throw customError(ErrorCode.SETTLEMENT_REQUIRED);
        return session;
    }

    async #nombreDe(userId) {
        const [row] = (await this.gastosRepository.getUserName(userId)) ?? [];
        return row?.name ?? null;
    }

    async getOpenSettlementSession(userId, options) {
        if (!this.settlementRepository || !userId) return null;
        return await this.settlementRepository.getOpenSession(userId, options);
    }

    async #assertOwner(gasto, userId, { allowReceiver = false } = {}) {
        if (userId == null) throw customError(ErrorCode.NOT_AUTHORIZED);

        if (gasto.financial_entity_id) {
            const entidad = await this.entidadesFinancierasRepository.getById(
                gasto.financial_entity_id,
                userId,
            );
            if (entidad.length) return;
        } else if (allowReceiver && String(gasto.receiver_user_id) === String(userId)) {
            return;
        }

        throw customError(ErrorCode.NOT_AUTHORIZED);
    }

    async #getOwned(id, userId, options) {
        const rows = await this.gastosRepository.getById(id);
        if (rows.length === 0) throw customError(ErrorCode.EXPENSE_NOT_FOUND);
        await this.#assertOwner(rows[0], userId, options);
        return rows;
    }

    async #getOwnedWithOwner(id, userId) {
        if (userId == null) throw customError(ErrorCode.NOT_AUTHORIZED);
        if (!/^\d+$/.test(String(id))) throw customError(ErrorCode.EXPENSE_NOT_FOUND);

        const [row] = await this.gastosRepository.getByIdsWithOwner([String(id)], userId);
        if (!row) throw customError(ErrorCode.EXPENSE_NOT_FOUND);
        const { owned, ...gasto } = row;
        if (!owned) throw customError(ErrorCode.NOT_AUTHORIZED);
        return [gasto];
    }

    async assertOwnedAll(ids, userId) {
        if (userId == null) throw customError(ErrorCode.NOT_AUTHORIZED);

        const wanted = [...new Set(ids.map(String))];
        if (wanted.length === 0) return;
        if (wanted.some((id) => !/^\d+$/.test(id))) throw customError(ErrorCode.NOT_AUTHORIZED);

        const rows = await this.gastosRepository.getOwnedIds(wanted, userId);
        const owned = new Set(rows.map((r) => String(r.id)));
        if (wanted.some((id) => !owned.has(id))) throw customError(ErrorCode.NOT_AUTHORIZED);
    }

    #isFullyPaid({ fixed_expense, payed_quotas, number_of_quotas }) {
        return !fixed_expense && Number(payed_quotas ?? 0) >= Number(number_of_quotas ?? 1);
    }

    #assertQuotasRestantes(gasto) {
        if (this.#isFullyPaid(gasto)) {
            throw customError(ErrorCode.EXPENSE_ALREADY_PAID);
        }
    }

    #cuotasCubiertas({ fixed_expense, payed_quotas, pending_quotas, number_of_quotas }) {
        return (
            !fixed_expense &&
            (Number(payed_quotas) || 0) + (Number(pending_quotas) || 0) >= Number(number_of_quotas ?? 1)
        );
    }

    #assertCuotasSuficientes(gasto, cantidad) {
        if (gasto.fixed_expense) return;
        const libres =
            Number(gasto.number_of_quotas ?? 1) -
            (Number(gasto.payed_quotas) || 0) -
            (Number(gasto.pending_quotas) || 0);
        if (cantidad > libres) {
            throw invalidField("quotas", `Quedan ${libres} cuotas sin pagar: no se pueden pagar ${cantidad}.`);
        }
    }

    #sinAceptar({ status }) {
        return ESTADOS_SIN_ACEPTAR.has(status);
    }

    #assertCuotasLibres(gasto) {
        if (this.#sinAceptar(gasto)) throw customError(ErrorCode.EXPENSE_NOT_ACTIVE);
        this.#assertQuotasRestantes(gasto);
        if (this.#cuotasCubiertas(gasto)) {
            throw customError(ErrorCode.EXPENSE_QUOTAS_COVERED);
        }
    }

    async montoDeMarcado(purchaseId, userId, amount) {
        const [gasto] = await this.gastosRepository.getByIdsWithOwner([String(purchaseId)], userId);
        return parsePaidAmount(amount, { variableAmount: Boolean(gasto?.variable_amount) });
    }

    async errorDeMarcado(ids, userId, amounts = new Map()) {
        const valid = [...new Set(ids.map(String))].filter((id) => /^\d+$/.test(id));
        if (!valid.length) return new Map();
        const rows = await this.gastosRepository.getByIdsWithOwner(valid, userId);
        const errores = new Map();
        for (const gasto of rows) {
            if (this.#sinAceptar(gasto)) errores.set(Number(gasto.id), ErrorCode.EXPENSE_NOT_ACTIVE);
            else if (this.#isFullyPaid(gasto)) errores.set(Number(gasto.id), ErrorCode.EXPENSE_ALREADY_PAID);
            else if (gasto.is_postponed) errores.set(Number(gasto.id), ErrorCode.EXPENSE_POSTPONED);
            else if (this.#cuotasCubiertas(gasto)) errores.set(Number(gasto.id), ErrorCode.EXPENSE_QUOTAS_COVERED);
            else if (gasto.variable_amount && amounts.get(Number(gasto.id)) == null) {
                errores.set(Number(gasto.id), ErrorCode.VARIABLE_AMOUNT_REQUIRED);
            }
        }
        return errores;
    }

    async getById(id, userId) {
        try {
            const [, detalle] = await Promise.all([
                this.#getOwned(id, userId, { allowReceiver: true }),
                this.#detalle(id, userId),
            ]);
            return detalle;
        } catch (err) {
            if (err?.code === ErrorCode.EXPENSE_NOT_FOUND && (await this.#esPausadoPropio(id, userId))) {
                throw customError(ErrorCode.EXPENSE_PAUSED);
            }
            throw err;
        }
    }

    async #esPausadoPropio(id, userId) {
        if (!/^\d+$/.test(String(id))) return false;
        const [gasto] = await this.gastosRepository.getByIdIncludingDeleted(id);
        if (!isPaused(gasto)) return false;
        try {
            await this.#assertOwner(gasto, userId);
            return true;
        } catch {
            return false;
        }
    }

    async getMovements(id, userId, { limit = null, before = null, from = null, to = null } = {}) {
        const [[gasto], movements, siblings, sharedState] = await Promise.all([
            this.#getOwned(id, userId, { allowReceiver: true }),
            this.movementsRepository.getMovementsByGasto(id),
            this.gastosRepository.getSharedSibling(id),
            this.gastosRepository.getSharedState(id),
        ]);
        const history = await this.#historial(gasto, userId, {
            movements,
            sibling: siblings?.[0],
            wasShared: sharedState?.[0]?.was_shared,
        });
        const inRange = (m) => inInstantRange(eventDate(m), { from, to });
        const filtered = history.filter(inRange);

        let start = 0;
        if (before != null) {
            const cursor = history.find((m) => String(m.id) === String(before));
            if (!cursor) return { items: [], next_before: null };
            const index = filtered.findIndex((m) => compareHistory(cursor, m) < 0);
            start = index === -1 ? filtered.length : index;
        }

        const { items, next } = takePage(filtered.slice(start), pageSize(limit));
        return { items, next_before: next };
    }

    async #historial(gasto, userId, { movements, sibling, wasShared }) {
        const [received, sharedSent] = await Promise.all([
            sibling
                ? this.movementsRepository.getReceivedPayments(
                      sibling.sibling_id,
                      userId,
                      gasto.status === ExpenseStatus.ACTIVE,
                  )
                : [],
            wasShared ? this.movementsRepository.getSharedSentEvent(gasto.id) : [],
        ]);
        const propios = sharedSent.length
            ? movements.filter(
                  (m) => !(m.movement_type === MovementType.EDITED && m.detail?.startsWith("Compartido con ")),
              )
            : movements;
        return withPaymentNumbers([...propios, ...received, ...sharedSent].sort(compareHistory));
    }

    async #detalle(id, userId, known = {}) {
        const [rows, movements, categories, siblings, sharedState] = await Promise.all([
            this.gastosRepository.getById(id),
            this.movementsRepository.getMovementsByGasto(id),
            this.categoriasRepository.getCategoriasByGasto(id),
            known.siblings ?? this.gastosRepository.getSharedSibling(id),
            this.gastosRepository.getSharedState(id),
        ]);
        const gasto = rows[0];
        if (!gasto) return null;

        const sibling = siblings?.[0];
        const [pendingEdit, history] = await Promise.all([
            sibling && this.edicionesRepository
                ? this.edicionesRepository.getPendingByPurchase(id).then(([edit]) => edit)
                : null,
            this.#historial(gasto, userId, {
                movements,
                sibling,
                wasShared: sharedState?.[0]?.was_shared,
            }),
        ]);

        let editLocks = null;
        let sharedEditLocks = null;
        if (gasto.financial_entity_id) {
            editLocks = this.#computeEditLocks(gasto, { hasSibling: Boolean(siblings?.length) });
            if (sibling && gasto.status === ExpenseStatus.ACTIVE && !pendingEdit) {
                sharedEditLocks = this.#computeEditLocks(gasto, { ignoreShared: true });
            }
        }

        gasto.last_payment = lastPayment(history);
        gasto.remainder_snapshot = await this.#snapshotDelRemanente(gasto);
        gasto.categories = categories;
        gasto.edit_locks = editLocks;
        gasto.shared_edit_locks = sharedEditLocks;
        gasto.pending_edit_request = pendingEdit
            ? {
                  id: pendingEdit.id,
                  requested_by_user_id: pendingEdit.requested_by_user_id,
                  changes:
                      typeof pendingEdit.changes === "string"
                          ? JSON.parse(pendingEdit.changes)
                          : pendingEdit.changes,
                  created_at: pendingEdit.created_at,
              }
            : null;
        gasto.shared_counterparty = sibling
            ? { user_id: sibling.counterparty_user_id, name: sibling.counterparty_name ?? null }
            : null;
        Object.assign(gasto, await this.#datosParaCompartir(gasto, userId, sharedState?.[0]));
        return gasto;
    }

    async #snapshotDelRemanente(gasto) {
        if (gasto.remainder_of_session_id == null || !this.settlementRepository?.getSnapshotBySession) return null;
        return await this.settlementRepository.getSnapshotBySession(gasto.remainder_of_session_id);
    }

    async #datosParaCompartir(gasto, userId, estado) {
        const was_shared = Boolean(estado?.was_shared);
        const datos = {
            was_shared,
            shared_partner_name: estado?.sibling_id ? (estado.counterparty_name ?? null) : null,
            can_share: false,
            share_target_name: null,
        };
        if (was_shared || gasto.status !== ExpenseStatus.ACTIVE || !gasto.financial_entity_id) return datos;

        const [entidad] = await this.entidadesFinancierasRepository.getById(gasto.financial_entity_id, userId);
        if (!entidad?.linked_user_id) return datos;
        return {
            ...datos,
            can_share: true,
            share_target_name: entidad.linked_user_name ?? entidad.linked_user_email ?? null,
        };
    }

    #modoLabel(fixed, quotas) {
        if (fixed) return "Fijo";
        return Number(quotas) > 1 ? `En cuotas (${quotas})` : "Pago único";
    }

    #normalizarUpdate(input, current) {
        const has = (k) => input[k] !== undefined;

        let name = current.name;
        if (has("name")) {
            if (typeof input.name !== "string" || !input.name.trim()) {
                throw invalidField("name", "El nombre del gasto es obligatorio.");
            }
            name = input.name.trim();
        }

        const amount = has("amount") ? parseAmount(input.amount) : Number(current.amount);

        let type = current.type;
        if (has("type")) {
            type = String(input.type).toUpperCase();
            if (!Object.values(ExpenseType).includes(type)) {
                throw invalidField("type", "El tipo del gasto es inválido.");
            }
        }

        let currency_type = current.currency_type;
        if (has("currency_type")) currency_type = parseCurrency(input.currency_type);

        const fixed_expense = has("fixed_expense")
            ? Boolean(input.fixed_expense)
            : Boolean(current.fixed_expense);

        if (has("variable_amount") && input.variable_amount === true && !fixed_expense) {
            throw invalidField("variable_amount", "Solo un gasto fijo puede tener monto variable.");
        }
        const variable_amount =
            fixed_expense &&
            (has("variable_amount") ? Boolean(input.variable_amount) : Boolean(current.variable_amount));

        let number_of_quotas = Number(current.number_of_quotas) || 0;
        if (has("number_of_quotas")) {
            number_of_quotas = parseQuotas(input.number_of_quotas, fixed_expense);
        } else if (!fixed_expense && number_of_quotas < 1) {
            number_of_quotas = 1;
        }

        let payed_quotas;
        if (has("payed_quotas") && input.payed_quotas !== null) {
            payed_quotas = Number(input.payed_quotas);
            if (!Number.isInteger(payed_quotas) || payed_quotas < 0) {
                throw invalidField("payed_quotas", "Las cuotas pagadas deben ser un entero positivo.");
            }
        }

        let financial_entity_id = current.financial_entity_id;
        if (has("financial_entity_id") && input.financial_entity_id !== null) {
            if (!/^\d+$/.test(String(input.financial_entity_id))) {
                throw invalidField("financial_entity_id", "La entidad es inválida.");
            }
            financial_entity_id = Number(input.financial_entity_id);
        }

        let category_ids;
        if (has("category_ids") && input.category_ids !== null) {
            if (!Array.isArray(input.category_ids)) {
                throw invalidField("category_ids", "Las categorías son inválidas.");
            }
            category_ids = input.category_ids;
        }

        const image_url = has("image_url") ? input.image_url || null : current.image_url ?? null;

        return {
            name,
            amount,
            type,
            currency_type,
            fixed_expense,
            variable_amount,
            number_of_quotas,
            payed_quotas,
            financial_entity_id,
            category_ids,
            image_url,
        };
    }

    #modo(fixed, quotas) {
        if (fixed) return "fixed";
        return Number(quotas) > 1 ? "installment" : "single";
    }

    async #editLockContext(gasto) {
        const siblings = await this.gastosRepository.getSharedSibling(gasto.id);
        return { hasSibling: Boolean(siblings?.length) };
    }

    #computeEditLocks(gasto, context) {
        return computeEditLocks(gasto, context);
    }

    async #copiaSinAceptar(gasto) {
        if (!esOriginalSinAceptar(gasto)) return null;
        const [copia] = await this.gastosRepository.getSharedCopyByOriginalId(gasto.id);
        return copia ?? null;
    }

    async #actualizarCopiaSinAceptar(copia, next, current, userId) {
        const changes = normalizarCambios(next, current);
        const imagenCambio = (next.image_url ?? null) !== (current.image_url ?? null);
        if (!Object.keys(changes).length && !imagenCambio) return;

        const cambiosCopia = cambiosParaContraparte(changes);
        const detalle = describirCambios(cambiosCopia, copia);
        await Promise.all([
            this.gastosRepository.update(copia.id, {
                ...copia,
                ...cambiosCopia,
                image_url: next.image_url,
            }),
            detalle
                ? this.movementsRepository.createGastoLog(copia.id, MovementType.EDITED, null, null, userId, detalle)
                : null,
        ]);
        if (!Object.keys(changes).length) return;

        await triggerCompartidos(copia.receiver_user_id, PusherEvent.COMPARTIDO_EDITADO, {
            gastoId: copia.id,
            actorId: userId,
            actorName: await this.#nombreDe(userId),
            gastoName: next.name,
        });
    }

    async update(id, userId, input = {}) {
        return this.tx(async () => {
            const [inicial] = await this.#getOwnedWithOwner(id, userId);
            const copiaInicial = await this.#copiaSinAceptar(inicial);
            await this.gastosRepository.lockPurchases([id, copiaInicial?.id]);
            const [current] = await this.#getOwnedWithOwner(id, userId);
            const copia = copiaInicial ? await this.#copiaSinAceptar(current) : null;
            const base = this.#normalizarUpdate({}, current);
            const next = this.#normalizarUpdate(input, current);

            const [lockContext, currentCategories] = await Promise.all([
                this.#editLockContext(current),
                next.category_ids ? this.categoriasRepository.getCategoriasByGasto(id) : [],
            ]);

            const locks = this.#computeEditLocks(current, lockContext);

            const paid = Number(current.payed_quotas) || 0;
            const pending = Number(current.pending_quotas) || 0;
            const ambosFijos = base.fixed_expense && next.fixed_expense;
            const changed = {
                name: next.name.trim() !== base.name.trim(),
                amount: next.amount !== base.amount,
                currency_type: next.currency_type !== base.currency_type,
                type: next.type !== base.type,
                mode:
                    this.#modo(base.fixed_expense, base.number_of_quotas) !==
                    this.#modo(next.fixed_expense, next.number_of_quotas),
                number_of_quotas: !ambosFijos && next.number_of_quotas !== base.number_of_quotas,
                variable_amount: ambosFijos && next.variable_amount !== base.variable_amount,
                financial_entity_id: String(next.financial_entity_id) !== String(base.financial_entity_id),
                payed_quotas: next.payed_quotas !== undefined && next.payed_quotas !== paid,
            };
            for (const [field, didChange] of Object.entries(changed)) {
                if (didChange && locks[field]) {
                    throw customError(ErrorCode.EXPENSE_FIELD_NOT_EDITABLE, {
                        message: locks[field],
                        details: { field },
                    });
                }
            }

            if (!next.fixed_expense && next.number_of_quotas < paid + pending) {
                throw customError(ErrorCode.VALIDATION_ERROR, {
                    message: "La cantidad de cuotas no puede ser menor que las cuotas ya pagadas o pendientes.",
                    details: { field: "number_of_quotas" },
                });
            }

            let entidadActual = null;
            let entidadNueva = null;
            if (changed.financial_entity_id) {
                [[entidadNueva], [entidadActual]] = await Promise.all([
                    this.entidadesFinancierasRepository.getById(next.financial_entity_id, userId),
                    this.entidadesFinancierasRepository.getById(current.financial_entity_id, userId),
                ]);
                if (!entidadNueva) throw customError(ErrorCode.FINANCIAL_ENTITY_NOT_FOUND);

                if (entidadNueva.linked_user_id || entidadActual?.linked_user_id) {
                    throw customError(ErrorCode.EXPENSE_ENTITY_NOT_EDITABLE, {
                        message: "Un gasto no se puede mover desde o hacia una entidad compartida con otro usuario.",
                    });
                }
            }

            const changes = [];
            if (current.name !== next.name) {
                changes.push(`Nombre: "${current.name}" → "${next.name}"`);
            }
            if (changed.amount) {
                changes.push(`Monto: $${current.amount} → $${next.amount}`);
            }
            if (changed.currency_type) {
                changes.push(`Moneda: ${base.currency_type} → ${next.currency_type}`);
            }
            if (changed.type) {
                const label = (t) => (t === ExpenseType.INGRESO ? "Ingreso" : "Egreso");
                changes.push(`Tipo: ${label(base.type)} → ${label(next.type)}`);
            }
            const modoAntes = this.#modoLabel(base.fixed_expense, base.number_of_quotas);
            const modoDespues = this.#modoLabel(next.fixed_expense, next.number_of_quotas);
            if (modoAntes !== modoDespues) {
                changes.push(`Frecuencia: ${modoAntes} → ${modoDespues}`);
            }
            if (changed.variable_amount) {
                const label = (variable) => (variable ? "Variable" : "Fijo");
                changes.push(`Monto por pago: ${label(base.variable_amount)} → ${label(next.variable_amount)}`);
            }
            if (changed.financial_entity_id) {
                changes.push(`Entidad: "${entidadActual?.name ?? "-"}" → "${entidadNueva.name}"`);
            }
            const categoriesChanged =
                Boolean(next.category_ids) &&
                JSON.stringify(currentCategories.map((c) => String(c.id)).sort()) !==
                    JSON.stringify(next.category_ids.map((cid) => String(cid)).sort());
            if (categoriesChanged) {
                changes.push("Categorías actualizadas");
            }
            const editDetail = changes.length ? changes.join("\n") : null;

            const [row] = await this.gastosRepository.update(id, next);
            if (!row) throw customError(ErrorCode.EXPENSE_NOT_FOUND);

            await Promise.all([
                changes.length
                    ? this.movementsRepository.createGastoLog(id, MovementType.EDITED, null, null, null, editDetail)
                    : null,
                categoriesChanged
                    ? this.categoriasRepository.setCategoriasForGasto(id, next.category_ids)
                    : null,
                copia ? this.#actualizarCopiaSinAceptar(copia, next, current, userId) : null,
            ]);

            if (current.name !== next.name) {
                await this.#logEntidad(
                    next.financial_entity_id,
                    MovementType.EDITED,
                    `Gasto renombrado: "${current.name}" → "${next.name}"`,
                );
            }
            if (changed.financial_entity_id) {
                await this.#logEntidad(
                    current.financial_entity_id,
                    MovementType.EDITED,
                    `Gasto movido a "${entidadNueva.name}": "${next.name}"`,
                );
                await this.#logEntidad(
                    next.financial_entity_id,
                    MovementType.EDITED,
                    `Gasto traído desde "${entidadActual?.name ?? "-"}": "${next.name}"`,
                );
            }

            return await this.#detalle(id, userId);
        });
    }

    async delete(id, userId) {
        return this.tx(async () => {
            const [incluyendoBajas] = await this.gastosRepository.getByIdIncludingDeleted(id);
            if (isPaused(incluyendoBajas)) {
                return await this.#eliminarPausado(incluyendoBajas, userId);
            }

            const current = await this.#getOwned(id, userId);

            if (this.pagosCompartidosService) {
                await this.pagosCompartidosService.cerrarCompartido(id, userId, { ofrecerEliminar: true });
            }

            const row = await this.gastosRepository.delete(id);

            if (!row || row.length === 0) {
                throw customError(ErrorCode.EXPENSE_NOT_FOUND);
            }

            await this.settlementRepository?.removeFromOpenSessions([id]);

            await this.movementsRepository.createGastoLog(id, MovementType.DELETE);
            await this.#logEntidad(
                current[0].financial_entity_id,
                MovementType.DELETE,
                `Gasto eliminado: "${current[0].name}"`,
            );

            return row[0];
        });
    }

    async #eliminarPausado(gasto, userId) {
        await this.#assertOwner(gasto, userId);

        if (this.pagosCompartidosService) {
            await this.pagosCompartidosService.cerrarCompartido(gasto.id, userId, { ofrecerEliminar: true });
        }

        const [row] = await this.gastosRepository.deletePaused(gasto.id);
        if (!row) throw customError(ErrorCode.EXPENSE_NOT_FOUND);

        await this.movementsRepository.createGastoLog(gasto.id, MovementType.DELETE);
        await this.#logEntidad(
            gasto.financial_entity_id,
            MovementType.DELETE,
            `Gasto eliminado: "${gasto.name}"`,
        );

        return row;
    }

    async pausar(id, userId) {
        return this.tx(async () => {
            await this.#getOwnedWithOwner(id, userId);
            const [sibling] = await this.gastosRepository.getSharedSibling(id, { includePendingApproval: true });
            if (sibling) {
                const editRequest = await this.edicionesCompartidasService.solicitarPausa(id, userId, true);
                return { id: editRequest.purchase_id, requested: true, edit_request: editRequest };
            }

            await this.gastosRepository.lockPurchases([id]);
            const [gasto] = await this.gastosRepository.getById(id);
            if (!gasto) throw customError(ErrorCode.EXPENSE_NOT_FOUND);
            await this.pausaGastosService.assertPausable([gasto]);

            const row = await this.pausaGastosService.aplicar(gasto, { paused: true, userId });
            return { id: row.id, requested: false };
        });
    }


    async reanudar(id, userId) {
        return this.tx(async () => {
            const [gasto] = await this.gastosRepository.getByIdIncludingDeleted(id);
            if (!gasto) throw customError(ErrorCode.EXPENSE_NOT_FOUND);

            await this.#assertOwner(gasto, userId);
            if (!isPaused(gasto)) throw customError(ErrorCode.EXPENSE_NOT_PAUSED);

            const [sibling] = await this.gastosRepository.getSharedSibling(id, { includePaused: true });
            if (sibling) {
                const editRequest = await this.edicionesCompartidasService.solicitarPausa(id, userId, false);
                return { id: editRequest.purchase_id, requested: true, edit_request: editRequest };
            }

            await this.gastosRepository.lockPurchases([id]);
            await this.pausaGastosService.aplicar(gasto, { paused: false, userId });

            return { ...(await this.getById(id, userId)), requested: false };
        });
    }

    async restaurar(id, userId) {
        return this.tx(async () => {
            const [gasto] = await this.gastosRepository.getByIdIncludingDeleted(id);
            if (!gasto) throw customError(ErrorCode.EXPENSE_NOT_FOUND);

            await this.#assertOwner(gasto, userId);
            if (gasto.deleted && gasto.is_paused) throw customError(ErrorCode.PAUSED_EXPENSE_NOT_RESTORABLE);

            const [estado] = await this.gastosRepository.getSharedState(id);
            if (estado?.was_shared) throw customError(ErrorCode.SHARED_EXPENSE_NOT_RESTORABLE);

            const [restored] = await this.gastosRepository.restore(id);
            if (!restored) throw customError(ErrorCode.EXPENSE_NOT_FOUND);

            await this.movementsRepository.createGastoLog(id, MovementType.RESTORE);
            await this.#logEntidad(
                gasto.financial_entity_id,
                MovementType.RESTORE,
                `Gasto restaurado: "${gasto.name}"`,
            );
            if (gasto.is_postponed) {
                await this.movementsRepository.createGastoLog(id, MovementType.UNPOSTPONED);
                await this.#logEntidad(
                    gasto.financial_entity_id,
                    MovementType.UNPOSTPONED,
                    `Postergación quitada al restaurar: "${gasto.name}"`,
                );
            }

            return await this.getById(id, userId);
        });
    }

    async compartir(id, userId) {
        return this.tx(async () => {
            await this.#getOwnedWithOwner(id, userId);
            await this.gastosRepository.lockPurchases([id]);

            const [[gasto], [estado]] = await Promise.all([
                this.gastosRepository.getById(id),
                this.gastosRepository.getSharedState(id),
            ]);
            if (!gasto) throw customError(ErrorCode.EXPENSE_NOT_FOUND);

            const [entidad] = await this.entidadesFinancierasRepository.getById(gasto.financial_entity_id, userId);
            if (!entidad?.linked_user_id || estado?.was_shared || gasto.status !== ExpenseStatus.ACTIVE) {
                throw customError(ErrorCode.EXPENSE_NOT_SHAREABLE);
            }

            const [copia] = await this.gastosRepository.create({
                financial_entity_id: null,
                name: gasto.name,
                amount: gasto.amount,
                number_of_quotas: gasto.number_of_quotas,
                currency_type: gasto.currency_type,
                fixed_expense: gasto.fixed_expense,
                variable_amount: gasto.variable_amount,
                image_url: gasto.image_url,
                type: oppositeExpenseType(gasto.type),
                status: ExpenseStatus.PENDING_APPROVAL,
                shared_from_id: gasto.id,
                receiver_user_id: entidad.linked_user_id,
            });
            await this.movementsRepository.createGastoLog(copia.id, MovementType.CREATION);
            await this.#copiarPagos(gasto.id, copia.id);

            const receptor = entidad.linked_user_name ?? entidad.linked_user_email ?? "otro usuario";
            await this.gastosRepository.updateStatus(gasto.id, ExpenseStatus.PENDING_APPROVAL);
            await this.#logEntidad(
                gasto.financial_entity_id,
                MovementType.EDITED,
                `Gasto compartido con ${receptor}: "${gasto.name}"`,
            );
            await triggerCompartidos(entidad.linked_user_id, PusherEvent.COMPARTIDO_NUEVO, { gastoId: gasto.id });

            return await this.#detalle(gasto.id, userId);
        });
    }

    async #copiarPagos(gastoId, copiaId) {
        const movimientos = await this.movementsRepository.getMovementsByGasto(gastoId);
        const pagos = movimientos.filter((m) => m.movement_type === MovementType.PAYMENT).reverse();
        const copias = await this.movementsRepository.createGastoLogs(
            pagos.map((pago) => ({
                gastoId: copiaId,
                movementType: MovementType.PAYMENT,
                amount: pago.amount,
                paymentDate: pago.payment_date,
                createdByUserId: pago.created_by_user_id,
                detail: "Pago registrado antes de compartir el gasto",
                pairedMovementId: pago.id,
            })),
        );
        await this.movementsRepository.setPairedMovements(copias.map((c) => [c.paired_movement_id, c.id]));
    }

    async #crearCompraConLogs({
        financial_entity_id,
        name,
        amount,
        number_of_quotas,
        currency_type,
        fixed_expense,
        variable_amount = false,
        image_url,
        type,
        status,
        payed_quotas = 0,
        category_ids = [],
        is_postponed = false,
        paidAsPendingBy = null,
        remainder_of_session_id = null,
    }) {
        const rows = await this.gastosRepository.create({
            financial_entity_id,
            name,
            amount,
            number_of_quotas,
            currency_type,
            fixed_expense,
            variable_amount,
            image_url,
            type,
            status,
            is_postponed,
            remainder_of_session_id,
        });

        const gastoId = rows[0].id;
        const amountPerQuota = number_of_quotas > 0 ? amount / number_of_quotas : amount;
        const paymentDate = new Date();

        const paidAsPending = paidAsPendingBy != null;
        const logs = [
            { gastoId, movementType: MovementType.CREATION },
            ...Array.from({ length: Number(payed_quotas) || 0 }, () => ({
                gastoId,
                movementType: paidAsPending ? MovementType.PENDING_PAYMENT : MovementType.PAYMENT,
                amount: amountPerQuota,
                paymentDate,
                createdByUserId: paidAsPendingBy,
            })),
        ];

        const [, categories] = await Promise.all([
            this.movementsRepository.createGastoLogs(logs),
            this.categoriasRepository.addCategoriasToNewGasto(gastoId, category_ids),
        ]);

        const registered = Number(payed_quotas) || 0;
        const paid = paidAsPending ? 0 : registered;
        const lastPayment = paid > 0 ? paymentDate : null;
        Object.assign(rows[0], {
            categories,
            payed_quotas: paid,
            pending_quotas: paidAsPending ? registered : 0,
            first_quota_date: lastPayment,
            last_payment_date: lastPayment,
            finalization_date: !fixed_expense && paid >= Number(number_of_quotas) ? lastPayment : null,
        });

        return rows;
    }

    async crearRemanente({ entityId, name, amount, currency, sessionId }) {
        const [gasto] = await this.#crearCompraConLogs({
            financial_entity_id: entityId,
            name,
            amount,
            number_of_quotas: 1,
            currency_type: currency,
            fixed_expense: false,
            image_url: null,
            type: ExpenseType.EGRESO,
            status: ExpenseStatus.ACTIVE,
            remainder_of_session_id: sessionId,
        });
        await this.#logEntidad(
            entityId,
            MovementType.PURCHASE_CREATED,
            `Remanente del pago parcial creado: "${name}"`,
        );
        return gasto;
    }

    async crearGasto(
        financial_entity_id,
        name,
        amount,
        number_of_quotas,
        currency_type,
        fixed_expense,
        image_url,
        type,
        userId,
        payed_quotas = 0,
        category_ids = [],
        payment_entity_id = null,
        postponed = false,
        variable_amount = false,
    ) {
        fixed_expense = fixed_expense === true || fixed_expense === "true";
        variable_amount = variable_amount === true || variable_amount === "true";
        if (variable_amount && !fixed_expense) {
            throw invalidField("variable_amount", "Solo un gasto fijo puede tener monto variable.");
        }
        if (variable_amount && Number(payed_quotas) > 0) {
            throw invalidField(
                "payed_quotas",
                "Un gasto de monto variable se crea sin pagos: cada pago pide el monto pagado.",
            );
        }
        amount = parseAmount(amount);
        currency_type = parseCurrency(currency_type);
        number_of_quotas = fixed_expense && number_of_quotas == null
            ? 1
            : parseQuotas(number_of_quotas, fixed_expense);

        if (postponed && this.#isFullyPaid({ fixed_expense, payed_quotas, number_of_quotas })) {
            throw customError(ErrorCode.PAID_EXPENSE_NOT_POSTPONABLE);
        }

        const usaEntidadPago = payment_entity_id && String(payment_entity_id) !== String(financial_entity_id);
        const entidadLogs = [];

        const created = await this.tx(async () => {
            await this.planesService?.assertPuedeCrearGasto(userId);
            await this.entidadesFinancierasRepository.lockEntities(
                [financial_entity_id, usaEntidadPago ? payment_entity_id : null],
                userId,
                { share: true },
            );
            const [entidad, entidadPago] = await Promise.all([
                this.entidadesFinancierasRepository.getById(financial_entity_id, userId),
                usaEntidadPago
                    ? this.entidadesFinancierasRepository.getById(payment_entity_id, userId)
                    : null,
            ]);
            if (!entidad.length) throw customError(ErrorCode.FINANCIAL_ENTITY_NOT_FOUND);
            if (usaEntidadPago && !entidadPago.length) throw customError(ErrorCode.PAYMENT_ENTITY_NOT_FOUND);

            const rows = await this.#crearCompraConLogs({
                financial_entity_id,
                name,
                amount,
                number_of_quotas,
                currency_type,
                fixed_expense,
                variable_amount,
                image_url,
                type,
                status: entidad[0].linked_user_id ? ExpenseStatus.PENDING_APPROVAL : ExpenseStatus.ACTIVE,
                payed_quotas,
                category_ids,
                is_postponed: Boolean(postponed),
                paidAsPendingBy: entidad[0].linked_user_id ? userId : null,
            });

            const gastoId = rows[0].id;

            entidadLogs.push([
                financial_entity_id,
                MovementType.PURCHASE_CREATED,
                `Gasto creado: "${name}"`,
            ]);

            if (entidad[0].linked_user_id) {
                await triggerCompartidos(entidad[0].linked_user_id, PusherEvent.COMPARTIDO_NUEVO, { gastoId });
                const sharedRows = await this.gastosRepository.create({
                    financial_entity_id: null,
                    name,
                    amount,
                    number_of_quotas,
                    currency_type,
                    fixed_expense,
                    variable_amount,
                    image_url,
                    type: oppositeExpenseType(type),
                    status: ExpenseStatus.PENDING_APPROVAL,
                    shared_from_id: gastoId,
                    receiver_user_id: entidad[0].linked_user_id,
                });
                await this.movementsRepository.createGastoLog(sharedRows[0].id, MovementType.CREATION);
            }

            if (usaEntidadPago) {
                const oppositeType = String(type).toUpperCase() === ExpenseType.INGRESO
                    ? ExpenseType.EGRESO
                    : ExpenseType.INGRESO;

                const [paymentExpense] = await this.#crearCompraConLogs({
                    financial_entity_id: payment_entity_id,
                    name,
                    amount,
                    number_of_quotas,
                    currency_type,
                    fixed_expense,
                    variable_amount,
                    image_url,
                    type: oppositeType,
                    status: ExpenseStatus.ACTIVE,
                    payed_quotas,
                    category_ids,
                });

                rows[0].payment_expense = paymentExpense;

                entidadLogs.push([
                    payment_entity_id,
                    MovementType.PURCHASE_CREATED,
                    `Gasto creado: "${name}"`,
                ]);
            }

            return rows;
        });

        await Promise.all(entidadLogs.map((log) => this.#logEntidad(...log)));
        return created;
    }

    async postergarGasto(id, userId, postponed) {
        const value = Boolean(postponed);
        let entidadLog = null;

        const updated = await this.tx(async () => {
            await this.#getOwnedWithOwner(id, userId);
            await this.gastosRepository.lockPurchases([id]);
            const [current] = await this.#getOwnedWithOwner(id, userId);

            if (value && this.#isFullyPaid(current)) {
                throw customError(ErrorCode.PAID_EXPENSE_NOT_POSTPONABLE);
            }
            if (value === current.is_postponed) return current;

            const type = value ? MovementType.POSTPONED : MovementType.UNPOSTPONED;
            const session = value ? await this.getOpenSettlementSession(userId) : null;
            const [[row]] = await Promise.all([
                this.gastosRepository.setPostponed(id, value),
                this.movementsRepository.createGastoLog(id, type),
                session ? this.settlementRepository.removeItem(session.id, id) : null,
            ]);

            entidadLog = [
                current.financial_entity_id,
                type,
                `${value ? "Postergación agregada" : "Postergación quitada"}: "${current.name}"`,
            ];
            await this.#avisarContraparte(
                id,
                userId,
                value ? PusherEvent.EXPENSE_POSTPONED : PusherEvent.GASTO_POSTERGACION_QUITADA,
                { gastoName: current.name },
            );
            return row;
        });

        if (entidadLog) await this.#logEntidad(...entidadLog);
        return updated;
    }

    async marcarFavorito(id, userId, favorite) {
        await this.#getOwnedWithOwner(id, userId);

        const [updated] = await this.gastosRepository.setFavorite(id, Boolean(favorite));
        return updated;
    }

    async actualizarCategorias(gastoId, userId, categoryIds) {
        return this.tx(async () => {
            await this.#getOwned(gastoId, userId);
            await this.categoriasRepository.setCategoriasForGasto(gastoId, categoryIds);
            return await this.categoriasRepository.getCategoriasByGasto(gastoId);
        });
    }

    async settleQuota(purchase_id, userId, { direct = false, comment, quotas, amount } = {}) {
        if (!/^\d+$/.test(String(purchase_id))) throw customError(ErrorCode.EXPENSE_NOT_FOUND);
        const comentario = parsePaymentComment(comment);
        const cantidad = parsePaymentQuotas(quotas);

        return this.tx(async () => {
            const session = await this.getOpenSettlementSession(userId, { forUpdate: true });
            const siblings = await this.gastosRepository.getSharedSibling(purchase_id, { includePendingApproval: true });
            await this.gastosRepository.lockPurchases([purchase_id, siblings[0]?.sibling_id]);

            const rows = await this.#getOwnedWithOwner(purchase_id, userId);
            this.#assertCuotasLibres(rows[0]);

            if (cantidad > 1) this.#assertCuotasSuficientes(rows[0], cantidad);
            const montoPagado = parsePaidAmount(amount, {
                variableAmount: Boolean(rows[0].variable_amount),
                quotas: cantidad,
            });

            if (session && !direct) {
                if (cantidad > 1) {
                    throw invalidField(
                        "quotas",
                        "Solo un pago hecho fuera de una sesión de pago puede saldar varias cuotas a la vez.",
                    );
                }
                if (rows[0].is_postponed) {
                    throw customError(ErrorCode.EXPENSE_POSTPONED);
                }
                if (comentario) {
                    throw invalidField(
                        "comment",
                        "El comentario solo se puede agregar a un pago hecho fuera de una sesión de pago.",
                    );
                }
                await this.settlementRepository.upsertItem(session.id, purchase_id, montoPagado);
                return await this.#detalle(purchase_id, userId, { siblings });
            }

            await this.#registrarPagos(rows[0], userId, cantidad, siblings, comentario, montoPagado);
            await Promise.all([
                this.gastosRepository.clearFavoriteIfFinalized(purchase_id),
                session ? this.settlementRepository.removeItem(session.id, purchase_id) : null,
            ]);
            return await this.#detalle(purchase_id, userId, { siblings });
        });
    }

    async effectSettlementBatch(purchaseIds, userId, paymentDate = new Date(), amounts = new Map()) {
        return this.tx(async () => {
            if (userId == null) throw customError(ErrorCode.NOT_AUTHORIZED);
            const ids = [...new Set(purchaseIds.map(String))].filter((id) => /^\d+$/.test(id));
            if (!ids.length) return { kept: [], discarded: purchaseIds.map(Number), payments: {} };

            const siblings = await this.gastosRepository.getSharedSiblings(ids, { includePendingApproval: true });
            const siblingById = new Map(
                siblings
                    .filter((s) => s.counterparty_user_id && String(s.counterparty_user_id) !== String(userId))
                    .map((s) => [String(s.purchase_id), s]),
            );
            const siblingIds = [...siblingById.values()].map((s) => s.sibling_id);
            await this.gastosRepository.lockPurchases([...ids, ...siblingIds]);

            const [rows, pendientesDelOtro] = await Promise.all([
                this.gastosRepository.getByIdsWithOwner(ids, userId),
                this.movementsRepository.getPendingPaymentsByPurchases(siblingIds),
            ]);
            const byId = new Map(rows.map((r) => [String(r.id), r]));
            const pendientesPorCopia = new Map();
            for (const pend of pendientesDelOtro) {
                if (String(pend.created_by_user_id) === String(userId)) continue;
                const key = String(pend.purchase_id);
                if (!pendientesPorCopia.has(key)) pendientesPorCopia.set(key, []);
                pendientesPorCopia.get(key).push(pend);
            }

            const kept = [];
            const discarded = [];
            const logs = [];
            const confirmaciones = [];
            const notifications = [];
            const payments = {};

            for (const id of ids) {
                const gasto = byId.get(id);
                const fullyPaid = gasto && this.#isFullyPaid(gasto);

                if (!gasto || !gasto.owned || gasto.is_postponed || fullyPaid || this.#sinAceptar(gasto)) {
                    discarded.push(Number(id));
                    continue;
                }

                const sibling = siblingById.get(id);
                const monto = (gasto.variable_amount && amounts.get(Number(id))) || gasto.amount_per_quota;

                if (!sibling) {
                    kept.push(Number(id));
                    logs.push({
                        gastoId: gasto.id,
                        movementType: MovementType.PAYMENT,
                        amount: monto,
                        paymentDate,
                    });
                    continue;
                }

                const pendDelOtro = pendientesPorCopia.get(String(sibling.sibling_id))?.shift();
                if (pendDelOtro && this.pagosCompartidosService) {
                    kept.push(Number(id));
                    confirmaciones.push({ pend: pendDelOtro, gasto, sibling });
                    continue;
                }

                if (this.#cuotasCubiertas(gasto)) {
                    discarded.push(Number(id));
                    continue;
                }

                kept.push(Number(id));
                logs.push({
                    gastoId: gasto.id,
                    movementType: MovementType.PENDING_PAYMENT,
                    amount: monto,
                    paymentDate,
                    createdByUserId: userId,
                });
                if (!this.#esperaAprobacion(sibling)) {
                    notifications.push([sibling.counterparty_user_id, gasto.id, sibling.sibling_id]);
                }
            }

            const [insertedRows, actorName] = await Promise.all([
                this.movementsRepository.createGastoLogs(logs),
                notifications.length ? this.#nombreDe(userId) : null,
            ]);
            const inserted = insertedRows ?? [];
            for (const row of inserted) {
                const sibling = siblingById.get(String(row.purchase_id));
                payments[row.purchase_id] = {
                    movement_id: row.id,
                    shared: Boolean(sibling),
                    role: "pago",
                    counterparty_name: sibling?.counterparty_name ?? null,
                };
            }

            await this.pagosCompartidosService?.confirmarDesdeCopias(
                confirmaciones.map(({ pend, gasto }) => ({ pend, copiaId: gasto.id })),
                userId,
            );
            for (const { pend, gasto, sibling } of confirmaciones) {
                payments[gasto.id] = {
                    movement_id: pend.id,
                    shared: true,
                    role: "confirmacion",
                    counterparty_name: sibling.counterparty_name ?? null,
                };
            }

            await Promise.all([
                this.gastosRepository.clearFavoritesIfFinalized(kept),
                ...notifications.map(([counterparty, purchaseId, copyId]) =>
                    triggerCompartidos(counterparty, PusherEvent.PAGO_PENDIENTE, { purchaseId, copyId, actorName }),
                ),
            ]);

            for (const id of purchaseIds) {
                if (!/^\d+$/.test(String(id))) discarded.push(id);
            }
            return { kept, discarded, payments };
        });
    }

    #esperaAprobacion(sibling) {
        return sibling?.sibling_status === ExpenseStatus.PENDING_APPROVAL;
    }

    async #registrarPagos(gasto, userId, cantidad, knownSiblings, comment = null, montoPagado = null) {
        const desde = Date.now();
        const fechas = Array.from({ length: cantidad }, (_, i) => new Date(desde + i));
        const [sibling] =
            knownSiblings ??
            (await this.gastosRepository.getSharedSibling(gasto.id, { includePendingApproval: true }));

        const esCompartido =
            sibling &&
            sibling.counterparty_user_id &&
            String(sibling.counterparty_user_id) !== String(userId);

        const pagos = (fechasDePago, movementType, createdByUserId) =>
            fechasDePago.map((paymentDate) => ({
                gastoId: gasto.id,
                movementType,
                amount: montoPagado ?? gasto.amount_per_quota,
                paymentDate,
                createdByUserId,
                comment,
            }));

        if (!esCompartido) {
            await this.movementsRepository.createGastoLogs(pagos(fechas, MovementType.PAYMENT, null));
            return;
        }

        let restantes = fechas;
        if (this.pagosCompartidosService) {
            const pendientes = await this.movementsRepository.getPendingPaymentsByPurchases([sibling.sibling_id]);
            const delOtro = pendientes
                .filter((p) => String(p.created_by_user_id) !== String(userId))
                .slice(0, cantidad);
            await this.pagosCompartidosService.confirmarDesdeCopias(
                delOtro.map((pend) => ({ pend, copiaId: gasto.id })),
                userId,
                { comment },
            );
            restantes = fechas.slice(delOtro.length);
        }

        if (!restantes.length || this.#cuotasCubiertas(gasto)) return;

        const [, actorName] = await Promise.all([
            this.movementsRepository.createGastoLogs(pagos(restantes, MovementType.PENDING_PAYMENT, userId)),
            this.#nombreDe(userId),
        ]);
        if (this.#esperaAprobacion(sibling)) return;
        await Promise.all(
            restantes.map(() =>
                triggerCompartidos(sibling.counterparty_user_id, PusherEvent.PAGO_PENDIENTE, {
                    purchaseId: gasto.id,
                    copyId: sibling.sibling_id,
                    actorName,
                }),
            ),
        );
    }

    #ultimoPago(movements) {
        return movements
            .filter((m) => m.movement_type === MovementType.PAYMENT)
            .sort((a, b) => {
                const byDate = new Date(b.payment_date ?? 0) - new Date(a.payment_date ?? 0);
                if (byDate !== 0) return byDate;
                return new Date(b.created_at ?? 0) - new Date(a.created_at ?? 0);
            })[0];
    }

    async #revertirMovimiento(gasto, movement, userId) {
        if (movement.movement_type === MovementType.PENDING_PAYMENT) {
            if (String(movement.created_by_user_id) !== String(userId)) {
                throw customError(ErrorCode.PAYMENT_REGISTERED_BY_OTHER);
            }
            await this.pagosCompartidosService.retirar(movement.id, userId);
            return "retirado";
        }

        const [sibling] = await this.gastosRepository.getSharedSibling(gasto.id);
        if (sibling && this.pagosCompartidosService) {
            await this.pagosCompartidosService.solicitarReversion(movement.id, userId);
            return "solicitada";
        }

        const [reverted] = await this.movementsRepository.revertPaymentsByIds([movement.id]);
        if (!reverted) throw customError(ErrorCode.PAYMENT_NOT_FOUND);
        await this.movementsRepository.createGastoLog(gasto.id, MovementType.REFUND, reverted.amount ?? null, new Date());
        return "revertido";
    }

    async revertirPago(purchase_id, movementId, userId) {
        const resultado = await this.tx(async () => {
            const [gasto] = await this.#getOwnedWithOwner(purchase_id, userId);
            const [movement] = await this.movementsRepository.getPaymentById(movementId);
            if (!movement || String(movement.purchase_id) !== String(gasto.id)) {
                throw customError(ErrorCode.PAYMENT_NOT_FOUND);
            }
            return await this.#revertirMovimiento(gasto, movement, userId);
        });

        return { resultado, gasto: await this.getById(purchase_id, userId) };
    }

    async refundCuota(purchase_id, userId) {
        return this.tx(async () => {
            const rows = await this.#getOwned(purchase_id, userId);
            if (rows[0].payed_quotas === 0) throw customError(ErrorCode.NO_QUOTAS_TO_REVERT);

            const movements = await this.movementsRepository.getMovementsByGasto(purchase_id);
            const ultimo = this.#ultimoPago(movements);
            if (!ultimo) throw customError(ErrorCode.NO_QUOTAS_TO_REVERT);

            await this.#revertirMovimiento(rows[0], ultimo, userId);
            return await this.gastosRepository.getById(purchase_id);
        });
    }

    async settleQuotasLote(purchaseIds, userId, amounts) {
        if (!Array.isArray(purchaseIds) || purchaseIds.length === 0) {
            throw customError(ErrorCode.INVALID_ID_LIST);
        }
        const montos = parsePaidAmounts(amounts);

        return this.tx(async () => {
            const session = await this.requireSettlementSession(userId, { forUpdate: true });

            const validIds = [...new Set(purchaseIds.map(String))].filter((id) => /^\d+$/.test(id));
            const rows = await this.gastosRepository.getByIdsWithOwner(validIds, userId);
            const byId = new Map(rows.map((r) => [String(r.id), r]));

            const updated = [];
            const failed = [];

            for (const id of purchaseIds) {
                const row = byId.get(String(id));
                if (!row) {
                    failed.push({ id, reason: "Gasto no encontrado" });
                    continue;
                }

                const { owned, ...gasto } = row;
                if (!owned) {
                    failed.push({ id, reason: "No autorizado" });
                    continue;
                }

                if (this.#sinAceptar(gasto)) {
                    failed.push({ id, reason: "El gasto no está activo" });
                    continue;
                }

                if (gasto.is_postponed) {
                    failed.push({ id, reason: "Gasto postergado para la próxima sesión" });
                    continue;
                }

                if (!gasto.variable_amount && montos.has(Number(gasto.id))) {
                    throw invalidField("amounts", "Solo un gasto fijo de monto variable admite el monto pagado.");
                }

                if (gasto.variable_amount && !montos.has(Number(gasto.id))) {
                    failed.push({ id, reason: "Gasto de monto variable: falta el monto pagado" });
                    continue;
                }

                if (!gasto.fixed_expense && gasto.payed_quotas >= gasto.number_of_quotas) {
                    failed.push({ id, reason: "Todas las cuotas ya están pagas" });
                    continue;
                }

                if (this.#cuotasCubiertas(gasto)) {
                    failed.push({ id, reason: "Las cuotas que quedan ya tienen pagos esperando confirmación" });
                    continue;
                }

                updated.push(gasto);
            }

            if (updated.length) {
                await this.settlementRepository.upsertItems(
                    session.id,
                    updated.map((g) => Number(g.id)),
                    montos,
                );
            }

            return { updated, failed };
        });
    }

    async obtenerMovementsPorGasto(gastoId) {
        return await this.movementsRepository.getMovementsByGasto(gastoId);
    }
}
