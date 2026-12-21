import { randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import { JWT_SECRET } from "../config/env.js";

export const SESSION_DURATION_SECONDS = 7 * 24 * 60 * 60;

export const signSessionToken = (user) =>
    jwt.sign(
        { userId: user.id, tokenVersion: user.token_version ?? 0, sid: randomUUID() },
        JWT_SECRET,
        { expiresIn: SESSION_DURATION_SECONDS },
    );

export const readSessionId = (token) => jwt.decode(token)?.sid ?? null;
