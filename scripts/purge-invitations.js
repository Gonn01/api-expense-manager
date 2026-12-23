import { InvitacionesRepository } from "../repositories/invitaciones.repository.js";

try {
    const eliminadas = await new InvitacionesRepository().purgeExpiredAndCancelled();
    console.log(`Invitaciones vencidas o canceladas eliminadas: ${eliminadas.length}`);
    process.exit(0);
} catch (error) {
    console.error(error.message);
    process.exit(1);
}
