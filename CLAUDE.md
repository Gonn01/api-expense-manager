# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project overview

Plain Node.js/Express 5 HTTP API (ESM, `"type": "module"`, no TypeScript) backing a personal-finance/expense-tracking app. It is the shared backend for **two frontend clients**: the React web app (`web-plataformas-de-desarrollo`) and the Flutter app (`app_expense_manager`) — route/response shape changes here are cross-cutting and affect both.

No ORM: database access goes through a hand-rolled `executeQuery` wrapper (`db.js`) around the `postgres` (postgres.js) client, using raw SQL with `$1,$2...` placeholders.

**Transactions**: `db.js` also exposes `withTransaction(fn)`, `afterCommit(fn)` and `afterCommitInOrder(fn)`. The current transaction is carried in an `AsyncLocalStorage`, so `executeQuery` joins it automatically. Every service operation with more than one write runs as `return this.tx(async () => { … })`. Services take `runInTransaction` in their constructor; unit tests pass `(fn) => fn()`. Pusher notifications are deferred until COMMIT, and so is the entity history: it is best-effort, written with `registrarHistorialEntidad`/`registrarHistorialEntidades` (`utils/historial-entidad.js`), which run in order after COMMIT and only log a failure. There are no savepoints: each one costs two extra round trips to the remote database. Independent reads go in `Promise.all`, unless running them together changes which domain error is thrown first. Full rules are in `.claude/guides/arquitectura-api.md` (section 5, "Transacciones").

## Feature parity rule

Any change to the API's behavior (new endpoint, changed response shape, new field, new validation, new error code) affects **both** frontend clients and must be reflected in both: the React web app (`web-plataformas-de-desarrollo`) and the Flutter app (`app_expense_manager`). Those two are meant to mirror each other's features on top of this same API.

**Exception**: this rule is about functional behavior, not UI — the clients' screens differ in size and interaction pattern, so their layouts can legitimately diverge even when the underlying API contract they consume is identical.

When making a contract-changing change here, call out explicitly whether the web and Flutter clients need updating (or already were) to match.

## Documentation update rule

- `.claude/guides/arquitectura-api.md` (this repo) — this API's architecture guide. Read it before changing code here.
- `.claude/guides/convenciones-api.md` (this repo) — this API's coding conventions (naming, placement, layers, style, tests, what is forbidden). The criterion for what counts as an inconsistency, the rules shared by the three projects and the values that must match the clients are in `.claude/guides/convenciones.md` in the web repo.
- `docs/` in the web repo — the functional documentation for the whole system (this API + both clients) lives in the **web repo**, not here: functional requirements, non-functional requirements, use cases and their diagrams.
- The clients' architecture guides are in their own repos: `.claude/guides/arquitectura-web.md` in the web repo and `.claude/guides/arquitectura-flutter.md` in the Flutter repo.

**Every change made in this repo must update, in the same change, whatever it leaves stale** in this repo's architecture guide, in the web repo's `docs/` and in this `CLAUDE.md`. `.claude/guides/documentacion.md` in the web repo has the table of what to update for each kind of change — follow it. Document what the code actually does: a rule this API does not enforce is recorded as a known limitation, not as fulfilled.

**Every time an endpoint is added, removed or changed** (method, path, query params, body, auth or response data its scripts read), update the Postman collection in the same change: `postman/expense-manager.postman_collection.json` in the web repo. It must keep covering every route of this API.

**No absolute paths in documentation**: each team member clones the repos in a different location, so never write machine-specific paths. Use paths relative to the repo root, and refer to another project by its repo name (e.g. `docs/` in the web repo).

At the end of every task, state which documentation files were updated, or say explicitly that none needed updating and why.

## No code comments rule

**Do not write comments in code** — in any of the three projects (this API, the web app, the Flutter app). No `//`, `/* */` or JSDoc `/** */`, not even section markers. Code must explain itself through names and structure; the "why" of a business rule belongs in the web repo's `docs/` or the architecture guide, not in the source. When editing a file that still has a comment, remove it.

Only tool directives are allowed (`eslint-disable*`).

## Commands

