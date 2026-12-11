# Repository structure

[Developer guide](DEVELOPER_GUIDE.md)

For the current integrated release and the assigned final acceptance work, start at [CURRENT_STATUS.md](CURRENT_STATUS.md). The map below explains where implementation and authoritative project references live.

## Start here

Use the [root README](../README.md) for the overview and quick start, [CURRENT_STATUS.md](CURRENT_STATUS.md) for the live baseline and acceptance gates, and the [developer guide](DEVELOPER_GUIDE.md) for setup, workflow and sprint tasks. Read [BACKEND.md](BACKEND.md) for architecture, decisions and domain business rules. This file explains filenames when you need implementation details.

## Root files and folders

| Path | Purpose |
| --- | --- |
| `AGENTS.md` | Shared instructions for coding agents and project boundaries. |
| `CLAUDE.md` | Claude Code entry instructions that point to shared project guidance. |
| `AI_PROMPTS.txt` | Course-required record of material AI assistance and verification. |
| `README.md` | Project overview, quick start and links to the developer/backend guides. |
| `package.json`, `package-lock.json` | npm workspaces, pinned scripts/dependencies and reproducible installation. |
| `.nvmrc` | Required Node version. |
| `tsconfig.base.json` | Shared strict TypeScript compiler settings. |
| `.npmrc` | npm install behavior and security settings. |
| `.gitignore` | Local secrets, build outputs, temporary files and personal material excluded from Git. |
| `.gitattributes` | Treats PDF, Office and ZIP files as binary, preserving their bytes and avoiding text diffs. |
| `.github/` | Pull request template, ownership and GitHub assistant instructions. |
| `apps/` | Application workspaces: NestJS API and Next.js web app. |
| `tools/` | Repository checks, environment setup, boundary checks and browser smoke script. |
| `docs/` | Current design, setup, domain contracts, requirement traceability and handoff. |
| `tmp/` | Ignored local scratch files; never a source of shared project authority. |

## Root configuration files

- `.gitignore`: excludes local `.env` files, secrets, dependencies, compiled output, temporary work and `docs/private/`. It also ignores OS metadata files.
- `.npmrc`: applies the repository's npm behavior, including dependency install-script policy.
- `.nvmrc`: selects Node 24.22.2; `package.json` and CI checks enforce the runtime/tool versions.
- `tsconfig.base.json`: compiler defaults shared by API and web TypeScript projects.
- `package.json`: npm workspace root, team commands, exact top-level tooling versions and security overrides.
- `package-lock.json`: full resolved dependency tree; `npm ci` installs this exact tree.

## GitHub configuration

- `.github/workflows/repository-checks.yml`: GitHub Actions CI for environment, builds, integration/browser checks, source links, hygiene and PR conventions.
- `.github/CODEOWNERS`: default ownership suggestions for GitHub review routing.
- `.github/copilot-instructions.md`: repository context for GitHub Copilot; `AGENTS.md` remains the shared project authority.
- `.github/pull_request_template.md`: prompts for requirement links, scope, verification and reviewer context.
- `.github/ISSUE_TEMPLATE/backend-task.yml`: structured CRAFT form for setup, design, backend and frontend work.

## API workspace: `apps/api`

`apps/api/package.json` defines the NestJS workspace and API-specific commands/dependencies. `apps/api/tsconfig.json` extends the shared TypeScript settings and enables Nest decorators/metadata. `apps/api/eslint.config.mjs` configures API linting. `.env.example` is a safe template; the ignored `apps/api/.env` holds the developer's actual URI and secrets.

### API startup and shared infrastructure

