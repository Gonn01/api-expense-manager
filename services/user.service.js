import bcrypt from "bcrypt";
import { afterCommit, withTransaction } from "../db.js";
import { AuthRateLimits } from "../utils/auth-rate-limits.js";
import { MovementType } from "../utils/enums.js";
import { customError, ErrorCode } from "../utils/errors.js";
import { verifyFirebaseIdToken } from "../utils/firebase-token.js";
import { normalizeEmail } from "../utils/normalize-email.js";
import { signSessionToken } from "../utils/session-token.js";
import { generatePushToken, isPushConfigured, removePushUser } from "../utils/push-notifications.js";
import { authorizePusherChannel, userChannel } from "../utils/pusher.js";
import { detalleDesvinculacion } from "../utils/entidad-desvinculacion.js";
import { REAUTH_MAX_AGE_SECONDS } from "../utils/reauthentication.js";

export class UserService {
    constructor({
        userRepository,
        rateLimitService,
        authorizeChannel = authorizePusherChannel,
        identity = null,
        entidadesService = null,
        movementsRepository = null,
        planesService = null,
        verifyIdToken = verifyFirebaseIdToken,
        removePushDevices = removePushUser,
        runInTransaction = withTransaction,
        now = () => Date.now(),
    }) {
        this.userRepository = userRepository;
        this.rateLimitService = rateLimitService;
        this.authorizeChannel = authorizeChannel;
        this.identity = identity;
        this.entidadesService = entidadesService;
        this.movementsRepository = movementsRepository;
        this.planesService = planesService;
        this.verifyIdToken = verifyIdToken;
        this.removePushDevices = removePushDevices;
        this.tx = runInTransaction;
        this.now = now;
    }

