import { Plan } from "../utils/enums.js";
import { customError, ErrorCode } from "../utils/errors.js";
import { LIMITES_GRATIS, inicioDelHistorial, mesesPorInvitaciones, progresoDeInvitaciones } from "../utils/planes.js";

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
        const [gratis, usage, estado, efectivas] = await Promise.all([
            this.#esGratis(userId),
            this.planesRepository.getUsage(userId),
            this.planesRepository.getReferralState(userId),
            this.planesRepository.countEffectiveReferrals(userId),
        ]);
        const bonusUntil = estado?.bonus_until ?? null;
        return {
            plan: gratis ? Plan.GRATIS : Plan.PAGO,
            bonus: !gratis && estado?.plan !== Plan.PAGO && bonusUntil !== null,
            limits: gratis ? LIMITES_GRATIS : null,
            usage,
            referrals: {
                ...progresoDeInvitaciones(efectivas),
                bonus_until: bonusUntil,
                banked_months: estado?.banked_months ?? 0,
            },
        };
    }

    async premiarInvitaciones(userId) {
        const estado = await this.planesRepository.getReferralState(userId, { forUpdate: true });
        if (!estado) return null;
        const efectivas = await this.planesRepository.countEffectiveReferrals(userId);
        const meses = mesesPorInvitaciones(efectivas) - estado.months_granted;
        if (meses <= 0) return null;
        const [premio] = await this.planesRepository.grantReferralMonths(userId, meses);
        return {
            months: meses,
            banked: premio?.plan === Plan.PAGO,
            bonus_until: premio?.bonus_until ?? null,
            banked_months: premio?.banked_months ?? 0,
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
