import { describe, it, expect, vi, beforeEach } from "vitest";
import { PusherEvent } from "../utils/enums.js";
import { ErrorCode } from "../utils/errors.js";

vi.mock("../utils/pusher.js", () => ({ triggerCompartidos: vi.fn() }));
vi.mock("../db.js", () => ({ withTransaction: (fn) => fn(), afterCommitInOrder: (fn) => fn() }));

const { triggerCompartidos } = await import("../utils/pusher.js");
const { PagosCompartidosService } = await import("../services/pagos-compartidos.service.js");

const RECEPTOR = 1;
const EMISOR = 2;
const AJENO = 3;
const PEND = { id: 50, purchase_id: 20, amount: 100, payment_date: "2026-11-01", created_by_user_id: EMISOR };
const COPIA = { id: 30, fixed_expense: false, payed_quotas: 1, number_of_quotas: 3, amount_per_quota: 100 };

describe("PagosCompartidosService", () => {
    let gastosRepository;
    let movementsRepository;
    let settlementRepository;
    let service;

    beforeEach(() => {
        vi.mocked(triggerCompartidos).mockClear();
        gastosRepository = {
            getSharedSibling: vi.fn(async (purchaseId) =>
                String(purchaseId) === "20"
                    ? [{ sibling_id: COPIA.id, counterparty_user_id: RECEPTOR }]
                    : [{ sibling_id: 20, counterparty_user_id: EMISOR }],
            ),
            getById: vi.fn(async () => [COPIA]),
            getByIds: vi.fn(async () => [COPIA]),
            getByIdsWithOwner: vi.fn(async ([id], userId) => [
                { id: Number(id), owned: (String(id) === "20" && userId === EMISOR) || (String(id) === "30" && userId === RECEPTOR) },
            ]),
            getEntityOwnerByPurchaseId: vi.fn(async (id) => [{ user_id: String(id) === "20" ? EMISOR : RECEPTOR }]),
            clearFavoriteIfFinalized: vi.fn(),
            clearFavoritesIfFinalized: vi.fn(),
            getUserName: vi.fn(async () => [{ name: "Ana" }]),
            lockPurchases: vi.fn(),
            deleteMany: vi.fn(),
            getSharedStates: vi.fn(async () => [
                {
                    purchase_id: COPIA.id,
                    gasto_name: "Heladera",
                    was_shared: true,
                    sibling_id: 20,
                    sibling_status: "ACTIVE",
                    counterparty_user_id: EMISOR,
                },
            ]),
        };
        movementsRepository = {
            getPendingPaymentById: vi.fn(async () => [PEND]),
            confirmPendingPayment: vi.fn(async () => [{ ...PEND, movement_type: "PAYMENT" }]),
            confirmPendingPayments: vi.fn(async (ids) => ids.map((id) => ({ ...PEND, id, movement_type: "PAYMENT" }))),
            closePendingPayment: vi.fn(async (id, type) => [{ ...PEND, id, movement_type: type }]),
            closePendingPayments: vi.fn(async (ids, type) => ids.map((id) => ({ ...PEND, id, movement_type: type }))),
            createGastoLog: vi.fn(async (purchaseId, type) => [{ id: 60, purchase_id: purchaseId, movement_type: type }]),
            createGastoLogs: vi.fn(async (logs) =>
                logs.map((log, i) => ({
                    id: 60 + i,
                    purchase_id: log.gastoId,
                    movement_type: log.movementType,
                    paired_movement_id: log.pairedMovementId ?? null,
                })),
            ),
            setPairedMovement: vi.fn(),
            setPairedMovements: vi.fn(),
            getPendingPaymentsByPurchases: vi.fn(async (ids) => (ids.includes(20) ? [PEND] : [])),
            getPendingReversalIds: vi.fn(async () => []),
            getPaymentById: vi.fn(async () => [
                { id: 50, purchase_id: 20, movement_type: "PAYMENT", paired_movement_id: 60, reversal_requested_by_user_id: null },
            ]),
            setReversalRequest: vi.fn(async (ids) => ids.map((id) => ({ id }))),
            clearReversalRequest: vi.fn(async (ids) => ids.map((id) => ({ id }))),
            logPaymentEvent: vi.fn(async () => []),
            revertRequestedPayments: vi.fn(async (ids) =>
                ids.map((id) => ({ id, purchase_id: id === 50 ? 20 : 30, amount: 100 })),
            ),
        };
        settlementRepository = {
            getOpenSession: vi.fn(async () => null),
            removeItem: vi.fn(),
        };
        service = new PagosCompartidosService({
            gastosRepository,
            movementsRepository,
            settlementRepository,
            runInTransaction: (fn) => fn(),
        });
    });

    describe("confirmar", () => {
        it("registra el pago también en la copia de la contraparte y los vincula", async () => {
            await service.confirmar(PEND.id, RECEPTOR);

            expect(movementsRepository.confirmPendingPayment).toHaveBeenCalledWith(PEND.id);
            expect(movementsRepository.createGastoLog).toHaveBeenCalledWith(
                COPIA.id,
                "PAYMENT",
                COPIA.amount_per_quota,
                PEND.payment_date,
                EMISOR,
                expect.any(String),
                null,
            );
            expect(movementsRepository.setPairedMovement).toHaveBeenCalledWith(PEND.id, 60);
            expect(movementsRepository.setPairedMovement).toHaveBeenCalledWith(60, PEND.id);
            expect(gastosRepository.clearFavoriteIfFinalized).toHaveBeenCalledWith(COPIA.id);
            expect(triggerCompartidos).toHaveBeenCalledWith(EMISOR, PusherEvent.PAGO_CONFIRMADO, expect.any(Object));
        });

        it("no registra el pago en la copia si ya está saldada", async () => {
            gastosRepository.getById.mockResolvedValue([{ ...COPIA, payed_quotas: 3 }]);

            await service.confirmar(PEND.id, RECEPTOR);

            expect(movementsRepository.confirmPendingPayment).toHaveBeenCalled();
            expect(movementsRepository.createGastoLog).not.toHaveBeenCalled();
            expect(movementsRepository.setPairedMovement).not.toHaveBeenCalled();
        });

        it("en un gasto fijo la copia siempre recibe el pago", async () => {
            gastosRepository.getById.mockResolvedValue([{ ...COPIA, fixed_expense: true, payed_quotas: 9, number_of_quotas: 1 }]);

            await service.confirmar(PEND.id, RECEPTOR);

            expect(movementsRepository.createGastoLog).toHaveBeenCalled();
        });

        it("saca la copia de la sesión abierta de quien confirma", async () => {
            settlementRepository.getOpenSession.mockResolvedValue({ id: 8 });

            await service.confirmar(PEND.id, RECEPTOR);

            expect(settlementRepository.removeItem).toHaveBeenCalledWith(8, COPIA.id);
        });

        it("quien registró el pago no puede confirmarlo", async () => {
            await expect(service.confirmar(PEND.id, EMISOR)).rejects.toMatchObject({ code: ErrorCode.NOT_AUTHORIZED });
            expect(movementsRepository.confirmPendingPayment).not.toHaveBeenCalled();
        });
    });

    describe("rechazar", () => {
        it("marca el pago como rechazado sin borrarlo y desmarca la copia", async () => {
            settlementRepository.getOpenSession.mockResolvedValue({ id: 8 });

            await service.rechazar(PEND.id, RECEPTOR);

            expect(movementsRepository.closePendingPayment).toHaveBeenCalledWith(PEND.id, "PAYMENT_REJECTED");
            expect(settlementRepository.removeItem).toHaveBeenCalledWith(8, COPIA.id);
            expect(triggerCompartidos).toHaveBeenCalledWith(EMISOR, PusherEvent.PAGO_RECHAZADO, expect.any(Object));
        });
    });

    describe("retirar", () => {
        it("quien registró el pago lo retira y se avisa a la contraparte", async () => {
            await service.retirar(PEND.id, EMISOR);

            expect(movementsRepository.closePendingPayment).toHaveBeenCalledWith(PEND.id, "PAYMENT_WITHDRAWN");
            expect(triggerCompartidos).toHaveBeenCalledWith(RECEPTOR, PusherEvent.PAGO_RETIRADO, expect.any(Object));
        });

        it("la contraparte no puede retirarlo", async () => {
            await expect(service.retirar(PEND.id, RECEPTOR)).rejects.toMatchObject({ code: ErrorCode.NOT_AUTHORIZED });
            expect(movementsRepository.closePendingPayment).not.toHaveBeenCalled();
        });
    });

    describe("comentario del pago", () => {
        it("al confirmar, el pago de la copia lleva el comentario de quien pagó", async () => {
            movementsRepository.getPendingPaymentById.mockResolvedValue([{ ...PEND, comment: "transferencia del 5/12" }]);

            await service.confirmar(PEND.id, RECEPTOR);

            expect(movementsRepository.createGastoLog).toHaveBeenCalledWith(
                COPIA.id,
                "PAYMENT",
                COPIA.amount_per_quota,
                PEND.payment_date,
                EMISOR,
                expect.any(String),
                "transferencia del 5/12",
            );
        });

        it("si un pago directo confirma el pendiente del otro, la copia lleva el comentario de quien paga", async () => {
            await service.confirmarDesdeCopias(
                [{ pend: { ...PEND, comment: "del otro" }, copiaId: COPIA.id }],
                RECEPTOR,
                { comment: "pagado en efectivo" },
            );

            expect(movementsRepository.createGastoLogs).toHaveBeenCalledWith([
                expect.objectContaining({
                    gastoId: COPIA.id,
                    movementType: "PAYMENT",
                    amount: COPIA.amount_per_quota,
                    paymentDate: PEND.payment_date,
                    createdByUserId: EMISOR,
                    comment: "pagado en efectivo",
                }),
            ]);
        });
    });

    describe("cerrarCompartido", () => {
        it("confirma los pagos pendientes de la otra persona y le avisa que ya no es compartido", async () => {
            const result = await service.cerrarCompartido(COPIA.id, RECEPTOR);

            expect(movementsRepository.confirmPendingPayments).toHaveBeenCalledWith([PEND.id]);
            expect(movementsRepository.createGastoLogs).toHaveBeenCalledWith([
                {
                    gastoId: COPIA.id,
                    movementType: "PAYMENT",
                    amount: COPIA.amount_per_quota,
                    paymentDate: PEND.payment_date,
                    createdByUserId: EMISOR,
                    detail: expect.any(String),
                    comment: null,
                    pairedMovementId: PEND.id,
                },
            ]);
            expect(movementsRepository.setPairedMovements).toHaveBeenCalledWith([[PEND.id, 60]]);
            expect(movementsRepository.closePendingPayments).not.toHaveBeenCalledWith([PEND.id], "PAYMENT_WITHDRAWN");
            expect(triggerCompartidos).toHaveBeenCalledWith(EMISOR, PusherEvent.COMPARTIDO_DESVINCULADO, {
                gastoId: 20,
                gastoName: "Heladera",
                actorId: RECEPTOR,
                actorName: "Ana",
                confirmedPayments: 1,
            });
            expect(triggerCompartidos).not.toHaveBeenCalledWith(EMISOR, PusherEvent.PAGO_CONFIRMADO, expect.any(Object));
            expect(result).toMatchObject({ siblingId: 20, confirmedPayments: 1 });
        });

        it("retira los pagos propios y cancela las reversiones pendientes", async () => {
            movementsRepository.getPendingPaymentsByPurchases.mockResolvedValue([
                { ...PEND, id: 51, purchase_id: COPIA.id },
            ]);
            movementsRepository.getPendingReversalIds.mockResolvedValue([{ id: 70 }, { id: 71 }]);

            await service.cerrarCompartido(COPIA.id, RECEPTOR);

            expect(movementsRepository.closePendingPayments).toHaveBeenCalledWith([51], "PAYMENT_WITHDRAWN");
            expect(movementsRepository.confirmPendingPayments).not.toHaveBeenCalled();
            expect(movementsRepository.clearReversalRequest).toHaveBeenCalledWith([70, 71]);
            expect(movementsRepository.logPaymentEvent).toHaveBeenCalledWith([70, 71], "REVERSAL_CANCELLED", RECEPTOR);
        });

        it("cancela la edición pendiente", async () => {
            const edicionesRepository = {
                getPendingByPurchases: vi.fn(async () => [{ id: 9, purchase_id: COPIA.id, sibling_purchase_id: 20 }]),
                resolveMany: vi.fn(),
            };
            service = new PagosCompartidosService({
                gastosRepository,
                movementsRepository,
                settlementRepository,
                edicionesRepository,
                runInTransaction: (fn) => fn(),
            });

            await service.cerrarCompartido(COPIA.id, RECEPTOR);

            expect(edicionesRepository.resolveMany).toHaveBeenCalledWith([9], "CANCELLED", RECEPTOR);
            expect(movementsRepository.createGastoLogs).toHaveBeenCalledWith([
                { gastoId: COPIA.id, movementType: "EDIT_CANCELLED", createdByUserId: RECEPTOR },
                { gastoId: 20, movementType: "EDIT_CANCELLED", createdByUserId: RECEPTOR },
            ]);
        });

        it("cierra varios gastos con una sola tanda de consultas", async () => {
            gastosRepository.getSharedStates.mockResolvedValue([
                { purchase_id: 30, gasto_name: "A", sibling_id: 20, sibling_status: "ACTIVE", counterparty_user_id: EMISOR },
                { purchase_id: 31, gasto_name: "B", sibling_id: 21, sibling_status: "ACTIVE", counterparty_user_id: EMISOR },
            ]);
            movementsRepository.getPendingPaymentsByPurchases.mockResolvedValue([]);

            const result = await service.cerrarCompartidos([30, 31, 32], RECEPTOR);

            expect(gastosRepository.getSharedStates).toHaveBeenCalledTimes(2);
            expect(gastosRepository.lockPurchases).toHaveBeenCalledTimes(1);
            expect(movementsRepository.getPendingPaymentsByPurchases).toHaveBeenCalledTimes(1);
            expect(gastosRepository.getUserName).toHaveBeenCalledTimes(1);
            expect(triggerCompartidos).toHaveBeenCalledTimes(2);
            expect(result).toEqual([
                { purchaseId: 30, siblingId: 20, counterpartyUserId: EMISOR, confirmedPayments: 0 },
                { purchaseId: 31, siblingId: 21, counterpartyUserId: EMISOR, confirmedPayments: 0 },
            ]);
        });

        it("ofrece eliminar solo si se pide y la copia de la otra persona sigue activa", async () => {
            gastosRepository.getSharedStates.mockResolvedValue([
                { purchase_id: 30, gasto_name: "A", sibling_id: 20, sibling_status: "ACTIVE", counterparty_user_id: EMISOR },
                { purchase_id: 31, gasto_name: "B", sibling_id: 21, sibling_status: "PENDING_APPROVAL", counterparty_user_id: EMISOR },
            ]);
            movementsRepository.getPendingPaymentsByPurchases.mockResolvedValue([]);

            await service.cerrarCompartidos([30, 31], RECEPTOR, { ofrecerEliminar: true });

            const datos = triggerCompartidos.mock.calls.map(([, , data]) => data);
            expect(datos.find((d) => d.gastoId === 20).offerDelete).toBe(true);
            expect(datos.find((d) => d.gastoId === 21)).not.toHaveProperty("offerDelete");
        });

        it("no ofrece eliminar si no se pide", async () => {
            await service.cerrarCompartido(COPIA.id, RECEPTOR);

            for (const [, , data] of triggerCompartidos.mock.calls) {
                expect(data).not.toHaveProperty("offerDelete");
            }
        });

        it("no registra más pagos que las cuotas que le quedan a la copia", async () => {
            gastosRepository.getByIds.mockResolvedValue([{ ...COPIA, payed_quotas: 2, number_of_quotas: 3 }]);
            movementsRepository.getPendingPaymentsByPurchases.mockResolvedValue([PEND, { ...PEND, id: 52 }]);

            await service.cerrarCompartido(COPIA.id, RECEPTOR);

            expect(movementsRepository.confirmPendingPayments).toHaveBeenCalledWith([PEND.id, 52]);
            expect(movementsRepository.createGastoLogs.mock.calls[0][0]).toHaveLength(1);
        });

        it.each(["PENDING_APPROVAL", "REJECTED"])("da de baja la copia todavía sin aceptar (%s)", async (sibling_status) => {
            gastosRepository.getSharedStates.mockResolvedValue([
                { purchase_id: COPIA.id, gasto_name: "Heladera", was_shared: true, sibling_id: 20, sibling_status, counterparty_user_id: EMISOR },
            ]);

            await service.cerrarCompartido(COPIA.id, RECEPTOR);

            expect(gastosRepository.deleteMany).toHaveBeenCalledWith([20]);
            expect(movementsRepository.createGastoLogs).toHaveBeenCalledWith([{ gastoId: 20, movementType: "DELETE" }]);
            expect(movementsRepository.confirmPendingPayments).not.toHaveBeenCalled();
            expect(triggerCompartidos).toHaveBeenCalledWith(
                EMISOR,
                PusherEvent.COMPARTIDO_DESVINCULADO,
                expect.objectContaining({ gastoId: 20, confirmedPayments: 0 }),
            );
        });

        it("no hace nada si el gasto no tiene otra parte activa", async () => {
            gastosRepository.getSharedStates.mockResolvedValue([{ purchase_id: COPIA.id, was_shared: true, sibling_id: null }]);

            expect(await service.cerrarCompartido(COPIA.id, RECEPTOR)).toBeNull();
            expect(gastosRepository.lockPurchases).not.toHaveBeenCalled();
            expect(triggerCompartidos).not.toHaveBeenCalled();
        });
    });

    describe("reversión de un pago confirmado", () => {
        it("cualquiera de las dos partes puede pedirla y queda en los dos movimientos", async () => {
            await service.solicitarReversion(50, EMISOR);

            expect(movementsRepository.setReversalRequest).toHaveBeenCalledWith([50, 60], EMISOR);
            expect(movementsRepository.logPaymentEvent).toHaveBeenCalledWith([50, 60], "REVERSAL_REQUESTED", EMISOR);
            expect(triggerCompartidos).toHaveBeenCalledWith(RECEPTOR, PusherEvent.PAGO_REVERSION_SOLICITADA, expect.any(Object));
        });

        it("no se puede pedir dos veces", async () => {
            movementsRepository.getPaymentById.mockResolvedValue([
                { id: 50, purchase_id: 20, movement_type: "PAYMENT", paired_movement_id: 60, reversal_requested_by_user_id: EMISOR },
            ]);

            await expect(service.solicitarReversion(50, EMISOR)).rejects.toMatchObject({ code: ErrorCode.REVERSAL_ALREADY_REQUESTED });
        });

        it("alguien ajeno al gasto no puede pedirla", async () => {
            gastosRepository.getByIdsWithOwner.mockResolvedValue([{ id: 20, owned: false }]);

            await expect(service.solicitarReversion(50, AJENO)).rejects.toMatchObject({ code: ErrorCode.NOT_AUTHORIZED });
        });

        describe("con una solicitud pendiente", () => {
            beforeEach(() => {
                movementsRepository.getPaymentById.mockResolvedValue([
                    { id: 50, purchase_id: 20, movement_type: "PAYMENT", paired_movement_id: 60, reversal_requested_by_user_id: EMISOR },
                ]);
            });

            it("la otra persona la acepta: los dos pagos quedan revertidos y el reembolso en ambos gastos", async () => {
                await service.aceptarReversion(50, RECEPTOR);

                expect(movementsRepository.revertRequestedPayments).toHaveBeenCalledWith([50, 60]);
                expect(movementsRepository.createGastoLogs).toHaveBeenCalledWith([
                    expect.objectContaining({ gastoId: 20, movementType: "REFUND", amount: 100, paymentDate: expect.any(Date) }),
                    expect.objectContaining({ gastoId: 30, movementType: "REFUND", amount: 100, paymentDate: expect.any(Date) }),
                ]);
                expect(triggerCompartidos).toHaveBeenCalledWith(EMISOR, PusherEvent.PAGO_REVERSION_ACEPTADA, expect.any(Object));
            });

            it("la otra persona la rechaza: el pago sigue confirmado", async () => {
                await service.rechazarReversion(50, RECEPTOR);

                expect(movementsRepository.clearReversalRequest).toHaveBeenCalledWith([50, 60]);
                expect(movementsRepository.logPaymentEvent).toHaveBeenCalledWith([50, 60], "REVERSAL_REJECTED", RECEPTOR);
                expect(movementsRepository.revertRequestedPayments).not.toHaveBeenCalled();
                expect(triggerCompartidos).toHaveBeenCalledWith(EMISOR, PusherEvent.PAGO_REVERSION_RECHAZADA, expect.any(Object));
            });

            it("quien la pidió no puede responderla, pero sí cancelarla", async () => {
                await expect(service.aceptarReversion(50, EMISOR)).rejects.toMatchObject({ code: ErrorCode.NOT_AUTHORIZED });

                await service.cancelarReversion(50, EMISOR);

                expect(movementsRepository.clearReversalRequest).toHaveBeenCalledWith([50, 60]);
                expect(movementsRepository.logPaymentEvent).toHaveBeenCalledWith([50, 60], "REVERSAL_CANCELLED", EMISOR);
                expect(triggerCompartidos).toHaveBeenCalledWith(RECEPTOR, PusherEvent.PAGO_REVERSION_CANCELADA, expect.any(Object));
            });

            it("no acepta una solicitud que se canceló mientras esperaba el bloqueo", async () => {
                movementsRepository.getPaymentById
                    .mockResolvedValueOnce([
                        { id: 50, purchase_id: 20, movement_type: "PAYMENT", paired_movement_id: 60, reversal_requested_by_user_id: EMISOR },
                    ])
                    .mockResolvedValueOnce([
                        { id: 50, purchase_id: 20, movement_type: "PAYMENT", paired_movement_id: 60, reversal_requested_by_user_id: null },
                    ]);

                await expect(service.aceptarReversion(50, RECEPTOR)).rejects.toMatchObject({ code: ErrorCode.REVERSAL_NOT_FOUND });

                expect(movementsRepository.revertRequestedPayments).not.toHaveBeenCalled();
            });

            it("no deja historial si la solicitud ya estaba cerrada al escribir", async () => {
                movementsRepository.clearReversalRequest.mockResolvedValue([]);

                await expect(service.rechazarReversion(50, RECEPTOR)).rejects.toMatchObject({ code: ErrorCode.REVERSAL_NOT_FOUND });

                expect(movementsRepository.logPaymentEvent).not.toHaveBeenCalled();
                expect(triggerCompartidos).not.toHaveBeenCalled();
            });

            it("la otra persona no puede cancelarla", async () => {
                await expect(service.cancelarReversion(50, RECEPTOR)).rejects.toMatchObject({ code: ErrorCode.NOT_AUTHORIZED });
            });
        });
    });
});
