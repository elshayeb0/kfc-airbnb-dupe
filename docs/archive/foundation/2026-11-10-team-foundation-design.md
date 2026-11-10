> Historical foundation artifact. It preserves the design/execution context at the time, including proposals and earlier instructions; it is not current project authority. Use [architecture](../../ARCHITECTURE.md), [decisions](../../DECISIONS.md), [contributing](../../CONTRIBUTING.md) and the current domain references for new work.

# Team development foundation design

**Status:** Approved by Ziad on 10 November 2026 for implementation. Runtime verification and individual schema/course gates remain explicit below.
**Purpose:** Give all seven contributors a reproducible, running application foundation with real persistence, identity, module boundaries and one demonstrated implementation pattern.
**Authority:** [Project plan](../../ARCHITECTURE.md), original course requirements and [schema review](../../ARCHITECTURE.md). This design does not approve unresolved field-level proposals or course interpretations automatically.

## Intent and completion target

Ziad selected a complete team foundation after reviewing the narrower backend-runtime starter. Contributors should clone, configure local secrets, install from one committed lockfile, start the applications and implement their domain tasks using established code and contracts. They should not independently invent database models, request/error formats, authentication or repository layouts.

The foundation is complete only when its documented startup, persistence, identity and reference workflow actually work. A directory of empty modules or a Swagger page alone is insufficient. Full booking, payment, hotel, itinerary and community business workflows remain assignable feature work.

## Approaches

| Approach | Tradeoff and decision |
| --- | --- |
| Backend entry point and Atlas connection only | Small first increment, but leaves schemas, frontend, identity and implementation conventions undefined for contributors. Retained as the first delivery slices, not the complete outcome. |
| Complete shared foundation delivered in working slices | Selected by Ziad: two application shells, reviewed persistence, reference seed, identity, a reference API slice, onboarding and CI. More initial work, with a concrete readiness check before handing out dependent feature tasks. |
| Implement the whole mandatory application centrally | Would consume teammates' feature ownership and postpone parallel contributions. Outside the foundation scope. |

## Proposed repository layout

Use plain npm workspaces as the implementation recommendation: one root package.json and package-lock.json, apps/api for NestJS and apps/web for Next.js. Each application owns its runtime dependencies and framework configuration. Root scripts provide the shared install/check/start interface. No additional monorepo build platform is needed.

- apps/api/src/main.ts: HTTP bootstrap, global validation, Swagger and graceful shutdown.
- apps/api/src/app.module.ts: application composition only.
- apps/api/src/platform/: configuration, database connection and HTTP infrastructure; no foreign-domain business rules.
- apps/api/src/modules/: accounts, flights, hotels, payments, itineraries, community and focused shared capabilities, each owning its persistence and operations.
- apps/web/src/app/: minimal Next.js App Router shell and the small pages needed to verify the reference and session flows.
- apps/web/src/features/: frontend features as real UI work appears.
- tools/: existing repository checks and narrowly scoped setup/verification tools.
- docs/: existing planning, schema and requirement authority; setup instructions should be linked from README, with one maintained home per rule.

No shared package is created until a concrete cross-application interface requires it. Browser code must never import Mongoose models, backend credential configuration or internal persistence types. If generated API types are introduced later, they derive from the public API contract.

Alternative layout considered: independent backend/frontend package roots with separate locks. It permits separate installs but adds duplicated onboarding/version coordination. The npm-workspace choice is a recommendation to be approved with this design.

## Runtime and dependency policy

Choose compatible stable Node/npm/NestJS/Next.js/React/TypeScript/Mongoose versions from official documentation and package metadata when writing the execution plan, then pin exact direct dependencies and the lockfile. Do not infer application versions from the documentation CI runtime. Record compatibility reasons and use those versions' documentation during implementation.

Use native development on teammates' operating systems. Docker, global Nest CLIs, MCP servers and particular AI clients remain optional. Keep formatting/lint/type rules practical and framework-compatible. Nest framework classes are permitted where runtime metadata requires them; business calculations remain pure typed functions.

