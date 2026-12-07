import { handleError, badRequest } from "../utils/errors.js";
import { HttpStatus } from "../utils/http-status.js";
import { parsePageParams } from "../utils/pagination.js";

export class GastosController {

    constructor(gastosService) {
        this.gastosService = gastosService;
    }

    crear = async (req, res) => {
        try {
            const {
                financial_entity_id,
                name,
                amount,
                number_of_quotas,
                currency_type,
                fixed_expense,
                image_url,
                type,
                payed_quotas,
                category_ids,
                payment_entity_id,
                postponed,
                variable_amount,
            } = req.body;
            const { userId } = req.session;

            const amountMissing = amount === undefined || amount === null || amount === "";
            if (!financial_entity_id || !name || amountMissing || !currency_type) {
                return badRequest(res, "Faltan campos obligatorios");
            }

            const inserted = await this.gastosService.crearGasto(
                financial_entity_id,
                name,
                amount,
                number_of_quotas,
                currency_type,
                fixed_expense,
                image_url,
                type,
                userId,
                payed_quotas,
                category_ids,
                payment_entity_id,
                postponed,
                variable_amount,
            );
            res.status(HttpStatus.CREATED).json({
                message: "Gasto creado con éxito",
                data: inserted[0],
            });
        } catch (err) {
            return handleError(res, err);
        }
    };

    getById = async (req, res) => {
        try {
            const { id } = req.params;
            const { userId } = req.session;

            const response = await this.gastosService.getById(id, userId);

            res.json({
                message: "Gasto encontrado",
                data: response
            });
        } catch (err) {
            return handleError(res, err);
        }
    }

    getMovements = async (req, res) => {
        try {
            const { id } = req.params;
            const { userId } = req.session;
            const page = parsePageParams(req.query);
            if (page.error) return badRequest(res, page.error);

            const response = await this.gastosService.getMovements(id, userId, page);

            res.json({
                message: "Historial del gasto",
                data: response
            });
        } catch (err) {
            return handleError(res, err);
        }
    }

    update = async (req, res) => {
        try {
            const { id } = req.params;
            const {
                name, amount, image_url, fixed_expense, variable_amount, type, category_ids, payed_quotas,
                number_of_quotas, currency_type, financial_entity_id,
            } = req.body ?? {};
            const { userId } = req.session;

            const response = await this.gastosService.update(id, userId, {
                name, amount, image_url, fixed_expense, variable_amount, type, category_ids, payed_quotas,
                number_of_quotas, currency_type, financial_entity_id,
            });

            res.json({
                message: "Gasto actualizado",
                data: response
            });
        } catch (err) {
            return handleError(res, err);
        }
    }

    delete = async (req, res) => {
        try {
            const { id } = req.params;
            const { userId } = req.session;
            await this.gastosService.delete(id, userId);

            res.json({
                message: "Gasto eliminado correctamente",
                data: id
            });
        } catch (err) {
            return handleError(res, err);
        }
    }

    restaurar = async (req, res) => {
        try {
            const { id } = req.params;
            const { userId } = req.session;

            const data = await this.gastosService.restaurar(id, userId);

            res.json({
                message: "Gasto restaurado correctamente",
                data
            });
        } catch (err) {
            return handleError(res, err);
        }
    }

    pausar = async (req, res) => {
        try {
            const { id } = req.params;
            const { userId } = req.session;
            const data = await this.gastosService.pausar(id, userId);

            res.json({
                message: data.requested ? "Pedido de pausa enviado" : "Gasto pausado correctamente",
                data,
            });
        } catch (err) {
            return handleError(res, err);
        }
    }

    reanudar = async (req, res) => {
        try {
            const { id } = req.params;
            const { userId } = req.session;
            const data = await this.gastosService.reanudar(id, userId);

            res.json({
                message: data.requested ? "Pedido de reanudación enviado" : "Gasto reanudado correctamente",
                data,
            });
        } catch (err) {
            return handleError(res, err);
        }
    }

    compartir = async (req, res) => {
        try {
            const { id } = req.params;
            const { userId } = req.session;

            const data = await this.gastosService.compartir(id, userId);

            res.json({
                message: "Gasto compartido",
                data
            });
        } catch (err) {
            return handleError(res, err);
        }
    }

    postergar = async (req, res) => {
        try {
            const { id } = req.params;
            const { userId } = req.session;
            const postponed = req.body?.postponed ?? true;

            const data = await this.gastosService.postergarGasto(id, userId, postponed);
            res.json({ message: "Gasto actualizado", data });
        } catch (err) {
            return handleError(res, err);
        }
    }

    favorito = async (req, res) => {
        try {
            const { id } = req.params;
            const { userId } = req.session;
            const favorite = req.body?.favorite ?? true;

            const data = await this.gastosService.marcarFavorito(id, userId, favorite);
            res.json({ message: "Gasto actualizado", data });
        } catch (err) {
            return handleError(res, err);
        }
    }

    settleQuota = async (req, res) => {
        try {
            const { id } = req.params;
            const { userId } = req.session;
            const direct = req.body?.direct === true || req.body?.direct === "true";
            const comment = req.body?.comment;
            const quotas = req.body?.quotas;
            const amount = req.body?.amount;

            const updated = await this.gastosService.settleQuota(id, userId, { direct, comment, quotas, amount });

            res.json({
                message: quotas > 1 ? "Cuotas pagadas con éxito" : "Cuota pagada con éxito",
                data: updated
            });
        } catch (err) {
            return handleError(res, err);
        }
    }

    revertirPago = async (req, res) => {
        try {
            const { id, movementId } = req.params;
            const { userId } = req.session;

            const data = await this.gastosService.revertirPago(id, movementId, userId);
            const messages = {
                revertido: "Pago revertido",
                retirado: "Pago retirado",
                solicitada: "Se pidió la reversión a la otra persona",
            };
            res.json({ message: messages[data.resultado], data });
        } catch (err) {
            return handleError(res, err);
        }
    }

    refundCuota = async (req, res) => {
        try {
            const { id } = req.params;
            const { userId } = req.session;

            const updated = await this.gastosService.refundCuota(id, userId);

            res.json({
                message: "Cuota revertida con éxito",
                data: updated[0]
            });
        } catch (err) {
            return handleError(res, err);
        }
    }

    actualizarCategorias = async (req, res) => {
        try {
            const { id } = req.params;
            const { category_ids } = req.body;
            const { userId } = req.session;

            if (!Array.isArray(category_ids)) {
                return badRequest(res, "Debe enviar 'category_ids' como array");
            }

            const data = await this.gastosService.actualizarCategorias(id, userId, category_ids);
            res.json({ message: "Categorías actualizadas con éxito", data });
        } catch (err) {
            return handleError(res, err);
        }
    }

    settleQuotasLote = async (req, res) => {
        try {
            const { purchase_ids, amounts } = req.body;
            const { userId } = req.session;

            if (!Array.isArray(purchase_ids) || purchase_ids.length === 0) {
                return badRequest(res, "Debe enviar 'purchase_ids' como array no vacío");
            }

            const { updated, failed } = await this.gastosService.settleQuotasLote(purchase_ids, userId, amounts);

            res.json({
                message: "Lote procesado",
                data: {
                    updated,
                    failed
                }
            });
        } catch (err) {
            return handleError(res, err);
        }
    }

}