- `src/main.ts`: reads environment configuration, creates the Nest app and starts listening; startup errors terminate visibly.
- `src/bootstrap.ts`: creates/wires Nest, prefix `/api`, request/body middleware, CORS, validation, exception handling and Swagger.
- `src/app.module.ts`: root composition point. Registers config-dependent Mongo connection, health, accounts, reference and domain modules.
- `src/check-config.ts`: small CLI used by `npm run check:config` to validate configuration without starting the service.
- `src/platform/config.ts`: parses and validates environment variables, origins, database name/URI, authentication secret, optional Stripe signing secret and secret key, and the optional server-only `FX_RATES_API_KEY`.
- `src/platform/http.ts`: correlation IDs, origin protection, signed-webhook route exception, request field errors and the common HTTP error response.
- `src/platform/stripe-signature.ts`: verifies Stripe's HMAC signature over raw request bytes and rejects stale or malformed signatures. It does not settle payments.
- `src/platform/provider-retry.ts`: provider-neutral bounded retry with exponential backoff and Retry-After handling; Payments and Itineraries each supply their own policy values.
- `src/platform/test-target.ts`: refuses test cleanup unless the connected database name and application name match the reserved test target.
- `src/database/transaction.ts`: creates an opaque transaction scope and only returns a session for the originating live Mongo connection.
- `src/database/eligibility.ts`: shared account/provider eligibility epoch fields and reactivation-safe comparison rule.
- `src/database/booking-evidence.ts`: fixed 600-second hold evidence and pure predicates for payment/claim eligibility.
- `src/health/health.controller.ts`: liveness and connection-readiness endpoints. Schema/index verification is handled separately during application startup.

### API feature modules

Each domain keeps Mongoose schemas private. A module registers its models for local use; it does not mean every planned HTTP workflow is implemented. `contracts.ts` describes narrow internal calls and DTO-shaped facts for future orchestration.

#### Accounts and sessions

- `modules/accounts/accounts.module.ts`: registers User/AuthSession models and wires accounts controller/service.
- `modules/accounts/accounts.controller.ts`: implemented authentication, account management and opt-in identity HTTP routes.
- `modules/accounts/accounts.dto.ts`: request validation and safe response types for those routes.
- `modules/accounts/accounts.service.ts`: registration, password verification, lockout, sessions, refresh/logout, account reads and guarded account operations.
- `modules/accounts/contracts.ts`: typed read/guard capabilities other domains may call without importing account models.
- `modules/accounts/actor.ts`: authenticated actor and role/status vocabularies used by guards and service.
- `modules/accounts/auth.guard.ts`: extracts and verifies browser authentication for protected routes.
- `modules/accounts/roles.guard.ts`: checks role/assignment metadata at the HTTP boundary; owning operations must still check business authorization.
- `modules/accounts/cookies.ts`: creates and clears secure session cookies with the configured development behavior.
- `modules/accounts/passwords.ts`: password hashing and comparison connector logic.
- `modules/accounts/admin-analytics.ts`, `admin-analytics.workflow.ts`, `admin-analytics.controller.ts`: BON-01 query validation and pure provider grouping, the composition of Payments cash facts with Flights/Hotels provider attribution, and `GET /api/admin/analytics`.
- `modules/accounts/identity.service.ts`, `identity.dto.ts`, `persistence/identity-token.schema.ts`: ACC-02/ACC-07 email verification and password recovery behind `BONUS_IDENTITY_ENABLED` (digest-only single-use tokens, cooldowns, atomic reset with session revocation).
- `modules/accounts/persistence/user.schema.ts`: user, role, assignment, consent, account status, eligibility epoch and uniqueness rules.
- `modules/accounts/persistence/session.schema.ts`: refresh session, token digest, revocation, idle/absolute expiry fields and indexes.

#### Reference data

- `modules/reference/reference.module.ts`: registers reference collections and service/controller.
- `modules/reference/reference.controller.ts`: paginated public read route for reference kinds.
- `modules/reference/reference.dto.ts`: allowed reference kinds, page query validation and response envelope.
- `modules/reference/reference.service.ts`: safe paginated reads and typed facts supplied to other domains.
- `modules/reference/contracts.ts`: narrow typed airport/city/country/attraction/currency/hotel-city lookups.
- `modules/reference/reference.schemas.ts`: country, city, airport, attraction and supported-currency document shapes and indexes.

#### Flights

