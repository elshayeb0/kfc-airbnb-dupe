# Current project plan and setup rules

**Project:** Software Project I travel planning and booking platform, Winter 2026.
**State:** Owner-led repository bootstrap and domain design. The documentation baseline is published to [elshayeb0/kfc-airbnb-dupe](https://github.com/elshayeb0/kfc-airbnb-dupe), with main/develop, issue/PR templates, CI, labels and the two course milestones. The existing [GIU Airbnb | Engineering Board](https://github.com/users/elshayeb0/projects/4) has been configured by Ziad. The NestJS/Next.js foundation, private domain models, explicit setup/seeds and starter reference/authentication flows now exist; see [setup](SETUP.md). Atlas, Stripe and FXRatesAPI remain unconfigured.
**Planning baseline saved and checked:** 10 November 2026. Broader field-level business design remains proposed where not approved. Runtime checks concern the implemented foundation only; mandatory domain workflows require their own acceptance evidence.
**Decision authority:** The course sources define mandatory behavior. Explicit user decisions below define the agreed project conventions. Field-level design documents identify additional engineering proposals separately.

## Sources and precedence

1. `Final_ SP1_Reviewed_Requirements.xlsx`: authoritative individual requirements; 104 mandatory and 11 bonus rows.
2. `Project Description.pdf`: architecture, milestone coverage, API expectations, Git workflow, AI policy, and deliverables. Read together with the workbook.
3. `Mock Data.xlsx`: reference records and identifiers used in evaluation; eight records each for countries, cities, airports, and attractions; seven distinct supported currencies.
4. `Course Slides/`: six labs for course concepts, examples, and assessment/workflow context. Simplified examples do not override final security or business requirements.
5. This document: current agreed project choices, not a replacement specification.

Readable source snapshots live in `docs/requirements/`. They retain source hashes and are derived references, not independently editable requirements. The PDF lists 119 method/path entries, of which 110 are mandatory and nine optional. Supporting operations still require explicit API design. Functional coverage, not endpoint count, determines completeness.

## Goals, deadlines, and scope

- Deliver the complete mandatory NestJS/MongoDB backend, verified business transactions, and Swagger demonstration for **20 November 2026**.
- Deliver Next.js frontend and integration for **11 December 2026**.
- Submission times are not given in the supplied PDF; verify them with the course.
- Use a maintainable, understandable application that teammates can develop and explain. Do not claim production maturity or performance without evidence.
- Complete mandatory work before optional features. Mandatory itinerary budgeting and FX conversion stay in milestone one.
- Automatic booking-to-itinerary budget linking (ITN-27) is deferred until the mandatory backend is complete and reviewed.
- The required blog can be presented as a public travel-community feed in milestone two, retaining full post pages and mandatory search/pagination/visibility rules.
- DMs, account following, personalized recommendations, and other social-network APIs belong to a **separate future extension milestone owned by Ziad**, with no current delivery date or extra teammate assignment.
- Docker packaging is entirely optional engineering work and is not itself a listed grading bonus. It is not required for development, tests on teammates' computers, or milestone submission.
- Cloud deployment is an official optional bonus. No deployment commitment has been made; its evaluation conditions must be reviewed before choosing it.

## Architecture: agreed

Use one NestJS backend, one Next.js frontend, and one shared MongoDB Atlas application database. Organize by business feature with clear domain boundaries and simple internal layers. This is a modular monolith, not independently deployed microservices.

- DDD guides business language, ownership, and consistency boundaries.
- Controllers handle HTTP validation and responses; owning-domain operations enforce business rules; persistence stays private to its domain.
- Keep business decision/calculation functions pure and typed. Use Nest-required classes and external adapters without introducing domain inheritance hierarchies.
- Publish narrow typed operations/read contracts. Do not export Mongoose models or mutate another domain's collections.
- Keep dependencies acyclic. A thin integration layer coordinates payment outcomes with feature-owned booking operations; it does not become a universal booking engine.
- External Stripe calls cannot be part of a MongoDB transaction. Durable state, conditional transitions, idempotent operations, and recovery coordinate them.
- One shared database does not mean shared ownership of every collection. Runtime enforcement, static boundary checks, domain tests, review, and data constraints have separate responsibilities.

## Final responsibility map

| Person | Delivery responsibility |
| --- | --- |
| Ziad | Accounts, authentication, administration, shared architecture, integration oversight, final approval and merge authority |
| Ahmed Saadallah | Payments, refunds, technical readiness, and technical review of critical transaction interactions |
| Ahmed Dakroury | Flights, airlines, cabin inventory, round trips, seat holds, concurrency, and flight bookings |
| Renad Osama | Itineraries, mandatory budgets, FX integration, public itinerary search and cloning |
| Youssef Koury | Hotels, room availability, multi-room reservations, concurrency, and reviews |
| Hana Ahmed | Posts, comments, likes, tags, visibility, ranking, author views, and content reporting |
| Yaseen Zaki | Reference data, media, notifications, auditing, and scoped shared-system implementation with Ziad |

These are accountability boundaries, not exclusive coding permissions. Coordinated issues can involve other contributors, including Ziad across all domains. Issue counts measure coverage, not ability or workload fairness. Do not infer that teammates will struggle from requirement counts; Ziad coordinates allocation with the team.

All teammates are learning TypeScript/NestJS/Next.js and have prior MongoDB/Git experience. Provide clear task context and examples, while expecting independent troubleshooting, code understanding, and review.

## Agreed business conventions

| Decision | Agreed behavior |
| --- | --- |
| Booking currency | USD for all flight/hotel prices, payments, and refunds (PAY-04) |
| Budget currencies | Retain each expense's original supported currency; convert totals to the user's preferred currency using backend FX rates (ITN-14/18, ACC-09) |
| FX outage | Use the last cached rates with their date, as explicitly required; invent no rates when no cache exists |
| Flight cancellation days | Complete 24-hour periods before the departure instant; cancellation closes at departure |
| Hotel cancellation days | Local calendar-day difference; cancellation closes at the start of the hotel's check-in date |
| Passenger age | Evaluate each flight segment on its local departure date; classifications, seat demand, and fares can differ on the return segment |
| Incompatible flight schedule edits | Reject time changes that invalidate an existing booking's passenger eligibility, seat requirements, or round-trip order; allow compatible edits with required notifications |
| Cabin persistence | Embed the fixed, at-most-four cabin records in Flight; no separate CabinInventory collection. Ziad approved this during schema review on 10 November 2026 |
| Flight completion | After the final segment's scheduled arrival |
| Hotel completion | At the configured local checkout time on the checkout date |
| Late successful payment | Once an expired booking has released inventory, keep it Expired; issue one full USD refund, record the actual refund outcome, and notify the traveler |

The cancellation/age/completion conventions resolve omissions in the supplied wording. They are user-approved project conventions, not quotations of a more detailed course rule. A later authoritative clarification must be reconciled explicitly.

Booking states remain Pending Payment, Confirmed, Completed, Expired, and Cancelled, with the transitions specified by GEN-11. Supporting payment/refund/work-item states are separate. Provider deactivation, moderator suspension, registered-user suspension, self-deactivation, and moderation visibility are distinct operations; preserve the different consequences in their requirements.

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

## Issue readiness and dependency rules

Each implementation issue must state its requirement IDs, one accountable owner, allowed scope, contract references, prerequisites, acceptance scenarios, verification, and CRAFT briefing.

Distinguish:

1. **Blocking predecessors:** implementation that must be merged first.
2. **Contract prerequisites:** agreed types, states, schemas, and operation behavior that permit parallel work.
3. **Integration dependencies:** another feature with which the completed slice must work.
4. **Shared-file coordination:** package/lockfiles, application wiring, shared types, index setup, or cross-domain contracts.

Do not convert the workbook's dependency column directly into blocking edges. It contains functional cycles, including FLT-11/FLT-22 and relationships involving GEN-11. Resolve these into foundational contracts and a cycle-free implementation sequence. Dependencies reduce conflicts; focused branches, synchronization, and coordinated shared-file edits remain necessary.

## Environment and setup rules

- Native Node/npm is the shared development path. Use the pinned compatible versions in package.json/.nvmrc and the committed lockfile; install with `npm ci`.
- Use primary documentation for the installed versions. Dependency upgrades are deliberate reviewed changes, not automatic switches to `latest`.
- Keep tools/dependencies local to the project. Avoid mandatory global CLI installations and teammate-specific shell assumptions.
- Target onboarding: clone, configure credentials, install, check configuration, start the app, and open Swagger without application-code edits.
- The configuration check must identify missing settings/version mismatches without printing secrets.
- Ziad configures the shared Atlas application database and securely distributes its connection information; the required application variable is `MONGODB_URI`.
- All local backends use that shared application database. Tests use isolated namespaces/databases and must refuse cleanup against the application database.
- Seed reference identifiers and admin accounts explicitly and idempotently. No admin self-registration, database resets, automatic collection drops, or destructive index synchronization.
- Define indexes in owning domains. Apply reviewed index changes explicitly; runtime auto-index creation against the shared database is not the operating model.
- Stripe test mode and signed webhook forwarding/verification are required. No raw card information reaches or is stored by the backend.
- FXRatesAPI credentials and requests stay on the backend. Coordinate the daily cache across local backend processes.
- Do not require a particular AI client, skills package, MCP server, hook setup, Docker installation, or orchestrator. These are optional personal recommendations.

## Execution sequence and current status

The [team foundation design](superpowers/specs/2026-11-10-team-foundation-design.md) defines the approved starter outcome: two runnable applications, reviewed persistence, reference setup, identity and an example slice. Ziad approved this foundation design for implementation; existing schema proposals and course gates retain their own approval status.

| Stage | Deliverable | State |
| --- | --- | --- |
| Source baseline | Source inventory, readable requirement/API/reference snapshots, current agreed decisions | Saved; source hashes, identifiers, links, and exact workbook values checked |
| Data and contracts | Field-level schemas, indexes, domain public operations, transaction rules, review scenarios | Proposed; independent builder check completed, open contract blockers recorded |
| Repository foundation | Publish baseline, branches/templates/CI, labels/milestones and a usable board | Baseline and universal CRAFT form published; branch checks passed. Labels and owner-bypass ruleset configured; issues #1/#2 created. Ziad reports Project setup finalized. Status definitions and metadata rules live in the repository launch plan |
| Runtime foundation | Pinned manifests, native startup, configuration checks, Mongoose connection, explicit setup/seeds, Swagger and test isolation | Implemented; isolated local MongoDB verification available. Atlas provisioning/verification remains open in #2 |
| Reference slice | Working DTO, operation, persistence, controller, Swagger, integration tests and browser consumer | Implemented; reference/authentication examples are available for teammates |
| Parallel domains | Small feature-owned slices against approved contracts, with early integration | Not started |
| Backend readiness | Mandatory API/business-rule traceability, real transaction/failure scenarios, Swagger walkthrough, contribution/AI records | Not started |
| Frontend integration | Required Next.js experiences and public community feed | Foundation shell and reference/auth screens exist; course product experiences remain unimplemented |

Publish the documentation baseline and prepare the issue backlog now. Repository setup, runtime foundation and bounded domain-contract work can progress alongside remaining schema review. Full-project schema approval and a complete API catalog are not prerequisites for publishing clearly labelled proposals or assigning design/setup work. Each implementation issue needs only its own reviewed contracts, resolved business rules and merged blocking predecessors.

The [repository launch plan](REPOSITORY_LAUNCH.md) defines the immediate setup order, initial assignment package and proposed delivery windows. Do not treat these as already implemented, nor create 110 unrelated endpoint tickets. One coherent workflow may cover several endpoints; high-risk transactions receive their own reviewable slices. The GitHub issue graph grows as contracts become ready instead of holding all work behind one global design gate.

## Evidence for completion

Trace each required backend behavior through requirement -> issue -> contract/API operation -> verification scenario -> PR -> evidence. Keep frontend-only obligations visible for milestone two rather than marking all 104 workbook rows complete after backend delivery.

Verify permission/ownership rejection, validation, search/pagination, capacity and room overlap races, round-trip/multi-room rollback, expiry, duplicate webhooks/refunds, provider cancellation, price/policy preservation, review eligibility, private/hidden/draft visibility, budget recalculation, and clone independence.

Prefer meaningful integration/smoke checks and real MongoDB/Stripe test behavior. Use focused unit tests for stable datasets and pure calculations when needed. Do not invent passing results, production guarantees, or performance claims. Define measurable workload checks before claiming performance readiness.

## Decisions still needing design or operational input

- Business and source-interpretation blockers are maintained in the [data design's contract-review register](superpowers/specs/2026-11-09-backend-data-design.md#contract-review-register). Resolve the relevant entry before marking a dependent issue ready. These include pending holds, PAY-01 metadata, resource bounds and search semantics; the schedule-edit rejection convention is already agreed.
- Exact public request/response contracts and supported auxiliary endpoints, including the preview/hold boundary, are the next design deliverable.
- Contributor invitation acceptance and cloud service configuration remain operational inputs. Ziad verified the updated dependency pins through installation, full checks and browser smoke. The isolated native test strategy and Chromium localhost cookie path are implemented; see [setup](SETUP.md). Other browsers/production hosting need their own verification. Repository publication and owner bootstrap do not wait for reviewer invitations.
- Exact course submission times and Spec Kit artifact submission mechanics.

These are visible work items, not permission to fill gaps silently. Make engineering recommendations and distinguish them from user/course decisions.
