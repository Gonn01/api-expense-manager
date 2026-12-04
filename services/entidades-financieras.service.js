import { MovementType, PusherEvent, EntityExpenseState } from "../utils/enums.js";
import { customError, ErrorCode } from "../utils/errors.js";
import { logRed } from "../utils/logs_custom.js";
import { triggerCompartidos } from "../utils/pusher.js";
import { withTransaction, bestEffort } from "../db.js";
import { pageSize, takePage } from "../utils/pagination.js";

const toStateCounts = (rows = []) => {
  const counts = Object.fromEntries(Object.values(EntityExpenseState).map((estado) => [estado, 0]));
  for (const row of rows) {
    if (row.estado in counts) counts[row.estado] = Number(row.count);
  }
  return counts;
};

const toFacets = (rows = []) => {
  const facets = { total: 0, fixed: 0, variable: 0, currencies: {} };
  for (const row of rows) {
    const count = Number(row.count);
    facets.total += count;
    facets[row.fixed_expense ? "fixed" : "variable"] += count;
    facets.currencies[row.currency] = (facets.currencies[row.currency] ?? 0) + count;
  }
  return facets;
};

export const detalleDesvinculacion =({ linked_user_name: name, linked_user_email: email }) =>
  `Desvinculada de ${name && email ? `${name} (${email})` : (name ?? email ?? "un usuario")}`;

export class EntidadesFinancierasService {
  constructor({
    entidadesFinancierasRepository,
    gastosRepository,
    movementsRepository,
    authRepository,
    settlementRepository = null,
    pagosCompartidosService = null,
    runInTransaction = withTransaction,
  }) {
    this.settlementRepository = settlementRepository;
    this.pagosCompartidosService = pagosCompartidosService;
    this.entidadesFinancierasRepository = entidadesFinancierasRepository;
    this.gastosRepository = gastosRepository;
    this.movementsRepository = movementsRepository;
    this.authRepository = authRepository;
    this.tx = runInTransaction;
  }