- `modules/flights/flights.module.ts`: registers flight-domain models, the airline/airport/flight/booking controllers and services with the shared Accounts registration; exports `FlightLifecycleService` (payment confirmation and booking reads) and `FlightSearchService` (itinerary flight search).
- `modules/flights/contracts.ts`: flight booking read capabilities and pure airline readiness, fare qualification, membership and refund rules.
- `modules/flights/persistence/flights.schemas.ts`: airlines, flights, cabin/policy snapshots, passenger/segment history, booking holds, inventory claims, flight revision membership and actor/operation-scoped creation request keys (`flightRequestKeys`).

#### Hotels

- `modules/hotels/hotels.module.ts`: registers hotel-domain models, services and the controller; receives the shared Accounts registration for its guards.
- `modules/hotels/hotels.controller.ts`: HTL-CATALOG HTTP routes (profile, policies, rooms, calendar ranges, moderator calendar, free rooms and search).
- `modules/hotels/hotels.service.ts`, `rooms.service.ts`: owning operations for hotel profiles/policies/search and rooms/calendars.
- `modules/hotels/hotel-availability.ts`, `hotel-inventory.reader.ts`, `hotel-records.ts`: pure half-open availability rules, inventory reads and private record mapping.
- `modules/hotels/hotel-idempotency.ts`: catalog Idempotency-Key fingerprints and the `hotelRequestKeys` store for the hotel, room and availability POSTs.
- `modules/hotels/hotel-bookings.controller.ts`, `hotel-bookings.service.ts`, `hotel-booking-rules.ts`, `hotel-bookings.dto.ts`: HTL-HOLD preview, atomic ten-minute holds, expiry and their pure pricing/occupancy/fingerprint rules.
- `modules/hotels/hotel-reservations.service.ts`, `hotel-reviews.service.ts`, `hotel-booking.presenter.ts`, `reservation-rules.ts`: HTL-SERVICE reservation groups/reads, cancellation quote, completion, reviews and their pure lifecycle/refund rules.
- `modules/hotels/settlement-contracts.ts`, `hotel-settlement.service.ts`, `unavailable-integration-ports.ts`: HTL-17/18/21 settlement operations offered to Payments and the fail-closed notification and refund ports.
- `modules/hotels/hotel-maintenance.worker.ts`: bounded periodic hold expiry and stay completion (HTL-18/23).
- `modules/hotels/contracts.ts`: typed hotel booking read facts, provider-readiness rules, the exported `HOTEL_SEARCH_OPERATIONS` stay search (HTL-11/ITN-25) and the `PUBLIC_HOTEL_SUMMARIES` read contract (BON-02).
- `modules/hotels/public-hotel-summaries.service.ts`: the id and current name of requested Active hotels, the only hotel read Favourites uses (BON-02).
- `modules/hotels/persistence/hotels.schemas.ts`: hotels, rooms, availability ranges, per-room-night inventory, reviews and hotel booking snapshots.

#### Itineraries and budgets

