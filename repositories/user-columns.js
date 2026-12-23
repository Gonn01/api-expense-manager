export const EFFECTIVE_PLAN_SQL =
    "CASE WHEN plan = 'GRATIS' AND plan_bonus_until > now() THEN 'PAGO'::public.user_plan ELSE plan END";

export const USER_PUBLIC_COLUMNS =
    `id, name, email, avatar, firebase_user_id, preferred_currency, sueldo, sueldo_currency, ${EFFECTIVE_PLAN_SQL} AS plan`;

export const USER_SESSION_COLUMNS = `${USER_PUBLIC_COLUMNS}, token_version`;
