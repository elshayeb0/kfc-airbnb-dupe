# Development setup

Use the repository root for all commands. Node **24.22.2** and npm **11.21.2** are required; `.nvmrc`, package engines and the environment check enforce this. Install the matching runtime with your preferred version manager. Framework CLIs and Docker are not required. The official Node 24.22.2 distribution bundles npm 11.19.1, so selecting Node alone does not select the required npm version. If your npm differs, use `npx --yes npm@11.21.2 <command>` instead of `npm <command>` for every command below, including installation and `run check`; this avoids a global npm installation.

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

Tests start disposable real MongoDB **8.0.38 replica sets** using the pinned test dependency. The first run may download a platform binary. They generate reserved `giu_airbnb_test_` database names, with exact-name and application-name cleanup guards. They do not read the application's Atlas URI. If a matching MongoDB 8.0.38 native binary is already installed locally, select it explicitly. Do not point this configuration at the previously installed 7.0 binary:

```sh
MONGOMS_SYSTEM_BINARY=/absolute/path/to/mongod npm test
npx playwright install chromium
MONGOMS_SYSTEM_BINARY=/absolute/path/to/mongod npm run test:browser
```

Without a system binary selection, use `npm test` / `npm run test:browser` normally. Chromium is a local development dependency; CI installs its required operating-system libraries. The browser scenario verifies registration, login, reference reads, refresh, concurrent tab credential operations, logout, cookie flags, empty JS credential storage and mobile overflow. It is a starter smoke, not the final UI or complete mandatory backend evaluation.

## Dependency install-script policy

The root `allowScripts` policy explicitly denies `@scarf/scarf` installation analytics and `mongodb-memory-server` install-time binary downloads. Tests request the pinned MongoDB binary when executed; the first test run may therefore download it. These decisions do not disable the project's explicit npm run/test commands. Review any new install-script warning individually rather than approving all scripts.

## Authentication transport and limits

The browser calls the Next origin's `/api`; Next proxies to Nest using server-only `API_INTERNAL_URL`. No backend secrets use `NEXT_PUBLIC_` variables. Cookies remain Secure/HttpOnly/SameSite=Strict. Native HTTP setup uses the localhost Secure-cookie exception and Web Locks; the automated browser evidence covers Chromium. Safari requires trusted HTTPS for this transport and is not verified here. Do not disable Secure cookies to bypass configuration errors. Production TLS hosting/reverse proxy is separate deployment work.

See the [authentication contract](domains/accounts.md) before adding protected operations. Guards are transport helpers; each business operation still validates actor scope and business invariants for non-HTTP callers too.

## Dependency decisions

Exact versions and the lockfile are the source of truth. TypeScript 6.0.3 fits the current Swagger/typescript-eslint peer ranges; TypeScript 7 is not adopted. The API uses module Node20 with moduleResolution Node16 and explicit Node types, preserving its CommonJS package and Nest decorator metadata. Node20 module mode models synchronous require(ESM), supported by the pinned Node 24 runtime and needed for the installed ESM NestJS packages. It does not select a different Node runtime.

ESLint 10 uses JavaScript/TypeScript recommended rules plus direct Next Core Web Vitals and React Hooks plugins. The aggregate `eslint-config-next` preset is removed because bundled React/import/JSX-accessibility plugins do not declare ESLint 10 support. Their former React/JSX-accessibility preset rules are not included in this configuration; this is a coverage difference, not a claim that all previous lint rules were preserved. Review compatible replacements before relying on automated React/accessibility coverage. No peer-forcing flags are required. Scoped overrides pin minimatch 11.0.6 for the TypeScript parser, ESLint and its configuration array. The ESLint overrides cross the upstream minimatch major range to address GHSA-g3hv-75wg-m249; Ziad's supplied verification includes a passing lint run with these overrides. Do not use audit fix --force to downgrade the linter.

MongoDB 8.0 is the intended supported application major where the Atlas tier permits selecting it. Disposable tests pin 8.0.38. Atlas-managed patches are not controlled by the test pin; confirm the actual cluster version before claiming parity.

**Local verification:** Ziad supplied successful clean-install output with zero audit vulnerabilities, a complete passing check run (runtime/repository/boundaries, both type checks/lints/builds and 12 MongoDB 8.0.38 integration scenarios), and a passing Chromium browser smoke including concurrent session operations. The assistant did not rerun those application checks. CI verifies the published branch independently; Atlas/Stripe/FX and production deployment remain outside this evidence.

## Remaining application work

Schemas, validators and indexes do not implement booking holds, inventory release, round-trip/multi-room transactions or Stripe settlement. Those operations, itinerary budgeting/FX, community moderation, media delivery and full administration remain feature issues. Payment recovery collections and durable integration handlers await the relevant approved contracts and course answers. Follow the [project plan](ARCHITECTURE.md) and owning domain coverage sections; do not mark whole requirements complete from persistence tests alone.
