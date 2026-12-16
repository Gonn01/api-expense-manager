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
    console.log(`Usuario ${rows[0].id} (${rows[0].email}) ahora tiene el plan ${rows[0].plan}`);
    process.exit(0);
} catch (error) {
    console.error(error.message);
    process.exit(1);
}