## Foundation capabilities

### Application shells and shared HTTP behavior

The first increment starts the API with bootstrap-only configuration and serves Swagger/OpenAPI without external credentials. The Next shell starts independently. Define explicit root scripts, configuration examples, allowed browser origins and API URLs. API configuration is server-only; only genuinely public configuration reaches Next browser bundles.

Establish a single validation/error response convention, request correlation, sanitized logging, pagination inputs and public DTO naming in code and Swagger. Preserve framework error semantics where practical; do not build a universal response wrapper or base controller. Provide an inexpensive process health endpoint; database readiness reports actual connection state after Atlas integration.

Once Atlas and identity are integrated, the full team-development command requires their documented real configuration and fails visibly if a dependency is missing. The earlier standalone starter is an incremental deliverable, not a silent database fallback in the integrated application.

### Atlas and safe verification

Wire one real Atlas application connection using MONGODB_URI, with explicit connection failure and shutdown handling. Define an isolated verification database with credentials/permissions limited to its purpose where Atlas permits. Cleanup requires an explicitly approved test target and rejects the application database before destructive operations. A simple name prefix alone is insufficient protection against mistaken connection configuration.

Apply domain index/validator definitions only through reviewed explicit setup commands. Disable automatic startup index creation against the shared application database; never synchronize by dropping indexes. Seed supplied reference identifiers idempotently and preserve all source rows, including attractions. Seeds cannot reset application data.

Atlas provisioning is Ziad's operational work. Code/configuration preparation proceeds first; real connection acceptance waits for Atlas setup. No credentials are requested in issue text or committed documents.

### Domain persistence baseline

Review each existing domain schema document against the authoritative requirements before translating it into code. Record accepted/revised/deferred choices in the owning schema document instead of duplicating the complete field dictionaries here.

Implement reviewed Mongoose schemas and explicit index definitions inside their owning modules. Include runtime validation for critical local data constraints and persistence smoke scenarios. Expose domain operations/read DTOs, not Mongoose models or documents, to consumers. Do not generate unused CRUD services, fake successful endpoints or a generic repository framework merely to populate the tree.

Identity, reference, provider/catalog, hotel, itinerary and community structures can progress independently where their decisions are settled. Flight cabins remain embedded as approved. Payment operational metadata and financial recovery structures that depend on C-03 remain unimplemented until the course interpretation is resolved; do not claim a complete payment persistence baseline meanwhile. C-02/C-04/C-05/C-06 gate their affected behavior, not unrelated scaffolding or reference data.

Before a teammate receives an implementation issue, its actual schema, consumed contracts and merged prerequisites must be available. A gated payment issue stays out of Ready; other domains can start as their own foundations pass.

### Identity and access foundation

Deliver real registered-user registration, login, current-user, refresh and logout operations with password hashing, atomic failed-login lockout, session inactivity expiry and server-controlled roles. Seed the admin explicitly; no public admin registration. Publish a narrow current-actor contract and role/provider-scope enforcement that owning operations can consume.

Keep accounts as the owner of identity/session persistence. Provider assignment and sensitive account-status effects call domain operations when implemented; do not fake booking/provider checks before their domain operations exist. Full admin provider/content orchestration and C-04-dependent hold consequences are later feature slices.

The authentication contract must settle token lifetime/rotation, CSRF/origin checks and native local transport before auth code is written. Preserve the required httpOnly, Secure, SameSite cookie attributes and /auth/me behavior. Verify the chosen local transport in an actual supported browser, including credentialed requests and cookie rejection/failure cases. Do not weaken cookies or introduce JavaScript token storage to make local development appear successful. This transport selection is a bounded technical investigation owned by the identity task, not an unrecorded assumption.

### Example feature slice and frontend integration

Implement a reference-data read workflow through validated input, controller, owning operation, domain-private persistence and response DTO. Document it in Swagger and demonstrate it from the Next shell. Add the minimal real session UI/flow required for browser verification, with simple reusable form/loading/error conventions. Final product styling and the extended community/social experience remain later work.

