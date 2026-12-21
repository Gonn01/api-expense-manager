export function agruparAvisosDePago(avisos) {
    const porUsuario = new Map();
    for (const aviso of avisos) {
        const key = String(aviso.userId);
        if (!porUsuario.has(key)) porUsuario.set(key, []);
        porUsuario.get(key).push(aviso);
    }

    return [...porUsuario.values()].map((grupo) => {
        const [primero] = grupo;
        if (grupo.length === 1) return primero;
        const mismoGasto = grupo.every((aviso) => String(aviso.purchaseId) === String(primero.purchaseId));
        return {
            userId: primero.userId,
            ...(mismoGasto ? { purchaseId: primero.purchaseId } : {}),
            paymentsCount: grupo.length,
        };
    });
}
