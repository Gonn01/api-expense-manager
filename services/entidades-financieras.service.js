import { MovementType, PusherEvent, EntityExpenseState } from "../utils/enums.js";
import { customError, ErrorCode } from "../utils/errors.js";
import { logRed } from "../utils/logs-custom.js";
import { triggerCompartidos } from "../utils/pusher.js";
import { withTransaction, bestEffort } from "../db.js";
import { pageSize, takePage } from "../utils/pagination.js";
import { detalleDesvinculacion } from "../utils/entidad-desvinculacion.js";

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

export class EntidadesFinancierasService {
  constructor({
    entidadesFinancierasRepository,
    gastosRepository,
    movementsRepository,
    authRepository,
    settlementRepository = null,
    pagosCompartidosService = null,
    planesService = null,
    runInTransaction = withTransaction,
  }) {
    this.planesService = planesService;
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
      if (!rows.length) throw customError(ErrorCode.ENTITY_NOT_FOUND);

      const [mismoNombre] = await this.entidadesFinancierasRepository.findByName(userId, rows[0].name, id);
      if (mismoNombre) {
        throw customError(ErrorCode.ENTITY_ALREADY_EXISTS, {
          message: `Ya tenés una entidad activa llamada "${mismoNombre.name}". Cambiale el nombre para restaurar esta.`,
          details: { entity_name: mismoNombre.name },
        });
      }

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

    if (!entidad.length) throw customError(ErrorCode.ENTITY_NOT_FOUND);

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
    if (!entidad.length) throw customError(ErrorCode.ENTITY_NOT_FOUND);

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
    if (!entidad.length) throw customError(ErrorCode.ENTITY_NOT_FOUND);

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
    if (!entidad.length) throw customError(ErrorCode.ENTITY_NOT_FOUND);

    const { items, next } = takePage(rows, size);
    return { items, next_before: next };
  }

