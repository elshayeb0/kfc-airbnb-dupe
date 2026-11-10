> Historical foundation artifact. It preserves the design/execution context at the time, including proposals and earlier instructions; it is not current project authority. Use [architecture](../../ARCHITECTURE.md), [decisions](../../DECISIONS.md), [contributing](../../CONTRIBUTING.md) and the current domain references for new work.

# Team foundation implementation plan

> **For agentic workers:** Use superpowers:subagent-driven-development for independent frontend/persistence tasks and current-session implementation for shared integration. Preserve the ledger in tmp/foundation-progress.md. User approved implementation; execute without further design approval loops.

**Goal:** A reproducible NestJS/Next.js code foundation with reviewed persistence, real reference/auth flows and isolated real-database verification.
**Architecture:** Plain npm workspaces, apps/api and apps/web, one lockfile. Nest feature modules encapsulate persistence. Next proxies /api requests to Nest so browser authentication is same-origin.
**Tech Stack:** Node 24.22.2, npm 11.21.2; Nest core/common/platform 12.4.2, Swagger 12.1.1, Mongoose integration 12.0.1 with Mongoose 9.12.1; Next 16.4.6 and React 19.3.1; TypeScript 6.0.3, ESLint 10.14.0/typescript-eslint 8.72.2. Versions verified against official npm metadata. TypeScript 7 is excluded because Swagger/typescript-eslint peers do not support it. The approved supported-toolchain migration changes the current pins; Ziad supplied successful full-check and browser-smoke verification.
**Spec:** ../specs/2026-11-10-team-foundation-design.md (approved by Ziad).

## Global constraints

- Existing owner-led bootstrap permits direct work/pushes on develop/main. Work in the current clean checkout; preserve unrelated edits. No worktree was requested.
- Native npm commands; Docker and global framework CLIs optional. No application business fallback when Atlas is missing.
- Preserve all required source IDs. Models stay private to owning modules; public types never expose hashes or Mongoose documents.
- Validation and business operations enforce their own invariants. Framework metadata classes are permitted; calculations/configuration functions remain typed and single-purpose.
- No application-DB cleanup or automatic destructive index synchronization. No TTL booking/payment history.
- C-02/C-03 financial persistence/workflows remain gated. Catalog/identity/reference/non-gated domain persistence may proceed after reading owning requirements/schema documents.
- Tests use real ephemeral MongoDB replica sets; Atlas setup is unavailable and must not be claimed tested.

## Review focus

1. Credentialed browser transport: Secure/HttpOnly/SameSite cookies through the Next proxy, CSRF Origin rejection and no JS token storage (Task 5/6 browser smoke).
2. Mistaken database cleanup configuration: reject application target before deletion (Task 3 negative guard scenario).
3. Concurrent identity writes: lockout increment, unique email, refresh rotation and logout races (Task 5 real MongoDB integration).
4. Private model boundaries: import restrictions, unknown/privileged request fields rejected and safe DTOs (Tasks 2/4/5 lint and integration).
5. Bootstrap versus integrated runtime: missing database configuration never produces fake readiness or auth success (Tasks 2/3 health/config checks).

## Task 1: Workspace and reproducible tools

