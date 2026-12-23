import { PlanesRepository } from "../repositories/planes.repository.js";
import { Plan } from "../utils/enums.js";

const [email, plan] = process.argv.slice(2);
const planes = Object.values(Plan);

if (!email || !planes.includes(plan)) {
    console.error(`Uso: npm run plan:set -- <email> <${planes.join("|")}>`);
    process.exit(1);
}

try {
    const rows = await new PlanesRepository().setPlanByEmail(email, plan);
    if (!rows.length) {
        console.error(`No existe un usuario con el email ${email}`);
        process.exit(1);
    }
    const [usuario] = rows;
    console.log(`Usuario ${usuario.id} (${usuario.email}) ahora tiene el plan ${usuario.plan}`);
    if (usuario.activated_months > 0) {
        console.log(
            `Se activaron ${usuario.activated_months === 1 ? "1 mes guardado" : `${usuario.activated_months} meses guardados`} de plan pago por invitaciones: lo usa hasta el ${new Date(usuario.bonus_until).toISOString()}`,
        );
    }
    process.exit(0);
} catch (error) {
    console.error(error.message);
    process.exit(1);
}
