import { createHash, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { WEB_PROXY_SECRET } from "../config/env.js";

export const PROXY_SECRET_HEADER = "x-web-proxy-secret";
export const PROXY_CLIENT_IP_HEADER = "x-web-client-ip";

const digest = (value) => createHash("sha256").update(value).digest();

const comesFromWebProxy = (req) => {
    const received = req.headers?.[PROXY_SECRET_HEADER];
    return Boolean(WEB_PROXY_SECRET && received) && timingSafeEqual(digest(received), digest(WEB_PROXY_SECRET));
};

export function getClientIp(req) {
    const forwarded = req.headers?.[PROXY_CLIENT_IP_HEADER];
    return comesFromWebProxy(req) && isIP(forwarded) ? forwarded : req.ip;
}
