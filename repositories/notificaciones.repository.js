import { executeQuery } from "../db.js";
import { PusherEvent } from "../utils/enums.js";

export class NotificacionesRepository {
    async create(userId, event, data) {
        return await executeQuery(
            `INSERT INTO notifications (user_id, event, data)
             VALUES ($1, $2, $3::text::jsonb)
             RETURNING id`,
            [userId, event, JSON.stringify(data)],
        );
    }

    async getGastoContext(gastoId, userId) {
        return await executeQuery(
            `SELECT p.name, owner.name AS owner_name,
                    (SELECT own.id
                     FROM purchases own
                     LEFT JOIN financial_entities own_fe ON own_fe.id = own.financial_entity_id
                     WHERE own.deleted = false
                       AND (own.id = COALESCE(p.shared_from_id, p.id)
                            OR own.shared_from_id = COALESCE(p.shared_from_id, p.id))
                       AND (own_fe.user_id = $2::bigint
                            OR (own.shared_from_id IS NOT NULL AND own.receiver_user_id = $2::bigint))
                     LIMIT 1) AS own_gasto_id
             FROM purchases p
             LEFT JOIN financial_entities fe ON fe.id = p.financial_entity_id
             LEFT JOIN users owner ON owner.id = fe.user_id
             WHERE p.id = $1
             LIMIT 1`,
            [gastoId, userId],
        );
    }

    async listar(userId, limit, beforeId = null) {
        return await executeQuery(
            `SELECT id, event, data, read_at, created_at
             FROM notifications
             WHERE user_id = $1 AND ($2::bigint IS NULL OR id < $2::bigint)
             ORDER BY id DESC
             LIMIT $3`,
            [userId, beforeId, limit],
        );
    }

    async listarBajasPorResponder(userId) {
        return await executeQuery(
            `SELECT n.id, n.event, n.created_at,
                    n.data->>'actorName' AS actor_name,
                    COALESCE((n.data->>'confirmedPayments')::int, 0) AS confirmed_payments,
                    p.id AS gasto_id, p.name AS gasto_name, p.type,
                    fe.id AS entity_id, fe.name AS entity_name
             FROM notifications n
             LEFT JOIN purchases p
                    ON n.event = $2
                   AND p.id = (n.data->>'ownGastoId')::bigint
                   AND p.deleted = false
             JOIN financial_entities fe
                    ON fe.id = CASE WHEN n.event = $3 THEN (n.data->>'entityId')::bigint
                                    ELSE p.financial_entity_id END
                   AND fe.user_id = n.user_id
                   AND fe.deleted = false
             WHERE n.user_id = $1
               AND n.event IN ($2, $3)
               AND n.data->>'offerDelete' = 'true'
               AND n.data->>'deleteAnswer' IS NULL
               AND NOT (
                   n.event = $3
                   AND EXISTS (
                       SELECT 1 FROM financial_entities nueva
                       WHERE nueva.user_id = (n.data->>'actorId')::bigint
                         AND nueva.linked_user_id = n.user_id
                         AND nueva.deleted = false
                   )
               )
             ORDER BY n.id DESC`,
            [userId, PusherEvent.COMPARTIDO_DESVINCULADO, PusherEvent.ENTIDAD_ELIMINADA],
        );
    }

    async contarNoLeidas(userId) {
        const [row] = await executeQuery(
            `SELECT count(*)::int AS total
             FROM notifications
             WHERE user_id = $1 AND read_at IS NULL`,
            [userId],
        );
        return row.total;
    }

    async marcarLeida(id, userId) {
        return await executeQuery(
            `UPDATE notifications
             SET read_at = NOW()
             WHERE id = $1 AND user_id = $2 AND read_at IS NULL
             RETURNING id`,
            [id, userId],
        );
    }

    async getForUpdate(id, userId) {
        return await executeQuery(
            `SELECT id, event, data, read_at, created_at
             FROM notifications
             WHERE id = $1 AND user_id = $2
             FOR UPDATE`,
            [id, userId],
        );
    }

    async guardarRespuestaEliminacion(id, userId, answer) {
        return await executeQuery(
            `UPDATE notifications
             SET data = data || jsonb_build_object('deleteAnswer', $3::text),
                 read_at = COALESCE(read_at, NOW())
             WHERE id = $1 AND user_id = $2
             RETURNING id, event, data, read_at, created_at`,
            [id, userId, answer],
        );
    }

    async marcarTodasLeidas(userId) {
        return await executeQuery(
            `UPDATE notifications
             SET read_at = NOW()
             WHERE user_id = $1 AND read_at IS NULL
             RETURNING id`,
            [userId],
        );
    }
}