```
node --watch index.js       # dev server (no "dev" alias beyond this — see package.json "dev" script)
npm run dev                  # same as above
npm test                     # vitest run
npm run test:watch           # vitest watch mode
npm run test:coverage        # vitest run --coverage
npm run test:integration     # HTTP tests against a temporary local Postgres (needs PostgreSQL 17+ binaries; PG_BIN overrides their folder)
npm run start:local          # API on port 3100 with a temporary local Postgres and no external services
npm run plan:set -- <email> <GRATIS|PAGO>  # switch a user's plan by hand (there is no billing)
npm run invitations:purge    # delete cancelled and expired entity invitations (also done on invite, resend and login)
npm run evidence:load -- <dir>        # local load test, writes carga.json
npm run evidence:resilience -- <dir>  # local failure and backup test, writes recuperacion.json
npx vitest run tests/gastos.controller.test.js              # run a single test file
npx vitest run tests/gastos.controller.test.js -t "<name>"  # run a single test by name
npx eslint .                  # lint (no npm script wraps this; eslint.config.js is flat config)
```

There is no `build` or `start` script; entry point is `index.js` (`node index.js` to run directly). `npm test` runs pure unit tests — no live DB needed: controller tests mock the service layer, `tests/gastos.service.test.js` mocks the repositories to test business rules (ownership, remaining quotas), and `tests/routes.authorization.test.js` mounts the real routes over a mocked DB to check that every protected route rejects invalid tokens (add new routes to its `PROTECTED_ROUTES`). `tests/integration/` creates a throwaway Postgres from `migrations/schema.sql` plus the migrations in `PENDING_MIGRATIONS` (`support/global-setup.js`), refuses non-local connections, fakes Pusher and blanks the Firebase Admin credentials from `.env` (so does `npm run start:local`). After running a migration in production, regenerate `schema.sql` and remove it from that list. `it.fails` tests named `BUG CONOCIDO` document open bugs: when one is fixed, the test fails until it becomes a plain `it`.

## Architecture

Each resource follows the same layered pattern, e.g. for `gastos` (expenses):

```
routes/gastos.routes.js       → wires HTTP verbs to makeGastosController()
factories/gastos.factory.js   → manual DI: builds repository → service → controller
controller/gastos.controller.js → thin HTTP adapter (req/res only, no business logic)
services/gastos.service.js    → business rules; throws customError(ErrorCode.X) on domain errors
repositories/gastos.repository.js → raw SQL via executeQuery from db.js
```

There is no DI container/framework — factories instantiate everything by hand. When adding a resource, replicate this four-file structure rather than deviating from it. File names are kebab-case (`*.routes.js`, `*.factory.js`, `*.service.js`); the controllers folder is `controller/`. Utils that need a repository receive it as a parameter (`createVerifyToken`, `createNotificationRecorder`, `createPushSender`) and a factory builds them. Multi-row operations use list-taking repository methods (`getByIds`, `deleteMany`, `createGastoLogs`, `createEntidadLogs`) instead of looping over single-row calls.

**Routing** (`routes/index.js`, mounted at `/api` in `index.js`): `/api/auth/*`, `/api/health` (DB ping: 200 or 503) and `GET /api/invitaciones/:token` (entity invitation lookup, rate-limited by IP) are public; `verifyToken` middleware gates everything else. Resource groups: `/user`, `/entidades-financieras` (accounts/cards, with the invitations to people without an account under `/:id/invitacion`), `/dashboard`, `/gastos` (expenses — the core resource), `/categorias`, `/notificaciones` (persisted notification feed, with shared-expense actions under `/notificaciones/pendientes`), `/settlement` ("sesión de pago" settlement sessions and their snapshots).

**Auth**: JWT via `middleware/verify-token.js` — verifies the JWT with `JWT_SECRET`. It comes in `Authorization: Bearer <jwt>` (Flutter) or in the `HttpOnly` session cookie (web, `utils/web-session.js`), which is only accepted when `X-Session-Id` equals the token's `sid` (CSRF and stale-tab protection). A request with `X-Web-Client: 1` that issues a token gets it through `deliverSession` as a cookie plus `session_id`, never in the body; any endpoint returning a new session token must use it, and any that ends the session must call `closeWebSession`. The middleware also compares `tokenVersion` with `users.token_version`, sets `req.session` (decoded payload, at least `userId`), 401 if the token is missing, invalid, expired or revoked (the signal both clients use to log the user out). 403 is reserved for an authenticated user without permission on the resource (`NOT_AUTHORIZED`).

