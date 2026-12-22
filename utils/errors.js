import { logRed } from "./logs-custom.js";
import { HttpStatus } from "./http-status.js";

export class CustomError extends Error {
    constructor(code, { status = HttpStatus.BAD_REQUEST, message, details } = {}) {
        super(message ?? code);
        this.name = "CustomError";
        this.code = code;
        this.status = status;
        this.details = details;
        this.expected = true;
    }
}

const CATALOG = Object.freeze({
    VALIDATION_ERROR: { status: HttpStatus.BAD_REQUEST, message: "Datos inválidos" },

    EXPENSE_NOT_FOUND: { status: HttpStatus.NOT_FOUND, message: "Gasto no encontrado" },
    EXPENSE_POSTPONED: { status: HttpStatus.CONFLICT, message: "El gasto está postergado para esta sesión: quitale la postergación para marcarlo." },
    PAID_EXPENSE_NOT_POSTPONABLE: { status: HttpStatus.CONFLICT, message: "Un gasto con todas sus cuotas pagas no se puede postergar." },
    EXPENSE_NOT_PENDING_APPROVAL: { status: HttpStatus.BAD_REQUEST, message: "El gasto no está pendiente de aprobación" },
    NO_LINKED_SHARED_EXPENSE: { status: HttpStatus.BAD_REQUEST, message: "No hay gasto compartido asociado" },
    SHARED_EXPENSE_NOT_REJECTED: { status: HttpStatus.BAD_REQUEST, message: "El gasto compartido no está rechazado" },
    SHARED_EXPENSE_UNLINKED: { status: HttpStatus.CONFLICT, message: "La entidad ya no está vinculada a esa persona: no se puede reintentar, solo descartar." },
    SHARED_EXPENSE_NOT_RESTORABLE: { status: HttpStatus.CONFLICT, message: "Un gasto compartido eliminado no se puede restaurar." },
    SHARED_EXPENSE_NOT_PAUSABLE: { status: HttpStatus.CONFLICT, message: "Un gasto compartido que la otra persona todavía no aceptó no se puede pausar." },
    EXPENSE_PAYMENTS_IN_PROGRESS: { status: HttpStatus.CONFLICT, message: "Hay pagos o reversiones esperando confirmación: resolvelos antes de pausar el gasto." },
    PAID_EXPENSE_NOT_PAUSABLE: { status: HttpStatus.CONFLICT, message: "Un gasto con todas sus cuotas pagas no se puede pausar." },
    EXPENSE_PAUSED: { status: HttpStatus.NOT_FOUND, message: "El gasto está pausado: reanudalo desde Pausados, en el detalle de la entidad." },
    PAUSED_EXPENSE_NOT_RESTORABLE: { status: HttpStatus.CONFLICT, message: "El gasto está pausado: reanudalo en lugar de restaurarlo." },
    EXPENSE_NOT_PAUSED: { status: HttpStatus.CONFLICT, message: "El gasto no está pausado." },
    EXPENSE_NOT_SHAREABLE: { status: HttpStatus.CONFLICT, message: "Este gasto no se puede compartir: tiene que estar activo, en una entidad vinculada y no haber sido compartido antes." },
    EXPENSE_NOT_ACTIVE: { status: HttpStatus.CONFLICT, message: "El gasto no está activo: la otra persona lo rechazó." },
    EXPENSE_ALREADY_PAID: { status: HttpStatus.CONFLICT, message: "El gasto ya tiene todas sus cuotas pagas" },
    NO_QUOTAS_TO_REVERT: { status: HttpStatus.BAD_REQUEST, message: "No hay cuotas pagadas para revertir" },
    INVALID_ID_LIST: { status: HttpStatus.BAD_REQUEST, message: "La lista de IDs de compra es inválida." },
    EXPENSE_ENTITY_NOT_EDITABLE: { status: HttpStatus.CONFLICT, message: "Este gasto no se puede mover a esa entidad." },
    EXPENSE_FIELD_NOT_EDITABLE: { status: HttpStatus.CONFLICT, message: "Ese dato del gasto no se puede cambiar." },
    VARIABLE_AMOUNT_REQUIRED: { status: HttpStatus.BAD_REQUEST, message: "Es un gasto de monto variable: escribí cuánto pagaste." },

    ENTITY_NOT_FOUND: { status: HttpStatus.NOT_FOUND, message: "Entidad no encontrada" },
    FINANCIAL_ENTITY_NOT_FOUND: { status: HttpStatus.NOT_FOUND, message: "Entidad financiera no encontrada o eliminada" },
    PAYMENT_ENTITY_NOT_FOUND: { status: HttpStatus.NOT_FOUND, message: "Entidad de pago no encontrada o eliminada" },
    ENTITY_NOT_FOUND_OR_NOT_OWNED: { status: HttpStatus.BAD_REQUEST, message: "Entidad no encontrada o no pertenece al usuario" },
    ENTITY_ALREADY_EXISTS: { status: HttpStatus.BAD_REQUEST, message: "Ya existe esta entidad" },
    ENTITY_OR_NAME_REQUIRED: { status: HttpStatus.BAD_REQUEST, message: "Debe seleccionar una entidad o proporcionar un nombre para crear una nueva" },
    CANNOT_LINK_OWN_ACCOUNT: { status: HttpStatus.BAD_REQUEST, message: "No podés vincular tu propia cuenta" },
    ENTITY_ALREADY_LINKED: { status: HttpStatus.BAD_REQUEST, message: "Ya tenés una entidad vinculada a ese usuario" },
    ENTITY_ALREADY_HAS_LINK: { status: HttpStatus.CONFLICT, message: "Esta entidad ya está vinculada a una persona. Desvinculala para invitar a otra." },

    INVITATION_NOT_FOUND: { status: HttpStatus.NOT_FOUND, message: "La invitación no existe o ya no está disponible" },
    INVITATION_EXPIRED: { status: HttpStatus.GONE, message: "La invitación venció. Pedile a quien te invitó que te mande un link nuevo." },
    INVITATION_ALREADY_PENDING: { status: HttpStatus.CONFLICT, message: "Ya tenés una invitación pendiente para ese email en otra entidad" },
    INVITED_EMAIL_REGISTERED: { status: HttpStatus.CONFLICT, message: "Ese email ya tiene una cuenta: vinculá la entidad directamente" },

    USER_NOT_FOUND: { status: HttpStatus.NOT_FOUND, message: "Usuario no encontrado" },
    USER_EMAIL_NOT_FOUND: { status: HttpStatus.NOT_FOUND, message: "No existe un usuario registrado con ese email" },
    INVALID_CREDENTIALS: { status: HttpStatus.UNAUTHORIZED, message: "Credenciales incorrectas" },
    EMAIL_ALREADY_REGISTERED: { status: HttpStatus.CONFLICT, message: "El email ya existe" },
    EMAIL_REGISTERED_WITH_GOOGLE: { status: HttpStatus.CONFLICT, message: "Este email ya tiene una cuenta con Google. Entrá con Google y definí tu contraseña en Configuración." },
    INVALID_GOOGLE_TOKEN: { status: HttpStatus.BAD_REQUEST, message: "No se pudo validar el inicio de sesión con Google." },
    GOOGLE_EMAIL_NOT_VERIFIED: { status: HttpStatus.FORBIDDEN, message: "Tu cuenta de Google no tiene un email verificado." },
    GOOGLE_NOT_CONFIGURED: { status: HttpStatus.SERVICE_UNAVAILABLE, message: "El inicio de sesión con Google no está configurado." },
    LINK_REQUIRES_PASSWORD: { status: HttpStatus.CONFLICT, message: "Ya tenés una cuenta con este email. Ingresá tu contraseña para vincular Google." },
    INCORRECT_PASSWORD: { status: HttpStatus.BAD_REQUEST, message: "La contraseña es incorrecta." },
    REAUTHENTICATION_REQUIRED: { status: HttpStatus.BAD_REQUEST, message: "Volvé a iniciar sesión con Google para confirmar que sos vos." },
    EMAIL_NOT_VERIFIED: { status: HttpStatus.FORBIDDEN, message: "Todavía no verificaste tu email. Abrí el enlace que te mandamos o pedí uno nuevo." },
    AUTH_EMAIL_NOT_CONFIGURED: { status: HttpStatus.SERVICE_UNAVAILABLE, message: "La verificación de email y la recuperación de contraseña no están configuradas." },
    TOO_MANY_ATTEMPTS: { status: 429, message: "Demasiados intentos. Esperá unos minutos y volvé a probar." },

    NOT_AUTHORIZED: { status: HttpStatus.FORBIDDEN, message: "No autorizado" },
    PENDING_PAYMENT_NOT_FOUND: { status: HttpStatus.NOT_FOUND, message: "Pago pendiente no encontrado" },
    PAYMENT_NOT_FOUND: { status: HttpStatus.NOT_FOUND, message: "Pago no encontrado" },
    PAYMENT_REGISTERED_BY_OTHER: { status: HttpStatus.CONFLICT, message: "Este pago lo registró la otra persona: confirmalo o rechazalo desde Compartidos." },
    EXPENSE_QUOTAS_COVERED: { status: HttpStatus.CONFLICT, message: "Las cuotas que quedan ya tienen pagos esperando confirmación." },
    REVERSAL_ALREADY_REQUESTED: { status: HttpStatus.CONFLICT, message: "Ya hay una solicitud de reversión pendiente para este pago." },
    REVERSAL_NOT_FOUND: { status: HttpStatus.NOT_FOUND, message: "No hay una solicitud de reversión pendiente para este pago." },
    EDIT_REQUEST_NOT_FOUND: { status: HttpStatus.NOT_FOUND, message: "No hay una solicitud de edición pendiente." },
    EDIT_ALREADY_REQUESTED: { status: HttpStatus.CONFLICT, message: "Este gasto ya tiene una solicitud de edición pendiente." },
    EDIT_WITHOUT_CHANGES: { status: HttpStatus.BAD_REQUEST, message: "La solicitud no cambia ningún dato del gasto." },

    SETTLEMENT_REQUIRED: { status: HttpStatus.CONFLICT, message: 'Iniciá una sesión de pago para registrar pagos.' },
    NO_OPEN_SESSION: { status: HttpStatus.BAD_REQUEST, message: "No hay una sesión de pago abierta" },
    SETTLEMENT_EMPTY: { status: HttpStatus.CONFLICT, message: "Marcá al menos un gasto para terminar la sesión de pago, o descartala." },
    SNAPSHOT_NOT_FOUND: { status: HttpStatus.NOT_FOUND, message: "Snapshot no encontrado" },
    PARTIAL_PAYMENT_NOTHING_TO_PAY: { status: HttpStatus.CONFLICT, message: "Esa entidad no tiene gastos para pagar en esa moneda." },
    PARTIAL_PAYMENT_NOT_LESS: { status: HttpStatus.BAD_REQUEST, message: "Lo pagado tiene que ser menor que el total marcado de la entidad: si pagaste todo, no es un pago parcial." },
    PARTIAL_PAYMENT_SHARED: { status: HttpStatus.CONFLICT, message: "El pago parcial no está disponible en una entidad vinculada ni con gastos compartidos marcados." },

    PLAN_ENTITY_LIMIT: { status: HttpStatus.FORBIDDEN, message: "El plan Gratis permite hasta 10 entidades. Pasate al plan Pago para crear más." },
    PLAN_EXPENSE_LIMIT: { status: HttpStatus.FORBIDDEN, message: "El plan Gratis permite hasta 50 gastos activos. Finalizá o eliminá alguno, o pasate al plan Pago." },
    PLAN_CATEGORY_LIMIT: { status: HttpStatus.FORBIDDEN, message: "El plan Gratis permite hasta 5 categorías propias. Pasate al plan Pago para crear más." },
    PLAN_LINK_LIMIT: { status: HttpStatus.FORBIDDEN, message: "El plan Gratis permite compartir con hasta 6 personas. Pasate al plan Pago para vincular más." },
    PLAN_NOTIFICATIONS_NOT_INCLUDED: { status: HttpStatus.FORBIDDEN, message: "Las notificaciones son parte del plan Pago." },
    PLAN_HISTORY_LIMIT: { status: HttpStatus.FORBIDDEN, message: "El plan Gratis muestra los cierres de los últimos 3 meses. Pasate al plan Pago para ver todo el historial." },

    NOTIFICATION_NOT_FOUND: { status: HttpStatus.NOT_FOUND, message: "Notificación no encontrada" },
    NOTIFICATION_WITHOUT_ACTION: { status: HttpStatus.CONFLICT, message: "Esta notificación no tiene nada para responder." },

    PUSH_NOT_CONFIGURED:{ status: HttpStatus.SERVICE_UNAVAILABLE, message: "Las notificaciones push no están configuradas." },
});

export const ErrorCode = Object.freeze(
    Object.fromEntries(Object.keys(CATALOG).map((k) => [k, k])),
);

export function customError(code, overrides = {}) {
    const base = CATALOG[code] ?? { status: HttpStatus.INTERNAL_SERVER_ERROR };
    return new CustomError(code, { ...base, ...overrides });
}

export function badRequest(res, message, details) {
    return res.status(HttpStatus.BAD_REQUEST).json({
        error: message,
        code: ErrorCode.VALIDATION_ERROR,
        ...(details ? { details } : {}),
    });
}

export function handleError(res, err) {
    if (err instanceof CustomError) {
        return res.status(err.status).json({
            error: err.message,
            code: err.code,
            ...(err.details ? { details: err.details } : {}),
        });
    }
    logRed(err);
    return res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({ error: "Error en el servidor" });
}

export function errorMiddleware(err, req, res, next) {
    if (res.headersSent) return next(err);
    return handleError(res, err);
}
