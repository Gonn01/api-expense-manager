import { executeQuery } from "../db.js";
import { InvitationStatus } from "../utils/enums.js";

const PENDING = InvitationStatus.PENDING;

export class InvitacionesRepository {
    async getPendingOfEntity(entityId) {
        return await executeQuery(
            `SELECT id, entity_id, inviter_id, email, expires_at, expires_at > now() AS vigente
             FROM entity_invitations
             WHERE entity_id = $1 AND status = $2
             FOR UPDATE`,
            [entityId, PENDING],
        );
    }

    async findPendingForEmail(inviterId, email, excludeEntityId) {
        return await executeQuery(
            `SELECT ei.id, ei.entity_id
             FROM entity_invitations ei
             JOIN financial_entities fe ON fe.id = ei.entity_id
             WHERE ei.inviter_id = $1
               AND lower(ei.email) = lower($2)
               AND ei.entity_id <> $3
               AND ei.status = $4
               AND ei.expires_at > now()
               AND fe.deleted = false
             LIMIT 1`,
            [inviterId, email, excludeEntityId, PENDING],
        );
    }

    async create({ entityId, inviterId, email, tokenHash, validDays }) {
        return await executeQuery(
            `INSERT INTO entity_invitations (entity_id, inviter_id, email, token_hash, expires_at)
             VALUES ($1, $2, $3, $4, now() + make_interval(days => $5::int))
             RETURNING id, email, expires_at`,
            [entityId, inviterId, email, tokenHash, validDays],
        );
    }

    async renew(entityId, tokenHash, validDays) {
        return await executeQuery(
            `UPDATE entity_invitations
             SET token_hash = $2, expires_at = now() + make_interval(days => $3::int)
             WHERE entity_id = $1 AND status = $4
             RETURNING id, email, expires_at`,
            [entityId, tokenHash, validDays, PENDING],
        );
    }

    async cancelPendingOfEntities(entityIds) {
        if (!entityIds.length) return [];
        const placeholders = entityIds.map((_, i) => `$${i + 3}`).join(", ");
        return await executeQuery(
            `UPDATE entity_invitations
             SET status = $1, email = NULL
             WHERE status = $2 AND entity_id IN (${placeholders})
             RETURNING id, entity_id`,
            [InvitationStatus.CANCELLED, PENDING, ...entityIds],
        );
    }

    async findByTokenHash(tokenHash) {
        return await executeQuery(
            `SELECT ei.id, ei.email, ei.status, ei.expires_at,
                    ei.expires_at <= now() AS expired,
                    fe.deleted AS entity_deleted,
                    u.name AS inviter_name
             FROM entity_invitations ei
             JOIN financial_entities fe ON fe.id = ei.entity_id
             JOIN users u ON u.id = ei.inviter_id
             WHERE ei.token_hash = $1
             LIMIT 1`,
            [tokenHash],
        );
    }

    async listPendingForEmail(email) {
        return await executeQuery(
            `SELECT id, entity_id, inviter_id
             FROM entity_invitations
             WHERE lower(email) = lower($1) AND status = $2 AND expires_at > now()
             ORDER BY id`,
            [email, PENDING],
        );
    }

    async getForUpdate(id) {
        return await executeQuery(
            `SELECT id, entity_id, inviter_id, status, expires_at > now() AS vigente
             FROM entity_invitations
             WHERE id = $1
             FOR UPDATE`,
            [id],
        );
    }

    async markAccepted(id, acceptedUserId) {
        return await executeQuery(
            `UPDATE entity_invitations
             SET status = $3, accepted_user_id = $2, accepted_at = now(), email = NULL
             WHERE id = $1 AND status = $4
             RETURNING id`,
            [id, acceptedUserId, InvitationStatus.ACCEPTED, PENDING],
        );
    }

    async purgeExpiredAndCancelled() {
        return await executeQuery(
            `DELETE FROM entity_invitations
             WHERE status = $1 OR (status = $2 AND expires_at <= now())
             RETURNING id`,
            [InvitationStatus.CANCELLED, PENDING],
        );
    }

    async markCancelled(id) {
        return await executeQuery(
            `UPDATE entity_invitations
             SET status = $2, email = NULL
             WHERE id = $1 AND status = $3
             RETURNING id`,
            [id, InvitationStatus.CANCELLED, PENDING],
        );
    }
}
