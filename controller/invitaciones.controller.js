import { handleError, badRequest } from "../utils/errors.js";
import { getClientIp } from "../utils/client-ip.js";
import { HttpStatus } from "../utils/http-status.js";
import { isValidEmail } from "../utils/normalize-email.js";

export class InvitacionesController {
    constructor(invitacionesService) {
        this.invitacionesService = invitacionesService;
    }

    invitar = async (req, res) => {
        try {
            const { id } = req.params;
            const { userId } = req.session;
            const email = req.body?.email;

            if (!isValidEmail(email)) {
                return badRequest(res, "El campo 'email' debe ser un email válido", { field: "email" });
            }

            const response = await this.invitacionesService.invitar(id, userId, email);

            res.status(HttpStatus.CREATED).json({
                message: "Invitación creada con éxito",
                data: response,
            });
        } catch (err) {
            return handleError(res, err);
        }
    };

    reenviar = async (req, res) => {
        try {
            const { id } = req.params;
            const { userId } = req.session;

            const response = await this.invitacionesService.reenviar(id, userId);

            res.json({
                message: "Invitación renovada con éxito",
                data: response,
            });
        } catch (err) {
            return handleError(res, err);
        }
    };

    cancelar = async (req, res) => {
        try {
            const { id } = req.params;
            const { userId } = req.session;

            await this.invitacionesService.cancelar(id, userId);

            res.json({
                message: "Invitación cancelada con éxito",
                data: null,
            });
        } catch (err) {
            return handleError(res, err);
        }
    };

    verPorToken = async (req, res) => {
        try {
            const { token } = req.params;

            if (!token || token.length > 200) {
                return badRequest(res, "El token de la invitación es inválido");
            }

            const response = await this.invitacionesService.verPorToken(token, { clientIp: getClientIp(req) });

            res.json({
                message: "Invitación obtenida con éxito",
                data: response,
            });
        } catch (err) {
            return handleError(res, err);
        }
    };
}
