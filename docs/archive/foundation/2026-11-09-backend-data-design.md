> Historical foundation artifact. It preserves the design/execution context at the time, including proposals and earlier instructions; it is not current project authority. Use [architecture](../../ARCHITECTURE.md), [decisions](../../DECISIONS.md), [contributing](../../CONTRIBUTING.md) and the current domain references for new work.

# Backend ownership, field-level schemas, and booking contracts

**Status:** Proposed field-level design for review. The architecture, responsibility map, currency, and time conventions explicitly accepted by Ziad are preserved in [the current project plan](../../ARCHITECTURE.md).

## Intent and constraints

Deliver the mandatory backend business workflows in a form seven students can understand, develop independently within agreed contracts, and demonstrate through Swagger. Follow the source workbook and PDF; preserve their reference identifiers. Keep one NestJS application and one shared Atlas application database, with domain-private persistence and simple internal layers.

Avoid a universal booking engine, distributed microservices, mandatory Docker/agent tooling, unreviewed extra product scope, or claims of implemented/tested behavior. Social-network extensions and automatic booking-budget linking are outside this backend scope. No schema needs to anticipate every future feature.

## Approaches and selected direction

Ziad selected feature-owned bookings over a central booking coordinator. Flights and Hotels own their distinct availability, hold, confirmation, and cancellation rules. Shared payment integration, notification delivery, and audit infrastructure connect through narrow contracts.

Ziad selected domain-driven boundaries and internal layering within a modular monolith over independently deployed microservices. This preserves the prescribed single backend, straightforward native onboarding, and local transaction coordination. Extracting a service later would still require explicit data/communication/recovery redesign.

Native development is the shared path. Docker packaging remains optional. Spec Kit is a possible planning aid; no extra assistant framework is imposed on teammates.

## Canonical schema documents

- [Schema review, collection inventory, and relationship diagrams](../../ARCHITECTURE.md)
- [Common field and persistence conventions](../../ARCHITECTURE.md)
- [Identity and administration](../../domains/accounts.md)
- [Flights and flight bookings](../../domains/flights.md)
- [Hotels, room inventory, reservations, and reviews](../../domains/hotels.md)
- [Payments, refunds, and reliable provider actions](../../domains/payments.md)
- [Itineraries, budgets, and FX](../../domains/itineraries.md)
- [Community and reporting](../../domains/community.md)
- [Reference data, media, notifications, and audit](../../domains/shared.md)

The owner table is maintained only in [PROJECT_PLAN.md](../../ARCHITECTURE.md). Each domain document owns its fields, constraints, indexes, and public operation recommendations. Requirement snapshots provide source wording and provenance rather than competing manually maintained requirements.

## Schema review recommendation

The 10 November review reread all mandatory requirement descriptions and checked the design against current primary MongoDB, Mongoose and Stripe documentation. Ziad approved embedding the fixed cabin array in Flight. This refines storage inside Flights without changing domain ownership or the chosen architecture.

The recommended baseline now distinguishes bounded embedded values, independently queried collections, accepted historical snapshots, derived views, and durable recovery records. In particular, current flight timing is read from Flight rather than duplicated across bookings; room-night uniqueness complements guarded calendar operations; exact integer/decimal representations and database validation complement TypeScript/DTO types. Media attachment is bound to its authorized target, with a narrow clone exception. One logical Payment retains provider-intent generations, permitting a replacement only after verified terminal cancellation within the original hold. Detailed rationale and relationships are in the schema review above. These are proposed engineering choices except where the project plan records explicit approval.

Approve/revise the core model separately from the unresolved source interpretations. Do not claim C-02/C-03 resolved, or all HTTP contracts finalized, merely because the field layout is concrete.

## Ownership enforcement

1. The domain owner authors or reviews rule/schema changes. Ziad authorizes merges; review and direct-update rules follow the active phase in PROJECT_PLAN.md. Saadallah supports critical transaction review; his approval is not a gate on owner bootstrap.
2. Nest modules export only narrow operations/read types. Keep schemas, Mongoose models, and persistence helpers internal. Static import checks reject cross-domain model imports and dependency cycles.
3. A domain operation rechecks business invariants for HTTP, job, and Stripe callers. Controllers are not the only enforcement point.
4. Administration uses the relevant owner's operations. Accounts own identity/status; Flights/Hotels own their providers and bookings; Community owns reports; each content owner applies moderation to its own resources.
5. CODEOWNERS supplies review routing, not runtime authorization or an automatic requirement for every listed owner to approve. Branch governance follows the current owner-bootstrap exception while preserving Ziad's merge authority and permitting peer review.
6. One shared database credential does not create per-module database access isolation. Application boundaries, review, validation, and database constraints jointly prevent accidental bypasses.

