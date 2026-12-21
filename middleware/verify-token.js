import jwt from "jsonwebtoken";
import { logRed } from "../utils/logs-custom.js";
import { JWT_SECRET } from "../config/env.js";
import { HttpStatus } from "../utils/http-status.js";
import { handleError } from "../utils/errors.js";
import { matchesSessionId, readSessionCookie } from "../utils/web-session.js";

const rejectToken = (res, message) => res.status(HttpStatus.UNAUTHORIZED).json({ message });

export function createVerifyToken(userRepository) {
  return async function verifyToken(req, res, next) {
    const bearer = req.headers.authorization?.split(" ")[1];
    const token = bearer ?? readSessionCookie(req);

    if (!token) {
      logRed("Token no proporcionado");
      return rejectToken(res, "Token no proporcionado");
    }

    let decoded;
    try {
      decoded = jwt.verify(token, JWT_SECRET, { algorithms: ["HS256"] });
    } catch (err) {
      logRed(`Token inválido: ${err.name}`);
      return rejectToken(res, "Token inválido o vencido");
    }

    if (!bearer && !matchesSessionId(req, decoded.sid)) {
      logRed("La cookie no corresponde a la sesión del pedido");
      return rejectToken(res, "Token inválido o vencido");
    }

    try {
      const [user] = await userRepository.getTokenVersion(decoded.userId);
      if (!user || user.token_version !== decoded.tokenVersion) {
        logRed("Token revocado");
        return rejectToken(res, "Token inválido o vencido");
      }
    } catch (err) {
      return handleError(res, err);
    }

    req.session = decoded;
    return next();
  };
}