Document this working slice as the example contributors should follow. The example must show actual authorization/error behavior where relevant and reference its course requirement IDs. Keep business-rule explanations in code docstrings and link cross-cutting documents rather than duplicating them.

## Delivery order and real issues

1. Existing #1: choose workspace layout and pins; build the backend starter, configuration, scripts, Swagger and initial CI.
2. Separate frontend-shell issue: Next entry point, root development commands and public/server configuration boundary. Can proceed after the workspace layout is selected.
3. Existing #2: Atlas/Mongoose connection, shutdown, isolated test target and implemented cleanup guard. Atlas provisioning can begin alongside #1.
4. Planned R4/R5: reference schema/setup/seed and the working reference read slice. Merge code contracts together so consumers have a real example.
5. Domain persistence slices: review/approve and implement the non-gated schema sets, each as a reviewable change with explicit setup definitions.
6. Identity foundation: publish its HTTP/session contract, implement real auth and role infrastructure, admin seed and browser verification.
7. Integration/readiness: exercise the two apps, real Atlas, reference reads and sessions from a clean clone; update onboarding, CI and issue evidence.

Persistence and identity preparation may overlap where typed interfaces and shared-file coordination permit. Dependency links describe actual prerequisites, not every domain mentioned in a requirement. Issue #1 remains the first slice rather than being expanded into one unreviewable foundation mega-task. A small tracking parent can link this complete foundation's constituent issues; avoid deeper nesting without real need.

## Ready-for-teammates acceptance

- [ ] Exact runtime/dependency pins, one lockfile and operating-system-conscious native commands are committed.
- [ ] API and web start using documented configuration; Swagger and actual health/readiness results are accessible.
- [ ] The real Atlas connection and isolated test write/read/cleanup pass; the application-target cleanup rejection is verified without performing destructive application operations.
- [ ] Reviewed non-gated domain schemas and explicit index/setup operations are present; gated structures and unavailable operations remain visibly identified.
- [ ] Reference seed preserves the supplied identifiers and repeated execution is safe.
- [ ] Registration/login/me/refresh/logout, lockout, idle expiry, cookie security and role restrictions pass meaningful real integration/browser scenarios.
- [ ] Next demonstrates the reference and session boundary without accessing backend models or secrets.
- [ ] CI checks both applications and preserves existing source/hygiene checks; credentialed database checks run only with the isolated test configuration.
- [ ] A fresh checkout follows onboarding successfully without code edits or mandatory Docker/global framework tools.
- [ ] Each released contributor issue has its prerequisite contracts/code, requirement links and concrete acceptance scenarios. No unfinished financial workflow is presented as production-ready.

## Constraints and limits

Complete mandatory backend delivery remains due 20 November and frontend delivery 11 December; exact course submission times are still unknown. This expanded foundation includes real identity work and cannot be honestly described as a trivial scaffold. Publish working increments and release independently ready domain tasks rather than withholding all team work for the last financial clarification.

Optional budget linking, DMs/follows/recommendations, cloud deployment and Docker remain deferred. Real payment/refund transactions, flight/hotel booking workflows, full account administration and complete product UI are feature implementation beyond this starter. Meaningful integration/smoke checks take precedence over artificial coverage targets.

## Sources and pending implementation details

- [npm workspace guidance](https://docs.npmjs.com/cli/using-npm/workspaces/) supports root-managed local packages and workspace-aware installation.
- [NestJS first steps](https://docs.nestjs.com/first-steps) and [Next.js installation](https://nextjs.org/docs/app/getting-started/installation) guide their respective application setup; exact version compatibility will be verified before installation.
- Operational Atlas access and the final auth transport/token contract must be completed in their owning tasks.
- This document proposes the workspace layout and delivery boundaries. Approval of it authorizes those foundation decisions; it does not silently approve every field in existing schema proposals or answer C-02/C-03.
