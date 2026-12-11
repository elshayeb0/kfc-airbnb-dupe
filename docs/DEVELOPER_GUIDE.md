> Evaluation release override: this branch uses EGP transaction contracts and neutral monetary fields. Ordinary runtime and setup configuration refuse legacy database names before connection. Use only a separately approved fresh `aero_eval_egp_` database; do not follow historical shared-USD setup commands below with this release. `npm run evaluation:plan -- --date YYYY-MM-DD --database aero_eval_egp_NAME --generation 1` builds and prints an offline plan, exits 2 while evaluation prerequisites remain blocked, and never loads `.env`, connects or seeds. Existing USD environments require their original compatible release.

# Developer guide

Start with [current project status](CURRENT_STATUS.md) for the exact integrated release, feature gates, remaining Milestone 2 issues, ownership and deployment state. It is the canonical current-status source; this guide remains authoritative for setup, shared-data boundaries and verification workflow.

[Project overview](../README.md) · [Backend design](BACKEND.md) · [Repository map](REPOSITORY_STRUCTURE.md)

This is the team handbook for local setup, Atlas, development workflow, verification and sprint work. Commands run from the repository root.

- [Install and run](#first-clone-and-daily-development)
- [Atlas permissions](#atlas-privileges-and-ownership) and [owner initialization](#owner-only-initialization-and-migration)
- [Commands and verification](#commands-and-isolated-verification)
- [Team workflow](#github-and-contribution-rules) and [CRAFT](#craft-brief)
- [Sprint handoff](#sprint-handoff)
- [Reference and contract files](#reference-and-contract-files)

Commands run from repository root. Use committed Node **24.22.2** and npm **11.21.2** (`.nvmrc`, engines and environment checker). Before installing dependencies or running npm commands, check the active versions with `node tools/check-environment.mjs`. If it reports `[TOOLCHAIN_VERSION_MISMATCH]`, ask your coding AI to inspect the active Node/npm paths and explain the mismatch. If Node matches but npm does not, the AI should explain the global npm update and offer to run it, then wait for your approval. The update affects the npm installed for your active Node setup; it does not change project dependencies. If Node itself does not match, select the pinned Node version first and check npm again. Do not upgrade pins independently.

## First clone and daily development

```sh
git clone https://github.com/elshayeb0/kfc-airbnb-dupe.git
cd kfc-airbnb-dupe
git switch develop
node tools/check-environment.mjs
npm ci
npm run setup:env
npm run check:env
```

If the version check fails, resolve the toolchain mismatch before `npm ci`. The check prints the stable marker `[TOOLCHAIN_VERSION_MISMATCH]` and exits with status `2`; repo-aware coding AIs are instructed to diagnose first and request approval before changing global npm.

`setup:env` creates ignored API/web environment files and a random local authentication secret, preserving existing files. Commit only examples. Do not expose secrets in issues/chats/logs. Pull shared changes and run `npm ci` after lockfile updates. Each teammate gets a **personal** Atlas database login from Ziad, securely, for the same shared application database; do not reuse someone else's URI. Existing credentials are preserved until explicitly rotated.

Edit only ignored `apps/api/.env`:

```dotenv
DATABASE_ENABLED=true
DATABASE_NAME=giu_airbnb_dev
MONGODB_URI=<your personal Atlas driver URI>
```

This is **one URI plus one target database name** for application development. `DATABASE_NAME` selects the database even if the URI has another/default path. `APP_DATABASE_NAME` and `TEST_DATABASE_NAME` are test-isolation configuration only, not required teammate development variables. Use the privately supplied shared development `AUTH_SECRET` so sessions work across local instances; preserve explicit origins/ports. The generated local secret must be replaced for shared development. Server-only web `API_INTERNAL_URL` points to Nest. No secrets belong in `NEXT_PUBLIC_` variables. Optional `FX_RATES_API_KEY` (server-only, kept only in the ignored `apps/api/.env`) enables the daily FXRatesAPI refresh; without it budget summaries and `GET /api/fx/rates` use the newest stored complete snapshot or answer 503.

```sh
npm run check:config
npm run dev
```

Open http://localhost:3000 and http://localhost:4000/api/docs. Use `localhost` consistently. Disabled database mode (`DATABASE_ENABLED=false`) intentionally exposes liveness/Swagger only; readiness503 and account/reference errors are visible. It is an explicit setup mode, not substitute data. Enabled runtime verifies reviewed collection validators/correctness indexes and instructs owner setup on drift; application startup never changes schemas or deletes data.

## Atlas privileges and ownership

Think of the cluster as the building, `giu_airbnb_dev` as the shared project room, collections as its labeled drawers, and each personal login as a key. A URI tells Nest where the building is and supplies your key; `DATABASE_NAME` selects the room. Everyone sees the same development records. Application users (travelers/admins/moderators) are separate records inside the `users` collection, not Atlas database logins. Optional personal sandboxes are for experiments; shared integration uses the common database.

PDF §8.11 shared database is the approved default. The selected shared-development network rule is **`0.0.0.0/0` (access from anywhere over IPv4)**. Teammates do not need individual IP entries while it is active. A valid personal database login is still required; this rule removes the extra network barrier if credentials leak. Ziad owns this policy and any later restriction. It is a development choice, not a production access policy. Scope every login's actions to `giu_airbnb_dev`.

| Login | Scoped privileges | Use |
| --- | --- | --- |
| Each teammate personal runtime login | Custom database role: `find`, `insert`, `update`, `remove`, `listCollections`, `listIndexes` on the application database | Daily application behavior/readiness; no validator/index administration; startup reads metadata only |
| Ziad personal owner login | Runtime rights plus database-scoped `readWrite` and `dbAdmin` | Explicit reviewed setup, preflight, adoption/migration, indexes and seeds |

These rights are account-level safeguards, not per-domain database isolation. Architecture/private models still enforce module boundaries. Never put owner setup credentials into another teammate's app or any committed file. Production privileges/network/TLS require separate deployment work.

### Creating teammate runtime logins

Create the reusable custom role `giu_airbnb_runtime` with `find`, `insert`, `update`, `remove`, `listCollections` and `listIndexes`, each scoped to database `giu_airbnb_dev`. In the Atlas form, explicitly select **Apply to any collection** for the database-scoped rows; leave **Apply to any database** unchecked. Blank collection fields alone were rejected by the setup UI. Do not inherit extra built-in roles.

Assign this one role to **six distinct personal database users**, each with its own password. Atlas displays the custom role as `giu_airbnb_runtime@admin`; `admin` is its definition/authentication namespace, not an administrator privilege grant. Your owner login remains separate with its reviewed setup permissions.

### Teammate handoff and first-clone verification

Ziad privately supplies each teammate's exact Atlas username/password, new cluster driver URI and the shared development `AUTH_SECRET`. Verify the exact username in Atlas: hyphens and underscores are different. Use the corresponding password, URL-encoded exactly once inside the URI, without stray spaces or literal placeholder brackets. Authenticate against `admin`; `DATABASE_NAME=giu_airbnb_dev` independently selects the application database.

A URI template is:

```text
mongodb+srv://<personal-username>:<URL-encoded-password>@<cluster-host>/?retryWrites=true&w=majority&authSource=admin
```

Keep real credentials in ignored local configuration or a private password manager, never in issues/chats/commits. Teammates receive neither Ziad's owner URI nor his application Administrator password. `setup:env` initially generates a local authentication secret; replace it with the privately supplied shared value for shared development.

After cloning current published `develop`, installing pinned dependencies and configuring the ignored environment as above, the teammate runs:

```sh
npm run check:config
npm run dev
```

In another terminal, verify:

```sh
curl -i http://localhost:4000/api/health/ready
curl -sS http://localhost:4000/api/reference/countries
```

Acceptance: readiness 200, countries total 8/page size 10, Swagger at `http://localhost:4000/api/docs`, and the web reference view at `http://localhost:3000` loads. Existing API processes must be stopped/restarted when changing the connection URI so a previous owner connection cannot be mistaken for a runtime check. Teammates run no shared initialization or seed commands. Check [current shared-development readiness](#current-shared-development-readiness) before starting the latest develop against Atlas; earlier initialization does not establish readiness for later schemas.

Record actual machine/setup/results in the onboarding issue. One teammate's successful clean-clone check is the initial handoff gate; each person still follows the same local setup. Test cleanup always stays on isolated local test databases.

## Owner-only initialization and migration

Only Ziad runs `db:preflight`, `db:migrate`, `db:init`, legacy `db:setup` or seed commands on shared development. Teammates request schema changes through review and use runtime privileges. Pause local application writers during a shared migration; preserve all existing data and credentials. Never run disposable-test cleanup against this database.

```sh
npm run db:preflight
npm run db:migrate
npm run db:init
```

`db:preflight` is read-only: inspect existing records against reviewed schema/index definitions, report collection/record IDs, field names, duplicate unique keys and incompatible validators/indexes without dumping document contents. It returns failure when deliberate repair is needed. Missing historical facts, image bytes or credentials are never invented.

`db:migrate` repeats preflight and refuses unresolved issues. Compatible adoption adds explicit nullable fields and initial eligibility metadata, using conditional transactional writes. It preserves credential hashes/IDs and history; no collection drops, destructive index synchronization or removal of unrelated records. Records needing a transition incompatible with their current validator require separately reviewed repair. After adoption, apply reviewed additive validators/indexes. A rerun is safe; writer conflicts stop visibly rather than silently overwriting changes.

`db:init` runs migration then idempotent reference seeding. Running it after successful `db:migrate` deliberately rechecks safety; a first-time owner can run preflight then `db:init` directly. It never creates/resets an administrator. The current model registry defines 56 collections. [Current shared-development readiness](#current-shared-development-readiness) records the verified shared environment; fresh-database initialization and legacy-data adoption have different prerequisites.

Reference seed validates the full source snapshot, preserves exact country/city/airport/attraction IDs, and upserts eight each plus seven currencies. It does not delete unrelated records. `db:setup` remains the lower-level reviewed schema/index setup compatibility command; prefer safe migration/init for existing shared data.

For explicit administrator provisioning only, privately set `ADMIN_EMAIL`/`ADMIN_PASSWORD`, then:

```sh
npm run seed:admin
```

Seed refuses to elevate an existing non-admin, never resets an existing administrator password and never prints credentials. Remove bootstrap password settings after provisioning. Registration creates travelers only. Record actual live preflight/migration/metadata/readiness evidence before treating shared schema or issue acceptance as complete.

## Commands and isolated verification

| Command | Purpose |
| --- | --- |
| `npm run dev`, `dev:api`, `dev:web` | Both apps or one application |
| `npm run check:config` | Compile API and validate explicit config without secrets |
| `npm run db:preflight`, `db:migrate`, `db:init` | Owner-only read-only inspection, safe adoption/setup, and setup+reference seed |
| `npm run typecheck`, `lint`, `build` | Both applications |
| `npm run check:boundaries` | Foreign-persistence/server-view import checks |
| `npm run check:repo` | Source provenance, handoff contracts/coverage, local links and tracked-file hygiene |
| `npm test` | Real isolated MongoDB integration/smoke scenarios |
| `npm run check` | Runtime/repository/boundary/type/lint/build/integration checks |
| `npm run test:browser` | Isolated MongoDB/API/Next Chromium reference/auth smoke |

Tests use disposable real MongoDB **8.0.38 replica sets**, reserved `giu_airbnb_test_` names, exact-name/application-name cleanup guards and isolated configuration; they never read the application Atlas URI. A first run may download the pinned binary. A matching native binary can be selected explicitly:

```sh
MONGOMS_SYSTEM_BINARY=/absolute/path/to/mongod npm test
npx playwright install chromium
MONGOMS_SYSTEM_BINARY=/absolute/path/to/mongod npm run test:browser
```

Without a matching system binary, run normally; do not point at old MongoDB7. Browser dependencies install locally and CI supplies OS libraries. Starter smoke covers reference/register/login/me/refresh/logout, concurrent tabs, cookie/storage/origin and mobile overflow, plus a guest browsing the travel-story feed, keyword search, tag page and post page, an author writing, editing, unpublishing and deleting a story, a reader liking, commenting, managing their own comment and reporting, an administrator working the report queue (seeded with the real seed:admin script on the isolated database), and keyboard-only focus handling plus tablet width for the Community screens. It is not full mandatory feature acceptance.

## Dependency install-script policy

The root `allowScripts` policy explicitly denies `@scarf/scarf` installation analytics and `mongodb-memory-server` install-time binary downloads. Tests request the pinned MongoDB binary when executed; the first test run may therefore download it. These decisions do not disable the project's explicit npm run/test commands. Review any new install-script warning individually rather than approving all scripts.

## Authentication transport and limits

The browser calls the Next origin's `/api`; Next proxies to Nest using server-only `API_INTERNAL_URL`. No backend secrets use `NEXT_PUBLIC_` variables. Cookies remain Secure/HttpOnly/SameSite=Strict. Native HTTP setup uses the localhost Secure-cookie exception and Web Locks; the automated browser evidence covers Chromium. Safari requires trusted HTTPS for this transport and is not verified here. Do not disable Secure cookies to bypass configuration errors. Production TLS hosting/reverse proxy is separate deployment work, prepared (not deployed) in the [deployment plan](DEPLOYMENT.md).

See the [authentication contract](BACKEND.md#accounts) before adding protected operations. Guards are transport helpers; each business operation still validates actor scope and business invariants for non-HTTP callers too.

## Dependency decisions

Exact versions and the lockfile are the source of truth. TypeScript 6.0.3 fits the current Swagger/typescript-eslint peer ranges; TypeScript 7 is not adopted. The API uses module Node20 with moduleResolution Node16 and explicit Node types, preserving its CommonJS package and Nest decorator metadata. Node20 module mode models synchronous require(ESM), supported by the pinned Node 24 runtime and needed for the installed ESM NestJS packages. It does not select a different Node runtime.

ESLint 10 uses JavaScript/TypeScript recommended rules plus direct Next Core Web Vitals and React Hooks plugins. The aggregate `eslint-config-next` preset is removed because bundled React/import/JSX-accessibility plugins do not declare ESLint 10 support. Their former React/JSX-accessibility preset rules are not included in this configuration; this is a coverage difference, not a claim that all previous lint rules were preserved. Review compatible replacements before relying on automated React/accessibility coverage. No peer-forcing flags are required. Scoped overrides pin minimatch 11.0.6 for the TypeScript parser, ESLint and its configuration array. The ESLint overrides cross the upstream minimatch major range to address GHSA-g3hv-75wg-m249; Ziad's supplied verification includes a passing lint run with these overrides. Do not use audit fix --force to downgrade the linter.

`nodemailer` 10.6.1 (with `@types/nodemailer` 8.0.2) is pinned for the optional email identity bonus (ACC-02/ACC-07/GEN-01-B). It has no install scripts and is used only when `BONUS_IDENTITY_ENABLED=true`; the live inbox check is described in [Shared](BACKEND.md#shared).

MongoDB 8.0 is the intended supported application major where the Atlas tier permits selecting it. Disposable tests pin 8.0.38. Atlas-managed patches are not controlled by the test pin; confirm the actual cluster version before claiming parity.

## Evidence boundary and remaining work


The accepted backend at `a1a4b50` has 99 implemented backend-applicable mandatory requirements and ten implemented workbook bonuses. The five frontend-only mandatory records remain separate. FLT-27 flight changes and public deployment acceptance remain outstanding. The web workspace provides account/reference foundation screens and a partial Community/moderation slice: feed/search/tags, post authoring, likes/comments/reporting, authorized image display and administrator evidence/actions for posts, comments, reviews and itineraries. Image management, public author pages, attached-itinerary UI and the other product domains remain frontend work.

The 28 November 2026 integration audit passed all **653 API scenarios** on disposable MongoDB with zero failures or skips. Both workspaces passed type checking and lint; API and web production builds passed in the Docker image. The browser smoke covered reference/authentication/session/cookie/origin/mobile behavior. The production-image smoke verified runtime dependencies, Unicode PDF assets, non-root execution, migration and seeding on isolated MongoDB, web-to-API readiness/reference/authentication and shutdown. Local SMTP capture verified identity and notification delivery; this does not establish a configured production SMTP service. Evidence is linked from the requirement coverage matrix and AI_PROMPTS.txt.

### Current shared-development readiness

At integrated baseline `53ecac1`, shared development `giu_airbnb_dev` has 56 matching strict/error validators and all 115 registered indexes after the reviewed FLT-27 additive setup and separately owner-authorized financial index transition. Both startup assertions pass; all 3,289 original records and stored financial totals were preserved without adoption. A local MongoDB 8 restoration and transition rehearsal passed. This checkpoint predates the independent EGP monetary cutover and does not qualify that later source; see [FLT-27 checkpoint scope](FLT-27_IMPLEMENTATION.md#completion-candidate-and-deployment-configuration).

The historical 28 November 2026 checkpoint covered 52 collections, 97 registered indexes and 41 records. Its zero-issue preflight and startup readiness applied to that earlier schema.

With shared application writers confirmed stopped, the owner applied a separately reviewed `users.emailVerifiedAt` transition rehearsed on disposable MongoDB. The temporary validator preserved every existing rule while permitting only an absent or null verification field; the standard migration then added explicit `null` to one legacy user and applied the final reviewed schemas/indexes. All 41 original records retained their existing field values, verified with in-memory fingerprints; no credentials, historical facts or verification timestamps were invented. The six missing bonus collections were created without dropping collections or indexes. Application records were not exported. Future schema changes still require their own owner preflight and reviewed migration.

The composed Nest application passed its runtime schema gate and readiness controller check against Atlas. Direct reference-service reads returned eight countries, cities, airports and attractions each, plus seven currencies, with page size ten. This smoke did not start HTTP listeners or background jobs and performed no data mutations. It does not replace teammate-machine onboarding, browser acceptance or production deployment checks.

### Earlier environment evidence

The dated results below establish their original environments and versions; they are not current Atlas readiness or teammate-machine onboarding evidence.

Foundation verification on 11 November 2026 passed `npm run check`: environment/repository/boundary checks, both application type checks/lint/production builds and **28 API scenarios** using isolated MongoDB 8.0.38. Chromium starter smoke passed authentication/session/origin/mobile behavior and inline-error/input retention. These checks establish their stated scenarios, not completed travel workflows.

**Live Atlas setup and checks performed and reported by Ziad on 11 November 2026:**

| Check | Reported result |
| --- | --- |
| Fresh environment | New project/cluster initialized with the 36-collection foundation; `db:init` and reference seed completed |
| Reference seed | Eight countries/cities/airports/attractions and seven currencies; post-seed preflight scanned 39 records with no issues |
| Owner access | Personal database-scoped `readWrite` + `dbAdmin` login works; autogenerated broad-access login removed |
| Owner preflight after account setup | 41 records scanned, zero planned/applied updates, zero issues, no mutations |
| Application Administrator | Explicit seed completed, bootstrap password cleared from local environment, web sign-in displayed Administrator role |
| Teammate credentials | All six personal runtime logins passed the owner's direct authentication/effective-permission checks |
| Runtime role | Exactly `find`, `insert`, `update`, `remove`, `listCollections`, `listIndexes` on all collections of `giu_airbnb_dev` |
| API using a runtime login | Saadallah's login started the backend; readiness returned 200 and countries returned eight records with page size 10 |
| Swagger | Loaded successfully with the implemented foundation routes |
| Network access | Ziad enabled `0.0.0.0/0` for shared development; this allows public IPv4 connection attempts while authentication/roles remain enforced |

These live results are **user-supplied evidence**, not assistant-executed tests. Runtime permission inspection confirms granted actions; no runtime CRUD write/rollback test was performed during guided setup. The earlier assistant read-only preflight concerned a superseded environment and does not identify this replacement cluster's MongoDB patch version.

On 17 November 2026, the assistant ran shared-development preflight and migration: 41 records scanned, zero planned or applied record updates, and no issues. Read-only metadata showed 38 collections and the unique account-request index; application metadata validation passed and `/api/health/ready` returned 200. After the password-verifier security revision, a read-only count found no existing request-key records. A repeated preflight and migration scanned 41 records with zero planned or applied record updates and no issues; the revised metadata check passed and `/api/health/ready` returned 200. These checks used the configured owner environment, not a teammate workstation.

On 18 November 2026, read-only readiness verification passed for the integrated 41 registered collection validators and required unique indexes in shared development. No migration or data mutation was performed.

A prior clean source export passed installation, environment generation and configuration validation in database-disabled mode. A **teammate-machine fresh-clone onboarding check remains outstanding**; verify it after publishing current `develop`. Individual credential checks were performed from Ziad's computer. Do not treat those as six separate workstation tests.

Milestone 1 acceptance uses the [existing coverage matrix](requirements/foundation-coverage.json), [course endpoint inventory](requirements/api-inventory.json), and the running Swagger document. The isolated integration suites exercise requirements through the composed API and MongoDB. The live checks used Stripe test mode for Flight and Hotel confirmation and cancellation refunds, FXRatesAPI for the authenticated rate refresh, and a read-only Atlas startup and reference-data smoke. Stripe provider events were retrieved and signed for delivery to the local webhook. C-03 operational metadata retains the approved interpretation.

## GitHub and contribution rules

- The repository is public: `elshayeb0/kfc-airbnb-dupe`. The Project retains the name `GIU Airbnb | Engineering Board`. Contributor invitations have been sent; verify acceptance before assigning teammate issues.
- Long-lived branches: `main` for stable milestone releases; `develop` for integration.
- Short-lived feature/fix/refactor/docs branches originate from current `develop`. Follow the course's requirement-ID naming convention.
- Ziad approves teammates' PRs and is the only merger into `develop` and `main`.
- **Active owner-bootstrap exception:** Ziad can edit and push directly to develop or main without opening a PR or obtaining independent approval. Reviewer invitations and mandatory PR rules are not prerequisites for his current setup work. This exception stays active until Ziad explicitly changes it; no date, issue closure or assistant automatically ends it.
- Teammates continue to use feature branches and PRs reviewed/merged by Ziad. Independent review of Ziad's changes is welcome during bootstrap, but is not a gate. Revisit the normal owner-PR policy when Ziad decides bootstrap has ended.
- CI, source/secret hygiene, focused commits and preservation of unrelated work still apply. Prefer develop for routine integration and keep main's state deliberate; the bootstrap exception permits owner updates to either branch.
- The active branch ruleset targets main/develop: PRs with one Code Owner approval, dismissal of stale approvals, Repository checks, deletion protection and force-push protection. Ziad has an **Always allow** bypass preserving direct owner updates. Conversation resolution and strict up-to-date checks are off. Preserve this bypass during bootstrap; broader collaborator bypasses require explicit configuration work.
- CODEOWNERS alone does not require every listed owner to approve. Any domain-owner signoff beyond GitHub's built-in rule must be an explicit review policy/check.
- PRs are short: issue/requirements, resulting behavior, meaningful decisions/contracts, actual verification, AI contribution.
- Use conventional commits with relevant requirement IDs. Preserve meaningful individual contributions and pair-work attribution.
- Secrets protection combines ignored local files, scanning where available, checks, and review. Neither `.gitignore` nor hooks can guarantee that no secret is ever committed. A CI failure after a public push does not undo exposure.

## Branch naming

Branch from current develop using `feature/<REQ-ID>-<description>`, `fix/<REQ-ID>-<description>`, `refactor/<description>` or `docs/<description>`. Teammates submit PRs to develop. Only Ziad merges and promotes develop into main; his active bootstrap direct-update exception above remains in force.

## Issue readiness and dependency rules

Each implementation issue must state its requirement IDs, one accountable owner, allowed scope, contract references, prerequisites, acceptance scenarios, verification, and CRAFT briefing.

Distinguish:

1. **Blocking predecessors:** implementation that must be merged first.
2. **Contract prerequisites:** agreed types, states, schemas, and operation behavior that permit parallel work.
3. **Integration dependencies:** another feature with which the completed slice must work.
4. **Shared-file coordination:** package/lockfiles, application wiring, shared types, index setup, or cross-domain contracts.

Do not convert the workbook's dependency column directly into blocking edges. It contains functional cycles, including FLT-11/FLT-22 and relationships involving GEN-11. Resolve these into foundational contracts and a cycle-free implementation sequence. Dependencies reduce conflicts; focused branches, synchronization, and coordinated shared-file edits remain necessary.

## Project board and metadata

The project is `GIU Airbnb | Engineering Board`. Issues track accepted outcomes; pull requests track reviewable code changes.

- Current fields: GitHub's Status and Sub-issues progress. Status values: Backlog, Ready, In Progress, In Review, Done, Blocked.
- Current views: All Work | Board; All Work | Table; PR Review | Queue.
- Auto-add includes repository issues and pull requests. Maintain issue and PR statuses according to actual work and acceptance; do not infer issue completion from a merged slice.
- Keep assignees, domain labels and the two course milestones on repository issues; adding custom Project fields is not a prerequisite for assigning work.
- Priority can be stated in the issue body as Critical, High or Normal until a field is useful.
- **Deferred side note:** the Iteration field and richer views can be added later. The delivery windows below remain planning targets, not mandatory Project configuration or teammate-hour commitments.

### Status meanings

| Status | Meaning |
| --- | --- |
| Backlog | Captured work awaiting scope, contract, prerequisite, or scheduling review. |
| Ready | One accountable owner, clear scope and acceptance criteria, relevant requirement/contract references, and no unresolved blocker preventing the next work step. |
| In Progress | The owner has started work, including draft changes or revisions. |
| In Review | At least one reviewable slice or design deliverable awaits Ziad; other slices may remain unfinished. |
| Done | Acceptance evidence is checked and the result is accepted; code/document changes are on the intended branch. Owner direct updates follow the bootstrap exception and do not require a PR. |
| Blocked | No meaningful next step can proceed without a specific input or predecessor; record the reason and link it. |

Use native issue dependencies where available and retain explicit prerequisite links in the issue body. Coordination alone is not a blocker. Parent/sub-issue links describe a work breakdown; they do not establish execution order. Avoid treating issue closure or a green documentation check as proof of application completeness.

### View definitions

The board and table show issues; the PR queue shows open pull requests, including drafts. Check draft status, conflicts and base branches before review.

| View | Layout and filter | Display |
| --- | --- | --- |
| All Work \| Board | Board, grouped by Status; filter `repo:elshayeb0/kfc-airbnb-dupe is:issue` | Cards show assignees, labels and milestone. Keep Done visible initially. |
| All Work \| Table | Table; filter `repo:elshayeb0/kfc-airbnb-dupe is:issue` | Title, Status, Assignees, Labels, Milestone; Sub-issues progress when useful. |
| PR Review \| Queue | Table; filter `repo:elshayeb0/kfc-airbnb-dupe is:pr is:open` | Title, Status, Assignees and Reviewers where available. An empty queue is expected until PR items are added. |

Keep issue statuses aligned with the complete acceptance criteria, not just the latest PR. An open issue means its outcome remains unaccepted; an open PR means that particular change has not been merged or closed. One issue can have several PRs: each PR describes its own partial scope, targets the appropriate base, and references the same issue. Review and merge slices in dependency order; the issue stays open until all acceptance scenarios and integration evidence are complete.

In each implementation PR, write `Related issue: #16` (replace 16 with the actual issue number) and specify whether the PR is partial or complete. For multiple issues, list each issue number on that line. This creates a non-closing reference and a cross-reference in the issue timeline; it is not the same as GitHub's Development sidebar link. Native Development links and `Closes`/`Fixes`/`Resolves` keywords can automatically close an issue when the PR reaches the default branch, so do not use them for partial work. Ziad closes the issue after acceptance. Auto-add tracks new or updated issues and PRs on the project; check the board if an older item is missing. Project status is separate from open/closed state and needs updating. Area labels serve as components.

### Label and issue metadata rules

- Areas: accounts, flights, hotels, payments, itineraries, community, shared, foundation.
- Work kinds: setup, feature, bug, docs, tracking. Reserve tracking for parent/tracking issues.
- Additional qualifiers: accessibility; triage labels duplicate, invalid, question, wontfix.
- Normally select one area and one work kind, one accountable assignee, and the relevant course milestone. Cross-domain contributors coordinate through the issue and review; the owning domain remains accountable.
- Use the Project task (CRAFT) form with `[AREA]` titles and exact course requirement IDs in Context. Setup work without direct course IDs says so explicitly. The form does not automatically populate sidebar metadata or Project status.
- Milestones represent the two course delivery dates. Their exact submission times remain unconfirmed. Proposed sprint windows are planning guidance, not additional milestones.


Basis: [GitHub Projects guidance](https://docs.github.com/en/issues/planning-and-tracking-with-projects/learning-about-projects/best-practices-for-projects) and [iteration fields](https://docs.github.com/en/issues/planning-and-tracking-with-projects/understanding-fields/about-iteration-fields). Exact settings/permissions need verification on the created repository/Project.

## AI-assisted work and CRAFT


Give each teammate a reusable task briefing and a reliable way to resume work. The project requires understanding and review of submitted code; using an AI tool does not transfer responsibility for it.


### Begin a task

1. Read `AGENTS.md`, the architecture and decisions, the assigned issue, relevant requirement IDs, and the owning module's contract.
2. Inspect the current branch, working changes, implementation, and dependency versions. A chat summary does not establish current code behavior.
3. Confirm actual prerequisites. Coordinate changes to shared files and contracts before parallel implementation.
4. Give the assistant the CRAFT brief below. Ask it to identify assumptions and cite the relevant project sources before changing business behavior.

### CRAFT brief

```text
Context:
Read AGENTS.md and issue <number> / task <identifier>.
Relevant requirements: <IDs>.
Read <domain contract>, <existing implementation>, and current manifests.
Prerequisites already merged: <references or None>.
Approved contract dependencies: <references or None>.
Shared files requiring coordination: <paths or None>.

Role:
Act as a NestJS/TypeScript engineer working within <domain>.
Explain decisions and unfamiliar concepts clearly; the developer must be able
to explain and modify the result.

Ask:
Implement <one bounded behavior> within <allowed scope>.

Format:
State the intended behavior and important assumptions.
Implement the focused change and explain meaningful design decisions.
Report changed contracts, exact checks run, actual outcomes, and unverified work.
Provide the material AI-log entry.

Thresholds:
Done when <observable success and failure criteria>.
Respect ownership, authorization, transaction, privacy, and version rules.
No unrelated refactors, invented requirements, new dependencies, or service
setup outside this issue's authorized scope.
Surface unresolved business rules before implementing dependent behavior.
```

The issue should supply the values; teammates should not need to reconstruct the system from a large chat transcript. Root instructions hold universal rules. Domain contracts hold module-specific decisions. The task supplies only its own scope and acceptance criteria.

### Build and verify

- Work in a small reviewable slice. Define a meaningful failing integration/smoke scenario first where it is needed, then implement and verify it.
- Trace a slice through DTO validation, owning-domain operations, persistence, controller, API documentation, and verification. For Milestone 2, implement feature screens in the web workspace against accepted backend operations; keep persistence and business rules in their owning API domains.
- Keep business calculations in pure functions and explain their inputs and assumptions.
- Use current primary framework/provider documentation for the installed versions when researching behavior.
- Review the result against the requirement, MVC boundaries, ownership, security, and existing code. Run the checks rather than relying on an assistant's completion claim.
- Log important accepted and rejected AI suggestions. The developer reviews the diff and understands the code before sharing a change by PR or an authorized direct owner update under the current workflow policy.

### AI_PROMPTS.txt

Record material assistance throughout development: date, student, tool, requirement/task IDs, important prompt text or a clearly labelled summary, how output was used, review decisions, and actual verification.

For a long conversation, a chronological account of material contributions is acceptable under the course description. Do not copy secrets or entire irrelevant conversations. Distinguish proposals from approved decisions and completed implementation.

The root log is the submission artifact. Until a validated consolidation mechanism is chosen, contributors append their own clearly delimited entries and coordinate nearby edits; no assumption that every tool records prompts automatically. If merge conflicts arise, preserve both contributions in chronological order.

### Context and optional tools

Use a fresh task-focused session when old context becomes misleading. Restore it from current canonical project files, not from an unverified memory summary. Keep useful explanations; token optimization should remove repeated context, not the reasoning students need to learn.

Skills are reusable task playbooks; MCP servers connect assistants to tools or documentation; hooks automate local checks; subagents provide bounded investigation or review. These are optional personal tools. CI and repository rules provide the shared executable checks.

The user explicitly excludes all lab-derived project requirements. Spec Kit and constitution/spec/plan/task artifacts impose no project submission obligation. Optional tools may support an individual workflow; the official workbook, project PDF and reference data define this project scope.

## Verification and delivery

Trace each required backend behavior through requirement -> issue -> contract/API operation -> verification scenario -> PR -> evidence. Do not claim frontend-only workbook obligations are complete when delivering the backend-only project scope.

Verify permission/ownership rejection, validation, search/pagination, capacity and room overlap races, round-trip/multi-room rollback, expiry, duplicate webhooks/refunds, provider cancellation, price/policy preservation, review eligibility, private/hidden/draft visibility, budget recalculation, and clone independence.

Prefer meaningful integration/smoke checks and real MongoDB/Stripe test behavior. Use focused unit tests for stable datasets and pure calculations when needed. Do not invent passing results, production guarantees, or performance claims. Define measurable workload checks before claiming performance readiness.

Release small coherent workflows, not one ticket per PDF route. Finish mandatory backend work before bonuses; integrate early. A contract task can start before Atlas or unrelated course answers; a coding issue needs its own approved behavior and merged blockers. Do not assign completed reference/authentication starter work again. The original launch package and delivery-window estimates are [historical planning](DEVELOPER_GUIDE.md#historical-records), not a second backlog.

## Sprint handoff

The mandatory backend workflows and ten workbook bonus backends are implemented and accepted in the [coverage matrix](requirements/foundation-coverage.json). Use owning DTO/operation source and Swagger for implemented wire behavior, and the [API catalog](api/foundation-contracts.json) for actor, error, idempotence and time contracts. FLT-27 remains deferred. Keep frontend delivery, shared Atlas rollout and public deployment acceptance separate from code acceptance.

### Start a bounded slice

Read `AGENTS.md`, the relevant [domain](BACKEND.md#final-responsibility-map), [decisions](BACKEND.md#scope-and-decisions), assigned task and its source requirement records. Inspect code, changes and manifests. Copy the full named brief from [sprint-tasks.json](sprint-tasks.json): it includes CRAFT Context/Role/Ask/Format/Thresholds, exact IDs, one owner, allowed scope, verification, blocking predecessors, contract prerequisites, integration dependencies and shared-file coordination. Replace a blocker with a merged reference when it is actually satisfied; do not infer issue closure or implementation from this file.

The [coverage matrix](requirements/foundation-coverage.json) has one record for each of the 104 mandatory requirements, all 11 workbook bonuses and the separate PDF deployment bonus. Each record provides accountable owner, source pointer, contract/operation references, backend/frontend status, observable acceptance, evidence scope and task IDs. Original full descriptions remain only in source snapshots. Evidence entries identify the tests used for backend acceptance; frontend requirements retain their separate status.

### Domain maintenance ownership

| Owner | Accepted backend area |
| --- | --- |
| Ziad | Accounts, administration, lifecycle orchestration and integration acceptance |
| Ahmed Dakroury | Flights, inventory, holds, lifecycle and seat selection; FLT-27 remains deferred |
| Youssef Koury | Hotels, availability, reservations, reviews and moderator replies |
| Ahmed Saadallah | Payments, settlement, refunds and critical financial review |
| Renad Osama | Itineraries, budgets, FX, discovery, booking links and PDF |
| Hana Ahmed | Community posts, interaction, moderation and itinerary attachments |
| Yaseen Zaki | Shared reference, media, notification and audit capabilities |

Ownership is review accountability; Git history and PRs retain coordinated implementation contributions. All roles use personal credentials for the shared development database. Shared config/manifests/wiring/schema/index edits coordinate with Ziad. Apply the [readiness boundary](#current-shared-development-readiness) before using current develop there. Functional workbook dependencies are not automatically blocking task edges; the checker verifies the declared blocker graph.

### Delivery and evidence

Milestone 1 backend/Swagger acceptance is complete in code; course submission confirmation is separate evidence. Authentication/reference starter flows are regression checks, not unfinished feature assignments. REL-01 acceptance covers the composed backend workflows. WEB-01 tracks partial Milestone 2 frontend integration and browser evidence; its delivered Community/moderation slice does not establish full frontend acceptance.

Run `node tools/check-project-plan.mjs` (includes foundation contract checking), then relevant app checks from the task. Structural/source checks prove coverage and references only. Do not replace feature scenarios with model existence or generic unit coverage. Real Stripe/FX/Atlas/browser evidence is recorded separately with exact environment and scope. No test cleanup touches shared development data.

### Optional work

| Brief | Owner | Scope |
| --- | --- | --- |
| BON-IDENTITY | Ziad; Yaseen coordinates delivery | ACC-02 verification, ACC-07 recovery and GEN-01-B SMTP implemented; opt-in configuration |
| BON-FLIGHT | Ahmed Dakroury | FLT-28 seat choice implemented; FLT-27 changes deferred |
| BON-HOTEL | Youssef Koury | HTL-26 review replies implemented |
| BON-ITINERARY | Renad Osama | ITN-27 booking-budget links and ITN-28 Unicode PDF implemented |
| BON-COMMUNITY | Hana Ahmed | BLG-13 attached itinerary implemented |
| BON-ANALYTICS | Ziad | BON-01 provider bookings/revenue backend implemented |
| BON-FAVOURITES | Ziad | BON-02 saved hotels/public itineraries implemented |
| BON-DEPLOY | Ziad | PDF deployment bonus and its evaluation conditions |

Every bonus depends on accepted mandatory backend first and a focused optional design review. The ten implemented backend bonuses above have completed that review. Their schemas and indexes are applied to shared development, with verification recorded in [shared-development readiness](#current-shared-development-readiness); other deployment targets require their own owner migration. The combined schema inventory contains 52 collections. Reserved optional API shapes are useful starting interfaces, not approval of unresolved bonus business details. Docker, AI tools and lab-derived artifacts add no mandatory project requirement. GitHub issues track accepted backend outcomes; an open rollout or frontend obligation must retain its own acceptance boundary.

## Reference and contract files

The original sources are in `docs/course-material/sources/`:

- [Reviewed requirements workbook](course-material/sources/Final_%20SP1_Reviewed_Requirements.xlsx): authoritative mandatory and bonus requirement wording.
- [Project Description.pdf](course-material/sources/Project%20Description.pdf): architecture, evaluation, milestones and illustrative API operations; read with the workbook.
- [Mock Data.xlsx](course-material/sources/Mock%20Data.xlsx): exact evaluation reference records and identifiers.

`docs/course-material/labs/` is ignored local study material and is excluded from Git and pushes. Local copies may exist on the owner's computer; teammates do not need them. The user explicitly excludes all lab-derived project obligations; slides add no requirement or mandatory tool/artifact.

### Requirement and reference records

- `requirements.json`: 104 mandatory and 11 bonus requirement records, retaining worksheet/row provenance, actor text, dependency IDs, and official complexity.
- `api-inventory.json`: the 119 method/path entries in PDF sections 8.1-8.9; 110 mandatory and nine optional. This is expected coverage, not a finalized route contract or a complete list of supporting endpoints.
- `reference-data.json`: original field names and values for the eight airports, attractions, cities, and countries.

Each file names its original source and SHA-256 hash. The workbook/PDF remain authoritative. These are generated reading aids for task-focused AI/human lookup; do not edit descriptions or records here to change requirements. When an original source changes, regenerate its snapshot, review the difference, and update affected contracts/issues.

The requirement dependency column describes functional relationships and contains cycles. It is not an executable blocking-issue graph. See [the project dependency rules](DEVELOPER_GUIDE.md#issue-readiness-and-dependency-rules).

Run `node tools/check-project-plan.mjs` from the repository root to detect source drift, inconsistent identifiers, invalid API references, and broken local documentation targets.

The reviewed handoff adds [foundation-coverage.json](requirements/foundation-coverage.json) with exactly 104 mandatory, 11 bonus and one PDF deployment record, [operation contracts](api/foundation-contracts.json) with 119 exact PDF pairs plus supporting routes, and [sprint tasks](sprint-tasks.json). These authored indexes reference source IDs without replacing course wording. Status/evidence is separate for backend and frontend; a source/model/contract link never means full requirement acceptance. `check-project-plan` also runs [contract checking](../tools/check-foundation-contracts.mjs) for exact coverage, field-shape/local references, consistent deferred/implemented status and cycle-free blockers.

### HTTP contract catalog

[foundation-contracts.json](api/foundation-contracts.json) maps all 119 PDF method/path pairs and 32 supporting operations. Its named `$defs` are closed JSON field schemas; operation records link concrete path/query/header/body and response shapes, actors, owner, rules, errors, idempotence, deadlines and implementation/evidence status. `source=pdf` preserves the exact original pair; supporting endpoints are explicitly separate. Implemented bonus interfaces have owning source and acceptance evidence; FLT-27 remains deferred.

Use the [coverage matrix](requirements/foundation-coverage.json) to trace requirement→task→contract→observable scenario and [sprint briefs](sprint-tasks.json) to implement a coherent vertical slice. The full course wording stays in the original sources/derived snapshots. Live Swagger/DTO source owns actual implemented wire behavior; a planned contract does not make a controller exist.

The catalog records 150 implemented operations across the accepted backend and one deferred flight-change operation. `/airports` is implemented over the read-only reference capability. Existing authentication/reference responses remain compatible. Error `fieldErrors` is additive to code/message/requestId/details. Mutations use explicit allowlists and owning-operation invariants for HTTP, jobs and provider handlers.

`node tools/check-foundation-contracts.mjs` verifies exact IDs/pairs, closed shape references, local files, statuses and cycle-free sprint blockers. It validates the handoff index rather than running business workflows or proving deployed OpenAPI coverage.

## Historical records

[Superseded documentation archive](archive/superseded-docs.zip) preserves exact copies of the removed Markdown, including earlier designs, plans, redirects and the pre-consolidation README. It is optional background; current instructions are in this developer guide and the backend guide. Old paths in historical AI-log entries refer to those preserved records. GitHub links to deleted paths may need updating to the current guide.

### EGP evaluation identity (Step 04A)

For non-test EGP application startup, preflight, migration and seed entrypoints, configure an explicitly approved fresh `aero_eval_egp_` target plus `AERO_EVALUATION_DATE` (YYYY-MM-DD, Cairo calendar) and `AERO_EVALUATION_GENERATION` (positive integer). The expected manifest hash is derived from the versioned evaluation seed manifest. The operational `aeroEvaluationIdentity` collection is separate from the 56 application model collections. It is not a reset target. Ordinary commands fail closed when its single marker is absent or mismatched. Only after owner approval, scoped setup credentials and exclusive access, use `npm run evaluation:identity:init -- --confirm EXACT_DATABASE_NAME` before normal reviewed schema setup; never use it to adopt an existing unmarked database. An interrupted initialization leaving an empty marker collection requires review rather than deletion or automatic repair. The runtime check is a read-only marker check, not a full audit of out-of-band business record changes; restrict database write privileges and retain normal schema and seed checks. No genuine provider or live seed acceptance is implied.
