import { withTransaction } from "../db.js";
import { AuthRateLimits } from "../utils/auth-rate-limits.js";
import { InvitationStatus, PusherEvent } from "../utils/enums.js";
import { customError, ErrorCode } from "../utils/errors.js";
import {
    INVITATION_VALID_DAYS,
    hashInvitationToken,
    invitationUrl,
    newInvitationToken,
} from "../utils/invitation-token.js";
import { logRed } from "../utils/logs-custom.js";
import { isValidEmail, normalizeEmail } from "../utils/normalize-email.js";
import { triggerCompartidos } from "../utils/pusher.js";

const toPendingInvitation = (row) => ({ email: row.email, expires_at: row.expires_at });

export class InvitacionesService {
    constructor({
        invitacionesRepository,
        entidadesFinancierasRepository,
        authRepository,
        vinculosEntidadService,
        rateLimitService = null,
        planesService = null,
        runInTransaction = withTransaction,
        buildUrl = invitationUrl,
        newToken = newInvitationToken,
    }) {
        this.invitacionesRepository = invitacionesRepository;
        this.entidadesFinancierasRepository = entidadesFinancierasRepository;
        this.authRepository = authRepository;
        this.vinculos = vinculosEntidadService;
        this.rateLimitService = rateLimitService;
        this.planesService = planesService;
        this.tx = runInTransaction;
        this.buildUrl = buildUrl;
        this.newToken = newToken;
    }