    get #usesFirebase() {
        return Boolean(this.identity?.isConfigured);
    }

    async updatePreferredCurrency(userId, preferredCurrency) {
        const rows = await this.userRepository.updatePreferredCurrency(
            userId,
            preferredCurrency
        );

        if (rows.length === 0) {
            throw customError(ErrorCode.USER_NOT_FOUND);
        }

        return rows[0];
    }

    async updateSueldo(userId, sueldo, sueldoCurrency) {
        const rows = await this.userRepository.updateSueldo(userId, sueldo, sueldoCurrency);

        if (rows.length === 0) {
            throw customError(ErrorCode.USER_NOT_FOUND);
        }

        return rows[0];
    }

    async clearSueldo(userId) {
        const rows = await this.userRepository.clearSueldo(userId);

        if (rows.length === 0) {
            throw customError(ErrorCode.USER_NOT_FOUND);
        }

        return rows[0];
    }

    async #passwordInfo(userId) {
        const rows = await this.userRepository.getPasswordInfo(userId);

        if (rows.length === 0) {
            throw customError(ErrorCode.USER_NOT_FOUND);
        }

        return rows[0];
    }

    async #firebaseHasPassword(info) {
        if (!this.#usesFirebase) return false;
        return this.identity.hasPasswordProvider({ uid: info.firebase_user_id, email: info.email });
    }

    async getPlan(userId) {
        return this.planesService.resumen(userId);
    }

    async getPasswordStatus(userId) {
        const info = await this.#passwordInfo(userId);
        const hasPassword = Boolean(info.password) || (await this.#firebaseHasPassword(info));
        return { has_password: hasPassword };
    }

    async #checkCurrentPassword(userId, info, currentPassword) {
        const firebaseHasPassword = await this.#firebaseHasPassword(info);
        if (!firebaseHasPassword && !info.password) return;

        const rules = AuthRateLimits.password(userId);
        await this.rateLimitService.consume(rules);
        const provided = typeof currentPassword === "string" && currentPassword.length > 0;
        const matches = !provided
            ? false
            : firebaseHasPassword
              ? Boolean(await this.identity.signInWithPassword(info.email, currentPassword))
              : await bcrypt.compare(currentPassword, info.password);
        if (!matches) {
            throw customError(ErrorCode.INCORRECT_PASSWORD);
        }
        await this.rateLimitService.reset(rules);
    }

    async updatePassword(userId, currentPassword, newPassword) {
        const info = await this.#passwordInfo(userId);
        await this.#checkCurrentPassword(userId, info, currentPassword);

        const [updated] = this.#usesFirebase
            ? await this.userRepository.moveToFirebasePassword(
                  userId,
                  await this.identity.setPassword({
                      uid: info.firebase_user_id,
                      email: info.email,
                      name: info.name,
                      password: newPassword,
                  }),
              )
            : await this.userRepository.updatePassword(userId, await bcrypt.hash(newPassword, 12));
        if (!updated) throw customError(ErrorCode.USER_NOT_FOUND);
        return { has_password: true, token: signSessionToken(updated) };
    }

    async revokeSessions(userId) {
        const rows = await this.userRepository.revokeSessions(userId);
        if (rows.length === 0) throw customError(ErrorCode.USER_NOT_FOUND);
        return { revoked: true };
    }

    async #confirmGoogleIdentity(info, idToken) {
        if (typeof idToken !== "string" || !idToken) {
            throw customError(ErrorCode.REAUTHENTICATION_REQUIRED);
        }
        const identity = await this.verifyIdToken(idToken);
        const sameAccount = info.firebase_user_id
            ? identity.firebaseId === info.firebase_user_id
            : identity.emailVerified && normalizeEmail(identity.email) === normalizeEmail(info.email);
        const ageSeconds = this.now() / 1000 - Number(identity.authTime);
        const recent = Number.isFinite(ageSeconds) && ageSeconds <= REAUTH_MAX_AGE_SECONDS;
        if (!sameAccount || !recent) {
            throw customError(ErrorCode.REAUTHENTICATION_REQUIRED);
        }
    }

    async #confirmIdentity(userId, info, { password, idToken }) {
        const hasPassword = Boolean(info.password) || (await this.#firebaseHasPassword(info));
        if (hasPassword) {
            await this.#checkCurrentPassword(userId, info, password);
            return;
        }
        await this.#confirmGoogleIdentity(info, idToken);
    }

    async #unshareWithOthers(userId) {
        const ajenos = await this.userRepository.detachSharesWithOthers(userId);
        await this.movementsRepository.createGastoLogs(
            ajenos.map((g) => ({ gastoId: g.id, movementType: MovementType.UNSHARED })),
        );
    }

    async #unlinkFromOthers(account) {
        const entidades = await this.userRepository.unlinkFromOthers(account.id);
        const detalle = detalleDesvinculacion({ linked_user_name: account.name, linked_user_email: account.email });
        await this.movementsRepository.createEntidadLogs(
            entidades
                .filter((e) => !e.deleted)
                .map((entidad) => ({ entidadId: entidad.id, movementType: MovementType.UNLINK, detail: detalle })),
        );
    }

    async deleteAccount(userId, credentials = {}) {
        const info = await this.#passwordInfo(userId);
        await this.#confirmIdentity(userId, info, credentials);

        await this.tx(async () => {
            const [account] = await this.userRepository.lockForDeletion(userId);
            if (!account) throw customError(ErrorCode.USER_NOT_FOUND);

            const entidades = await this.userRepository.getActiveEntityIds(userId);
            await this.entidadesService.eliminarVarias(
                entidades.map((entidad) => entidad.id),
                userId,
            );
            await this.#unshareWithOthers(userId);
            await this.#unlinkFromOthers(account);
            await this.userRepository.deleteAccountData(userId);

            if (this.#usesFirebase) {
                await this.identity.deleteUser({ uid: account.firebase_user_id, email: account.email });
            }
            afterCommit(() => this.removePushDevices(userId));
        });

        return { deleted: true };
    }

    getPushToken(userId, requestedUserId) {
        if (String(requestedUserId) !== String(userId)) {
            throw customError(ErrorCode.NOT_AUTHORIZED);
        }
        if (!isPushConfigured()) {
            throw customError(ErrorCode.PUSH_NOT_CONFIGURED);
        }
        return generatePushToken(userId);
    }

    authorizeRealtimeChannel(userId, socketId, channelName) {
        if (channelName !== userChannel(userId)) {
            throw customError(ErrorCode.NOT_AUTHORIZED);
        }
        return this.authorizeChannel(socketId, channelName);
    }

    async updatePushLanguage(userId, language) {
        const rows = await this.userRepository.updatePushLanguage(userId, language);

        if (rows.length === 0) {
            throw customError(ErrorCode.USER_NOT_FOUND);
        }

        return rows[0];
    }
}