**Auth protection**: `AuthRateLimitService` consumes atomic Postgres counters before checking credentials (`utils/auth-rate-limits.js`, table `auth_rate_limits`, hashed keys). Take the caller's IP from `getClientIp(req)` (`utils/client-ip.js`), never from `req.ip`: web requests arrive through Vercel's proxy and carry the real IP next to `WEB_PROXY_SECRET`. Changing or discarding a password and `POST /user/sessions/revoke` increment `token_version`.

**Ownership**: every public `GastosService` method takes `userId` and starts with `#getOwned(id, userId)`, which checks the expense's entity belongs to that user. New operations on a user-owned resource must do the same.

**User columns**: any query that returns `users` rows selects/returns `USER_PUBLIC_COLUMNS` (`repositories/user-columns.js`), never `SELECT *`. The password hash never leaves the API: only `AuthRepository.findUserWithPasswordByEmail` and `UserRepository.getPasswordHash` read it, and their services never return it.

**Account identity**: one account per normalized email (`utils/normalize-email.js`, unique index on `lower(email)`). `POST /auth/firebase-login` takes only an `idToken` verified by `utils/firebase-token.js`; never trust an identity or email sent by a client. Linking Google to an account with a password requires that password or `discardPassword: true`. Registration never modifies an existing account.

**Email and password with Firebase**: when `FirebaseIdentity` (`utils/firebase-identity.js`, built once by `factories/firebase-identity.factory.js`) is configured (`FIREBASE_WEB_API_KEY` plus the service account in `FIREBASE_CLIENT_EMAIL`/`FIREBASE_PRIVATE_KEY`), passwords live in Firebase Auth, not in `users.password`. `AuthService` registers through the Identity Toolkit REST API and sends the verification email, `login` validates against Firebase and rejects an unverified email with `EMAIL_NOT_VERIFIED`, and an account whose bcrypt hash is still in the database moves to Firebase on its first correct login (`#migrateLegacyPassword`, email marked verified, hash set to `NULL`). `POST /auth/resend-verification` and `POST /auth/forgot-password` need Firebase (`AUTH_EMAIL_NOT_CONFIGURED` otherwise); the reset request answers the same whether the account exists or not. `UserService` checks and stores the password in Firebase too. Without that configuration (local stack, tests) everything keeps using bcrypt and there is no verification.

**Account deletion**: `DELETE /user` (`UserService.deleteAccount`) is the only hard delete. It re-checks the identity (password, or a Google ID token of the same account at most 5 minutes old, else `REAUTHENTICATION_REQUIRED`), deletes every active entity in one batch through `EntidadesFinancierasService.eliminarVarias`, unlinks other users' copies and entities, then `UserRepository.deleteAccountData` erases every row of the user, and deletes the Firebase account. Any new table holding a user's data must be added to `deleteAccountData`.

**Error handling**: `utils/errors.js` defines `CustomError`, an `ErrorCode` catalog (single source of truth: code → HTTP status + default Spanish message), and `customError(code, overrides)`. Services throw these instead of `throw new Error(...)`; a single `errorMiddleware` registered last in `index.js` translates them into JSON responses. Add new domain errors to the `CATALOG` rather than hand-rolling ad hoc errors.

**Config**: `config/env.js` loads `.env` via `dotenv` and exports `JWT_SECRET`/`WEB_PROXY_SECRET`/`WEB_APP_URL`/`DATABASE_URL`/`DATABASE_SSL`/`PORT`/`PUSHER_APP_ID`/`PUSHER_KEY`/`PUSHER_SECRET`/`PUSHER_CLUSTER`/`BEAMS_INSTANCE_ID`/`BEAMS_SECRET_KEY`/`FIREBASE_PROJECT_ID`/`FIREBASE_WEB_API_KEY`/`FIREBASE_CLIENT_EMAIL`/`FIREBASE_PRIVATE_KEY` as named constants (`WEB_APP_URL` goes through `utils/web-app-url.js`: it defaults to `http://localhost:5173`, but with `NODE_ENV=production` a missing value throws at startup) — other modules import these constants rather than reading `process.env` directly.

