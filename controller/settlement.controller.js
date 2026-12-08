import { handleError, badRequest } from "../utils/errors.js";
import { HttpStatus } from "../utils/http-status.js";
import { parsePageParams } from "../utils/pagination.js";

export class SettlementController {
    constructor(settlementService) {
        this.settlementService = settlementService;
    }

    getSession = async (req, res) => {
        try {
            const { userId } = req.session;
            const data = await this.settlementService.getSession(userId);
            res.json({ message: "Sesión de pago", data });
        } catch (err) {
            return handleError(res, err);
        }
    };

    startSession = async (req, res) => {
        try {
            const { userId } = req.session;
            const data = await this.settlementService.startSession(userId);
            res.status(data.alreadyOpen ? HttpStatus.OK : HttpStatus.CREATED).json({
                message: data.alreadyOpen ? "Ya había una sesión abierta" : "Sesión de pago iniciada",
                data,
            });
        } catch (err) {
            return handleError(res, err);
        }
    };

    setItems = async (req, res) => {
        try {
            const { userId } = req.session;
            const { purchase_id, purchase_ids, checked, amount } = req.body;

            if (typeof checked !== "boolean") {
                return badRequest(res, "Debe enviar 'checked' (boolean)");
            }

            let data;
            if (Array.isArray(purchase_ids)) {
                data = await this.settlementService.setItemsBulk(userId, purchase_ids, checked);
            } else if (purchase_id !== undefined && purchase_id !== null) {
                data = await this.settlementService.setItem(userId, Number(purchase_id), checked, amount);
            } else {
                return badRequest(res, "Debe enviar 'purchase_id' o 'purchase_ids'");
            }

            res.json({ message: "Sesión actualizada", data });
        } catch (err) {
            return handleError(res, err);
        }
    };

    setPartial = async (req, res) => {
        try {
            const { userId } = req.session;
            const { entity_id, currency, amount, name } = req.body ?? {};
            if (entity_id === undefined || currency === undefined) {
                return badRequest(res, "Debe enviar 'entity_id' y 'currency'");
            }
            const data = await this.settlementService.setPartial(userId, { entity_id, currency, amount, name });
            res.json({ message: "Pago parcial actualizado", data });
        } catch (err) {
            return handleError(res, err);
        }
    };

    finishSession = async (req, res) => {
        try {
            const { userId } = req.session;
            const snapshot = await this.settlementService.finishSession(userId);
            res.json({ message: "Sesión de pago terminada", data: snapshot });
        } catch (err) {
            return handleError(res, err);
        }
    };

    discardSession = async (req, res) => {
        try {
            const { userId } = req.session;
            const data = await this.settlementService.discardSession(userId);
            res.json({ message: "Sesión descartada", data });
        } catch (err) {
            return handleError(res, err);
        }
    };

    listSnapshots = async (req, res) => {
        try {
            const { userId } = req.session;
            const page = parsePageParams(req.query);
            if (page.error) return badRequest(res, page.error);
            const data = await this.settlementService.listSnapshots(userId, page);
            res.json({ message: "Snapshots de sesiones de pago", data });
        } catch (err) {
            return handleError(res, err);
        }
    };

    getChartHistory = async (req, res) => {
        try {
            const { userId } = req.session;
            const { limit, before, entity_id: entityId } = req.query;
            const isPositiveInt = (value) => value === undefined || /^\d+$/.test(String(value));
            if (!isPositiveInt(limit) || !isPositiveInt(before) || !isPositiveInt(entityId)) {
                return badRequest(res, "limit, before y entity_id deben ser enteros positivos");
            }
            const data = await this.settlementService.getChartHistory(userId, {
                limit: limit === undefined ? undefined : Number(limit),
                before: before === undefined ? null : Number(before),
                entityId: entityId === undefined ? null : Number(entityId),
            });
            res.json({ message: "Historial para gráficos", data });
        } catch (err) {
            return handleError(res, err);
        }
    };

    getSnapshot = async (req, res) => {
        try {
            const { userId } = req.session;
            const { id } = req.params;
            const data = await this.settlementService.getSnapshot(userId, Number(id));
            res.json({ message: "Snapshot de sesión de pago", data });
        } catch (err) {
            return handleError(res, err);
        }
    };
}
