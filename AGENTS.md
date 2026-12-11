# Project instructions

## Read before work

1. Read `docs/DEVELOPER_GUIDE.md` for setup/workflow and the relevant sections of `docs/BACKEND.md` for ownership, decisions and domain rules. Load only what the task needs; archives and legacy compatibility pointers are not current authority.
2. Read the assigned issue or task brief, its prerequisites, and the affected module's `docs/BACKEND.md` reference.
3. Read the relevant requirement records in `docs/requirements/requirements.json`. The original workbook remains authoritative.
4. Inspect current code, manifests, and changes before editing. Reuse existing logic.

## Current status

Read [docs/CURRENT_STATUS.md](docs/CURRENT_STATUS.md) first for the verified integrated application baseline, implementation and feature gates, exact-release CI, outstanding acceptance, ownership, and deployment status. Baseline `bb2d0d20a058ba2bdbf7130c0ad18cf80bee1dc2` was the `develop` revision verified before this documentation update; it is not a permanent `develop` HEAD. This documentation commit advances the branch without changing application behavior. Aero is integrated; final Milestone 2 acceptance remains open. FLT-27 is implemented and merged but production-disabled pending qualification. Production Atlas readiness is separate from shared-development Atlas readiness. The current status page supersedes any older milestone or release summaries below it; those remain historical evidence with their original scope.

The modular NestJS API implements business workflows through private domain persistence and typed owning-domain contracts. The coverage ledger retains all 116 workbook/PDF requirement records and their provenance; implementation labels and representative checks are not full course acceptance. Labs add no project obligations.

User instructions take precedence over this file. Carry out work already authorized by the task without asking for permission again. Surface unresolved business decisions before implementing behavior that depends on them.

## Node/npm toolchain

- At the start of work in this repository, before running npm commands or installing dependencies, run `node tools/check-environment.mjs`. The expected Node and npm versions come from `.nvmrc` and the root `package.json`.
- If the check reports `[TOOLCHAIN_VERSION_MISMATCH]`, inspect `node --version`, `npm --version`, their resolved paths, and the active Node version manager. Explain the expected and detected versions. A global npm update affects the active Node installation, not the project lockfile.
- If Node matches but npm does not, offer to run `npm install --global npm@<expected-version>` only after explaining the machine-level change and receiving the user's approval. Do not use `sudo`, change shell startup/PATH settings, install a version manager, or change Node without separate approval.
- If Node itself does not match, do not update npm yet. Explain that the pinned Node version must be selected first. After the user selects it, recheck npm and offer the npm update only if it still mismatches.
- After approval, update npm only in the identified active Node installation, then verify both versions and rerun `node tools/check-environment.mjs`. If the target installation or global npm location is unclear or requires elevated permissions, stop and explain the issue.

## Architecture and ownership

- Use the agreed feature-based modular monolith: one NestJS backend, simple internal layers, domain-driven business boundaries, one shared Atlas application database, and Next.js for the view.
- The owner table in `docs/BACKEND.md` is the human responsibility source. Ownership means authorship/review accountability, not a prohibition on coordinated contributions.
- Keep models, persistence details, and business rules private to their domain. Export narrow typed operations and read DTOs; never export Mongoose models/documents for other domains to mutate.
- Administration and payment integration call owning-domain operations. They do not update foreign collections directly.
- Avoid circular dependencies. Keep common financial calculations small and pure; use no universal booking engine or generic base repository.
- Each business operation enforces its invariants for every caller, including background jobs and Stripe handlers. Controller validation alone is insufficient.
- Keep requirement IDs in business-operation docstrings, issues, PRs, and API documentation. Keep full requirement text in the authoritative source, not duplicated across instructions.

## Code and error handling

- Comments and docstrings are in English. Prefer functional design and pure business-rule functions. Do not mutate inputs or module-global state.
- Use framework classes where NestJS requires runtime metadata or external adapters. Do not add domain inheritance hierarchies.
- Use strict, explicit types for functions, values, collections, and complex data. Avoid `any`, untyped objects, and broad generic placeholders.
- Use explicit parameters; no default parameter values or boolean flags that switch a function between unrelated behaviors.
- Keep imports at the top and functions small, single-purpose, and consistent with existing project code.
- Raise specific actionable errors. Do not swallow failures or invent fallback behavior.
- The workbook explicitly requires last-cached FX rates when its provider is unavailable. No invented rates when no cache exists.
- External calls use bounded retries for recoverable failures, structured warnings, and a visible final failure. Never blindly retry non-idempotent financial work.
- Log structured, sanitized context and correlation IDs. Never log credentials, cookies, raw card data, payment client secrets, passports, or full sensitive provider payloads.

## Workflow

- Teammates use short-lived `feature/<REQ-ID>-<description>`, `fix/<REQ-ID>-<description>`, `refactor/<description>`, or `docs/<description>` branches from current `develop` and submit PRs to Ziad.
- Follow the active owner-bootstrap exception in `docs/DEVELOPER_GUIDE.md`: Ziad may edit and push directly to develop/main without a PR or independent approval during this phase. Do not require a reviewer invitation, completed rulesets or a PR before his setup work can proceed. The exception ends only when Ziad explicitly changes it.
- Ziad alone merges teammates' work into `develop` and promotes releases into `main`. Checks, secret hygiene, focused changes and preservation of unrelated work still apply to direct owner updates.
- Use focused conventional commits with requirement IDs where relevant. Do not rewrite or discard teammates' unrelated changes.
- Check actual blockers, agreed contracts, integration dependencies, and shared-file coordination before marking an issue ready. Workbook references are not automatically blocking task edges.
- Changes to shared contracts, schemas, dependency manifests, application wiring, or index/seed operations require coordination and Ziad's review. Seek Saadallah's technical review for critical transaction changes; apply the active bootstrap exception rather than making his availability an owner-setup gate.
- Use the CRAFT workflow in `docs/DEVELOPER_GUIDE.md`; update `AI_PROMPTS.txt` for material AI assistance.
- Optional tools are personal choices. Do not make teammates install a particular AI client, skill collection, MCP server, Docker, or multi-agent orchestrator.

## Validation and shared data

- Before implementation, define a meaningful failing integration/smoke scenario where it adds value. Prefer real behavior over mocks. Reserve focused unit tests for stable data or pure calculations; never add tests solely for coverage.
- Run the relevant project-defined checks after changes. Present commands and actual results, including any unverified behavior.
- For planning/documentation changes, run `node tools/check-project-plan.mjs`.
- Application versions and commands must come from committed manifests/lockfiles once bootstrap exists. Use documentation for those versions, not unreviewed upgrades.
- The shared development database is not disposable test data. Test cleanup must never target it.
- Index definitions belong to their domains; reviewed, explicit setup commands apply them. No startup-time destructive index synchronization or collection drops.
- Booking/payment history must not be TTL-deleted. Expiry checks and inventory release are business operations; TTL is housekeeping only.

## Documentation

- Keep project knowledge as current state, not a conversation transcript or changelog.
- Put function-specific explanations in their docstrings. Separate documents are for cross-cutting architecture, contracts, setup, and planning.
- Update the owning source when behavior changes; do not create competing copies of rules.
- Keep `docs/private/` local and ignored. It is not shared project authority or a source to quote in public artifacts.
