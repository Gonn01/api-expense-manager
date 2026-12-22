import { MovementType, PusherEvent } from "../utils/enums.js";
import { logRed } from "../utils/logs-custom.js";
import { triggerCompartidos } from "../utils/pusher.js";
import { registrarHistorialEntidad } from "../utils/historial-entidad.js";

export class VinculosEntidadService {
    constructor({ entidadesFinancierasRepository, gastosRepository, movementsRepository }) {
        this.entidadesFinancierasRepository = entidadesFinancierasRepository;
        this.gastosRepository = gastosRepository;
        this.movementsRepository = movementsRepository;
    }

    async avisar(event, destinatarioId, actorId) {
        try {
            const [[actor], [entidadPropia]] = await Promise.all([
                this.gastosRepository.getUserName(actorId),
                this.entidadesFinancierasRepository.findByLinkedUser(destinatarioId, actorId),
            ]);
            await triggerCompartidos(destinatarioId, event, {
                actorId,
                actorName: actor?.name ?? null,
                entityId: entidadPropia?.id ?? null,
            });
        } catch (err) {
            logRed(`[notificaciones] no se pudo avisar ${event}: ${err.message}`);
        }
    }

    async aplicar(entidad, userId, linkedUser) {
        const entityId = entidad.id;
        const updated = await this.entidadesFinancierasRepository.vincularUsuario(entityId, userId, linkedUser.id);

        const quien = linkedUser.email ? `${linkedUser.name} (${linkedUser.email})` : linkedUser.name;
        await registrarHistorialEntidad(this.movementsRepository, entityId, MovementType.LINK, `Vinculada a ${quien}`);

        const anterior = entidad.linked_user_id;
        if (anterior && String(anterior) !== String(linkedUser.id)) {
            await this.avisar(PusherEvent.ENTIDAD_DESVINCULADA, anterior, userId);
        }
        await this.avisar(PusherEvent.ENTIDAD_VINCULADA, linkedUser.id, userId);

        return { ...updated[0], linked_user_name: linkedUser.name, linked_user_email: linkedUser.email };
    }
}
