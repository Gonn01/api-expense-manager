import { createHash, randomBytes } from "node:crypto";
import { WEB_APP_URL } from "../config/env.js";

export const INVITATION_TOKEN_BYTES = 32;
export const INVITATION_VALID_DAYS = 90;

export const newInvitationToken = () => randomBytes(INVITATION_TOKEN_BYTES).toString("base64url");

export const hashInvitationToken = (token) => createHash("sha256").update(String(token)).digest("hex");

export const invitationUrl = (token, baseUrl = WEB_APP_URL) => `${baseUrl}/invitacion/${token}`;
