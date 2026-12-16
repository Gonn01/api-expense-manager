import { PlanesRepository } from "../repositories/planes.repository.js";
import { PlanesService } from "../services/planes.service.js";

export function makePlanesService() {
    return new PlanesService({ planesRepository: new PlanesRepository() });
}