- `modules/itineraries/itineraries.module.ts`: registers itinerary and FX persistence and, as a dynamic module, receives the shared Accounts registration.
- `modules/itineraries/itineraries.controller.ts`: owner-only itinerary HTTP routes guarded by Accounts' `AuthGuard` and `RolesGuard`.
- `modules/itineraries/itineraries.service.ts`: owning operations for itinerary create, list, open, edit and delete and for day add, edit, reorder and delete, including ownership, country and city checks, revision guards and creation idempotency.
- `modules/itineraries/itineraries.dto.ts`: request validation classes for those routes.
- `modules/itineraries/itinerary-rules.ts`: pure rules for derived day dates, reorder and country-in-use checks, day changes, and the itinerary and day creation fingerprints and retry decisions.
- `modules/itineraries/itinerary-view.ts`: maps stored itineraries to API responses, deriving day numbers and dates and listing each day's activity IDs.
- `modules/itineraries/itinerary-access.ts`: shared traveller, Idempotency-Key and parent-guard helpers for itinerary and child operations.
- `modules/itineraries/child-creation.ts`: pure fingerprint and retry decision for activity, budget and transport creation.
- `modules/itineraries/budget-math.ts`: exact decimal parsing, half-up conversion to a currency's minor unit and formatting.
- `modules/itineraries/activities.controller.ts`, `activities.service.ts`, `activities.dto.ts`: activity routes, owning operations and request validation (ITN-10).
- `modules/itineraries/expenses.controller.ts`, `expenses.service.ts`, `expenses.dto.ts`: budget entry (ITN-14) and intercity transport cost (ITN-16) routes, owning operations sharing one composed child store, and request validation.
- `modules/itineraries/budget-summary.ts`, `budget-summary.service.ts`: pure category/day/city-group totals and the summary operation that converts each entry with the newest complete stored rate snapshot (ITN-09/14).
- `modules/itineraries/fx-rates.provider.ts`, `fx-refresh.ts`, `fx-rates.service.ts`, `fx.controller.ts`: FXRatesAPI client (Bearer key, no key in URLs), pure daily-claim rules, the shared once-per-UTC-day refresh with lease fencing and cached fallback, and `GET /api/fx/rates` (ITN-18).
- `modules/itineraries/public-itinerary-titles.ts`: `PUBLIC_ITINERARY_TITLES`, the id and current title of requested Public, Visible itineraries of authors who are not deactivated, the only itinerary read Favourites uses (BON-02).
- `modules/itineraries/public-itineraries.controller.ts`, `public-itineraries.service.ts`, `public-itineraries.dto.ts`: guest-readable public search, public view, public activities and budget, and the authenticated clone operation and clone history (ITN-20/21).
- `modules/itineraries/author-directory.ts`, `optional-actor.ts`: author names and deactivation status through Accounts' readPublicAuthors, and an optional session read so public routes can use a signed-in viewer's currency.
- `modules/itineraries/travel-search.ports.ts`, `travel-search.rules.ts`, `travel-search.service.ts`, `travel-search.dto.ts`: the Hotels/Flights search adapters wired to the owners' exported searches, pure city-group stay and trip-date rules, and the owner-only hotel and flight search routes (ITN-25/26).
- `modules/itineraries/contracts.ts`: typed public-itinerary and clone-source readiness reads plus pure clone attribution/readiness rules.
- `modules/itineraries/persistence/itineraries.schemas.ts`: itineraries, days, activities, budget entries, transport costs, cached FX snapshots and shared refresh claims, and itinerary, day and child creation-idempotency records.

#### Community

- `modules/community/community.module.ts`: registers posts, comments, likes and report collections; full community endpoints remain sprint work.
- `modules/community/contracts.ts`: narrow public visibility, author attribution and moderation capabilities.
- `modules/community/persistence/community.schemas.ts`: post/comment/like/report shapes, moderation state, lifetime identities and validators.

#### Favourites

- `modules/favourites/favourites.module.ts`: BON-02 slice composed from the application's Accounts, Hotels and Itineraries registrations; nothing imports it.
- `modules/favourites/favourites.controller.ts`, `favourites.dto.ts`: GET/POST/DELETE `/api/favourites` with Swagger and field validation.
- `modules/favourites/favourites.service.ts`: owning operations: traveller checks, concealed 404s, idempotent saves, owner-only removal and the visibility-rechecked page of ten.
- `modules/favourites/favourite-rules.ts`: pure fingerprint, key-replay decision, expiry and paging rules.
- `modules/favourites/persistence/favourites.schemas.ts`: `favourites` and `favouriteCreationRecords` shapes and indexes.

#### Payments and shared services

- `modules/shared/email-outbox.writer.ts`, `email-outbox.worker.ts`, `email.module.ts`, `email-transport.ts`, `email-payload-crypto.ts`, `email-templates.ts`, `persistence/email-outbox.schema.ts`: GEN-01-B durable email outbox (transactional enqueue, leased delivery with bounded retries, AES-256-GCM sealed payloads, nodemailer SMTP adapter, escaped templates).
- `modules/shared/email-feature.ts`: the global GEN-01-B email-copy flag and the per-kind notification email subjects.

