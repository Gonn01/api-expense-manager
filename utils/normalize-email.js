export function normalizeEmail(email) {
    return String(email).trim().toLowerCase();
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidEmail(email) {
    return typeof email === "string" && email.trim().length <= 254 && EMAIL_PATTERN.test(email.trim());
}
