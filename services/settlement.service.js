import { customError, ErrorCode } from "../utils/errors.js";
import { MovementType } from "../utils/enums.js";
import { withTransaction, bestEffort } from "../db.js";
import { pageSize, takePage } from "../utils/pagination.js";
import { logRed } from "../utils/logs-custom.js";
import { parsePartialPayment, roundMoney } from "../utils/pago-parcial-input.js";
import { laterDate } from "../utils/planes.js";

const ESTADOS_CONFIRMADOS = new Set(["aprobado", "pagado", "reversion_pendiente"]);
const UNIQUE_VIOLATION = "23505";
const CHART_HISTORY_DEFAULT_LIMIT = 6;
const CHART_HISTORY_MAX_LIMIT = 24;

const isConfirmed = (status) => status == null || ESTADOS_CONFIRMADOS.has(status);

function parseJson(value, fallback) {
    if (value == null) return fallback;
    if (typeof value === "string") {
        try {
            return JSON.parse(value);
        } catch {
            return fallback;
        }
    }
    return value;
}

function normalizeSnapshot(row) {
    if (!row) return row;
    return {
        ...row,
        totals: parseJson(row.totals, { byCurrency: {}, entities: 0, items: 0 }),
        items: parseJson(row.items, []),
        partials: parseJson(row.partials, []),
    };
}

function buildTotals(items, partials = []) {
    const byCurrency = {};
    const entities = new Set();
    const bucketOf = (currency) => (byCurrency[currency] ??= { egreso: 0, ingreso: 0, remanente: 0, count: 0 });

    for (const it of items) {
        if (it.entity_id != null) entities.add(it.entity_id);

        const bucket = bucketOf(it.currency);
        bucket.count += 1;
        if (it.type === "INGRESO") bucket.ingreso += it.amount_per_quota;
        else bucket.egreso += it.amount_per_quota;
    }

    for (const partial of partials) {
        const bucket = bucketOf(partial.currency);
        bucket.remanente = roundMoney(bucket.remanente + partial.remainder_amount);
    }

    return { byCurrency, entities: entities.size, items: items.length };
}

function toPartial(row) {
    return {
        entity_id: Number(row.entity_id),
        currency: row.currency,
        paid_amount: Number(row.paid_amount),
        remainder_name: row.remainder_name,
    };
}

function paymentStatus(item, movement) {
    if (item.movement_id == null) return null;
    if (!movement) return "revertido";
    switch (movement.movement_type) {
        case MovementType.PENDING_PAYMENT:
            return "pendiente";
        case MovementType.PAYMENT_REJECTED:
            return "rechazado";
        case MovementType.PAYMENT_WITHDRAWN:
            return "retirado";
        case MovementType.PAYMENT_REVERTED:
            return "revertido";
        case MovementType.PAYMENT:
            if (movement.reversal_requested_by_user_id != null) return "reversion_pendiente";
            return item.shared ? "aprobado" : "pagado";
        default:
            return null;
    }
}

export class SettlementService {
    constructor({
        settlementRepository,
        gastosService,
        movementsRepository,
        planesService = null,
        runInTransaction = withTransaction,
    }) {
        this.planesService = planesService;
        this.settlementRepository = settlementRepository;
        this.gastosService = gastosService;
        this.movementsRepository = movementsRepository;
        this.tx = runInTransaction;
    }

