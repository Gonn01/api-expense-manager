import { createVerifyToken } from "../middleware/verify-token.js";
import { UserRepository } from "../repositories/user.repository.js";

export function makeVerifyToken() {
    return createVerifyToken(new UserRepository());
}
