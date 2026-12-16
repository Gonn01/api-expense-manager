import { withTransaction } from "../db.js";

export class CategoriasService {
    constructor({ categoriasRepository, planesService = null, runInTransaction = withTransaction }) {
        this.categoriasRepository = categoriasRepository;
        this.planesService = planesService;
        this.tx = runInTransaction;
    }

    async listar(userId) {
        return await this.categoriasRepository.listar(userId);
    }

    async crear(name, color, userId) {
        return this.tx(async () => {
            await this.planesService?.assertPuedeCrearCategoria(userId);
            const [row] = await this.categoriasRepository.create(name, color, userId);
            return row;
        });
    }
}