    async #registrarDespostergaciones(gastos) {
        if (!gastos.length || !this.movementsRepository) return;
        await this.movementsRepository.createGastoLogs(
            gastos.map((g) => ({ gastoId: g.id, movementType: MovementType.UNPOSTPONED })),
        );
        for (const g of gastos) {
            if (!g.financial_entity_id) continue;
            try {
                await bestEffort(() =>
                    this.movementsRepository.createEntidadLog(
                        g.financial_entity_id,
                        MovementType.UNPOSTPONED,
                        `Postergación quitada al finalizar la sesión de pago: "${g.name}"`,
                    ),
                );
            } catch (err) {
                logRed(`[historial entidad ${g.financial_entity_id}] no se pudo registrar UNPOSTPONED: ${err.message}`);
            }
        }
    }

    async #withPaymentStatus(snapshot) {
        const items = Array.isArray(snapshot.items) ? snapshot.items : [];
        const ids = items.map((it) => it.movement_id).filter((id) => id != null);
        if (!ids.length || !this.movementsRepository) return snapshot;

        const movements = await this.movementsRepository.getMovementsByIds(ids);
        const byId = new Map(movements.map((m) => [String(m.id), m]));

        const withStatus = items.map((it) => ({
            ...it,
            payment_status: paymentStatus(it, byId.get(String(it.movement_id))),
        }));

        const confirmed = buildTotals(
            withStatus.filter((it) => isConfirmed(it.payment_status)),
            Array.isArray(snapshot.partials) ? snapshot.partials : [],
        );

        return {
            ...snapshot,
            items: withStatus,
            totals: { ...snapshot.totals, confirmed: { byCurrency: confirmed.byCurrency, items: confirmed.items } },
        };
    }

    async #assertMarcables(ids, userId, amounts) {
        if (!this.gastosService.errorDeMarcado) return;
        const errores = await this.gastosService.errorDeMarcado(ids, userId, amounts);
        const [primero] = errores.values();
        if (primero) throw customError(primero);
    }

    async #estado(session) {
        const [items, partials] = await Promise.all([
            this.settlementRepository.getSessionItems(session.id),
            this.settlementRepository.getPartials(session.id),
        ]);
        return { session, items, partials: partials.map(toPartial) };
    }

    async getSession(userId) {
        const session = await this.settlementRepository.getOpenSession(userId);
        if (!session) return null;
        return this.#estado(session);
    }

    async startSession(userId, canRetry = true) {
        const existing = await this.settlementRepository.getOpenSession(userId);
        if (existing) {
            return { ...(await this.#estado(existing)), alreadyOpen: true };
        }
        try {
            const session = await this.settlementRepository.createSession(userId);
            return { session, items: [], partials: [], alreadyOpen: false };
        } catch (err) {
            if (canRetry && err?.code === UNIQUE_VIOLATION) return this.startSession(userId, false);
            throw err;
        }
    }

    async setItem(userId, purchaseId, checked, amount = null) {
        return this.tx(async () => {
            const session = await this.#requireOpenSession(userId, { forUpdate: true });
            if (checked) {
                await this.gastosService.assertOwnedAll([purchaseId], userId);
                const monto = await this.gastosService.montoDeMarcado(purchaseId, userId, amount);
                const amounts = monto == null ? new Map() : new Map([[Number(purchaseId), monto]]);
                await this.#assertMarcables([purchaseId], userId, amounts);
                await this.settlementRepository.upsertItem(session.id, purchaseId, monto);
            } else {
                await this.settlementRepository.removeItem(session.id, purchaseId);
            }
            return this.#estado(session);
        });
    }

    async setItemsBulk(userId, purchaseIds, checked) {
        return this.tx(async () => {
            const session = await this.#requireOpenSession(userId, { forUpdate: true });
            const ids = purchaseIds.map(Number).filter(Number.isFinite);
            if (ids.length) {
                if (checked) {
                    await this.gastosService.assertOwnedAll(ids, userId);
                    const errores = this.gastosService.errorDeMarcado
                        ? await this.gastosService.errorDeMarcado(ids, userId)
                        : new Map();
                    const marcables = ids.filter((id) => !errores.has(id));
                    if (marcables.length) await this.settlementRepository.addItems(session.id, marcables);
                } else {
                    await this.settlementRepository.removeItems(session.id, ids);
                }
            }
            return this.#estado(session);
        });
    }

    async setPartial(userId, body) {
        const { entityId, currency, amount, name } = parsePartialPayment(body);
        return this.tx(async () => {
            const session = await this.#requireOpenSession(userId, { forUpdate: true });
            const entity = await this.settlementRepository.getOwnedEntity(entityId, userId);
            if (!entity) throw customError(ErrorCode.ENTITY_NOT_FOUND);

            if (amount == null) {
                await this.settlementRepository.removePartial(session.id, entityId, currency);
                return this.#estado(session);
            }

            if (entity.linked_user_id != null) throw customError(ErrorCode.PARTIAL_PAYMENT_SHARED);
            await this.#marcarRestoDeLaEntidad(session.id, userId, entityId, currency);
            const candidates = await this.settlementRepository.getPartialCandidates(session.id, entityId, currency);
            if (!candidates.length) throw customError(ErrorCode.PARTIAL_PAYMENT_NOTHING_TO_PAY);
            if (candidates.some((c) => c.shared)) throw customError(ErrorCode.PARTIAL_PAYMENT_SHARED);

            const total = roundMoney(candidates.reduce((sum, c) => sum + Number(c.amount), 0));
            if (amount >= total) {
                throw customError(ErrorCode.PARTIAL_PAYMENT_NOT_LESS, { details: { field: "amount", total } });
            }

            await this.settlementRepository.upsertPartial(session.id, {
                entityId,
                currency,
                paidAmount: amount,
                remainderName: name,
            });
            return this.#estado(session);
        });
    }

    async #marcarRestoDeLaEntidad(sessionId, userId, entityId, currency) {
        const rows = await this.settlementRepository.getPartialUnmarked(sessionId, entityId, currency);
        if (!rows.length) return;
        const estimates = new Map(
            rows.filter((r) => r.variable_amount).map((r) => [Number(r.purchase_id), roundMoney(r.estimate)]),
        );
        const ids = rows.map((r) => Number(r.purchase_id));
        const errores = this.gastosService.errorDeMarcado
            ? await this.gastosService.errorDeMarcado(ids, userId, estimates)
            : new Map();
        const marcables = ids.filter((id) => !errores.has(id));
        if (marcables.length) await this.settlementRepository.upsertItems(sessionId, marcables, estimates);
    }

    async finishSession(userId) {
        return this.tx(async () => {
            const session = await this.settlementRepository.getOpenSession(userId, { forUpdate: true });
            if (!session) throw customError(ErrorCode.NO_OPEN_SESSION);

            const payments = await this.#effectMarkedPayments(userId, session.id);

            const src = await this.settlementRepository.getSnapshotSourceItems(session.id);
            if (src.length === 0) throw customError(ErrorCode.SETTLEMENT_EMPTY);

            const items = src.map((r) => {
                const payment = payments[r.purchase_id] ?? null;
                return {
                    purchase_id: r.purchase_id,
                    name: r.name,
                    entity_id: r.entity_id,
                    entity_name: r.entity_name,
                    amount_per_quota: Number(r.amount_per_quota ?? 0),
                    currency: r.currency_type,
                    type: r.type,
                    fixed_expense: r.fixed_expense,
                    variable_amount: Boolean(r.variable_amount),
                    number_of_quotas: r.number_of_quotas ?? null,
                    quota_number: r.quota_number ?? null,
                    checked_at: r.checked_at,
                    movement_id: payment?.movement_id ?? null,
                    shared: payment?.shared ?? false,
                    payment_role: payment?.role ?? null,
                    counterparty_name: payment?.counterparty_name ?? null,
                    categories: parseJson(r.categories, []),
                };
            });

            const partials = await this.#aplicarPagosParciales(session.id, items);
            const totals = buildTotals(items, partials);
            const finishedAt = new Date();
            const month = finishedAt.toISOString().slice(0, 7);

            const snapshot = await this.settlementRepository.insertSnapshot({
                userId,
                sessionId: session.id,
                month,
                startedAt: session.started_at,
                finishedAt,
                totals,
                items,
                partials,
            });

            const [, liberados] = await Promise.all([
                this.settlementRepository.finishSession(session.id),
                this.settlementRepository.releasePostponedForUser(userId),
            ]);
            await this.#registrarDespostergaciones(liberados ?? []);
            return this.#withPaymentStatus(normalizeSnapshot(snapshot));
        });
    }

    async discardSession(userId) {
        return this.tx(async () => {
            const session = await this.settlementRepository.getOpenSession(userId, { forUpdate: true });
            if (!session) return { discarded: false };
            const deleted = await this.settlementRepository.deleteOpenSession(session.id);
            return { discarded: deleted.length > 0 };
        });
    }

    async getChartHistory(userId, { limit = CHART_HISTORY_DEFAULT_LIMIT, before = null, entityId = null } = {}) {
        const pageSize = Math.min(Math.max(Number(limit) || CHART_HISTORY_DEFAULT_LIMIT, 1), CHART_HISTORY_MAX_LIMIT);
        const rows = await this.settlementRepository.listSnapshotsForCharts(userId, {
            limit: pageSize + 1,
            before,
            since: await this.#inicioDelHistorial(userId),
        });
        const page = rows.slice(0, pageSize);
        const snapshots = page.map((row) => ({ ...row, items: parseJson(row.items, []) }));

        const movementIds = snapshots.flatMap((s) => s.items.map((it) => it.movement_id)).filter((id) => id != null);
        const movements = movementIds.length && this.movementsRepository
            ? await this.movementsRepository.getMovementsByIds(movementIds)
            : [];
        const movementById = new Map(movements.map((m) => [String(m.id), m]));

        const sinCategorias = snapshots.flatMap((s) => s.items.filter((it) => !Array.isArray(it.categories)));
        const actuales = sinCategorias.length
            ? await this.settlementRepository.getCurrentCategories(sinCategorias.map((it) => it.purchase_id))
            : [];
        const categoriasPorGasto = new Map(actuales.map((r) => [String(r.purchase_id), parseJson(r.categories, [])]));

        const sessions = snapshots.map((snapshot) => ({
            id: snapshot.id,
            month: snapshot.month,
            finished_at: snapshot.finished_at,
            items: snapshot.items
                .filter((it) => isConfirmed(paymentStatus(it, movementById.get(String(it.movement_id)))))
                .filter((it) => entityId == null || String(it.entity_id) === String(entityId))
                .map((it) => ({
                    purchase_id: it.purchase_id,
                    entity_id: it.entity_id,
                    type: it.type,
                    currency: it.currency,
                    amount_per_quota: Number(it.amount_per_quota ?? 0),
                    fixed_expense: Boolean(it.fixed_expense),
                    categories: Array.isArray(it.categories)
                        ? it.categories
                        : (categoriasPorGasto.get(String(it.purchase_id)) ?? []),
                })),
        }));

        return {
            sessions,
            next_before: rows.length > pageSize ? page.at(-1).id : null,
        };
    }

    async listSnapshots(userId, { limit = null, before = null, from = null, to = null } = {}) {
        const size = pageSize(limit);
        const desde = laterDate(from, await this.#inicioDelHistorial(userId));
        const rows = await this.settlementRepository.listSnapshots(userId, { before, from: desde, to, limit: size + 1 });
        const { items, next } = takePage(rows, size);
        return {
            items: items.map((r) => ({ ...r, totals: parseJson(r.totals, { byCurrency: {}, entities: 0, items: 0 }) })),
            next_before: next,
        };
    }

    async getSnapshot(userId, id) {
        const snapshot = await this.settlementRepository.getSnapshot(userId, id);
        if (!snapshot) throw customError(ErrorCode.SNAPSHOT_NOT_FOUND);
        const desde = await this.#inicioDelHistorial(userId);
        if (desde && new Date(snapshot.finished_at) < desde) throw customError(ErrorCode.PLAN_HISTORY_LIMIT);
        return this.#withPaymentStatus(normalizeSnapshot(snapshot));
    }

    async #inicioDelHistorial(userId) {
        return (await this.planesService?.inicioDelHistorial(userId)) ?? null;
    }

    async #requireOpenSession(userId, options) {
        const session = await this.settlementRepository.getOpenSession(userId, options);
        if (!session) throw customError(ErrorCode.SETTLEMENT_REQUIRED, { message: "No hay una sesión de pago abierta" });
        return session;
    }

    async #aplicarPagosParciales(sessionId, items) {
        const rows = await this.settlementRepository.getPartials(sessionId);
        const partials = [];
        for (const row of rows) {
            const pagados = items.filter(
                (it) =>
                    String(it.entity_id) === String(row.entity_id) &&
                    it.currency === row.currency &&
                    it.type !== "INGRESO" &&
                    it.movement_id != null,
            );
            if (!pagados.length) continue;
            if (row.linked_user_id != null || pagados.some((it) => it.shared)) {
                throw customError(ErrorCode.PARTIAL_PAYMENT_SHARED);
            }

            const total = roundMoney(pagados.reduce((sum, it) => sum + it.amount_per_quota, 0));
            const paid = roundMoney(row.paid_amount);
            const remainder = roundMoney(total - paid);
            if (remainder <= 0) continue;

            const gasto = await this.gastosService.crearRemanente({
                entityId: row.entity_id,
                name: row.remainder_name,
                amount: remainder,
                currency: row.currency,
                sessionId,
            });
            partials.push({
                entity_id: Number(row.entity_id),
                entity_name: row.entity_name,
                currency: row.currency,
                total_amount: total,
                paid_amount: paid,
                remainder_amount: remainder,
                remainder_purchase_id: Number(gasto.id),
                remainder_name: row.remainder_name,
            });
        }
        return partials;
    }

    async #effectMarkedPayments(userId, sessionId) {
        if (!this.gastosService) return {};

        const items = await this.settlementRepository.getSessionItems(sessionId);
        if (!items.length) return {};

        const amounts = new Map(
            items.filter((it) => it.amount != null).map((it) => [Number(it.purchase_id), Number(it.amount)]),
        );
        const { kept, discarded, payments = {} } = await this.gastosService.effectSettlementBatch(
            items.map((it) => it.purchase_id),
            userId,
            new Date(),
            amounts,
        );

        await Promise.all([
            this.settlementRepository.removeItems(sessionId, discarded),
            this.settlementRepository.upsertItems(sessionId, kept),
        ]);
        return payments;
    }
}
