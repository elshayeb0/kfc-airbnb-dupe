# Development setup

Use the repository root for all commands. Node **24.15.0** and npm **11.12.1** are required; `.nvmrc`, package engines and the environment check enforce this. Install the matching runtime with your preferred version manager. Framework CLIs and Docker are not required.

## First clone

```sh
git clone https://github.com/elshayeb0/kfc-airbnb-dupe.git
cd kfc-airbnb-dupe
git switch develop
npm ci
npm run setup:env
npm run check:env
npm run check:config
npm run dev
```

`setup:env` creates ignored `apps/api/.env` and `apps/web/.env.local`, generates a random authentication secret and preserves existing files. Do not paste credentials into issues, AI chats or commits. Commit only `.env.example` files. Run `npm ci` after pulling lockfile changes; do not independently upgrade dependencies.

Visit http://localhost:3000 and http://localhost:4000/api/docs. Use `localhost`, including in browser URLs. The initial explicit `DATABASE_ENABLED=false` mode exposes liveness and Swagger only. Readiness returns 503; reference/authentication screens display API errors until database setup is complete. This permits environment setup before cloud credentials exist, without pretending database operations work.

## Enable Atlas — owner setup still required

Atlas is not configured for this project yet. Ziad provisions the shared development cluster and securely provides teammate connection details. Use Atlas's current connection instructions to create a database user scoped to the application database, configure access for the developers' actual network addresses, and obtain the driver URI. Database setup needs collection-validator/index privileges; keep broader administrative credentials out of routine application use. Never run test cleanup with application credentials/targets.

Edit only the ignored API environment file:

```dotenv
DATABASE_ENABLED=true
APP_DATABASE_NAME=giu_airbnb_dev
DATABASE_NAME=giu_airbnb_dev
MONGODB_URI=<your private Atlas driver URI>
```

Preserve the generated `AUTH_SECRET`. Keep the explicit origins and ports consistent with the web environment's server-only `API_INTERNAL_URL`. Production requires HTTPS origins and database-enabled operation. The connection uses `DATABASE_NAME` explicitly rather than relying on a URI's default database. Shared development instances should use the same secret when sessions must work across them.

Stop running development processes, then run:

```sh
npm run check:config
npm run build
npm run db:setup
npm run seed:reference
```

`db:setup` explicitly creates or updates the reviewed strict MongoDB collection validators and adds declared indexes. It never drops collections or synchronizes away indexes. Review schema changes before running it against shared data: invalid existing data or incompatible indexes must be resolved deliberately. Startup verifies expected validators and correctness-critical unique indexes and fails with an instruction to run setup when they are missing. It does not repair shared data automatically.

Reference seeding validates the complete supplied snapshot before writing, preserves course identifiers and safely upserts on repeat. It does not delete unrelated application records.

For the owner administrator, set `ADMIN_EMAIL` and a strong `ADMIN_PASSWORD` privately in the API environment, then run:

```sh
npm run seed:admin
npm run dev
```

The explicit administrator seed does not print credentials, reset an existing administrator password or elevate an existing traveller. Remove bootstrap password settings from the local file after provisioning. Registration creates travellers only. Readiness at `/api/health/ready` must return 200 before testing reference/account features.

Record real Atlas connection, seed and isolated-test evidence in issue #2 before closing it. Local ephemeral MongoDB verification does not prove cloud credentials, network policy or Atlas behavior.

## Commands and verification

| Command | Purpose |
| --- | --- |
| `npm run dev` | Run API and web development processes together |
| `npm run dev:api`, `npm run dev:web` | Run one application |
| `npm run check:config` | Compile API and validate explicit configuration without printing secrets |
| `npm run typecheck`, `npm run lint`, `npm run build` | Check both applications |
| `npm run check:boundaries` | Reject foreign persistence/server imports across module/view boundaries |
| `npm run check:repo` | Verify source snapshots, local links and tracked-file hygiene |
| `npm test` | Compile API and run real isolated MongoDB integration/smoke scenarios |
| `npm run check` | Run runtime/repository/boundary/type/lint/build/integration checks |
| `npm run test:browser` | Start isolated MongoDB, API and Next; verify the actual Chromium reference/auth flow |

Tests start disposable real MongoDB **7.0.32 replica sets** using the pinned test dependency. The first run may download a platform binary. They generate reserved `giu_airbnb_test_` database names, with exact-name and application-name cleanup guards. They do not read the application's Atlas URI. If that native binary is already installed locally, select it explicitly:

```sh
MONGOMS_SYSTEM_BINARY=/absolute/path/to/mongod npm test
npx playwright install chromium
MONGOMS_SYSTEM_BINARY=/absolute/path/to/mongod npm run test:browser
```

Without a system binary selection, use `npm test` / `npm run test:browser` normally. Chromium is a local development dependency; CI installs its required operating-system libraries. The browser scenario verifies registration, login, reference reads, refresh, concurrent tab credential operations, logout, cookie flags, empty JS credential storage and mobile overflow. It is a starter smoke, not the final UI or complete mandatory backend evaluation.

## Authentication transport and limits

The browser calls the Next origin's `/api`; Next proxies to Nest using server-only `API_INTERNAL_URL`. No backend secrets use `NEXT_PUBLIC_` variables. Cookies remain Secure/HttpOnly/SameSite=Strict. Native HTTP setup uses the localhost Secure-cookie exception and Web Locks; the automated browser evidence covers Chromium. Safari requires trusted HTTPS for this transport and is not verified here. Do not disable Secure cookies to bypass configuration errors. Production TLS hosting/reverse proxy is separate deployment work.

See the [authentication contract](api/ACCOUNTS.md) before adding protected operations. Guards are transport helpers; each business operation still validates actor scope and business invariants for non-HTTP callers too.

## Dependency decisions

Exact versions and the lockfile are the source of truth. TypeScript 5.9.3 satisfies the current Swagger/typescript-eslint compatibility graph; TypeScript 7 is not adopted. ESLint 9 satisfies the installed Next lint plugins' peer ranges. A scoped minimatch override fixes the tooling dependency advisory without overriding framework peer compatibility. Upgrades require reviewing compatibility and rerunning the application checks.

## Remaining application work

Schemas, validators and indexes do not implement booking holds, inventory release, round-trip/multi-room transactions or Stripe settlement. Those operations, itinerary budgeting/FX, community moderation, media delivery and full administration remain feature issues. Payment recovery collections and durable integration handlers await the relevant approved contracts and course answers. Follow the [project plan](PROJECT_PLAN.md) and owning schema coverage sections; do not mark whole requirements complete from persistence tests alone.
