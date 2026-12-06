export const detalleDesvinculacion = ({ linked_user_name: name, linked_user_email: email }) =>
    `Desvinculada de ${name && email ? `${name} (${email})` : (name ?? email ?? "un usuario")}`;
