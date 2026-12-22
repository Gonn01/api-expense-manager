export const LIMITES_GRATIS = Object.freeze({
    entities: 10,
    active_expenses: 50,
    categories: 5,
    linked_people: 6,
    history_months: 3,
});

export function inicioDelHistorial(meses, ahora = new Date()) {
    const desde = new Date(ahora);
    desde.setMonth(desde.getMonth() - meses);
    return desde;
}

export function laterDate(a, b) {
    if (!a) return b;
    if (!b) return a;
    return new Date(a) > new Date(b) ? new Date(a) : new Date(b);
}

export const INVITADOS_POR_MES = 3;

export function progresoDeInvitaciones(efectivas) {
    const siguiente = (Math.floor(efectivas / INVITADOS_POR_MES) + 1) * INVITADOS_POR_MES;
    return {
        effective: efectivas,
        per_reward: INVITADOS_POR_MES,
        next_reward_at: siguiente,
        remaining: siguiente - efectivas,
    };
}

export const mesesPorInvitaciones = (efectivas) => Math.floor(efectivas / INVITADOS_POR_MES);
