export const USER_PUBLIC_COLUMNS =
    'id, name, email, avatar, firebase_user_id, preferred_currency, sueldo, sueldo_currency, plan';

export const USER_SESSION_COLUMNS = `${USER_PUBLIC_COLUMNS}, token_version`;