  async crear(name, userId, email = null) {
    return this.tx(async () => {
      const existing = await this.entidadesFinancierasRepository.findByName(userId, name);
      if (existing.length) throw customError(ErrorCode.ENTITY_ALREADY_EXISTS);

      await this.planesService?.assertPuedeCrearEntidad(userId);

      let linkedUser = null;
      if (email) {
        await this.entidadesFinancierasRepository.lockLinksOf(userId);
        await this.planesService?.assertPuedeVincular(userId);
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
    if (currentRows.length === 0) throw customError(ErrorCode.ENTITY_NOT_FOUND);

    const existing = await this.entidadesFinancierasRepository.findByName(userId, name, id);
    if (existing.length) throw customError(ErrorCode.ENTITY_ALREADY_EXISTS);

    const oldName = currentRows[0].name;
    const [row] = await this.entidadesFinancierasRepository.update(id, name, userId);

    if (name !== oldName) {
      await this.#log(id, MovementType.EDITED, `Nombre: "${oldName}" → "${name}"`);
    }

    return row;
  }

  async actualizarAliasMercadoPago(id, alias, userId) {
    const [actual] = await this.entidadesFinancierasRepository.getById(id, userId);
    if (!actual) throw customError(ErrorCode.ENTITY_NOT_FOUND);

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
    if (currentRows.length === 0) throw customError(ErrorCode.ENTITY_NOT_FOUND);

    const [row] = await this.entidadesFinancierasRepository.setFavorite(id, userId, Boolean(favorite));
    return row;
  }

  async eliminar(id, userId, { avisar = true } = {}) {
    const [eliminada] = await this.eliminarVarias([id], userId, { avisar });
    if (!eliminada) throw customError(ErrorCode.ENTITY_NOT_FOUND);
    return eliminada;
  }

  async eliminarVarias(ids, userId, { avisar = true } = {}) {
    if (!ids.length) return [];
    return this.tx(async () => {
      await this.entidadesFinancierasRepository.lockEntities(ids, userId);
      const [entidades, gastos, session] = await Promise.all([
        this.entidadesFinancierasRepository.getByIds(ids, userId),
        this.gastosRepository.getIdsByEntidades(ids),
        this.settlementRepository?.getOpenSession(userId) ?? null,
      ]);
      if (!entidades.length) return [];

      const entidadIds = entidades.map((e) => e.id);
      const gastosDe = (entidadId) =>
        gastos.filter((g) => String(g.financial_entity_id) === String(entidadId)).map((g) => g.id);
      const gastoIds = entidadIds.flatMap(gastosDe);
      const cierres =
        (await this.pagosCompartidosService?.cerrarCompartidos(gastoIds, userId, { notificar: false })) ?? [];

      const [deleted] = await Promise.all([
        this.entidadesFinancierasRepository.deleteMany(entidadIds, userId),
        this.gastosRepository.deleteByEntidades(entidadIds),
        this.movementsRepository.createGastoLogs(
          gastoIds.map((gastoId) => ({ gastoId, movementType: MovementType.DELETE })),
        ),
        session ? this.settlementRepository.removeItems(session.id, gastoIds) : null,
      ]);

      await this.movementsRepository.createEntidadLogs(
        entidades.flatMap((entidad) => [
          ...(entidad.linked_user_id
            ? [{ entidadId: entidad.id, movementType: MovementType.UNLINK, detail: detalleDesvinculacion(entidad) }]
            : []),
          { entidadId: entidad.id, movementType: MovementType.ENTITY_DELETED },
        ]),
      );

      if (avisar) {
        for (const entidad of entidades) {
          const propios = new Set(gastosDe(entidad.id).map(String));
          await this.#avisarBaja(
            entidad,
            cierres.filter((c) => propios.has(String(c.purchaseId))),
            userId,
          );
        }
      }

      const borradas = new Map(deleted.map((row) => [String(row.id), row]));
      return entidades
        .filter((entidad) => borradas.has(String(entidad.id)))
        .map((entidad) => ({
          ...borradas.get(String(entidad.id)),
          deleted_purchase_ids: gastosDe(entidad.id).map(String),
        }));
    });
  }

  async vincularUsuario(entityId, userId, email) {
    return this.tx(() => this.#vincular(entityId, userId, email));
  }

  async #vincular(entityId, userId, email) {
    await this.entidadesFinancierasRepository.lockLinksOf(userId);
    const entidad = await this.entidadesFinancierasRepository.getById(entityId, userId);
    if (!entidad.length) throw customError(ErrorCode.ENTITY_NOT_FOUND);

    await this.planesService?.assertPuedeVincular(userId, entidad[0].linked_user_id != null);
    const linkedUser = await this.#usuarioVinculable(userId, email);
    return this.#aplicarVinculo(entidad[0], userId, linkedUser);
  }

  async #usuarioVinculable(userId, email) {
    const users = await this.authRepository.findUserByEmail(email);
    if (!users.length) throw customError(ErrorCode.USER_EMAIL_NOT_FOUND);

    const linkedUser = users[0];
    if (Number(linkedUser.id) === Number(userId)) throw customError(ErrorCode.CANNOT_LINK_OWN_ACCOUNT);

    const existing = await this.entidadesFinancierasRepository.findByLinkedUser(userId, linkedUser.id);
    if (existing.length) {
      throw customError(ErrorCode.ENTITY_ALREADY_LINKED, {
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
    if (!entidad.length) throw customError(ErrorCode.ENTITY_NOT_FOUND);

    const prev = entidad[0];
    const updated = await this.entidadesFinancierasRepository.desvincularUsuario(entityId, userId);

    if (prev.linked_user_id) {
      await this.#log(entityId, MovementType.UNLINK, detalleDesvinculacion(prev));
      await this.#avisarVinculo(PusherEvent.ENTIDAD_DESVINCULADA, prev.linked_user_id, userId);
    }

    return updated[0];
  }
}
