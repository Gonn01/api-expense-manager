import { SESSION_DURATION_SECONDS, readSessionId } from "./session-token.js";

export const WEB_CLIENT_HEADER = "x-web-client";
export const SESSION_ID_HEADER = "x-session-id";

const SECURE_COOKIE = "__Host-session";
const LOCAL_COOKIE = "session";

const cookieName = (req) => (req.secure ? SECURE_COOKIE : LOCAL_COOKIE);

const cookieOptions = (req) => ({
    httpOnly: true,
    secure: req.secure,
    sameSite: "strict",
    path: "/",
});

const isWebClient = (req) => req.headers[WEB_CLIENT_HEADER] === "1";

export function readSessionCookie(req) {
    const prefix = `${cookieName(req)}=`;
    const cookie = (req.headers.cookie ?? "")
        .split(";")
        .map((part) => part.trim())
        .find((part) => part.startsWith(prefix));
    return cookie ? cookie.slice(prefix.length) : null;
}

export const matchesSessionId = (req, sessionId) =>
    Boolean(sessionId) && req.headers[SESSION_ID_HEADER] === sessionId;

export function deliverSession(req, res, result) {
    if (!isWebClient(req) || !result?.token) return result;
    const { token, ...rest } = result;
    res.cookie(cookieName(req), token, {
        ...cookieOptions(req),
        maxAge: SESSION_DURATION_SECONDS * 1000,
    });
    return { ...rest, session_id: readSessionId(token) };
}

export function closeWebSession(req, res) {
    const token = readSessionCookie(req);
    if (!token || !matchesSessionId(req, readSessionId(token))) return;
    res.clearCookie(cookieName(req), cookieOptions(req));
}