  async #log(entidadId, type, detail = null) {
    if (!entidadId) return;
    try {
      await bestEffort(() => this.movementsRepository.createEntidadLog(entidadId, type, detail));
    } catch (err) {
      logRed(`[historial entidad ${entidadId}] no se pudo registrar ${type}: ${err.message}`);
    }
  }

  async #avisarVinculo(event, destinatarioId, actorId) {
    try {
      await bestEffort(async () => {
        const [[actor], [entidadPropia]] = await Promise.all([
          this.gastosRepository.getUserName(actorId),
          this.entidadesFinancierasRepository.findByLinkedUser(destinatarioId, actorId),
        ]);
        await triggerCompartidos(destinatarioId, event, {
          actorId,
          actorName: actor?.name ?? null,
          entityId: entidadPropia?.id ?? null,
        });
      });
    } catch (err) {
      logRed(`[notificaciones] no se pudo avisar ${event}: ${err.message}`);
    }
  }

  async #avisarBaja(entidad, cierres, actorId) {
    const vinculado = entidad.linked_user_id;
    if (!vinculado) return;
    const confirmedPayments = cierres
      .filter((c) => String(c.counterpartyUserId) === String(vinculado))
      .reduce((total, c) => total + (c.confirmedPayments ?? 0), 0);
    try {
      await bestEffort(async () => {
        const [[actor], [entidadPropia]] = await Promise.all([
          this.gastosRepository.getUserName(actorId),
          this.entidadesFinancierasRepository.findByLinkedUser(vinculado, actorId),
        ]);
        await triggerCompartidos(vinculado, PusherEvent.ENTIDAD_ELIMINADA, {
          actorId,
          actorName: actor?.name ?? null,
          entityId: entidadPropia?.id ?? null,
          entityName: entidadPropia?.name ?? null,
          confirmedPayments,
          ...(entidadPropia ? { offerDelete: true } : {}),
        });
      });
    } catch (err) {
      logRed(`[notificaciones] no se pudo avisar la baja de la entidad ${entidad.id}: ${err.message}`);
    }
  }

  async listar(userId) {
    return await this.entidadesFinancierasRepository.listar(userId);
  }

  async restaurar(id, userId) {
    return this.tx(async () => {
      const rows = await this.entidadesFinancierasRepository.restaurar(id, userId);
      if (!rows.length) throw customError(ErrorCode.ENTIDAD_NOT_FOUND);

      const restored = await this.gastosRepository.restoreByEntidad(id);
      const restoredIds = restored.map((g) => g.id);
      const pares = await this.gastosRepository.detachShares(restoredIds);
      const desvinculados = [...new Set(pares.flatMap((p) => [String(p.copy_id), String(p.original_id)]))];
      const vigentes = desvinculados.length ? await this.gastosRepository.getByIds(desvinculados) : [];
      await this.movementsRepository.createGastoLogs([
        ...restoredIds.map((gastoId) => ({ gastoId, movementType: MovementType.RESTORE })),
        ...restored
          .filter((g) => g.was_postponed)
          .map((g) => ({ gastoId: g.id, movementType: MovementType.UNPOSTPONED })),
        ...vigentes.map((g) => ({ gastoId: g.id, movementType: MovementType.UNSHARED, createdByUserId: userId })),
      ]);
      await this.movementsRepository.createEntidadLog(id, MovementType.ENTITY_RESTORED);

      return rows;
    });
  }

  async obtenerPorId(id, userId) {
    const entidad = await this.entidadesFinancierasRepository.getById(id, userId);

    if (!entidad.length) throw customError(ErrorCode.ENTIDAD_NOT_FOUND);

    const entity = entidad[0];
    const [gastosPendientes, counts] = await Promise.all([
      this.gastosRepository.getPendingByEntidad(id),
      this.gastosRepository.countEntityExpenses(id),
    ]);

    return {
      id: entity.id,
      name: entity.name,
      created_at: entity.created_at,
      is_favorite: entity.is_favorite,
      mercado_pago_alias: entity.mercado_pago_alias ?? null,
      linked_user_id: entity.linked_user_id,
      linked_user_name: entity.linked_user_name ?? null,
      linked_user_email: entity.linked_user_email ?? null,
      gastos_pendientes: gastosPendientes,
      pending_count: gastosPendientes.length,
      counts: toStateCounts(counts),
      fixed_count: counts
        .filter((row) => row.estado !== EntityExpenseState.ELIMINADOS && row.estado !== EntityExpenseState.PAUSADOS)
        .reduce((total, row) => total + Number(row.fixed ?? 0), 0),
    };
  }

  async listarGastos(id, userId, { estado = null, limit = null, after = null, filters = {} }) {
    if (!estado) return this.#primerasPaginas(id, userId, { limit, filters });

    const size = pageSize(limit);
    const firstPage = after == null;
    const [entidad, rows, counts] = await Promise.all([
      this.entidadesFinancierasRepository.getById(id, userId),
      this.gastosRepository.getEntityExpensesPage(id, { estado, filters, after, limit: size + 1 }),
      firstPage ? this.gastosRepository.countEntityExpenses(id, filters) : null,
    ]);
    if (!entidad.length) throw customError(ErrorCode.ENTIDAD_NOT_FOUND);

    const { items, next } = takePage(rows, size);
    return { items, next_after: next, ...(firstPage && { counts: toStateCounts(counts) }) };
  }

  async #primerasPaginas(id, userId, { limit, filters }) {
    const size = pageSize(limit);
    const estados = Object.values(EntityExpenseState);
    const [entidad, counts, facets, ...pages] = await Promise.all([
      this.entidadesFinancierasRepository.getById(id, userId),
      this.gastosRepository.countEntityExpenses(id, filters),
      this.gastosRepository.getEntityExpenseFacets(id),
      ...estados.map((estado) =>
        this.gastosRepository.getEntityExpensesPage(id, { estado, filters, after: null, limit: size + 1 }),
      ),
    ]);
    if (!entidad.length) throw customError(ErrorCode.ENTIDAD_NOT_FOUND);

    const porEstado = Object.fromEntries(
      estados.map((estado, index) => {
        const { items, next } = takePage(pages[index], size);
        return [estado, { items, next_after: next }];
      }),
    );
    return { ...porEstado, counts: toStateCounts(counts), facets: toFacets(facets) };
  }

  async listarMovements(id, userId, { limit = null, before = null, from = null, to = null } = {}) {
    const size = pageSize(limit);
    const [entidad, rows] = await Promise.all([
      this.entidadesFinancierasRepository.getById(id, userId),
      this.movementsRepository.getMovementsByEntidadPage(id, { before, from, to, limit: size + 1 }),
    ]);
    if (!entidad.length) throw customError(ErrorCode.ENTIDAD_NOT_FOUND);

    const { items, next } = takePage(rows, size);
    return { items, next_before: next };
  }

  async crear(name, userId, email = null) {
    return this.tx(async () => {
      const existing = await this.entidadesFinancierasRepository.findByName(userId, name);
      if (existing.length) throw customError(ErrorCode.ENTIDAD_YA_EXISTE);

      let linkedUser = null;
      if (email) {
        await this.entidadesFinancierasRepository.lockLinksOf(userId);
        linkedUser = await this.#usuarioVinculable(userId, email);
      }

      const [row] = await this.entidadesFinancierasRepository.create(name, userId);

      await this.movementsRepository.createEntidadLog(row.id, MovementType.CREATION);

      if (linkedUser) return this.#aplicarVinculo(row, userId, linkedUser);

      return row;
    });
  }

  async actualizar(id, name, userId) {
    const currentRows = await this.entidadesFinancierasRepository.getById(id, userId);
    if (currentRows.length === 0) throw customError(ErrorCode.ENTIDAD_NOT_FOUND);

    const existing = await this.entidadesFinancierasRepository.findByName(userId, name, id);
    if (existing.length) throw customError(ErrorCode.ENTIDAD_YA_EXISTE);

    const oldName = currentRows[0].name;
    const [row] = await this.entidadesFinancierasRepository.update(id, name, userId);

    if (name !== oldName) {
      await this.#log(id, MovementType.EDITED, `Nombre: "${oldName}" → "${name}"`);
    }

    return row;
  }

  async actualizarAliasMercadoPago(id, alias, userId) {
    const [actual] = await this.entidadesFinancierasRepository.getById(id, userId);
    if (!actual) throw customError(ErrorCode.ENTIDAD_NOT_FOUND);

    const anterior = actual.mercado_pago_alias ?? null;
    if (anterior === alias) return actual;

    const [row] = await this.entidadesFinancierasRepository.setMercadoPagoAlias(id, userId, alias);
    await this.#log(
      id,
      MovementType.EDITED,
      `Alias de Mercado Pago: ${anterior ? `"${anterior}"` : "sin alias"} → ${alias ? `"${alias}"` : "sin alias"}`,
    );

    return row;
  }

  async marcarFavorito(id, userId, favorite) {
    const currentRows = await this.entidadesFinancierasRepository.getById(id, userId);
    if (currentRows.length === 0) throw customError(ErrorCode.ENTIDAD_NOT_FOUND);

    const [row] = await this.entidadesFinancierasRepository.setFavorite(id, userId, Boolean(favorite));
    return row;
  }

  async eliminar(id, userId, { avisar = true } = {}) {
    return this.tx(async () => {
      await this.entidadesFinancierasRepository.lockEntities([id], userId);
      const [[entidad], gastos, session] = await Promise.all([
        this.entidadesFinancierasRepository.getById(id, userId),
        this.gastosRepository.getIdsByEntidad(id),
        this.settlementRepository?.getOpenSession(userId) ?? null,
      ]);
      if (!entidad) throw customError(ErrorCode.ENTIDAD_NOT_FOUND);

      const ids = gastos.map((g) => g.id);
      const cierres =
        (await this.pagosCompartidosService?.cerrarCompartidos(ids, userId, { notificar: false })) ?? [];

      const [[deleted]] = await Promise.all([
        this.entidadesFinancierasRepository.delete(id, userId),
        this.gastosRepository.deleteByEntidad(id),
        this.movementsRepository.createGastoLogs(
          ids.map((gastoId) => ({ gastoId, movementType: MovementType.DELETE })),
        ),
        session ? this.settlementRepository.removeItems(session.id, ids) : null,
      ]);

      if (entidad.linked_user_id) {
        await this.movementsRepository.createEntidadLog(
          id,
          MovementType.UNLINK,
          detalleDesvinculacion(entidad),
        );
      }
      await this.movementsRepository.createEntidadLog(id, MovementType.ENTITY_DELETED);
      if (avisar) await this.#avisarBaja(entidad, cierres, userId);

      return { ...deleted, deleted_purchase_ids: ids.map(String) };
    });
  }

  async vincularUsuario(entityId, userId, email) {
    return this.tx(() => this.#vincular(entityId, userId, email));
  }

  async #vincular(entityId, userId, email) {
    await this.entidadesFinancierasRepository.lockLinksOf(userId);
    const entidad = await this.entidadesFinancierasRepository.getById(entityId, userId);
    if (!entidad.length) throw customError(ErrorCode.ENTIDAD_NOT_FOUND);

    const linkedUser = await this.#usuarioVinculable(userId, email);
    return this.#aplicarVinculo(entidad[0], userId, linkedUser);
  }

  async #usuarioVinculable(userId, email) {
    const users = await this.authRepository.findUserByEmail(email);
    if (!users.length) throw customError(ErrorCode.USUARIO_EMAIL_NOT_FOUND);

    const linkedUser = users[0];
    if (Number(linkedUser.id) === Number(userId)) throw customError(ErrorCode.VINCULAR_CUENTA_PROPIA);

    const existing = await this.entidadesFinancierasRepository.findByLinkedUser(userId, linkedUser.id);
    if (existing.length) {
      throw customError(ErrorCode.ENTIDAD_YA_VINCULADA, {
        message: `Ya tenés la entidad "${existing[0].name}" vinculada a ese usuario`,
        details: { entity_name: existing[0].name },
      });
    }

    return linkedUser;
  }

  async #aplicarVinculo(entidad, userId, linkedUser) {
    const entityId = entidad.id;
    const updated = await this.entidadesFinancierasRepository.vincularUsuario(entityId, userId, linkedUser.id);

    const quien = linkedUser.email ? `${linkedUser.name} (${linkedUser.email})` : linkedUser.name;
    await this.#log(entityId, MovementType.LINK, `Vinculada a ${quien}`);

    const anterior = entidad.linked_user_id;
    if (anterior && String(anterior) !== String(linkedUser.id)) {
      await this.#avisarVinculo(PusherEvent.ENTIDAD_DESVINCULADA, anterior, userId);
    }
    await this.#avisarVinculo(PusherEvent.ENTIDAD_VINCULADA, linkedUser.id, userId);

    return { ...updated[0], linked_user_name: linkedUser.name, linked_user_email: linkedUser.email };
  }

  async desvincularUsuario(entityId, userId) {
    const entidad = await this.entidadesFinancierasRepository.getById(entityId, userId);
    if (!entidad.length) throw customError(ErrorCode.ENTIDAD_NOT_FOUND);

    const prev = entidad[0];
    const updated = await this.entidadesFinancierasRepository.desvincularUsuario(entityId, userId);

    if (prev.linked_user_id) {
      await this.#log(entityId, MovementType.UNLINK, detalleDesvinculacion(prev));
      await this.#avisarVinculo(PusherEvent.ENTIDAD_DESVINCULADA, prev.linked_user_id, userId);
    }

    return updated[0];
  }
}
