const DEVELOPMENT_WEB_APP_URL = "http://localhost:5173";

export function resolveWebAppUrl(value, nodeEnv) {
    const url = value?.trim();
    if (!url && nodeEnv === "production") {
        throw new Error(
            "Falta la variable de entorno WEB_APP_URL: en producción es obligatoria porque arma el link de las invitaciones (<WEB_APP_URL>/invitacion/<token>).",
        );
    }
    return (url || DEVELOPMENT_WEB_APP_URL).replace(/\/+$/, "");
}
