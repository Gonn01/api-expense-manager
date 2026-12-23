export function normalizeEmail(email) {
    return String(email).trim().toLowerCase();
}

const GMAIL_DOMAINS = new Set(["gmail.com", "googlemail.com"]);

export function referralEmailKey(email) {
    const normalized = normalizeEmail(email);
    const at = normalized.lastIndexOf("@");
    if (at < 0) return normalized;
    const local = normalized.slice(0, at).split("+")[0];
    const domain = normalized.slice(at + 1);
    if (GMAIL_DOMAINS.has(domain)) return `${local.replaceAll(".", "")}@gmail.com`;
    return `${local}@${domain}`;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidEmail(email) {
    return typeof email === "string" && email.trim().length <= 254 && EMAIL_PATTERN.test(email.trim());
}