- `modules/payments/payments.module.ts`: registers private payment collections, the PAY-INTENT service/controller, the Stripe gateway and the fail-closed booking source.
- `modules/payments/payments.controller.ts` / `payments.dto.ts`: PAY-INTENT HTTP routes, validation and Swagger shapes.
- `modules/payments/payment-revenue.reader.ts`: BON-01 `PAYMENT_REVENUE_READER`, per-booking cash-basis cents for a UTC period without payment or Stripe identities.
- `modules/payments/payments.service.ts`, `payment-rules.ts`: payment creation/retry/read and policy acceptance; pure eligibility rules.
- `modules/payments/stripe-gateway.ts`, `stripe-rest.gateway.ts`, `unconfigured-stripe.gateway.ts`, `provider-retry.ts`: Stripe PaymentIntent port, fetch-based test-mode adapter, explicit unconfigured gateway and the injection token for the Stripe retry policy.
- `modules/payments/payment-booking-source.ts`, `unavailable-booking-source.ts`: proposed booking-facts port and the fail-closed placeholder used until Flights/Hotels operations exist.
- `modules/payments/payment.types.ts`: persisted payment, intent-attempt, refund, Stripe receipt and recovery-action types/enums.
- `modules/payments/payment.contracts.ts`: typed payment/refund operations and the exported `REFUND_OPERATIONS` token.
- `modules/payments/settlement.service.ts`, `settlement-rules.ts`, `stripe-event.ts`: PAY-SETTLE durable webhook receipts, verified settlement, compensation and refunds; pure settlement rules; verified event parsing.
- `modules/payments/settlement.controller.ts`, `recovery.worker.ts`, `payment-notifications.ts`: signed webhook and refund routes, bounded recovery worker, Shared NotificationWriter token with its fail-closed placeholder.
- `modules/payments/persistence/payments.schemas.ts`: payments, intent attempts, refunds, webhook receipts and pending financial actions with idempotency/lease indexes.
- `modules/shared/shared.module.ts`: registers notifications, audit, media and durable integration-task models.
- `modules/shared/shared.types.ts`: discriminated payload and persisted-record types for shared services/tasks.
- `modules/shared/shared.contracts.ts`: narrow media, notification, task lease/checkpoint and invalidation evidence interfaces; an audit writer interface remains to be defined.
- `modules/shared/persistence/shared.schemas.ts`: immutable media files, target attachments, notifications, audits and durable integration task records.

#### API setup commands (`apps/api/src/setup`)

- `context.ts`: loads ignored local environment, connects for explicit owner setup, retries transient connection errors and safely reports failures.
- `collection-validator.ts`: turns Mongoose definitions plus domain backstops into MongoDB server validators.
- `model-registry.ts`: central setup-only list of all 41 models; applies validators/indexes explicitly and checks runtime readiness.
- `migration.ts`: read-only preflight and transactional compatible-record adoption; blocks on duplicates, incompatible validators or records requiring deliberate repair.
- `preflight.ts`: CLI entry point that prints the no-write migration report.
- `migrate.ts`: CLI entry point that adopts compatible data and applies reviewed collection/index setup.
- `indexes.ts`: lower-level explicit validator/index setup command; never startup synchronization or destructive index replacement.
- `reference-seed.ts`: validates the JSON reference snapshot and idempotently upserts reference records.
- `seed-reference.ts`: environment/connection CLI wrapper for the reference seeder.
- `seed-admin.ts`: explicit protected administrator provisioning CLI; it does not elevate/reset existing users.

### API verification files

