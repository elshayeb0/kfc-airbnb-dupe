# Architecture and ownership

One NestJS backend, one Next.js view and one shared MongoDB Atlas application database, organized as a feature-based modular monolith. This is the canonical source for boundaries, accountability and cross-cutting persistence conventions. [Decisions](DECISIONS.md) owns approval/open-gate status; [contributing](CONTRIBUTING.md) owns workflow; [setup](SETUP.md) owns environment commands.

## Current implementation

The foundation includes private Mongoose persistence, explicit collection/index setup, reference-data seeding/APIs, starter accounts/session enforcement and a Next reference/authentication interface. Ziad verified the supported toolchain with full checks, 12 real MongoDB integration scenarios and Chromium smoke; [Linux CI also passed](https://github.com/elshayeb0/kfc-airbnb-dupe/actions/runs/42895385829). Atlas, Stripe and FX service configuration remain unverified. Persistence constraints do not establish completed booking/payment workflows.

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

## Source authority

Read [requirement provenance](requirements/README.md) and [scope/decisions](DECISIONS.md). Original course sources define mandatory behavior. Named public operations and transaction designs remain proposals until their owning contract is approved; working fields and HTTP DTOs come from code and Swagger.

## Ownership enforcement

1. The domain owner authors or reviews rule/schema changes. Ziad authorizes merges; review and direct-update rules follow the active phase in [CONTRIBUTING.md](CONTRIBUTING.md). Saadallah supports critical transaction review; his approval is not a gate on owner bootstrap.
2. Nest modules export only narrow operations/read types. Keep schemas, Mongoose models, and persistence helpers internal. The static boundary checker rejects recognized cross-domain persistence imports. Avoiding dependency cycles remains an architecture/review obligation; the current checker is not a complete dependency-cycle or runtime isolation proof.
3. A domain operation rechecks business invariants for HTTP, job, and Stripe callers. Controllers are not the only enforcement point.
4. Administration uses the relevant owner's operations. Accounts own identity/status; Flights/Hotels own their providers and bookings; Community owns reports; each content owner applies moderation to its own resources.
5. CODEOWNERS supplies review routing, not runtime authorization or an automatic requirement for every listed owner to approve. Branch governance follows the current owner-bootstrap exception while preserving Ziad's merge authority and permitting peer review.
6. One shared database credential does not create per-module database access isolation. Application boundaries, review, validation, and database constraints jointly prevent accidental bypasses.

## Integration without circular dependencies

Infrastructure provides connection/transaction scope, clock, logging, and provider adapters. Domain operations consume explicit inputs and infrastructure capabilities. A thin application workflow composes domain operations where one request spans identities, providers, reservations, and payments.

For a Stripe outcome, the workflow obtains verified payment facts from Payments and invokes the appropriate Flights/Hotels confirmation operation. That operation owns hold validity and inventory mutation. Payments does not inject a foreign Mongoose model. Domain operations never accept a client-asserted successful payment.

For self-deactivation, the application workflow checks booking eligibility through Flights/Hotels and invokes Accounts' state operation; Accounts does not import those domains back. Confirmation and deactivation must coordinate on the account guard where required, so a check cannot become stale before commit. Mid-hold consequences remain open under C-04 in the [decision register](DECISIONS.md#contract-review-register).

## Persistence conventions

These conventions describe engineering rules and proposed transaction mechanisms, not completed workflows. Implemented coverage is stated in each domain reference. Pin versions through manifests/lockfile and apply setup using [SETUP.md](SETUP.md).

### Field types

| Type | Storage and API meaning |
| --- | --- |
| ObjectId | MongoDB ObjectId for application records; serialize as an opaque string in API DTOs |
| ReferenceId | The exact supplied country/city/airport/attraction string identifier; do not replace it with a newly invented public ID |
| Instant | BSON Date representing an absolute UTC instant; API ISO 8601 timestamp with `Z` |
| LocalDate | Valid calendar date string `YYYY-MM-DD`; never turn it into an implicit server-local midnight |
| LocalTime | Valid 24-hour `HH:mm` value, interpreted with an explicit IANA time zone |
| UsdMinor | Non-negative safe integer cents; provider prices must be positive; currency is USD |
| DecimalAmount | Finite non-negative decimal value stored as Decimal128; serialize as a decimal string, not raw BSON |
| ExchangeRate | Finite positive decimal, using decimal arithmetic; do not multiply financial amounts through uncontrolled binary floating-point conversions |
| TimeZone | Valid IANA zone; airports use the supplied values; hotels store a validated zone derived from their reference city mapping |

Use uppercase currency codes in application contracts. Stripe adapters translate to Stripe's expected representation. Booking USD values and source-currency budget values are distinct types. Round display/refund results deliberately to the target currency precision; use half-up rounding and preserve exact full refunds.

Unless a model says otherwise, it has `_id`, `createdAt`, and `updatedAt`. Immutable facts need no meaningless update timestamp. Add a revision only where an operation uses it for concurrency coordination.

Application fields use camelCase; model/type names use PascalCase. Collection names are explicit, not left to Mongoose pluralization. Use singular `...Id` for one reference and plural `...Ids` for arrays. Reference records retain their source string `_id`; application records use ObjectId unless a named coordination record explicitly defines a natural key. Embedded values have no automatic Mongoose `_id` unless their identity is needed, such as itinerary days and booking passengers.

Use Mongoose Number for safe integer cents/counters, with integer and safe-range checks. Do not declare a MongoDB validator accepting only BSON `int`/`long` while the adapter writes numeric doubles. Decimal128 amounts/rates stay decimal strings at API boundaries. Reject fractional cents for USD provider prices rather than silently rounding a submitted price. Display and derived calculations follow the explicit rounding policy.

No missing value is represented as a fabricated zero. A nullable field is written explicitly as null; arrays start empty only where the creation operation explicitly supplies that valid state. Data creation rules are not default function parameters.

### Boundary rules

Domain models and persistence operations are private. Public inputs/results use named strict types and never expose a Mongoose document. Shared transactional operations may accept an opaque infrastructure transaction scope; the scope does not expose another domain's model. Critical workflows use one shared MongoDB transaction rather than nested independent commits.

Controllers apply format validation and explicit field allowlists. Owning-domain operations enforce business rules for all callers. Database constraints supply uniqueness and concurrency backstops. A `ref` annotation is not a foreign key: validate referenced records and relationships.

#### Enforcement responsibilities

| Layer | Enforces | Cannot establish alone |
| --- | --- | --- |
| HTTP DTO | Allowed input fields, formats, finite numbers, enum values, explicit required/null values | Ownership, current availability or successful payment |
| Owning operation | Authorization, referenced-parent existence, calculations, lifecycle, accepted policy, cross-record invariants | Concurrent uniqueness without database support |
| MongoDB | Unique/partial indexes; collection validation for critical types, ranges, enums, bounded arrays and local counter inequalities | Cross-collection foreign keys or business permission |
| Guarded transaction | All-or-nothing effects and conflicts between operations sharing mutable eligibility | Stripe calls, filesystem writes or background work not persisted with the change |

Mongoose `unique` creates an index; it is not an input validator. Update validators must be enabled where applicable, but do not cover every `$inc` or array-size mutation. Counter bounds and array limits must be enforced by the write predicate/guard and the reviewed database validator. Translate duplicate-key/write-conflict failures into specific domain errors without leaking private values.

Transactions use primary reads, snapshot read concern and majority commit acknowledgement, subject to verification against the pinned driver/Atlas configuration. Every participating database operation receives the same session. Run operations sequentially inside that transaction; do not use Promise.all or nested transactions on its session. Keep external calls outside it.

Guard writes must actually change the record, normally by incrementing `revision`; setting a field to its existing value is insufficient. Acquire multiple guards in a deterministic domain/ID order. Recheck eligibility after a bounded transient-transaction retry using a fresh server time; keep the original request identity, never restart an existing hold, and perform no external effect inside a retried callback.

Collection validators and indexes are applied by explicit reviewed setup/migration commands owned by the domain. Share field definitions where practical; do not maintain competing hand-written schemas in three places. Reject unknown mutable fields and keep snapshot/privilege fields outside update allowlists. A versioned setup script is sufficient; no migration platform is required for this milestone.

Basis: [MongoDB schema validation](https://www.mongodb.com/docs/manual/core/schema-validation/), [transaction stale reads and write conflicts](https://www.mongodb.com/docs/manual/core/transactions-production-consideration/), [Mongoose validation caveats](https://mongoosejs.com/docs/validation.html), and [Mongoose transaction restrictions](https://mongoosejs.com/docs/transactions.html). These references explain mechanisms; installed versions come from the committed manifests and lockfile.

Pure rules receive their inputs, including the server-selected effective time, explicitly. Never accept a client-selected clock, booking owner, trusted payment outcome, or calculated financial total as authority.

### State families

- Account: Active, Suspended, Deactivated.
- Provider: Active, Deactivated; separate from moderator account state.
- Flight: Scheduled, Cancelled, Departed.
- Booking: PendingPayment, Confirmed, Completed, Expired, Cancelled. Display PendingPayment as “Pending Payment”.
- Refund: Pending, Refunded, Failed.
- Post publication: Draft, Published.
- Content moderation: Visible, Hidden; independent of publication. Deletion follows the owning resource's retention policy.
- Inventory claims and background-work processing have their own states; they do not introduce new booking lifecycle states.

Booking transitions follow GEN-11. State changes condition on the current state and relevant deadlines, so retries cannot confirm/cancel/release twice. Customer-visible state must reflect expiry even when a housekeeping worker is delayed; reconcile overdue records through the owner operation.

### Historical and mutable information

Keep accepted financial/policy facts in immutable booking snapshots. Current provider policies and prices remain on their providers/embedded cabins or rooms. Current flight schedules are operational data: Flights derives effective booking dates/completion timing from current Flight records, without rewriting accepted prices, policies or selected-schedule snapshots.

Use separate image associations for itinerary clones while referencing immutable media bytes. Removing an original association must not break a clone. Private media reads must honor the owning content's visibility.

### Uniqueness and query indexes

- Use partial unique indexes for identifiers assigned later, such as booking references or Stripe IDs. Multiple missing/null values must not collide.
- Use disjoint `FLT-` and `HTL-` booking-reference prefixes, plus uniqueness within each booking collection, to keep references unique across both domains.
- Each mutable idempotent operation records its request key and a request fingerprint. Reusing a key with different input is a conflict; retrying the same input returns the same operation/resource without extending the hold.
- Indexes belong to the owning model and are applied through reviewed explicit setup commands. Do not rely on each local server to build or destructively synchronize them.
- Query indexes must correspond to a documented filter/sort. Verify explain plans before adding speculative indexes; computed availability and interaction ranking need a query design as well.
- Paginated reads use the required page size ten, with `_id` as a stable final tie-breaker. Apply visibility, author-status and permission filters before pagination and total counts; filtering a page afterwards gives incorrect results.
- A unique multikey index does not enforce unique cabin classes or tags within one document. Enforce those bounded-array constraints in the owning operation and collection validator. Do not compound indexes across two independently array-valued paths.
- TTL is for housekeeping, not business transitions. Never TTL-delete booking/payment/refund history. Authorization and expiry compare real deadlines before effects.

### Dates, calculations, and daily boundaries

The accepted conventions are maintained in [DECISIONS.md](DECISIONS.md). Their persistence consequences are:

- Flight segment snapshots contain per-segment passenger categories, seat demand, and price calculations.
- Flight duplicate detection uses the departure airport's local departure date, alongside the airline and flight number.
- Hotel stays use `[checkInDate, checkOutDate)`. Room nights exclude checkout day; adjacent stays are allowed.
- Hotel bookings retain the relevant time zone, check-in/out times, and policy snapshot. Local-date cancellation eligibility is distinct from checkout-time completion.
- Itinerary dates and city groups derive from start date and ordered stable day IDs; do not store independently editable day numbers/dates.
- DST-invalid local flight times are rejected. Ambiguous local times require an explicit validated offset/choice, not silent guessing.

### Retention and deletion

Keep financial and booking records, accepted policies, processing receipts needed for idempotence, and audit evidence. Account deactivation retains identity references and renders the required “Deleted user” labels. A room with reservation history cannot be physically deleted. Content deletion and cascading child cleanup are owning-domain operations; itinerary clones remain independent.

## Recommended document model

Use domain-owned collections for independently queried or potentially growing records. Embed small values that belong to one aggregate and change together. Preserve accepted booking facts as snapshots; derive current views from their owning source. This follows [MongoDB's modeling guidance](https://www.mongodb.com/docs/manual/data-modeling/best-practices/) and the agreed modular monolith.

| Domain | Explicit collection names | Embedded values / design reason |
| --- | --- | --- |
| [Identity](domains/accounts.md) | users, authSessions | Role/provider assignment and registration consent belong to User. Sessions are separate for independent expiry/revocation. |
| [Flights](domains/flights.md) | airlines, flights, flightBookings | Flight embeds at most four cabins. Booking embeds one/two segment snapshots and passenger charges; no separate inventory/passenger-profile collection. |
| [Hotels](domains/hotels.md) | hotels, rooms, roomAvailabilityRanges, roomNightInventory, hotelBookings, reviews | Separate physical rooms and sparse room/night claims; reservation embeds its accepted room/guest/price/policy facts. |
| [Payments](domains/payments.md) | payments, paymentIntentAttempts, refunds, stripeEventReceipts, pendingPaymentActions | One logical payment per typed booking; provider-intent generations retain identities for safe retries. Processing/recovery metadata is proposed subject to C-03, not a course-approved exception. |
| [Itineraries](domains/itineraries.md) | itineraries, activities, budgetEntries, transportCosts, exchangeRateSnapshots, fxRefreshClaims | Itinerary embeds at most 60 ordered stable-ID days; growing child records and daily rate/refresh coordination stay separate. |
| [Community](domains/community.md) | posts, comments, likes, reports | Tags/images are bounded Post arrays. Comments/likes/reports are separate so posts cannot grow without bound. |
| [Shared capabilities](domains/shared.md) | countries, cities, airports, attractions, supportedCurrencies, mediaAssets, notifications, auditRecords, integrationTasks | Exact source identifiers; separate assets, recipient notifications, append-only admin audit and narrowly typed durable fan-out work. |

This is a collection inventory, not a service-per-collection architecture or a separate issue per collection. Code owns implemented field/index definitions; domain references preserve business invariants and unimplemented design proposals.

## Why these choices

| Question | Recommended answer and tradeoff |
| --- | --- |
| Embedded cabins or separate inventory? | Ziad chose embedded cabins: fixed maximum four, fetched with Flight, shared schedule/capacity guard. Separate inventory would add documents/transactions while the same flight guard still serializes holds. |
| One booking collection for everything? | Keep FlightBooking and HotelBooking distinct. Their inventory, passenger/guest rules and cancellation clocks differ; Payments uses a typed reference to exactly one of them. |
| Recalculate old prices from providers? | Never. Accepted fare, baggage, room price and policy snapshots explain the original transaction after provider edits. This is deliberate historical duplication. |
| Copy current flight dates into every booking? | Derive effective dates from current Flight records inside Flights. Keep selected dates only as historical facts. This avoids stale operational copies and all-booking schedule rewrites. |
| Store totals everywhere? | Persist the agreed booking total for payment. Derive itinerary totals, review averages, public interaction counts, excerpts and day numbers; add materialized projections only after measured need and a consistency design. |
| Solve concurrency with more indexes? | Indexes enforce email/room/like/review/request uniqueness and room-night exclusion. Guards and transactions enforce capacity, availability edits, privacy races and multi-record all-or-nothing effects. |
| Require queues/microservices? | Use small durable receipt/action/task records in the existing database and NestJS process. These serve concrete recovery requirements; no Kafka, Redis queue or separate deployment is proposed. |

## Relationships

The diagrams include proposed/unimplemented payment and integration records. They are logical references and cardinalities, not MongoDB-enforced foreign keys. Cross-domain references never grant permission to import another module's Mongoose model. Embedded values are described in the field documents rather than drawn as separate collections.

### Booking and payment relationships

```mermaid
erDiagram
    user ||--o{ authSession : owns
    user ||--o{ flightBooking : owns
    user ||--o{ hotelBooking : owns
    airline ||--o{ flight : operates
    flight }|--o{ flightBooking : referencedBySegments
    hotel ||--o{ room : contains
    room ||--o{ roomAvailabilityRange : has
    room ||--o{ roomNightInventory : hasNightClaims
    hotel ||--o{ hotelBooking : receives
    hotelBooking ||--o{ roomNightInventory : ownsClaims
    hotelBooking ||--o| review : permitsAfterCompletion
    flightBooking ||--o| payment : paymentAlternative
    hotelBooking ||--o| payment : paymentAlternative
    payment ||--o| refund : refundedThrough
    payment ||--o{ paymentIntentAttempt : retainsProviderIntents
    payment ||--o{ pendingPaymentAction : requires
```

Each FlightBooking references exactly one or two Flights. A Payment references **either** a FlightBooking **or** a HotelBooking, never both; `bookingKind + bookingId` is the discriminated association. The mandatory whole-booking model permits at most one logical Refund per Payment, tied to its successful provider intent. Only a verified cancelled intent may be replaced while the same hold is valid. Event receipts are deduplicated provider deliveries, not new payment attempts. Claims may be removed on release; booking history remains.

### Itinerary and reference relationships

```mermaid
erDiagram
    country ||--o{ city : contains
    city ||--o{ airport : contains
    city ||--o{ attraction : contains
    user ||--o{ itinerary : owns
    itinerary ||--o{ activity : containsByDayId
    itinerary ||--o{ budgetEntry : containsByDayId
    itinerary ||--o{ transportCost : containsByDayId
    fxRefreshClaim ||--o| exchangeRateSnapshot : publishes
```

Each child points to a stable embedded day ID inside its parent itinerary. Day dates derive from position/startDate. A clone creates independent parent/day/child IDs and media associations. Reference IDs are source strings, not ObjectIds.

### Community relationships

```mermaid
erDiagram
    user ||--o{ post : authors
    user ||--o{ comment : authors
    user ||--o{ like : creates
    post ||--o{ comment : has
    post ||--o{ like : receives
    user ||--o{ report : submits
    user ||--o{ notification : receives
    user ||--o{ mediaAsset : uploads
```

A Report targets exactly one Post, Comment, Review or Itinerary through a closed discriminated association. The target owner validates access and applies moderation. Media reads and ordinary attachment are authorized through a target-specific association; knowing an asset ID or reading its URL does not permit copying it to another target. Cross-owner reuse is reserved for the authorized itinerary-clone workflow. Deleted target IDs can remain in audit/report history without a live foreign-key record.

## Critical consistency review

| Operation | Shared guard / database backstop | Required outcome |
| --- | --- | --- |
| Register / like / review / report | Unique identity or association index | One winning insert; useful conflict or idempotent response |
| Flight hold | Active identity/provider and relevant Flight guard writes; booking request uniqueness | Both legs' capacity changes and booking creation commit together |
| Schedule edit | Relevant Flight guards and affected active-booking validation, including the other round-trip leg | Compatible edit only; accepted price/policy history stays unchanged |
| Hotel hold / calendar edit | Relevant Hotel/Room guards; unique physical room/night claims | No calendar write skew or partial multi-room hold |
| Expire / confirm / cancel | Current booking state, deadline and claim ownership in one transaction | No duplicate release, resurrection or stale-worker claim deletion |
| Itinerary day/child edit or clone | Parent guard and coherent snapshot | No orphaned child, mixed clone, stale privacy eligibility or accidental source edit |
| Payment / refund recovery | Durable operation identity, verified provider state, bounded retry/reconciliation | No blind second charge/refund or invented successful outcome |
| Required notifications / admin audit | Same-transaction record or durable typed work | No required effect lost after an application crash |

The [common conventions](ARCHITECTURE.md) define DTO/operation/database/transaction enforcement, integer/decimal representations, safe update rules, pagination and migration ownership.

## Requirement coverage and boundaries

All 104 mandatory descriptions were reread during this review. Domain documents cover their persistence needs and identify behavioral verification scenarios. This is **design coverage**, not implementation acceptance or proof that each requirement passes.

- ACC identity/access, FLT inventory/bookings, HTL inventory/reservations/reviews, PAY financial outcomes, ITN planning/budget/FX and BLG interactions map to the linked owners above.
- GEN-01/07/08/09/10/11/12/13 require notifications, audit, media, reports/moderation, lifecycle, reference setup and backend enforcement.
- GEN-02/03/04/05 and GEN-14..17 also impose API/frontend behavior; they do not justify extra collections. Cookie security and role scopes require contracts and real integration checks, not merely fields.
- Automatic booking-to-budget links, social graphs/DMs, real-time messaging and recommendation stores remain outside this schema's mandatory scope.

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

These integration workflows are design proposals and acceptance obligations, not implemented booking/payment operations. See the [open decision register](DECISIONS.md#contract-review-register) before implementing affected transitions or financial storage.