## Integration without circular dependencies

Infrastructure provides connection/transaction scope, clock, logging, and provider adapters. Domain operations consume explicit inputs and infrastructure capabilities. A thin application workflow composes domain operations where one request spans identities, providers, reservations, and payments.

For a Stripe outcome, the workflow obtains verified payment facts from Payments and invokes the appropriate Flights/Hotels confirmation operation. That operation owns hold validity and inventory mutation. Payments does not inject a foreign Mongoose model. Domain operations never accept a client-asserted successful payment.

For self-deactivation, the application workflow checks booking eligibility through Flights/Hotels and invokes Accounts' state operation; Accounts does not import those domains back. Confirmation and deactivation must coordinate on the account guard where required, so a check cannot become stale before commit. Mid-hold consequences are still an explicit open rule below.

## Preview, hold, acceptance, and payment boundary

**Engineering proposal:** Use an explicit server-computed, non-reserving booking preview before the hold. This is a typed result, not a new Draft booking state or an additional persistent quote collection.

The preview includes normalized selection, per-segment/per-room calculations, USD total, policy versions, and a deterministic fingerprint of the pricing/policy facts shown. The fingerprint is freshness evidence, not an authorization credential or a trusted client price.

When proceeding to payment, the domain receives the full selection, expected preview fingerprint, and idempotency key. It recomputes current facts, rejects a changed quote explicitly, rechecks inventory/provider/time rules, and creates a ten-minute PendingPayment booking with snapshots atomically. Retries with identical input return that booking and do not restart its clock.

The traveler then reads and accepts the held booking's policy snapshot. Payment creation is blocked until acceptance is recorded. Payments derives the owner, amount, currency, and deadline from trusted booking facts. The browser never supplies an authoritative payment amount.

Mapping this preview/hold workflow to the PDF's POST `/flight-bookings` and `/flight-bookings/hold` expectations must be settled in the HTTP contract task. Do not implement redundant creation routes or persist an invalid booking state just to reproduce an endpoint count. The PDF permits justified RESTful naming adjustments; preserve explicit requirement coverage.

## Transaction and recovery boundaries

- Flight hold: both selected segments' embedded cabin counts, booking creation, and request-key uniqueness succeed together. Mutate the relevant Flight guards so scheduling, cancellation, and capacity edits cannot race past the hold checks.
- Hotel hold: every selected room/night and booking creation succeed together. Reservation, availability, blocking, deletion, and occupancy operations share the appropriate room guard. Unique room-night claims alone do not prevent booking-vs-blocking write skew.
- Release and confirmation predicate on the current booking state and claim owner. A late expiry worker must not release a newer booking's inventory.
- Policy/price/selected-schedule snapshots stay stable for the held booking. Effective travel timing derives from current Flight records; current date filters/completion recheck those facts, preserving original prices/policies as history.
- External Stripe work happens outside database transactions. Durable action records and provider idempotency make interrupted financial operations recoverable.
- Multiple local backend processes coordinate claims through MongoDB. In-memory locks, queues, or “already processed” sets cannot enforce shared correctness.
- Once Expired with inventory released, a booking cannot be revived. A later successful payment creates one full refund effect, with actual refund status and notification.
- Notifications/audit/actions that must accompany a state change need a durable record in the transaction or an equivalent proven recovery mechanism. Fire-and-forget events are insufficient for required effects.

## Critical verification scenarios

Test against real MongoDB transaction behavior and Stripe test mode where applicable. Keep documentation/source checks distinct from application verification.

