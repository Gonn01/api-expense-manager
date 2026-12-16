import { Plan } from "../utils/enums.js";
import { customError, ErrorCode } from "../utils/errors.js";
import { LIMITES_GRATIS, inicioDelHistorial } from "../utils/planes.js";

export class PlanesService {
    constructor({ planesRepository }) {
        this.planesRepository = planesRepository;
    }

    async #esGratis(userId, options) {
        const plan = await this.planesRepository.getPlan(userId, options);
        return plan !== Plan.PAGO;
    }

    async #usoSiGratis(userId) {
        if (!(await this.#esGratis(userId, { forUpdate: true }))) return null;
        return this.planesRepository.getUsage(userId);
    }

    async resumen(userId) {
        const [gratis, usage] = await Promise.all([
            this.#esGratis(userId),
            this.planesRepository.getUsage(userId),
        ]);
        return {
            plan: gratis ? Plan.GRATIS : Plan.PAGO,
            limits: gratis ? LIMITES_GRATIS : null,
            usage,
        };
    }

    async #assertBajoElLimite(userId, campo, code) {
        const uso = await this.#usoSiGratis(userId);
        if (uso && uso[campo] >= LIMITES_GRATIS[campo]) {
            throw customError(code, { details: { limit: LIMITES_GRATIS[campo] } });
        }
    }

    async assertPuedeCrearEntidad(userId) {
        await this.#assertBajoElLimite(userId, "entities", ErrorCode.PLAN_ENTITY_LIMIT);
    }

    async assertPuedeCrearGasto(userId) {
        await this.#assertBajoElLimite(userId, "active_expenses", ErrorCode.PLAN_EXPENSE_LIMIT);
    }

    async assertPuedeCrearCategoria(userId) {
        await this.#assertBajoElLimite(userId, "categories", ErrorCode.PLAN_CATEGORY_LIMIT);
    }

    async assertPuedeVincular(userId, entidadYaVinculada = false) {
        if (entidadYaVinculada) return;
        await this.#assertBajoElLimite(userId, "linked_people", ErrorCode.PLAN_LINK_LIMIT);
    }

    async incluyeNotificaciones(userId) {
        return !(await this.#esGratis(userId));
    }

    async assertIncluyeNotificaciones(userId) {
        if (!(await this.incluyeNotificaciones(userId))) throw customError(ErrorCode.PLAN_NOTIFICATIONS_NOT_INCLUDED);
    }

    async inicioDelHistorial(userId, ahora = new Date()) {
        if (!(await this.#esGratis(userId))) return null;
        return inicioDelHistorial(LIMITES_GRATIS.history_months, ahora);
    }
}