- `test/helpers.mjs`: starts disposable MongoDB 8.0.38 replica sets and constructs test-only environment with reserved database names.
- `test/isolation.test.mjs`: verifies refused cleanup for application/shared or wrongly named databases before delete operations.
- `test/accounts.test.mjs`: real auth/account integration scenarios including registration, session, lockout and authorization behavior.
- `test/bootstrap.test.mjs`: starts Nest with isolated config and checks health, Swagger and hostile-origin behavior.
- `test/reference.test.mjs`: source-backed seed, stable paginated reads and HTTP reference validation.
- `test/persistence.test.mjs`: real Mongo schema, unique-index and raw-write validator checks for existing persistence.
- `test/collection-validator.test.mjs`: MongoDB server validator generation and rejection cases.
- `test/domain-foundation.test.mjs`: new domain schema invariants, eligibility/hold predicates, media bounds, visibility and inventory evidence.
- `test/financial-foundation.test.mjs`: unique financial identities, Stripe event receipt/action leases and accurate refund notification payloads.
- `test/http-foundation.test.mjs`: HMAC webhook boundary and nested field-validation response safety.
- `test/migration.test.mjs`: migration repeatability, credentials/data preservation, exact prior Atlas validator fixture and manual-repair/no-write cases.
- `test/fixtures/legacy-user-validator.json`: validator metadata from the prior Atlas `users` collection; it contains schema rules only, no records or credentials.
- `test/fixtures/` contains test-only fixtures. It must never contain real user documents, credentials or shared database exports.

## Web workspace: `apps/web`

`apps/web/package.json` defines the Next.js workspace. `apps/web/tsconfig.json` extends shared compiler settings. `apps/web/eslint.config.mjs` defines frontend linting. `apps/web/next.config.ts` proxies same-origin `/api` requests to Nest using server-only `API_INTERNAL_URL`. `next-env.d.ts` is Next-generated route type references. `.env.example` documents safe web settings; `.env.local` is ignored local configuration.

- `src/app/layout.tsx`: document shell, metadata and global page wrapper.
- `src/app/page.tsx`: current home page composition of reference browser and account panel.
- `src/app/globals.css`: global typography, layout, responsive behavior and shared component styling.
- `src/features/foundation/account-panel.tsx`: starter registration/sign-in/current-actor/sign-out UI with inline field errors.
- `src/features/foundation/error-message.tsx`: safe API error text and accessible field-level error rendering.
- `src/features/foundation/reference-browser.tsx`: paginated browser for supported countries, cities, airports, attractions and currencies.
- `src/lib/api.ts`: typed same-origin API client, auth/session refresh coordination across tabs and reference pagination calls.
- `src/app/posts/`, `src/app/tags/`, `src/features/community/`: Community feed, tag search, post detail with authorized images, authoring, own stories, likes, comments and reporting.
- `src/app/admin/moderation/`, `src/features/moderation/`: administrator report queue, preserved reports after content deletion, owning-domain evidence and confirmed actions for posts, comments, reviews and itineraries.
- `src/lib/community-api.ts`, `src/lib/moderation-api.ts`: typed clients for the existing Community and moderation operations, including target-filtered reports and session refresh.

The integrated web application includes discovery, accounts, flights, hotels, checkout, Journey Studio, Community, moderation, notifications and administration. Final populated Milestone 2 acceptance remains open. Check [CURRENT_STATUS.md](CURRENT_STATUS.md) before assuming a screen or workflow is unimplemented; use the existing feature and shared-component paths above.

## Repository tools

- `tools/setup-env.mjs`: creates ignored API/web environment files from examples without overwriting existing user configuration.
- `tools/check-environment.mjs`: checks Node/npm version against the root manifest.
- `tools/check-project-plan.mjs`: verifies requirement/reference snapshot hashes and counts, API inventory and internal Markdown links.
- `tools/check-foundation-contracts.mjs`: checks mandatory/bonus/PDF operation coverage, named request/response shapes, status and sprint task links/dependencies.
- `tools/check-repository-hygiene.mjs`: scans tracked and non-ignored candidate files for prohibited paths and common credential patterns.
- `tools/check-boundaries.mjs`: ensures domains do not import other domains' private persistence and server-side views do not cross forbidden boundaries.
- `tools/test-browser.mjs`: boots isolated Mongo/API/web processes and runs starter Chromium smoke paths, then cleans up the disposable environment.

## Course sources and derived records