- Duplicate email/room/like/review/report inserts and duplicate embedded cabin classes fail correctly; pending bookings without references do not collide.
- Competing flight holds never exceed capacity; a failed return segment rolls back the outbound claim.
- A failed room/night claim rolls back the entire reservation; availability blocking cannot succeed concurrently over an accepted hold.
- Delayed cleanup does not make logically expired inventory unavailable indefinitely. A stale release never clears a newer claim.
- Duplicate/reordered payment events, interrupted provider calls, and expiry/payment races cannot duplicate confirmation or refunds.
- Accepted prices/policies survive provider edits. Effective schedules and account/provider states are checked consistently.
- Passenger birthdays between segments affect seat demand and fare correctly. Hotel cancellation and completion respect the accepted local time conventions.
- Review eligibility, hidden/draft/private visibility, user-status consequences, day reorder, budget totals, and independent clones behave as required.
- Shared index/seed changes are idempotent and tests cannot reset shared application data.

## Contract-review register

Independent builder checks read the persisted plan, every schema document, and mandatory requirement descriptions on 10 November 2026. The latest follow-up confirmed the target-bound media, provider-intent retry and hotel guest-allocation fixes with no new important contradiction. C-01 is approved; the remaining register entries are still open. This was design review, not application verification. Unresolved recommendations remain proposals, not user approval or course clarifications.

| ID | Question and source basis | Recommendation / implementation gate |
| --- | --- | --- |
| C-01 — resolved | FLT-05 permits schedule edits; FLT-12/19 and the accepted per-segment age convention determine eligibility and seats. What if an edit crosses a birthday or invalidates round-trip order? | Ziad approved rejecting changes that invalidate any existing booking, while permitting compatible edits and required notifications. Record this as a project convention and reconcile any later course clarification. Do not grandfather classifications, add charges, or reassign seats silently. |
| C-02 | FLT-06 releases pending holds when a Scheduled flight is cancelled; GEN-11 names timeout as the PendingPayment -> Expired trigger. What state represents an early release? | Obtain an authoritative interpretation. Then specify the local transition, durable PaymentIntent cancellation, and compensation for concurrent successful payment. Do not silently introduce early Expired or PendingPayment -> Cancelled. |
| C-03 | PAY-01 literally limits stored payment information to Stripe payment ID, amount, currency and status. Does this permit safe linkage, deduplication, retry and audit metadata? | Ask course staff to confirm that operational metadata is permitted. The proposed payment/receipt/action fields depend on that interpretation; the engineering rationale does not itself override the source. No card data or client secrets are proposed for storage. |
| C-04 | ACC-12/15/16 distinguish self-deactivation, provider deactivation and suspension, but leave unexpired holds incompletely specified. | Define confirmation eligibility, remaining hold validity, account/provider guards, and late-payment compensation without invalidating existing Confirmed bookings or inventing lifecycle transitions. Keep this distinct from C-02 flight cancellation. |
| C-05 | FLT-15 does not define the price-filter basis; keyword search semantics and ITN-01/05 country/day-city consistency need explicit contracts. | Choose inclusive comparison units and matching rules before search issues become ready. Do not assume a text index supplies arbitrary substring behavior or auto-remove itinerary countries/days. |
| C-06 | HTL-16/18 require an all-room atomic reservation, with no supplied upper bound on room-night work. | Review and document explicit resource bounds against course expectations. Never split or truncate an accepted atomic reservation silently. |

Exact HTTP payloads/routes for preview/hold/retry and supporting services, error contracts, and test isolation follow in the contract task. Concrete dependency versions and actual GitHub identities are bootstrap inputs, not guessed values in this design.

## Basis and next deliverable

The field tables reference requirement IDs. The workbook/PDF remain authoritative; age/cancellation/completion choices are user-approved conventions. Other engineering recommendations are labelled as proposals so review can distinguish them.

Technical references used for the proposal: [NestJS module encapsulation](https://docs.nestjs.com/modules), [MongoDB atomicity and transactions](https://www.mongodb.com/docs/manual/core/write-operations-atomicity/), [unique indexes](https://www.mongodb.com/docs/manual/core/index-unique/), and [TTL behavior](https://www.mongodb.com/docs/manual/core/index-ttl/). These explain mechanisms; they do not define the platform's business rules.

After this data proposal is reviewed, write the detailed domain contract and implementation plans, then derive a cycle-free issue dependency graph. Do not scaffold application code, initialize external services, or claim a completed milestone from this design document alone.
