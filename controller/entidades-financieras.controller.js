import { handleError, badRequest } from "../utils/errors.js";
import { HttpStatus } from "../utils/http-status.js";
import { normalizeMercadoPagoAlias } from "../utils/mercado-pago-alias.js";
import { parseEntityExpensesQuery } from "../utils/entity-expenses-query.js";
import { parsePageParams } from "../utils/pagination.js";
import { isValidEmail } from "../utils/normalize-email.js";

const INVALID_EMAIL_MESSAGE = "El campo 'email' debe ser un email válido";
const EMAIL_FIELD = { field: "email" };

export class EntidadesFinancierasController {
    constructor(entidadesFinancierasService) {
        this.entidadesFinancierasService = entidadesFinancierasService;
    }

    listar = async (req, res) => {
        try {
            const { userId } = req.session;

            const response = await this.entidadesFinancierasService.listar(userId);

            res.json({
                message: "Listado de entidades financieras",
                data: response
            });
        } catch (err) {
            return handleError(res, err);
        }
    }

    restaurar = async (req, res) => {
        try {
            const { id } = req.params;
            const { userId } = req.session;

            const response = await this.entidadesFinancierasService.restaurar(id, userId);

            res.json({
                message: "Entidad financiera restaurada con éxito",
                data: response
            });
        } catch (err) {
            return handleError(res, err);
        }
    }

    obtenerPorId = async (req, res) => {
        try {
            const { id } = req.params;
            const { userId } = req.session;

            const response = await this.entidadesFinancierasService.obtenerPorId(id, userId);

            res.json({
                message: "Entidad financiera obtenida con éxito",
                data: response
            });
        } catch (err) {
            return handleError(res, err);
        }
    };

    listarGastos = async (req, res) => {
        try {
            const { id } = req.params;
            const { userId } = req.session;
            const params = parseEntityExpensesQuery(req.query);
            if (params.error) return badRequest(res, params.error);

            const response = await this.entidadesFinancierasService.listarGastos(id, userId, params);

            res.json({
                message: "Gastos de la entidad financiera",
                data: response
            });
        } catch (err) {
            return handleError(res, err);
        }
    };

    listarMovements = async (req, res) => {
        try {
            const { id } = req.params;
            const { userId } = req.session;
            const page = parsePageParams(req.query);
            if (page.error) return badRequest(res, page.error);

            const response = await this.entidadesFinancierasService.listarMovements(id, userId, page);

            res.json({
                message: "Historial de la entidad financiera",
                data: response
            });
        } catch (err) {
            return handleError(res, err);
        }
    };

    crear = async (req, res) => {
        try {
            const { name, email, invitar = false } = req.body;
            const { userId } = req.session;

            if (!name) {
                return badRequest(res, "Falta el campo 'name'");
            }

            if (email != null && typeof email !== "string") {
                return badRequest(res, "El campo 'email' debe ser texto");
            }

            if (email?.trim() && !isValidEmail(email)) {
                return badRequest(res, INVALID_EMAIL_MESSAGE, EMAIL_FIELD);
            }

            if (typeof invitar !== "boolean") {
                return badRequest(res, "El campo 'invitar' debe ser booleano");
            }

            const response = await this.entidadesFinancierasService.crear(name, userId, email?.trim() || null, {
                invitar,
            });

            res.status(HttpStatus.CREATED).json({
                message: "Entidad financiera creada con éxito",
                data: response
            });
        } catch (err) {
            return handleError(res, err);
        }
    }

    actualizar = async (req, res) => {
        try {
            const { id } = req.params;
            const { name } = req.body;
            const { userId } = req.session;

            const response = await this.entidadesFinancierasService.actualizar(id, name, userId);
            res.json({
                message: "Entidad financiera actualizada con éxito",
                data: response
            });
        } catch (err) {
            return handleError(res, err);
        }
    }

    actualizarAliasMercadoPago = async (req, res) => {
        try {
            const { id } = req.params;
            const { userId } = req.session;
            const alias = normalizeMercadoPagoAlias(req.body?.alias);

            if (alias === undefined) {
                return badRequest(res, "El alias debe tener entre 6 y 20 letras, números, puntos o guiones");
            }

            const entidad = await this.entidadesFinancierasService.actualizarAliasMercadoPago(id, alias, userId);

            res.json({
                message: "Alias de Mercado Pago actualizado con éxito",
                data: entidad
            });
        } catch (err) {
            return handleError(res, err);
        }
    }

    favorito = async (req, res) => {
        try {
            const { id } = req.params;
            const { userId } = req.session;
            const favorite = req.body?.favorite ?? true;

            const response = await this.entidadesFinancierasService.marcarFavorito(id, userId, favorite);

            res.json({
                message: "Entidad financiera actualizada con éxito",
                data: response
            });
        } catch (err) {
            return handleError(res, err);
        }
    }

    eliminar = async (req, res) => {
        try {
            const { id } = req.params;
            const { userId } = req.session;

            const response = await this.entidadesFinancierasService.eliminar(id, userId);

            res.json({
                message: "Entidad financiera eliminada con éxito",
                data: response
            });
        } catch (err) {
            return handleError(res, err);
        }
    }

    vincularUsuario = async (req, res) => {
        try {
            const { id } = req.params;
            const { email } = req.body;
            const { userId } = req.session;

            if (!email) {
                return badRequest(res, "Falta el campo 'email'");
            }

            if (!isValidEmail(email)) {
                return badRequest(res, INVALID_EMAIL_MESSAGE, EMAIL_FIELD);
            }

            const response = await this.entidadesFinancierasService.vincularUsuario(id, userId, email);

            res.json({
                message: "Usuario vinculado con éxito",
                data: response
            });
        } catch (err) {
            return handleError(res, err);
        }
    }

    desvincularUsuario = async (req, res) => {
        try {
            const { id } = req.params;
            const { userId } = req.session;

            const response = await this.entidadesFinancierasService.desvincularUsuario(id, userId);

            res.json({
                message: "Usuario desvinculado con éxito",
                data: response
            });
        } catch (err) {
            return handleError(res, err);
        }
    }
}