- `docs/course-material/sources/Final_ SP1_Reviewed_Requirements.xlsx`: original 104 mandatory and 11 workbook bonus requirement records.
- `docs/course-material/sources/Project Description.pdf`: original project description and 119 illustrative API pairs.
- `docs/course-material/sources/Mock Data.xlsx`: original evaluation reference data.
- `docs/course-material/labs/`: ignored local lab slides, excluded from commits and pushes. Local copies are preserved; this directory is not part of a clean clone or a source of project requirements.
- `docs/requirements/requirements.json`: normalized source IDs, text, actors/dependencies and provenance hash for the 104 mandatory plus 11 bonus items.
- `docs/requirements/api-inventory.json`: normalized PDF method/path pairs and source pages.
- `docs/requirements/reference-data.json`: normalized reference rows used by the API seed.
- `docs/requirements/foundation-coverage.json`: each requirement's owner, implementation status, acceptance scenario and evidence/task references.
- `docs/api/foundation-contracts.json`: closed field-level shapes and actor/error/time/idempotency contracts for PDF operations plus supporting routes. Planned entries do not mean controllers exist.
- `docs/sprint-tasks.json`: machine-readable bounded CRAFT implementation briefs and dependency graph; the human sprint overview is in the developer guide.
- `docs/DEVELOPER_GUIDE.md#sprint-handoff`: human reading order, domain ownership, accepted backend scope and remaining rollout/frontend work.

## Deployment preparation (PDF §7.3)

- `docs/DEPLOYMENT.md`: the HTTPS deployment runbook, current production Atlas checkpoint, Render billing blocker, environment names, origins and cookies, Stripe webhook, Atlas access, migration runbook, smoke checklist and rollback. No public service has been deployed.
- `Dockerfile`, `.dockerignore`: one image that builds both apps with the pinned toolchain and runs them without secrets baked in.
- `render.yaml`: Render blueprint; every secret is `sync: false`.
- `deploy/start-production.mjs`: starts the private API and the public Next.js server in one container and stops both if either exits.

## Project documentation

- `docs/DEVELOPER_GUIDE.md`: setup, Atlas, team workflow, verification evidence and sprint handoff.
- `README.md`: project overview, quick start and documentation links.
- `docs/BACKEND.md`: architecture, ownership, decisions and all seven domain rule sections.
- `docs/REPOSITORY_STRUCTURE.md`: this file-by-file code/configuration map.
- `docs/archive/superseded-docs.zip`: exact removed Markdown and pre-consolidation README for optional historical recovery.
- `docs/private/`: ignored local notes; not shared project authority.

## How a request flows through the repository

1. A browser page in `apps/web/src/app` composes a feature in `src/features`.
2. A typed function in `src/lib/api.ts` calls same-origin `/api`; Next proxies it to Nest.
3. Nest bootstraps in `apps/api/src/main.ts`/`bootstrap.ts`, applies origin and DTO validation, then reaches a controller.
4. A controller calls its owning module service/operation. Guards establish transport identity; the operation still enforces the domain invariant.
5. The domain uses only its own Mongoose schema. Cross-domain work crosses typed contracts and, when needed, one `TransactionScope` from `src/database/transaction.ts`.
6. Mongo collection validators/indexes are applied by explicit owner setup. Startup only checks readiness; apply the [current shared-database prerequisite](DEVELOPER_GUIDE.md#current-shared-development-readiness) before running against Atlas. Isolated backend acceptance does not establish shared-environment readiness.
7. Source requirements live in course material; JSON snapshots, API catalog, coverage records and sprint briefs trace each implementation back to the source.

## Common commands

- `npm run dev`: run API and web together.
- `npm run check`: environment, repository and boundary checks, typechecks, lint, builds and API integration suite.
- `npm run db:preflight`: read-only shared database migration check; never test cleanup.
- `npm run db:migrate` / `npm run db:init`: owner-only migration/setup, with `db:init` also seeding references.
- `npm run test:browser`: browser smoke against a disposable local database.

See [setup](DEVELOPER_GUIDE.md#first-clone-and-daily-development) for environment and Atlas details; see [sprint handoff](DEVELOPER_GUIDE.md#sprint-handoff) for accepted backend scope and remaining frontend, rollout and optional work.