**Files:** root package.json/package-lock.json/.nvmrc/.npmrc/tsconfig.base.json/eslint.config.mjs; apps/api/package.json, tsconfig.json; apps/web/package.json and tsconfig.json; tools/check-environment.mjs.
**Interfaces:** root npm ci; npm run dev (both apps), dev:api, dev:web, typecheck, lint, build, test, test:browser, check:env.
- [x] Commit exact manifests/lockfile and supported tool versions; npm workspaces apps/*.
- [x] Node 24.22.2/npm11.21.2 version checks; strict TS including noUncheckedIndexedAccess; framework decorators only API; local tooling.
- [x] Install with no peer compatibility overrides and run npm ls to verify graph. Preserve existing tools/check-project-plan.mjs and hygiene checks.

## Task 2: API bootstrap and HTTP contract

**Files:** apps/api/src/main.ts, app.module.ts; platform/config.ts, database.ts; platform/http.ts; health/health.controller.ts; apps/api/test/bootstrap.test.mjs.
**Interfaces:** readConfig(env: NodeJS.ProcessEnv): AppConfig; createApplication(config: AppConfig): Promise<INestApplication>. Prefix /api; Swagger /api/docs and /api/openapi.json. APP_CONFIG injection token. API_PORT default-free required; WEB_ORIGIN/API_ORIGIN validated. DATABASE_ENABLED explicitly true/false selects standalone or integrated composition; standalone exposes health/Swagger only, no fake domain APIs.
- [x] Add integration smoke expecting health/openapi before implementation; run and record missing feature failure.
- [x] Global whitelist/forbidNonWhitelisted validation, sanitized error envelope {code,message,requestId,details?}, correlation middleware, graceful shutdown.
- [x] On integrated startup require Mongo URI/database identity and JWT secret; Origin allowlist for mutations; signed provider webhooks excluded from current scope.
- [x] Real HTTP tests: unknown routes, invalid config/Origin, OpenAPI and health; no mocked services.

## Task 3: Connection/setup and reference slice

**Files:** platform/test-target.ts; modules/reference/{reference.schemas,reference.service,reference.controller,reference.module}.ts; setup/{indexes,seed-reference,seed-admin}.ts; apps/api/test/reference.test.mjs.
**Interfaces:** ReferenceService.list(kind: ReferenceKind,page:number): Promise<ReferencePage>; ReferenceKind closed countries/cities/airports/attractions/currencies; GET /api/reference/:kind?page=1; fixed page size10, {items,page,pageSize,total}. setup functions accept explicit Connection/seed data. Test target requires exact expected DB name and distinct application DB name.
- [x] Define integration scenarios against real replica set for seed rerun/source fidelity/pagination and test guard rejection before writes.
- [x] Real Mongoose connection with autoIndex/autoCreate off. Explicit createCollection/createIndexes commands, reviewed targets only. Seed idempotent upserts, source-ID preservation, relationship/timezone validation.
- [x] Health reports real DB readiness; unavailable DB fails startup with sanitized context. Atlas remains externally blocked, local real DB proves code.

## Task 4: Non-gated domain persistence

**Files:** modules/flights/persistence/*.ts, hotels/persistence/*.ts, itineraries/persistence/*.ts, community/persistence/*.ts, shared/persistence/*.ts; each *.module.ts; schema registry used only by setup/test tooling; apps/api/test/persistence.test.mjs.
**Interfaces:** owning modules register their own schemas without exporting model providers. Setup registry lists reviewed schema+collection pairs for explicit setup, never an application cross-domain repository. Identity/reference schemas owned by Tasks3/5.
- [x] Read each owning schema and exact requirement records; implement actual non-gated schemas with named types, explicit collections, bounded embedded values and indexes. No universal CRUD or base repository.
- [x] Flight embeds at most4 unique cabins and enforces local counter bounds. Hotel owns sparse unique room-night claims. Itinerary owns bounded stable day IDs and Decimal128 amounts. Posts/comments/likes/reports preserve privacy and duplicate indexes. Shared media/notifications/audit typed data only; IntegrationTask proposal remains deferred until handler contracts approved.
- [x] Payment metadata collections remain absent due C-03; no pretend payment service. Update schema docs with actual persistence coverage and still-unimplemented operation rules.
- [x] Real persistence validation/index tests include duplicate cabins, invalid capacity, room-night collision, duplicate likes/reports, invalid enums, negative budget, and 61st day. No claim booking concurrency implemented merely from indexes.

## Task 5: Identity contract and implementation

**Files:** modules/accounts/{accounts.module,accounts.service,accounts.controller,accounts.dto,actor,auth.guard,roles.guard,cookies,passwords}.ts; persistence/user.schema.ts,session.schema.ts; docs/api/ACCOUNTS.md; apps/api/test/accounts.test.mjs.
**Interfaces:** POST /api/auth/register/login/refresh/logout, GET /api/auth/me; GET /api/admin/foundation proves real admin role restriction. Public Actor {id,name,role,status,preferredCurrency,moderatorAssignment,mustChangePassword}. RequireAuth/RequireRoles guards; ActorParam decorator. No domain imports user/session models.
**Contract decisions:** Access JWT5min signed HMAC with sid/sub, current DB account/session checked every protected request. Opaque refresh32random bytes stored SHA256 only, conditionally rotated; stale refresh rejects without revoking current credential. Idle30min; browser credential retention60min (server inactivity remains authoritative); lockout5failed logins/15min. Password scrypt with random salt+timing-safe comparison. Registration only allowed fields and consent; admin seed explicit idempotent, no credentials printed. Cookies __Host-travel_access/__Host-travel_refresh Secure HttpOnly SameSite=Strict Path=/ without Domain. Mutation requests require exact WEB_ORIGIN or API_ORIGIN; no-origin and hostile origins rejected. Native development http://localhost in Chromium/Firefox uses documented Secure-cookie localhost exception; Safari needs trusted HTTPS and is not claimed verified. Production origins must HTTPS. No credentials in JS storage. No token secret defaults.
- [x] Write real API scenarios first: duplicate/privileged registration, login/me, role403, idle expiry, failed-login lockout, refresh replay and logout. Use ephemeral replica set.
- [x] Implement account/session schemas and atomic guarded operations. Full account admin/status/booking-eligibility workflows outside starter.
- [x] Document the contract above, implement DTOs/guards/safe DTOs, temporary-session restrictions and signed token verification.
- [x] Verify cookie flags and sensitive-data exclusion; concurrent email registration, login failure counts and refresh rotations.

## Task 6: Next shell and real browser flow

**Files:** apps/web/next.config.ts; src/app/{layout,page,globals.css}; src/features/foundation/*; src/lib/api.ts; browser playwright config/test and tools/test-browser.mjs.
**Interfaces:** server-only API_INTERNAL_URL; Next rewrite /api/:path* to Nest /api/:path*. Typed client responses for reference pages and public Actor only. Login/logout/register UI uses cookies and never reads/stores tokens. One refresh retry on expired access, no retry loops or silent API failures.
- [x] Minimal accessible reference selector/list and real auth forms/current-account status; loading/error feedback, labelled inputs. No final product redesign.
- [x] Browser smoke starts isolated DB, API and Next; register/login/me/reference/logout, validate HttpOnly flags and absent JS storage, invalid Origin rejected. Use Chromium and record tested browser.
- [x] npm run build builds both apps; server-only internal URL never becomes a NEXT_PUBLIC secret.

## Task 7: Team readiness, documentation and CI

**Files:** README.md, docs/SETUP.md, approved spec/status links, AI_PROMPTS.txt; .github/workflows/repository-checks.yml; local *.env.example files; tools/check-boundaries.mjs.
- [x] CI preserves Repository checks name and existing validations, adds npm ci/type/lint/build/integration, dedicated browser smoke if viable. No shared Atlas credentials in CI.
- [x] Check no cross-domain persistence imports and no server/model imports in web. Defaults in env example are documented explicit configuration, not function parameter fallbacks.
- [x] Clean-clone install/start smoke using committed files; deliberate missing config and DB guard failures included.
- [x] Fresh whole-foundation code review; address important findings, rerun affected checks, then commit/publish under owner bootstrap rules. Report exactly which scopes are verified and Atlas/payment/course gates still open.

Ziad supplied verification of the supported-toolchain migration: clean install with zero audit findings, full checks with 12 passing real MongoDB 8.0.38 scenarios, and passing Chromium browser smoke. This evidence covers the replacement pins and existing foundation scope; it does not certify unimplemented domain workflows. Publication/CI evidence is recorded with the foundation commit and setup issues; Atlas acceptance remains outstanding below.

## Operational limitation

Ziad confirmed Atlas is not configured. Prepare ignored local env templates and setup instructions, run the real isolated-Mongo verification locally, and leave issue#2 open until Atlas verification is done. Do not fabricate cloud success or request secrets in chat. npm workspaces, model schemas and identity implementation are code; their evidence must be observed before checking acceptance boxes.
