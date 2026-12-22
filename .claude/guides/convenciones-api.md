# Convenciones — API Node (`api-plataformas-desarrollo`)

Reglas para escribir código en la API. El criterio para decidir qué es una inconsistencia, las reglas comunes a los tres proyectos y los valores que tienen que coincidir con los clientes están en `.claude/guides/convenciones.md` del repo de la web (`web-plataformas-de-desarrollo`). El detalle de cada capa, en [arquitectura-api.md](arquitectura-api.md).

## 1. Nombres

| Qué | Forma | Ejemplo |
| --- | --- | --- |
| Archivo | kebab-case | `entidades-financieras.service.js` |
| Ruta | `routes/<recurso>.routes.js` | `gastos.routes.js` |
| Factory | `factories/<recurso>.factory.js`, exporta `make<Algo>()` | `makeGastosController()` |
| Controller | `controller/<recurso>.controller.js`, clase `<Recurso>Controller` | `GastosController` |
| Service | `services/<tema>.service.js`, clase `<Tema>Service` | `PausaGastosService` |
| Repository | `repositories/<recurso>.repository.js`, clase `<Recurso>Repository` | `GastosRepository` |
| Prueba unitaria | `tests/<archivo>.test.js` | `gastos.service.test.js` |
| Prueba de integración | `tests/integration/<flujo>.test.js` | `concurrency.test.js` |
| Migración | `migrations/manual/<AAAA-MM-DD>_<motivo>.sql` | `2026-12-06_financial_entities_user_idx.sql` |
| Códigos de error | `ErrorCode.X`, en inglés, en mayúsculas con guion bajo | `ErrorCode.EXPENSE_NOT_FOUND` |
| Enums de dominio | `Object.freeze` en `utils/enums.js` | `MovementType.PAYMENT` |

La carpeta de controllers se llama `controller/`, en singular.

## 2. Ubicación

| Qué | Dónde |
| --- | --- |
| Verbos HTTP | `routes/` |
| Armado de dependencias | `factories/` (no hay contenedor de DI) |
| Lectura de `req`, validación de forma y respuesta | `controller/` |
| Reglas de negocio | `services/` |
| SQL | `repositories/` |
| Helper puro que usa un service | `utils/`, con un nombre de su tema (`gasto-input.js`) |
| Helper que necesita un repository | `utils/`, recibe el repository por parámetro (`createPushSender(userRepository)`) y lo arma una factory |
| Lógica que comparten varios services | otro service con clase, inyectado por constructor |
| Configuración | `config/env.js`, que exporta constantes |

## 3. Capas

- **Controller**: sin reglas de negocio. Toma `userId` de `req.session`, nunca del body. Valida la forma con `badRequest`. Todo `catch` termina en `handleError(res, err)`.
- **Service**: recibe sus dependencias en un objeto por constructor (`new GastosService({ gastosRepository, … })`) y `runInTransaction` (por defecto `withTransaction`). No conoce `req` ni `res`. Verifica que el recurso pertenezca al usuario antes de leerlo o modificarlo. Los métodos internos son privados (`#nombre`).
- **Repository**: SQL crudo con `executeQuery` y parámetros posicionales (`$1`, `$2`…), nunca valores concatenados. Las filas de `users` se leen con `USER_PUBLIC_COLUMNS`, nunca con `SELECT *`. Toda lectura filtra `deleted = false` (salvo el listado de entidades).

## 4. Datos y transacciones

- Toda operación de service con más de una escritura va en `this.tx(async () => { … })`.
- Una operación sobre varias filas usa un método de repository que recibe una lista (`getByIds`, `deleteMany`, `createGastoLogs`), no un bucle de llamadas de una fila.
- Las lecturas independientes van en `Promise.all`: cada consulta es un viaje a la base.
- Los avisos a Pusher dentro de una transacción salen con `afterCommit`; el historial de entidades, con `registrarHistorialEntidad` / `registrarHistorialEntidades` (`utils/historial-entidad.js`), que lo escriben en orden después del COMMIT. No se usan savepoints.
- Orden de bloqueo: primero la sesión de pago y después los gastos.
- Un cambio de esquema es un `.sql` en `migrations/manual/`, que se ejecuta antes de desplegar el código que lo usa y se suma a `PENDING_MIGRATIONS` (`tests/integration/support/global-setup.js`) hasta regenerar `schema.sql`.
- Toda tabla nueva con datos de un usuario se suma a `UserRepository.deleteAccountData`.

## 5. Errores y respuestas

- Éxito: `{ data: … }`. Error: `{ error, code, details? }`.
- Los services lanzan `customError(ErrorCode.X)`, nunca `throw new Error("texto")`.
- Los códigos se comparan contra `ErrorCode.X`, nunca contra el texto, también en los tests.
- Un código nuevo va en el `CATALOG` de `utils/errors.js` y en los catálogos de los dos clientes.
- 401 solo para un token ausente, inválido, vencido o revocado; 403 (`NOT_AUTHORIZED`) para un usuario sin permiso sobre el recurso.
- Las listas que crecen sin límite se paginan por cursor con `utils/pagination.js`, nunca por offset.

## 6. Estilo

- ESM con extensión `.js` en todos los imports.
- 4 espacios y comillas dobles.
- Mensajes, términos del dominio y descripciones de los tests en español. Los códigos de error, en inglés.
- Los logs pasan por `utils/logs-custom.js` (`logRed`, `logYellow`…), que escribe también en producción. `console` directo solo en `scripts/` y los tests.
- Nombres de eventos de Pusher desde `PusherEvent` (`utils/enums.js`), nunca como texto suelto.
- Los módulos importan las constantes de `config/env.js`; solo `scripts/` y los tests escriben `process.env`.

## 7. Pruebas

- `npm test`: unitarias, sin base. Los tests de controller simulan el service; los de service simulan los repositories y pasan `runInTransaction: (fn) => fn()`.
- Toda ruta protegida nueva se agrega a `PROTECTED_ROUTES` (`tests/routes.authorization.test.js`).
- `npm run test:integration`: flujos por HTTP con un Postgres local temporal.
- Un bug conocido y abierto se documenta con `it.fails` y el nombre `BUG CONOCIDO`.

## 8. Prohibido

- Comentarios en el código (salvo directivas de herramientas).
- SQL fuera de `repositories/`.
- Reglas de negocio en un controller.
- Tomar el usuario del body.
- Leer `process.env` fuera de `config/env.js`, `scripts/` y los tests.
- `console` fuera de `utils/logs-custom.js`, `scripts/` y los tests.
- Cambiar el contrato de un endpoint sin actualizar los dos clientes y la colección de Postman del repo de la web.

## 9. Antes de dar un cambio por terminado

```
npx eslint .
npm test
npm run test:integration
```

Y además: los clientes actualizados si cambió el contrato, la colección de Postman y la documentación (`.claude/guides/documentacion.md` del repo de la web).