**Pagination**: lists that grow without bound (entity expenses per state, entity history, expense history, settlement snapshots, notifications) are cursor-paginated on a stable order that breaks ties by `id`, never by offset. Use `utils/pagination.js` (`parsePageParams`, `pageSize`: 10 by default, 100 max; `takePage` over `limit + 1` rows) and answer `{ items, next_before | next_after }`. Search, filters and date ranges are applied in SQL (or in the service before cutting the page), never left to the client. The dashboard is deliberately not paginated. Details in `.claude/guides/arquitectura-api.md` (section 3).

**Plans**: `users.plan` is the Postgres enum `user_plan`: `PAGO` (default, no limits) or `GRATIS` (never expires, limited). `PlanesService` (`services/planes.service.js`) enforces the free limits from `utils/planes.js` (`LIMITES_GRATIS`) with 403 `PLAN_*` errors: call its `assert*` methods inside the creating transaction, before locking entities. It is injected (optional) into the entities, expenses, categories, settlement, notifications and user services, and the notification recorder and push sender skip `GRATIS` users (no notifications on the free plan; realtime sync events and pending shared requests are unaffected); `GET /user/plan` returns `{ plan, bonus, limits, usage, referrals }`. **Invitation reward** (RF-PLN-07): every 3 effective invitations (accepted by an account created after the invitation, each person once per inviter, counting its email normalized by `referralEmailKey`: no `+` alias, and no dots for Gmail) give the inviter 1 free month of `PAGO`. `InvitacionesService.#activar` calls `PlanesService.premiarInvitaciones` in the accepting transaction, with the inviter's row locked; a `GRATIS` user gets it in `users.plan_bonus_until`, a `PAGO` user in `plan_bonus_months_banked`, which `plan:set` turns into a date when switching to `GRATIS`. The effective plan (`EFFECTIVE_PLAN_SQL` in `repositories/user-columns.js`) is what `getPlan`, `USER_PUBLIC_COLUMNS` and every plan check use; `users.plan` itself keeps its default `PAGO`. Integration tests create `PAGO` users unless `createUser(name, { plan: "GRATIS" })`. Rules in `docs/requerimientos-funcionales.md` (PLN) in the web repo.

**Notifications**: `triggerCompartidos` (`utils/pusher.js`) also stores every `PusherEvent` for its recipient in `notifications` after COMMIT, except the actor's own action and recipients on the `GRATIS` plan (`utils/notifications.js`).

**Realtime channels**: each user has a private channel, `private-notificaciones-<userId>` (`userChannel` in `utils/pusher.js`). `POST /user/realtime-auth` signs only the channel of the session user. `utils/realtime-payload.js` publishes only IDs; names stay in the stored notification.

**Push**: `triggerCompartidos` (`utils/pusher.js`) also sends an Android push through Pusher Beams (`utils/push-notifications.js`) after COMMIT, except to `GRATIS` users. A new Pusher event needs its text in `utils/push-messages.js`.

**Migrations**: there is no schema-migration tool (no Prisma/Knex/node-pg-migrate); the Postgres schema is managed outside this repo. Schema changes are written as `migrations/manual/<date>_<reason>.sql` and run by hand against the database before deploying the code that needs them.

## Conventions

- Error codes are in English, upper snake case (`EXPENSE_NOT_FOUND`); their default messages stay in Spanish. Code and tests compare them against `ErrorCode.X` (`utils/errors.js`), never a string literal.
- Logging goes through `utils/logs-custom.js` (it also writes in production); `console` is only used directly in `scripts/` and tests.
- Domain terms and user-facing/log messages are in Spanish ("gastos"=expenses/purchases, "entidades financieras"=financial accounts, "compartidos"=shared expenses); keep new code consistent with that.
- `.env` and `data.json` are gitignored.