    #emitida(row, token) {
        return { pending_invitation: toPendingInvitation(row), invitation_url: this.buildUrl(token) };
    }

    async #consumirCupo(userId) {
        await this.rateLimitService?.consume(AuthRateLimits.invitations(userId));
    }

    async limpiarVencidasYCanceladas() {
        const eliminadas = await this.invitacionesRepository.purgeExpiredAndCancelled();
        return eliminadas.length;
    }

    async #entidadPropia(entityId, userId) {
        const [entidad] = await this.entidadesFinancierasRepository.getById(entityId, userId);
        if (!entidad) throw customError(ErrorCode.ENTITY_NOT_FOUND);
        return entidad;
    }

    async crearParaEntidad(entidad, userId, email, { planVerificado = false } = {}) {
        if (!isValidEmail(email)) throw customError(ErrorCode.VALIDATION_ERROR, { details: { field: "email" } });
        const destino = normalizeEmail(email);
        if (entidad.linked_user_id) throw customError(ErrorCode.ENTITY_ALREADY_HAS_LINK);

        const [registrado] = await this.authRepository.findUserByEmail(destino);
        if (registrado) {
            throw customError(
                Number(registrado.id) === Number(userId)
                    ? ErrorCode.CANNOT_LINK_OWN_ACCOUNT
                    : ErrorCode.INVITED_EMAIL_REGISTERED,
            );
        }

        const [[duplicada], anteriores] = await Promise.all([
            this.invitacionesRepository.findPendingForEmail(userId, destino, entidad.id),
            this.invitacionesRepository.getPendingOfEntity(entidad.id),
        ]);
        if (duplicada) throw customError(ErrorCode.INVITATION_ALREADY_PENDING);

        if (!planVerificado) {
            await this.planesService?.assertPuedeVincular(userId, anteriores.some((a) => a.vigente));
        }
        await this.#consumirCupo(userId);

        if (anteriores.length) await this.invitacionesRepository.cancelPendingOfEntities([entidad.id]);

        const token = this.newToken();
        const [row] = await this.invitacionesRepository.create({
            entityId: entidad.id,
            inviterId: userId,
            email: destino,
            tokenHash: hashInvitationToken(token),
            validDays: INVITATION_VALID_DAYS,
        });
        await this.limpiarVencidasYCanceladas();
        return this.#emitida(row, token);
    }

    async invitar(entityId, userId, email) {
        return this.tx(async () => {
            await this.entidadesFinancierasRepository.lockLinksOf(userId);
            const entidad = await this.#entidadPropia(entityId, userId);
            return this.crearParaEntidad(entidad, userId, email);
        });
    }

    async reenviar(entityId, userId) {
        return this.tx(async () => {
            await this.entidadesFinancierasRepository.lockLinksOf(userId);
            await this.#entidadPropia(entityId, userId);
            const [pendiente] = await this.invitacionesRepository.getPendingOfEntity(entityId);
            if (!pendiente) throw customError(ErrorCode.INVITATION_NOT_FOUND);

            if (!pendiente.vigente) await this.planesService?.assertPuedeVincular(userId);
            await this.#consumirCupo(userId);

            const token = this.newToken();
            const [row] = await this.invitacionesRepository.renew(
                entityId,
                hashInvitationToken(token),
                INVITATION_VALID_DAYS,
            );
            await this.limpiarVencidasYCanceladas();
            return this.#emitida(row, token);
        });
    }

    async cancelar(entityId, userId) {
        return this.tx(async () => {
            await this.#entidadPropia(entityId, userId);
            const canceladas = await this.invitacionesRepository.cancelPendingOfEntities([entityId]);
            if (!canceladas.length) throw customError(ErrorCode.INVITATION_NOT_FOUND);
            return null;
        });
    }

    async cancelarDeEntidades(entityIds) {
        return this.invitacionesRepository.cancelPendingOfEntities(entityIds);
    }

    async verPorToken(token, { clientIp } = {}) {
        await this.rateLimitService?.consume(AuthRateLimits.invitationLookup(clientIp));
        const [invitacion] = await this.invitacionesRepository.findByTokenHash(hashInvitationToken(token));
        if (!invitacion || invitacion.status !== InvitationStatus.PENDING || invitacion.entity_deleted) {
            throw customError(ErrorCode.INVITATION_NOT_FOUND);
        }
        if (invitacion.expired) throw customError(ErrorCode.INVITATION_EXPIRED);

        return {
            email: invitacion.email,
            inviter_name: invitacion.inviter_name ?? null,
            expires_at: invitacion.expires_at,
        };
    }

    async #limpiarSinFallar() {
        try {
            await this.limpiarVencidasYCanceladas();
        } catch (err) {
            logRed(`[invitaciones] no se pudieron limpiar las invitaciones vencidas: ${err.message}`);
        }
    }

    async activarPendientes(user) {
        await this.#limpiarSinFallar();
        try {
            if (!user?.email) return [];
            const pendientes = await this.invitacionesRepository.listPendingForEmail(user.email);
            const aceptadas = [];
            for (const pendiente of pendientes) {
                try {
                    if (await this.#activar(pendiente, user)) aceptadas.push(pendiente.id);
                } catch (err) {
                    logRed(`[invitaciones] no se pudo activar la invitación ${pendiente.id}: ${err.message}`);
                }
            }
            return aceptadas;
        } catch (err) {
            logRed(`[invitaciones] no se pudieron activar las invitaciones de ${user?.id}: ${err.message}`);
            return [];
        }
    }

    async #activar(pendiente, user) {
        return this.tx(async () => {
            const inviterId = pendiente.inviter_id;
            await this.entidadesFinancierasRepository.lockLinksOf(inviterId);
            const [invitacion] = await this.invitacionesRepository.getForUpdate(pendiente.id);
            if (!invitacion || invitacion.status !== InvitationStatus.PENDING || !invitacion.vigente) return false;

            const [entidad] = await this.entidadesFinancierasRepository.getById(invitacion.entity_id, inviterId);
            const vinculable = Boolean(entidad) && !entidad.linked_user_id && Number(inviterId) !== Number(user.id);
            const yaVinculado =
                vinculable && (await this.entidadesFinancierasRepository.findByLinkedUser(inviterId, user.id)).length > 0;

            if (!vinculable || yaVinculado) {
                await this.invitacionesRepository.markCancelled(invitacion.id);
                return false;
            }

            await this.vinculos.aplicar(entidad, inviterId, user);
            await this.invitacionesRepository.markAccepted(invitacion.id, user.id);
            const premio = await this.planesService?.premiarInvitaciones(inviterId);
            await triggerCompartidos(inviterId, PusherEvent.INVITACION_ACEPTADA, {
                actorId: user.id,
                actorName: user.name ?? null,
                entityId: entidad.id,
            });
            if (premio) await triggerCompartidos(inviterId, PusherEvent.PLAN_PREMIO_GANADO, { months: premio.months });
            return true;
        });
    }
}
