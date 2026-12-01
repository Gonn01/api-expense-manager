import { handleError, badRequest } from "../utils/errors.js";
import { HttpStatus } from "../utils/http_status.js";
import { normalizeMercadoPagoAlias } from "../utils/mercado-pago-alias.js";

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

    crear = async (req, res) => {
        try {
            const { name, email } = req.body;
            const { userId } = req.session;

            if (!name) {
                return badRequest(res, "Falta el campo 'name'");
            }

            if (email != null && typeof email !== "string") {
                return badRequest(res, "El campo 'email' debe ser texto");
            }

            const response = await this.entidadesFinancierasService.crear(name, userId, email?.trim() || null);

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
            const movements = await this.entidadesFinancierasService.obtenerMovements(id);
            response.movements = movements;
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
            const movements = await this.entidadesFinancierasService.obtenerMovements(id);

            res.json({
                message: "Alias de Mercado Pago actualizado con éxito",
                data: { ...entidad, movements }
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
