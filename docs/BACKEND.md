# Backend design and business rules

[Developer guide](DEVELOPER_GUIDE.md) · [Repository file map](REPOSITORY_STRUCTURE.md)

For the current integrated release, configuration-dependent capabilities and remaining acceptance gates, see [current project status](CURRENT_STATUS.md). This document remains the authority for backend ownership, contracts and domain rules.

This is the single design reference for module ownership, persistence conventions, approved decisions and domain rules. Code/Swagger defines implemented behavior; [verification evidence](DEVELOPER_GUIDE.md#evidence-boundary-and-remaining-work) and [sprint tasks](sprint-tasks.json) distinguish accepted backend behavior from remaining frontend, rollout and optional work.

- [Architecture and ownership](#architecture-and-ownership)
- [Scope, source authority and decisions](#scope-and-decisions)
- [Business domains](#business-domains): [accounts](#accounts), [flights](#flights), [hotels](#hotels), [payments](#payments), [itineraries](#itineraries), [community](#community), [shared services](#shared)

## Architecture and ownership

### Architecture: agreed

Use one NestJS backend, one Next.js frontend, and one shared MongoDB Atlas application database. Organize by business feature with clear domain boundaries and simple internal layers. This is a modular monolith, not independently deployed microservices.

- DDD guides business language, ownership, and consistency boundaries.
- Controllers handle HTTP validation and responses; owning-domain operations enforce business rules; persistence stays private to its domain.
- Keep business decision/calculation functions pure and typed. Use Nest-required classes and external adapters without introducing domain inheritance hierarchies.
- Publish narrow typed operations/read contracts. Do not export Mongoose models or mutate another domain's collections.
- Keep dependencies acyclic. A thin integration layer coordinates payment outcomes with feature-owned booking operations; it does not become a universal booking engine.
- External Stripe calls cannot be part of a MongoDB transaction. Durable state, conditional transitions, idempotent operations, and recovery coordinate them.
- One shared database does not mean shared ownership of every collection. Runtime enforcement, static boundary checks, domain tests, review, and data constraints have separate responsibilities.

### Final responsibility map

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

### Ownership enforcement

1. The domain owner authors or reviews rule/schema changes. Ziad authorizes merges; review and direct-update rules follow the active phase in [team workflow](DEVELOPER_GUIDE.md#github-and-contribution-rules). Saadallah supports critical transaction review; his approval is not a gate on owner bootstrap.
2. Nest modules export only narrow operations/read types. Keep schemas, Mongoose models, and persistence helpers internal. The static boundary checker rejects recognized cross-domain persistence imports. Avoiding dependency cycles remains an architecture/review obligation; the current checker is not a complete dependency-cycle or runtime isolation proof.
3. A domain operation rechecks business invariants for HTTP, job, and Stripe callers. Controllers are not the only enforcement point.
4. Administration uses the relevant owner's operations. Accounts own identity/status; Flights/Hotels own their providers and bookings; Community owns reports; each content owner applies moderation to its own resources.
5. CODEOWNERS supplies review routing, not runtime authorization or an automatic requirement for every listed owner to approve. Branch governance follows the current owner-bootstrap exception while preserving Ziad's merge authority and permitting peer review.
6. Personal runtime database credentials do not create per-module database access isolation. Application boundaries, review, validation, and database constraints jointly prevent accidental bypasses.

### Integration without circular dependencies

Infrastructure provides connection/transaction scope, clock, logging, and provider adapters. Domain operations consume explicit inputs and infrastructure capabilities. A thin application workflow composes domain operations where one request spans identities, providers, reservations, and payments.

For a Stripe outcome, the workflow obtains verified payment facts from Payments and invokes the appropriate Flights/Hotels confirmation operation. That operation owns hold validity and inventory mutation. Payments does not inject a foreign Mongoose model. Domain operations never accept a client-asserted successful payment.

For self-deactivation, the application workflow checks booking eligibility through Flights/Hotels and invokes Accounts' state operation; Accounts does not import those domains back. Confirmation and deactivation must coordinate on the account guard where required, so a check cannot become stale before commit. The approved C-04 convention invalidates/releases pending claims without altering their original expiry or preserved Confirmed bookings; see the [decision register](BACKEND.md#contract-review-register).

### Persistence conventions

These conventions govern persistence and transaction boundaries. Implemented scope is stated in the business-domain sections below and the coverage matrix; environment readiness is recorded separately. Pin versions through manifests/lockfile and apply setup using [setup instructions](DEVELOPER_GUIDE.md#first-clone-and-daily-development).

#### Field types

| Type | Storage and API meaning |
| --- | --- |
| ObjectId | MongoDB ObjectId for application records; serialize as an opaque string in API DTOs |
| ReferenceId | The exact supplied country/city/airport/attraction string identifier; do not replace it with a newly invented public ID |
| Instant | BSON Date representing an absolute UTC instant; API ISO 8601 timestamp with `Z` |
| LocalDate | Valid calendar date string `YYYY-MM-DD`; never turn it into an implicit server-local midnight |
| LocalTime | Valid 24-hour `HH:mm` value, interpreted with an explicit IANA time zone |
| Minor | Non-negative safe integer EGP minor units; provider prices must be positive; currency is EGP |
| DecimalAmount | Finite non-negative decimal value stored as Decimal128; serialize as a decimal string, not raw BSON |
| ExchangeRate | Finite positive decimal, using decimal arithmetic; do not multiply financial amounts through uncontrolled binary floating-point conversions |
| TimeZone | Valid IANA zone; airports use the supplied values; hotels store a validated zone derived from their reference city mapping |

Use uppercase currency codes in application contracts. Stripe adapters translate to Stripe's expected representation. Booking EGP values and source-currency budget values are distinct types. EGP transaction currency is independent of the USD FX reference base and the seven supported itinerary currencies. This release accepts only fresh isolated EGP evaluation databases; existing USD databases require their original compatible release and are never converted or relabeled. Round display/refund results deliberately to the target currency precision; use half-up rounding and preserve exact full refunds.

Unless a model says otherwise, it has `_id`, `createdAt`, and `updatedAt`. Immutable facts need no meaningless update timestamp. Add a revision only where an operation uses it for concurrency coordination.

Application fields use camelCase; model/type names use PascalCase. Collection names are explicit, not left to Mongoose pluralization. Use singular `...Id` for one reference and plural `...Ids` for arrays. Reference records retain their source string `_id`; application records use ObjectId unless a named coordination record explicitly defines a natural key. Embedded values have no automatic Mongoose `_id` unless their identity is needed, such as itinerary days and booking passengers.

Use Mongoose Number for safe integer cents/counters, with integer and safe-range checks. Do not declare a MongoDB validator accepting only BSON `int`/`long` while the adapter writes numeric doubles. Decimal128 amounts/rates stay decimal strings at API boundaries. Reject fractional cents for EGP provider prices rather than silently rounding a submitted price. Display and derived calculations follow the explicit rounding policy.

No missing value is represented as a fabricated zero. A nullable field is written explicitly as null; arrays start empty only where the creation operation explicitly supplies that valid state. Data creation rules are not default function parameters.

#### Boundary rules

Domain models and persistence operations are private. Public inputs/results use named strict types and never expose a Mongoose document. Shared transactional operations may accept an opaque infrastructure transaction scope; the scope does not expose another domain's model. Critical workflows use one shared MongoDB transaction rather than nested independent commits.

Controllers apply format validation and explicit field allowlists. Owning-domain operations enforce business rules for all callers. Database constraints supply uniqueness and concurrency backstops. A `ref` annotation is not a foreign key: validate referenced records and relationships.

##### Enforcement responsibilities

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

#### State families

- Account: Active, Suspended, Deactivated.
- Provider: Active, Deactivated; separate from moderator account state.
- Flight: Scheduled, Cancelled, Departed.
- Booking: PendingPayment, Confirmed, Completed, Expired, Cancelled. Display PendingPayment as “Pending Payment”.
- Refund: Pending, Refunded, Failed.
- Post publication: Draft, Published.
- Content moderation: Visible, Hidden; independent of publication. Deletion follows the owning resource's retention policy.
- Inventory claims and background-work processing have their own states; they do not introduce new booking lifecycle states.

Booking transitions follow GEN-11. State changes condition on the current state and relevant deadlines, so retries cannot confirm/cancel/release twice. Customer-visible state must reflect expiry even when a housekeeping worker is delayed; reconcile overdue records through the owner operation.

#### Historical and mutable information

Keep accepted financial/policy facts in immutable booking snapshots. Current provider policies and prices remain on their providers/embedded cabins or rooms. Current flight schedules are operational data: Flights derives effective booking dates/completion timing from current Flight records, without rewriting accepted prices, policies or selected-schedule snapshots.

Use separate image associations for itinerary clones while referencing immutable media bytes. Removing an original association must not break a clone. Private media reads must honor the owning content's visibility.

#### Uniqueness and query indexes

- Use partial unique indexes for identifiers assigned later, such as booking references or Stripe IDs. Multiple missing/null values must not collide.
- Use disjoint `FLT-` and `HTL-` booking-reference prefixes, plus uniqueness within each booking collection, to keep references unique across both domains.
- Each mutable idempotent operation records its request key and a request fingerprint. Reusing a key with different input is a conflict; retrying the same input returns the same operation/resource without extending the hold.
- Indexes belong to the owning model and are applied through reviewed explicit setup commands. Do not rely on each local server to build or destructively synchronize them.
- Query indexes must correspond to a documented filter/sort. Verify explain plans before adding speculative indexes; computed availability and interaction ranking need a query design as well.
- Paginated reads use the required page size ten, with `_id` as a stable final tie-breaker. Apply visibility, author-status and permission filters before pagination and total counts; filtering a page afterwards gives incorrect results.
- A unique multikey index does not enforce unique cabin classes or tags within one document. Enforce those bounded-array constraints in the owning operation and collection validator. Do not compound indexes across two independently array-valued paths.
- TTL is for housekeeping, not business transitions. Never TTL-delete booking/payment/refund history. Authorization and expiry compare real deadlines before effects.

#### Dates, calculations, and daily boundaries

The accepted conventions are maintained in [approved decisions](BACKEND.md#scope-and-decisions). Their persistence consequences are:

- Flight segment snapshots contain per-segment passenger categories, seat demand, and price calculations.
- Flight duplicate detection uses the departure airport's local departure date, alongside the airline and flight number.
- Hotel stays use `[checkInDate, checkOutDate)`. Room nights exclude checkout day; adjacent stays are allowed.
- Hotel bookings retain the relevant time zone, check-in/out times, and policy snapshot. Local-date cancellation eligibility is distinct from checkout-time completion.
- Itinerary dates and city groups derive from start date and ordered stable day IDs; do not store independently editable day numbers/dates.
- DST-invalid local flight times are rejected. Ambiguous local times require an explicit validated offset/choice, not silent guessing.

#### Retention and deletion

Keep financial and booking records, accepted policies, processing receipts needed for idempotence, and audit evidence. Account deactivation retains identity references and renders the required “Deleted user” labels. A room with reservation history cannot be physically deleted. Content deletion and cascading child cleanup are owning-domain operations; itinerary clones remain independent.

### Recommended document model

Use domain-owned collections for independently queried or potentially growing records. The table highlights storage boundaries; the complete collection inventory is owned by setup/model-registry.ts and each domain schema. Embed small values that belong to one aggregate and change together. Preserve accepted booking facts as snapshots; derive current views from their owning source. This follows [MongoDB's modeling guidance](https://www.mongodb.com/docs/manual/data-modeling/best-practices/) and the agreed modular monolith.

| Domain | Representative collections | Embedded values / design reason |
| --- | --- | --- |
| [Identity](BACKEND.md#accounts) | users, authSessions, accountRequestKeys, identityTokens | Role/provider assignment and registration consent belong to User. Sessions and administrator request keys have independent records. |
| [Flights](BACKEND.md#flights) | airlines, flights, flightBookings, flightSeatAssignments | Flight embeds at most four cabins. Booking embeds one/two segment snapshots and passenger charges; no separate inventory/passenger-profile collection. |
| [Hotels](BACKEND.md#hotels) | hotels, rooms, roomAvailabilityRanges, roomNightInventory, hotelBookings, reviews | Separate physical rooms and sparse room/night claims; reservation embeds its accepted room/guest/price/policy facts. |
| [Payments](BACKEND.md#payments) | payments, paymentIntentAttempts, refunds, stripeEventReceipts, pendingPaymentActions, paymentRequestKeys | One logical payment per typed booking; provider-intent generations retain identities for safe retries. Safe non-card operational metadata is user-approved under C-03; authoritative course confirmation remains outstanding. |
| [Itineraries](BACKEND.md#itineraries) | itineraries, activities, budgetEntries, transportCosts, exchangeRateSnapshots, fxRefreshClaims, itineraryCreationRecords, itineraryDayCreationRecords, itineraryChildCreationRecords, itineraryBookingLinks | Itinerary embeds at most 60 ordered stable-ID days; growing child records and daily rate/refresh coordination and creation-idempotency records stay separate. |
| [Community](BACKEND.md#community) | posts, comments, likes, reports | Tags/images are bounded Post arrays. Comments/likes/reports are separate so posts cannot grow without bound. |
| [Favourites](BACKEND.md#favourites) | favourites, favouriteCreationRecords | One record per owner/kind/target with no stored title; the target owner decides visibility and title on every read. |
| [Shared capabilities](BACKEND.md#shared) | countries, cities, airports, attractions, supportedCurrencies, mediaAssets, mediaFiles, notifications, auditRecords, integrationTasks, emailOutbox | Exact source identifiers; independent target asset associations and immutable bounded MongoDB files, recipient notifications, append-only audit and typed durable fan-out work. |

The integrated application defines 52 domain-owned collections. Their validators/indexes and the users.emailVerifiedAt adoption are applied to shared development as recorded in the [current readiness evidence](DEVELOPER_GUIDE.md#current-shared-development-readiness). Other targets require their own reviewed owner migration. This is a collection inventory, not a service-per-collection architecture. Code owns implemented field/index definitions.

### Why these choices

| Question | Recommended answer and tradeoff |
| --- | --- |
| Embedded cabins or separate inventory? | Ziad chose embedded cabins: fixed maximum four, fetched with Flight, shared schedule/capacity guard. Separate inventory would add documents/transactions while the same flight guard still serializes holds. |
| One booking collection for everything? | Keep FlightBooking and HotelBooking distinct. Their inventory, passenger/guest rules and cancellation clocks differ; Payments uses a typed reference to exactly one of them. |
| Recalculate old prices from providers? | Never. Accepted fare, baggage, room price and policy snapshots explain the original transaction after provider edits. This is deliberate historical duplication. |
| Copy current flight dates into every booking? | Derive effective dates from current Flight records inside Flights. Keep selected dates only as historical facts. This avoids stale operational copies and all-booking schedule rewrites. |
| Store totals everywhere? | Persist the agreed booking total for payment. Derive itinerary totals, review averages, public interaction counts, excerpts and day numbers; add materialized projections only after measured need and a consistency design. |
| Solve concurrency with more indexes? | Indexes enforce email/room/like/review/request uniqueness and room-night exclusion. Guards and transactions enforce capacity, availability edits, privacy races and multi-record all-or-nothing effects. |
| Require queues/microservices? | Use small durable receipt/action/task records in the existing database and NestJS process. These serve concrete recovery requirements; no Kafka, Redis queue or separate deployment is proposed. |

### Relationships

The diagrams include structural payment/integration records whose business handlers remain unimplemented. They are logical references and cardinalities, not MongoDB-enforced foreign keys. Cross-domain references never grant permission to import another module's Mongoose model. Embedded values are described in the field documents rather than drawn as separate collections.

#### Booking and payment relationships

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

#### Itinerary and reference relationships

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

#### Community relationships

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

### Critical consistency review

| Operation | Shared guard / database backstop | Required outcome |
| --- | --- | --- |
| Register / like / review / report | Unique identity or association index | One winning insert; useful conflict or idempotent response |
| Flight hold | Active identity/provider and relevant Flight guard writes; booking request uniqueness | Both legs' capacity changes and booking creation commit together |
| Schedule edit | Relevant Flight guards and validation of any existing booking, including the other round-trip leg | Compatible edit only; accepted price/policy history stays unchanged |
| Hotel hold / calendar edit | Relevant Hotel/Room guards; unique physical room/night claims | No calendar write skew or partial multi-room hold |
| Expire / confirm / cancel | Current booking state, deadline and claim ownership in one transaction | No duplicate release, resurrection or stale-worker claim deletion |
| Itinerary day/child edit or clone | Parent guard and coherent snapshot | No orphaned child, mixed clone, stale privacy eligibility or accidental source edit |
| Payment / refund recovery | Durable operation identity, verified provider state, bounded retry/reconciliation | No blind second charge/refund or invented successful outcome |
| Required notifications / admin audit | Same-transaction record or durable typed work | No required effect lost after an application crash |

The [common conventions](BACKEND.md#architecture-and-ownership) define DTO/operation/database/transaction enforcement, integer/decimal representations, safe update rules, pagination and migration ownership.

### Requirement coverage and boundaries

All 104 mandatory descriptions were reread during this review. Domain documents cover their persistence needs and identify behavioral verification scenarios. This is **design coverage**, not implementation acceptance or proof that each requirement passes.

- ACC identity/access, FLT inventory/bookings, HTL inventory/reservations/reviews, PAY financial outcomes, ITN planning/budget/FX and BLG interactions map to the linked owners above.
- GEN-01/07/08/09/10/11/12/13 require notifications, audit, media, reports/moderation, lifecycle, reference setup and backend enforcement.
- GEN-02/03/04/05 and GEN-14..17 also impose API/frontend behavior; they do not justify extra collections. Cookie security and role scopes require contracts and real integration checks, not merely fields.
- Automatic booking-to-budget links, social graphs/DMs, real-time messaging and recommendation stores remain outside this schema's mandatory scope.

### Preview, hold, acceptance, and payment boundary

**Approved contract:** Use an explicit server-computed, non-reserving booking preview before the hold. This is a typed result, not a new Draft booking state or an additional persistent quote collection.

The preview includes normalized selection, per-segment/per-room calculations, EGP total, policy versions, and a deterministic fingerprint of the pricing/policy facts shown. The fingerprint is freshness evidence, not an authorization credential or a trusted client price.

When proceeding to payment, the domain receives the full selection, expected preview fingerprint, and idempotency key. It recomputes current facts, rejects a changed quote explicitly, rechecks inventory/provider/time rules, and creates a ten-minute PendingPayment booking with snapshots atomically. Retries with identical input return that booking and do not restart its clock.

The traveler then reads and accepts the held booking's policy snapshot. Payment creation is blocked until acceptance is recorded. Payments derives the owner, amount, currency, and deadline from trusted booking facts. The browser never supplies an authoritative payment amount.

The approved [HTTP catalog](api/foundation-contracts.json) maps POST `/flight-bookings` to this non-reserving preview and POST `/flight-bookings/hold` to reservation creation. Hotel preview has a supporting endpoint; POST `/hotel-bookings` creates the hold. There is no Draft booking state or redundant reservation creation route.

### Transaction and recovery boundaries

- Flight hold: both selected segments' embedded cabin counts, booking creation, and request-key uniqueness succeed together. Mutate the relevant Flight guards so scheduling, cancellation, and capacity edits cannot race past the hold checks.
- Hotel hold: every selected room/night and booking creation succeed together. Reservation, availability, blocking, deletion, and occupancy operations share the appropriate room guard. Unique room-night claims alone do not prevent booking-vs-blocking write skew.
- Release and confirmation predicate on the current booking state and claim owner. A late expiry worker must not release a newer booking's inventory.
- Policy/price/selected-schedule snapshots stay stable for the held booking. Effective travel timing derives from current Flight records; current date filters/completion recheck those facts, preserving original prices/policies as history.
- External Stripe work happens outside database transactions. Durable action records and provider idempotency make interrupted financial operations recoverable.
- Multiple local backend processes coordinate claims through MongoDB. In-memory locks, queues, or “already processed” sets cannot enforce shared correctness.
- Once Expired with inventory released, a booking cannot be revived. A later successful payment creates one full refund effect, with actual refund status and notification.
- Late Stripe webhook policy (approved 20 November 2026): use the verified provider success instant, which must be strictly before the original hold deadline. Processing after that deadline may confirm only if the booking remains PendingPayment and its original claims are still held and eligible. If expiry or invalidation already released those claims, never revive the booking; Payments creates one full compensation refund with durable recovery. There is no grace period or hold extension. Real cross-domain composition and Stripe integration still require acceptance testing.
- Notifications/audit/actions that must accompany a state change need a durable record in the transaction or an equivalent proven recovery mechanism. Fire-and-forget events are insufficient for required effects.

These approved contracts are acceptance obligations, not implemented booking/payment workflows. [Decisions](BACKEND.md#contract-review-register) records the resolved project conventions and outstanding C-03 course uncertainty; [coverage](requirements/foundation-coverage.json) distinguishes planned backend/frontend acceptance and actual starter evidence.

## Scope and decisions

This register owns approval status. The original workbook/PDF remain authoritative. Ziad approved the foundation conventions below on 11 November 2026; approved contracts and structural persistence do not establish implemented business workflows.

### Sources and precedence

1. [`Final_ SP1_Reviewed_Requirements.xlsx`](course-material/sources/Final_%20SP1_Reviewed_Requirements.xlsx): 104 mandatory and 11 bonus records.
2. [`Project Description.pdf`](course-material/sources/Project%20Description.pdf): architecture, milestone scope, API expectations and deliverables, read together with the workbook.
3. [`Mock Data.xlsx`](course-material/sources/Mock%20Data.xlsx): exact evaluation identifiers; eight countries/cities/airports/attractions and seven currencies.
4. User-approved project conventions resolve omissions without rewriting the original sources.

The user explicitly excludes **all lab-derived project requirements**, including any Spec Kit/constitution/spec/plan/task submission obligation. Labs can explain concepts but do not add project scope. Source snapshots in [requirements](DEVELOPER_GUIDE.md#reference-and-contract-files) retain provenance and full requirement wording; do not duplicate or edit their descriptions to change scope.

The PDF's 119 illustrative method/path pairs (110 mandatory, nine optional) are mapped individually in the [field-level API catalog](api/foundation-contracts.json). Supporting operations close notification/media/report/preview/FX/pagination gaps. [Requirement coverage](requirements/foundation-coverage.json) and [CRAFT sprint briefs](sprint-tasks.json) separate approved contracts, starter evidence, backend work and frontend acceptance.

### Goals and optional scope

- Mandatory backend and Swagger evaluation: **20 November 2026**; frontend and integration: **11 December 2026**. Exact submission times remain unconfirmed.
- Mandatory itinerary budgeting/FX belongs to backend delivery. Complete mandatory workflows before bonuses.
- Ten workbook bonus backends are implemented, including opt-in email identity/notifications, analytics and favourites. FLT-27 flight-change code is now implemented and integrated at `bb2d0d2`, but production activation and genuine provider qualification remain deferred under [issue #25](https://github.com/elshayeb0/kfc-airbnb-dupe/issues/25). The deployment bonus has production preparation but no public deployment; see [issue #31](https://github.com/elshayeb0/kfc-airbnb-dupe/issues/31). Optional work is not silently required by mandatory implementation.
- Docker and AI tools remain optional. Public travel-community presentation must retain required blog pages/search/pagination.
- DMs, following, recommendations and similar social extensions are separate future work owned by Ziad with no current teammate assignment or delivery date.

### Contract-review register

| ID | Authority and current decision | Consequence |
| --- | --- | --- |
| C-01 — resolved project convention | Reject schedule changes invalidating **any existing booking** age/seat/round-trip eligibility, including historical bookings. Airports are immutable once **any** booking exists. Released historical claims do not consume inventory. | Compatible schedule changes notify Confirmed passengers; no silent reclassification/charge/reassignment. |
| C-02 — resolved project convention | Cancelled flight immediately invalidates/releases pending claims; booking remains PendingPayment until its original deadline, then Expired. Never invent an early lifecycle transition. A racing captured charge is refunded fully once. | Source cancellation is immediately authoritative; durable per-booking settlement may catch up. A provider-cancelled round trip is fully refunded as a whole even if outbound already flew; preserve flown history. |
| C-03 — approved implementation interpretation; course confirmation outstanding | User approves **non-card operational metadata** for safe linkage, idempotence, provider receipts, retries and audit/recovery. This is a safe interpretation of PAY-01, not a confirmed course exception to its literal four-field wording. | Implement payment/recovery structure under this interpretation. Store no card data/client secrets/raw sensitive provider payloads. If staff interpret it differently, reconcile explicitly; do not claim staff approval. |
| C-04 — resolved project convention | Account/provider eligibility changes invalidate pending claims, release inventory and use C-02 expiry/compensation semantics. A forced password reset is a temporary access restriction, not an eligibility-epoch change; it does not itself release existing holds. Confirmed bookings remain valid under suspension/provider deactivation. Moderator suspension alone does not deactivate its provider. | Shared account/provider/booking guards prevent stale confirmation. Self-deactivation blocks every not-yet-finally-completed Confirmed trip, including ongoing. |
| C-05 — resolved project convention | Flight price filter is inclusive eligible adult-seat fare **per leg**, with independent outbound/return options; exact DOB/fees at preview/hold. Keyword matching is normalized case-insensitive literal substring of the named fields, not assumed text-index behavior. Day city must belong to selected itinerary country; reject removing a used country. | Validate min<=max; stable filter/rank/page contracts are explicit in the API catalog. |
| C-06 — resolved project convention | Add no unrequested hotel room-night business cap. Preplan exact room-night work; platform failure must return an actionable all-or-nothing error. | Never split/truncate accepted reservation; review operational workload and transaction limits with meaningful tests before claiming capacity. |

### Approved cross-domain conventions

| Concern | Convention |
| --- | --- |
| Shared development database | PDF §8.11 shared database is the default. One personal login per teammate, not a shared credential. Preserve existing records and credentials; no shared cleanup. Only Ziad runs schema/seed/migration commands. [Setup](DEVELOPER_GUIDE.md#first-clone-and-daily-development) owns privileges/commands. |
| Distinct roles | RegisteredUser has traveler actions; every role can manage its own profile/password. Moderator scopes do not imply traveler capability. Temporary-password sessions only support password resolution/identity/logout. |
| Password changes | Change/reset revokes **all** sessions; fresh login required. Admin temporary credential forces replacement before ordinary features. While mustChangePassword is true, new bookings and pending-hold confirmation are blocked. Existing holds retain their claims and original deadline; following password replacement, they may confirm if still valid and not already compensated. Confirmed bookings persist. |
| Provider setup | Admin creates provider profile; missing policies/times are explicitly unconfigured. Assigned moderator configures them; only complete active providers are bookable. |
| Money and policy | Booking/payment/refund EGP minor units; retain accepted price/policy snapshots. Budget original amounts/currencies remain exact decimal values. Full refunds preserve exact paid cents. |
| Clocks | Flight cancellation tiers use complete24h periods; close at departure. Hotel tiers use local calendar days; close at check-in-date start. Complete after final flight arrival / accepted local hotel checkout time. |
| Payment deadline | Verified succeeded-event time must be **strictly before** original hold deadline AND claims must still be owned/eligible. Never revive released/invalidated/expired booking. Retry never extends fixed10min hold. |
| Calendar edits | Removing bookability preserves earlier accepted unexpired hotel holds; blocking/deactivation/deletion reject overlapping live holds/Confirmed claims. Room occupancy edits affect new reservations only. Calendar includes explicit Held/Unavailable. |
| Booking groups | Required Upcoming/Past/Cancelled plus separate PendingPayment/Expired groups; no fake confirmation reference for held rooms. |
| Preview | Flight POST `/flight-bookings` is non-reserving summary; `/flight-bookings/hold` reserves. Hotel supporting preview precedes POST `/hotel-bookings`. Reprice/fingerprint/claim checks at hold; no Draft booking state. |
| Budget/FX | Half-up each converted entry to target minor unit then sum. First conversion each UTC day acquires shared DB refresh claim; publish complete supported snapshot, use last complete cache on outage, fail visibly if none. |
| Media | Immutable bounded MongoDB binary files and independent target associations, with authorized Nest URLs. No per-laptop filesystem authority; clone associations survive source removal. |
| Content | Plain text. Public counts include only publicly visible comments/reviews; deactivated authors' retained comments/reviews display Deleted user and count. Posts/public itineraries hidden for deactivated author, public author page404. |
| Publication and clone | Unpublish preserves private interactions/first publication date; editing hidden content does not unhide. Clone records root original creator and immediate source with independent children/attachments. |
| Administration | Ordinary private itineraries remain owner-only; administrators use narrow moderation evidence/hidden-content views. Booking date filters are inclusive effective travel-start calendar dates. |
| Own comment management | Narrow owner-only comment read/edit/delete can work with inaccessible parent without revealing parent content. |
| Review deletion | One lifetime review identity per completed booking; deletion tombstone prevents replacement review. |
| Recovery/notifications | Source commit immediately changes visibility/new-claim eligibility; durable bounded per-booking settlement is recoverable. Refund notification follows verified final provider result; Pending remains visible in reads; distinct verified later correction produces distinct update. |

### Remaining external inputs

Stripe test credentials and FXRatesAPI access still require secure setup and live evidence. The replacement Atlas environment has user-reported initialization and owner/runtime verification; [the developer guide](DEVELOPER_GUIDE.md#evidence-boundary-and-remaining-work) owns those results and the outstanding teammate-machine clean-clone check. Its [access policy](DEVELOPER_GUIDE.md#atlas-privileges-and-ownership) records the chosen shared-development network rule. Contributor acceptance and exact submission times remain operational inputs, not reasons to duplicate completed starter tasks.

Update this owning register, domain contracts and affected task when course clarification changes a convention. GitHub remains the live assignment/progress authority; local sprint briefs have not created or edited issues.

## Business domains

### Accounts

Requirement references: ACC-01/04/05/06/07a/08/09/10/11/12/13/14/15/16/17/18/19, BON-01, ACC-02/07; related GEN-07/10/13, GEN-01-B.

#### Current implementation

Registration/login/me/refresh/logout, own profile read/update, administrator account listing, self-service password change, audited administrator password reset and moderator creation, explicit administrator seed, live session/role/provider guards and starter browser flow exist. Password replacement verifies the current credential and atomically revokes all sessions; temporary-password sessions may use this operation. Additive nested field errors and duplicate-email mapping are implemented; starter login/register render field messages and preserve failed inputs. User/AuthSession definitions include eligibility coordination. Actual `readBookingEligibility`, transactional `guardBookingEligibility`, transactional `guardPublicAuthor` (Active or Suspended author, null when deactivated; used by ITN-21 cloning), `readPublicAuthors` and literal-name author lookup are available through narrow contracts; `OptionalAuthGuard` treats only an absent access cookie as a guest and authenticates any supplied cookie like `AuthGuard`; guards perform real revision writes and preserve content update times. Administrators can suspend and reactivate registered users and moderators, and can change provider status independently. A registered user can self-deactivate after their final Confirmed trip finishes. The lifecycle workflow composes Accounts with owning Flights and Hotels operations in one transaction, so eligibility, session revocation, whole-hold release, audit and recipient notices commit together. Pending bookings keep their original expiry and Confirmed bookings stay valid. The admin booking list is read-only, filters current local travel-start dates inclusively, and includes current verified refund states through Payments. [Lifecycle acceptance](../apps/api/test/account-lifecycle-http.test.mjs) covers role scope, visible content, payment races and fixed hold deadlines. BON-01 provider analytics (implemented with Ziad's approval, PR for #29; contract change pending his review): `GET /api/admin/analytics?fromDate&toDate[&page]` is composed by `AdminAnalyticsWorkflow` in the same lifecycle module, so it adds no module edge. See [Administrator analytics](#administrator-analytics-bon-01). `/admin/foundation` is a proof route, not completed administration. Source: [accounts](../apps/api/src/modules/accounts), [public contract types](../apps/api/src/modules/accounts/contracts.ts).

#### Approved business and integration rules

- RegisteredUser alone has traveler capabilities. Every role may manage its own name/phone/currency/password. Guest is unauthenticated, never a persisted role. Role/provider/status/owner fields are server-owned.
- Explicit admin seed only; never admin self-registration or silent elevation/reset. Moderator creation references exactly one existing matching provider; no uniqueness assumption that a provider has just one moderator.
- Salted password hashes only; five consecutive failed attempts lock15min; success resets. All password changes/resets revoke all sessions and require fresh login. Temporary credentials force replacement before normal features.
- Access JWT is five minutes; every authenticated request rechecks account/session. Thirty-minute inactivity enforced at runtime regardless of TTL/cookie lifetime. Refresh rotation has one winner; logout revokes and clears both cookies.
- `__Host-travel_access`/`__Host-travel_refresh` remain Secure/HttpOnly/SameSite=Strict, Path=/, no Domain. Browser auth mutations share Web Lock. No JavaScript-readable credential storage; exact allowed Origin for browser mutations, provider signature for webhook.
- Self-deactivation rejects any not-finally-completed Confirmed booking, including ongoing. Suspension/provider deactivation preserve Confirmed bookings. Pending eligibility invalidation releases claims and compensates racing capture under C-02/C-04, without restarting clock or inventing state.
- Moderator suspension is separate from provider deactivation. Suspended registered-user content stays visible until explicit moderation; deactivated author public posts/itineraries disappear, retained comments/reviews show Deleted user.
- Admin booking view is read-only and uses inclusive effective travel-start calendar dates. Ordinary private itineraries stay owner-only; narrow moderation evidence is separate.
- User eligibilityEpoch/eligibilityChangedAt and guard writes coordinate critical workflows; no client-submitted eligibility assertion. Administration composes owner operations without mutating foreign models.

#### Administrator analytics (BON-01)

- Access: an active Administrator without a temporary password. `requireAdministrator` runs in the same snapshot transaction as the reads, for HTTP and programmatic callers.
- Period: `fromDate`/`toDate` are required real `YYYY-MM-DD` dates, inclusive **UTC** calendar days ([fromDate 00:00Z, toDate+1 00:00Z)), `fromDate <= toDate`, at most **366 days** (one leap year); `page` defaults to 1. Unknown fields are 400.
- Accounting (cash basis):
  - `grossRevenueMinor` = payments whose successful provider attempt's verified `succeededAt` is in the period.
  - `refundedMinor` = refunds with status `Refunded` whose `completedAt` is in the period.
  - `revenueMinor` = gross − refunded. It is **negative** when the period holds only refunds of earlier payments, so the field is a signed integer (approved contract).
  - `bookingCount` = bookings whose payment succeeded in the period.
  - Pending/Failed refunds, unpaid payments and other attempts never count. A late-success payment that was compensated counts in both gross and refunded. All values are EGP safe-integer minor units.
- Providers: a provider appears when it has any counted payment or refund in the period, deactivated ones included, with its current name. A flight booking belongs to its outbound (first-segment) airline, as in the admin booking list and the outbound cancellation tiers; a hotel booking belongs to its hotel. Order: net descending, then `providerId`, then kind; ten per page with `total`.
- Data access, through owning-domain exports only:
  - Payments `PAYMENT_REVENUE_READER.readBookingCashFacts(period, scope)`: per-booking cents, no payer/attempt/refund/Stripe identities.
  - Flights and Hotels `readBookingProviders(bookingIds, scope)` on their lifecycle services: provider id and current name.
- Index note for the owner (not added): the period filters scan `paymentIntentAttempts.succeededAt` and `refunds.status + completedAt`. Recommended after an explain plan: `paymentIntentAttempts {succeededAt: 1}` (partial: `succeededAt` is a date) and `refunds {status: 1, completedAt: 1}`. No collection, validator or index changes in this slice.

#### Email identity bonus (ACC-02, ACC-07)

Implemented with Ziad's approval, following his 20 November design on #24, behind `BONUS_IDENTITY_ENABLED` (default `false`). While disabled, registration, login, booking and every mandatory flow are unchanged: no email is queued, the identity routes answer 404 and SMTP is never needed. ACC-07a administrator temporary-password reset stays separate.

- Tokens (`identityTokens`):
  - 32 random bytes (base64url, 43 characters) are emailed; only the SHA-256 digest is stored, with purpose, account, expiry and consumed/superseded instants.
  - A token is usable once, before its expiry, and only while no newer token of the same purpose exists.
  - Consumption is a conditional update inside a transaction, so concurrent redemptions have exactly one winner.
  - Expiry is checked by the operation, never by TTL.
- Verification (ACC-02):
  - Registration creates the account, a 24-hour verification token and its email in one transaction.
  - `GET /api/auth/verify-email?token=` sets `emailVerifiedAt`.
  - `POST /api/auth/resend-verification` (signed-in, active, unverified traveller) sends a new link at most once a minute (429 `RESEND_COOLDOWN`); the new link supersedes the old one.
  - Unknown, used, superseded and expired links, and links of deactivated accounts, all answer the same 404.
  - Existing accounts keep `emailVerifiedAt: null` (no invented evidence), so after the bonus is enabled they must verify through resend before booking.
- Booking enforcement:
  - `AccountEligibility.emailVerified` is false only for an unverified traveller while the bonus is enabled. Flights and Hotels hold creation reject that traveller with 403 `EMAIL_NOT_VERIFIED`.
  - The hold transactions take the new `guardNewBookingEligibility`, which also requires a verified email, so a racing request cannot skip verification.
  - Confirming an existing hold keeps `guardBookingEligibility`, so a hold created before the bonus was enabled can still be paid.
- Recovery (ACC-07):
  - `POST /api/auth/forgot-password` always answers the same 202 `{accepted:true}` after a fixed minimum of 400 ms. A token is generated for every request, so known and unknown emails do similar work.
  - Only an Active RegisteredUser gets an email: a reset link valid for exactly 30 minutes, at most one new email per account per minute. A newer request supersedes older links. Suspended, deactivated and staff accounts get nothing.
  - `POST /api/auth/reset-password` does all of this in one transaction: it consumes the token, replaces the password, clears `mustChangePassword` and the failed-login lock, and revokes every session.
  - A suspended or deactivated account gets 409 `ACCOUNT_NOT_ELIGIBLE`, and its token stays unused.
- Rate limiting: per-account one-minute cooldowns in the database (shared by every process) plus the constant answer time. Per-IP throttling belongs to the deployment proxy.
- Links point to `WEB_ORIGIN/verify-email?token=` and `WEB_ORIGIN/reset-password?token=`. The Milestone 2 frontend must provide those pages and call the API.

#### Migration notes for the owner (email identity bonus)

Owner-only schema work uses the [current Atlas readiness and transition guidance](DEVELOPER_GUIDE.md#current-shared-development-readiness). These definitions are applied and verified in shared development; other targets still require reviewed setup:
- **New `identityTokens`:** unique `{digest}`; `{userId, purpose, createdAt: -1}`; no TTL.
- **New `emailOutbox`:** unique `{deliveryKey}`; `{state, nextAttemptAt, _id}`.
- **`users` validator gains nullable `emailVerifiedAt`.** After the separately reviewed legacy-validator transition, adoption must write explicit `null` for existing unverified accounts; it never invents a verification instant.
- **`migration.test.mjs`** expects the combined 52 collections.
- **Enabling in an environment:** set `BONUS_IDENTITY_ENABLED=true`, the `SMTP_*` values and a fresh 32-byte base64 `EMAIL_PAYLOAD_KEY`. Plan for existing travellers, who must verify before their next booking.

#### Sprint slice

ACC-CORE, ACC-LIFECYCLE; REL-01 backend regression and acceptance. Existing focused foundation evidence is in [accounts.test.mjs](../apps/api/test/accounts.test.mjs); [persistence tests](../apps/api/test/persistence.test.mjs) and [server-validator tests](../apps/api/test/collection-validator.test.mjs) establish structural backstops only. Implemented backend acceptance is recorded in the coverage matrix and linked integration suites; shared-environment rollout and frontend acceptance remain separate.

### Flights

Requirement references: FLT-01/02/03/04/05/06/08/09/11/12/15/17/19/21/22/23/25/26/29/30; related PAY-01/02/03/04, ACC-11/15, GEN-01/06/11/12/13. FLT-28 seat choice is implemented (optional cabin `seatLayout`, `PATCH /api/flight-bookings/:id/seat`, private `flightSeatAssignments` with unique seat and one-seat-per-traveler indexes, free, owner of a Confirmed booking until 1 hour before departure, released on booking or flight cancellation). FLT-27 implementation is integrated at `bb2d0d2`; runtime acceptance is restricted to isolated tests and production activation remains disabled. See [FLT-27 gates](FLT-27_IMPLEMENTATION.md).

#### Current implementation

Private Airline/Flight/FlightBooking schemas, embedded cabin and booking snapshot constraints, eligibility epochs, fixed-second hold evidence, per-leg claims and source membership records exist. [Flights source](../apps/api/src/modules/flights) implements these routes in Swagger (`FlightsModule.register(accounts)` reuses the single Accounts registration):

- **Catalog (FLT-01/02/03/04/05/08/09/30):** administrator creates an unconfigured airline; the assigned moderator edits it, sets server-versioned baggage and cancellation policies (refund percentages 0 to 100 with at most two decimal places, never rounded, checked by the DTO, the owning operation and the collection validator), schedules flights from airport-local times (DST gap rejected, repeated time needs an offset), adds/edits the four keyed cabins (capacity never below booked plus live held seats) and edits times/airports (airports lock once any booking exists; edits must keep every booking's passenger types and round-trip order, including Expired/Cancelled history). `GET /airlines/:id` shows an Active airline, or the assigned moderator's own in any state. `GET /airports` lists reference airports. Views show a Scheduled flight past departure as Departed.
- **Search and details (FLT-11/12/15/17):** departure-local date, seats for every passenger, Scheduled flights of active configured airlines, optional return leg as its own page, cabin filter, inclusive adult-fare range, stable price/duration/departure sort, page 10. Seats of overdue holds are not counted. `FlightSearchService.searchFlights` (exported for ITN-26) searches one origin to several destination airports with one stable page. Flight details are public only while bookable.
- **Preview and hold (FLT-12/19/21/22):** non-reserving summary with per-leg passenger type from date of birth, infant 10% fare, extra-bag fees/limits and a fingerprint; the hold rechecks the fingerprint and, in one transaction, guards traveler, airline and exact cabin counters on every leg, with a fixed 600-second deadline set by each transaction attempt's fresh server time (which also rechecks departure) and `Idempotency-Key` replay that never extends it. Overdue holds become Expired and release seats before new claims, on replay and on reads.
- **Settlement (PAY-01/02/03, FLT-22/23):** `FlightPaymentOperations` is the approved Payments `PaymentBookingSource` for `bookingKind: 'Flight'`, exported as `FLIGHT_PAYMENT_BOOKING_SOURCE`. Every operation runs in the caller's transaction: facts with the held-terms fingerprint, held cancellation and per-leg baggage policies, owner-only acceptance strictly before the original deadline (never overwritten), confirmation and expiry. `confirmPaidBooking` rejects a non-finite success time and returns, in order, `NotPendingPayment`, `HoldInvalidated` with its real cause (recorded, or a traveler/airline/flight no longer eligible at the captured epoch), `HoldExpired` (success at or after the original hold deadline or any leg’s current departure), `PolicyNotAccepted` and `ClaimsUnavailable` (exactly one Held claim per segment); on any of these nothing is written. Otherwise held seats become booked, a unique `FLT-` reference is issued and the confirmation notice is written in the same transaction; repeats return `AlreadyConfirmed`. `expireUnpaidHold` returns `Expired`, `AlreadyFinal` or `NotYetDue` by the owner clock; owner-side expiry on reads and new claims stays, and both release claims exactly once.
- **Service (FLT-06/23/25/26/29):** `FlightLifecycleService` (exported) implements `FlightBookingReadOperations`. Owner bookings are grouped Upcoming/Past/Cancelled/PendingPayment/Expired with completion after the final current arrival; details are scoped to owner, administrator and the booked airline's moderator (document numbers masked for staff); owners and administrators may read cancellation refund amounts and status, while airline moderators receive redacted refund fields without a Payments refund lookup; owner PDF e-ticket; cancellation quote from accepted tiers, computed with Payments' pure PAY-03 basis-point calculation so the amount equals the one Payments re-checks. Owner cancellation and flight cancellation each run in one transaction: seats of legs still to fly return to inventory, a flown leg stays Consumed, and a positive refund (tier refund for the owner, 100% of the total for every Confirmed booking of a cancelled flight) is requested from Payments with the frozen policy basis; a provider cancellation also writes each traveler's notice. Pending holds on a cancelled flight are invalidated on every leg. Moderator booking list and formula-safe passenger CSV.

`POST /airlines`, `POST /flights` and `POST /flights/:id/cabins` require an `Idempotency-Key`: the private `flightRequestKeys` collection keeps one record per actor, operation and key (fingerprint and result id only, unique index applied by the reviewed setup/migration), so the same key and input replay the original result (a flight even after its departure; the future-departure rule applies only to the creating attempt) and other input is 409. Schedule edits run in one transaction that also guards the other leg of every booked round trip, so concurrent edits to opposite legs cannot both commit an invalid pair. The application connects Shared confirmation and schedule notices and exposes Flight booking operations to Payments. Flight cancellations record positive refunds through Payments in the cancellation transaction, and booking reads show the current refund state. Admin booking reads enrich the selected page with Payments refund states. For BON-01 analytics, `FlightAccountLifecycleService.readBookingProviders` maps booking ids to their outbound airline and its current name. Evidence: [lifecycle acceptance](../apps/api/test/account-lifecycle-http.test.mjs) and the isolated Flight HTTP tests.

#### Approved business and integration rules

- Admin creates airline profile with nullable unconfigured baggage/cancellation policies; assigned moderator configures them. Only active complete providers are bookable. Moderator suspension alone does not deactivate airline.
- Airport source IDs/zones are authoritative. Local date/time→UTC rejects gaps and requires explicit valid offset for ambiguity. Duplicate key is airline/normalized flight number/departure-local date. Departure instant is an effective deadline even if status worker is delayed.
- Embed at most four cabins keyed by Economy/PremiumEconomy/Business/First; no extra cabin collection or ID. Safe whole cents/capacity, held+booked<=capacity; reconcile overdue claims before availability.
- Airports are immutable after **any** booking exists. Schedule changes inspect **any existing booking**, including cancelled/expired history, for age/seat/round-trip compatibility. Released historical claims do not consume inventory. Compatible edit preserves accepted prices/policies and durably notifies confirmed travelers.
- Search price is eligible adult-seat fare per leg; independent outbound/return pages and inclusive filters; stable price/duration/departure sort. Exact DOB/baggage fee calculation belongs to preview/hold.
- Each segment evaluates DOB on its local departure date. Adult>=12, child2..11 occupy fare seat; infant<2 pays10% no seat; at least one adult and infants<=adults. Round trip owns two legs, one total/payment/reference and outbound cancellation tiers.
- POST `/flight-bookings` computes a non-reserving typed summary. Hold recomputes fingerprint, validates account/provider/flight guards and claims both legs atomically. No Draft state or client-authoritative amount. Fixed600 seconds, same request never extends.
- Only verified succeeded-event time strictly before deadline plus still-owned eligible claims confirms. Per-leg Held/Booked/Released/Consumed distinguishes inventory facts from booking lifecycle. Hold source membership intervals use half-open Flight.revision sequence for durable source-time selection.
- Flight cancellation source commit immediately hides/prevents new claims, releases pending inventory, keeps PendingPayment until original expiry then Expired. Confirmed booking cancelled whole with full original refund even after outbound flown; retain consumed/flown leg history. Racing capture compensates once.
- Traveler cancellation strictly before outbound departure; highest outbound tier <=complete24h remaining; none gives zero. Quote/confirm rechecks clock and fingerprint. Positive refund is durable action, no double release.
- Upcoming/Past/Cancelled plus PendingPayment/Expired groups. Complete only after final effective arrival. Scoped owner/admin/assigned-airline reads, owner PDF and safe CSV; never expose passenger documents in logs.

#### Sprint slice

FLT-CATALOG → FLT-HOLD → FLT-SERVICE; integrate PAY-SETTLE/SHR-NOTIFY. Feature scenarios are in [catalog](../apps/api/test/flights-airlines-http.test.mjs), [flights](../apps/api/test/flights-flights-http.test.mjs), [schedule](../apps/api/test/flights-schedule-http.test.mjs), [search](../apps/api/test/flights-search-http.test.mjs), [holds](../apps/api/test/flights-holds-http.test.mjs) and [service](../apps/api/test/flights-service-http.test.mjs) tests; [persistence tests](../apps/api/test/persistence.test.mjs) and [server-validator tests](../apps/api/test/collection-validator.test.mjs) remain structural backstops. Refund, notification and payment-source acceptance stays unverified until those integrations exist.

### Hotels

Requirement references: HTL-01/02/03/04/05/06/08/09/10/11/12/15/16/17/18/20/21/22/23/24; related PAY-01/02/03/04, ACC-11/15, GEN-01/08/11/13. HTL-26 implemented.

#### Current implementation

Hotel/Room/RoomAvailabilityRange/RoomNightInventory/HotelBooking/Review private schemas and local constraints exist, including explicit unconfigured policies/times, eligibility epochs, accepted entitlement, fixed hold clocks and lifetime review tombstone. [Narrow contracts/pure rules](../apps/api/src/modules/hotels/contracts.ts) do not establish implemented business routes. HTL-CATALOG routes exist for hotel profile/policies, rooms, bookable/blocked ranges, the moderator calendar, free-room listing and available-stay search, with HTTP scenarios in [hotels-http.test.mjs](../apps/api/test/hotels-http.test.mjs); hold/confirmation claims in those scenarios are test stand-ins until HTL-HOLD exists. Calendar writes bump the room `revision` inside a transaction as the shared room guard, which HTL-HOLD must also bump. The hotel, room and availability POSTs use actor- and operation-scoped Idempotency-Key records in the hotel-owned `hotelRequestKeys` collection (unique actor/operation/key index); hotel details use the Accounts `OptionalAuthGuard` so an assigned moderator can read their own deactivated hotel; invalid city references are the catalog 400 with `fieldErrors`. Free-room stay totals are computed exactly and a total beyond the safe-integer cent range is 400 `HOTEL_STAY_TOTAL_TOO_LARGE`, never rounded; the search operation (including the exported `searchStays`) validates guests, rooms, page, price bounds and rating itself for every caller. Hotel photos (GEN-08) and review paging on details follow with the Shared media and review integration work. HTL-HOLD adds a non-reserving `POST /hotel-bookings/preview` and an all-or-nothing `POST /hotel-bookings` ten-minute hold ([hotel-bookings-http.test.mjs](../apps/api/test/hotel-bookings-http.test.mjs)); the hold stores its Idempotency-Key in the booking's existing `clientRequestKey`/`requestFingerprint` fields, bumps the hotel and room revisions, and releases expired claims on the nights it needs. HTL-SERVICE adds owner reservation groups with reconciled expiry/completion, scoped details (owner, administrator, assigned moderator), the moderator reservation list, the cancellation refund quote (accepted tiers, local calendar days, half-up cents), `completeDueStays`, and one lifetime review per completed stay with tombstoned deletion and public newest-first reviews ([hotel-reservations-http.test.mjs](../apps/api/test/hotel-reservations-http.test.mjs)). `HotelMaintenanceWorker` runs bounded, conditional passes of hold expiry and stay completion every minute outside tests (reads also reconcile, but are not the only trigger); review creation uses an actor- and operation-scoped `hotelRequestKeys` record (`CreateReview`) alongside the lifetime review tombstone. The hotel side of settlement exists behind `HOTEL_SETTLEMENT_OPERATIONS` (payment facts, held policies, policy acceptance, `confirmPaidBooking`, `expireUnpaidHold`) and `POST /hotel-bookings/:id/cancel`; they recheck ownership and a valid success instant inside the caller transaction. `confirmPaidBooking` follows the approved Payments owner outcome contract order (`NotPendingPayment`, `HoldInvalidated` with the recorded or traveller/hotel-eligibility cause, `HoldExpired`, `PolicyNotAccepted` (PAY-02), `ClaimsUnavailable` for anything but the exact room-night claim set), carries a cause only for `HoldInvalidated` and refuses before any write; the owning cancel operation itself requires explicit confirmation. The application connects Shared confirmation notices and exposes Hotel booking operations to Payments. HTL-26 adds one hotel-attributed reply per visible review by the assigned moderator, using the hotel-owned request-key transaction; it never changes ratings or review timestamps. Hotel cancellations record positive refunds and the cancellation notice in the transaction that releases the stay. The owner and administrator can read the current refund state. Source: [hotels](../apps/api/src/modules/hotels).

#### Approved business and integration rules

- Admin creates reference-consistent profile and derived IANA city zone; moderator configures nullable check-in/out and cancellation policy. Active complete hotel only is bookable; photos use shared authorized media. Cancellation percentages use at most two decimal places without rounding, matching the PAY-03 basis-point calculation.
- Rooms are physical individually bookable units, unique label within hotel; positive beds/occupancy/nightly EGP minor units. Prices and occupancy edits apply to new reservations, preserving accepted room snapshots and entitlement.
- Stay and calendar intervals are `[checkInDate,checkOutDate)` local dates; checkout excluded and strictly later; checkin not past. Bookable ranges nonoverlapping. Removing availability cannot erase Confirmed dates and preserves earlier valid unexpired accepted holds; blocks/deactivate/delete reject live holds and Confirmed overlap. Delete only never-reserved room.
- Calendar distinguishes Available/Booked/Blocked/Held/Unavailable; only Booked has true confirmation reference. Room-night unique claim plus shared room guard prevents booking/calendar write skew; deletion/release predicates on actual owner.
- Search requires city or country, whole-stay distinct available room count and combined guest capacity; room count normalization1 at transport. Price filter is cheapest qualifying room nightly rate, inclusive. Rating filter excludes unrated; filter before stable page10.
- Non-reserving preview derives full room/day/guest/policy EGP facts. Hold revalidates fingerprint, >=one adult per reservation, each selected room capacity and same hotel/date range; total is sum(nights*accepted nightly price).
- Preplan exact room-night work with no added business cap. Every claim+booking commits together or returns actionable failure; never partial reservation, silent split or truncation. Original deadline fixed600 seconds; idempotent retry cannot extend it.
- Verified timely payment and still-owned eligible claims confirm all rooms once. Source eligibility invalidation releases pending claims and later expires at original deadline; Confirmed preserved. Late captured charge compensates once.
- Whole-reservation traveler cancellation before start of local check-in date; tier uses local calendar-day difference and full accepted total. Quote stale/deadline rejects, all claims release once and positive refund action durable.
- Completion at accepted local checkout time on checkout date. Owner may create one lifetime review identity after completion; rating1..5, optional plain text<=1000. Delete tombstone prevents recreation. Public mean/count use visible reviews only; Deleted user retained reviews still count.
- Owner/admin/assigned hotel scope reads and required booking groups; foreign bookings hidden. Admin orchestration and payment handlers use owner operations, never Room/Booking models.

#### Sprint slice

HTL-CATALOG → HTL-HOLD → HTL-SERVICE; integrate PAY-SETTLE/SHR-NOTIFY. Existing focused foundation evidence is in [domain-foundation.test.mjs](../apps/api/test/domain-foundation.test.mjs); [persistence tests](../apps/api/test/persistence.test.mjs) and [server-validator tests](../apps/api/test/collection-validator.test.mjs) establish structural backstops only. Implemented backend acceptance is recorded in the coverage matrix and linked integration suites; shared-environment rollout and frontend acceptance remain separate.

### Payments

Requirement references: PAY-01/02/03/04; related FLT-22/23/26, HTL-17/18/21, GEN-01/11/13.

#### Current implementation

Six private financial collections (payments, paymentIntentAttempts, refunds, stripeEventReceipts, pendingPaymentActions, paymentRequestKeys), typed safe payloads and local constraints are foundation scope. [Payments source](../apps/api/src/modules/payments) owns implemented field definitions. PAY-INTENT (Option A fetch adapter approved; wiring, config and the `paymentRequestKeys` schema pending review): `PaymentsService` and `PaymentsController` expose GET/accept booking policies, POST `/payments`, POST `/payments/:id/retry` and GET `/payments/:id` in Swagger, with durable intent generations, stored provider idempotency keys and actor/operation-scoped `Idempotency-Key` records for the three mutations. A fetch-based Stripe test-mode adapter is used when the optional `STRIPE_SECRET_KEY` (`sk_test_` only) is set; otherwise payment creation returns 503 `PAYMENT_PROVIDER_NOT_CONFIGURED`. The application booking source calls the published Flight and Hotel payment operations. [Service](../apps/api/test/payment-intent.test.mjs) and [HTTP](../apps/api/test/payments-http.test.mjs) scenarios use a test-only booking stand-in and local Stripe fakes; real booking integration and live Stripe test mode remain untested. PAY-SETTLE (PR #33, pending the same review): POST `/payments/webhook` re-verifies the signature over the raw bytes, stores a durable receipt, acknowledges, then processes in the background; every outcome is re-verified with Stripe, and a booking is confirmed only from a signed `payment_intent.succeeded` strictly before the original deadline through the owner's proposed `confirmPaidBooking`. A late or non-confirmable captured charge gets one full refund; refunds use stored idempotency keys, report only verified Pending/Refunded/Failed, and append the required notification through Shared's `NotificationWriter` in the same transaction. A recovery worker (only with a Stripe key) retries receipts and refunds within bounds and cancels expired intents before asking the owner (`expireUnpaidHold`) to release the hold. GET `/refunds/:id` is recipient-only. For BON-01 analytics Payments exports `PAYMENT_REVENUE_READER.readBookingCashFacts(period, scope)`, the per-booking cash-basis cents of a UTC period (successful-attempt `succeededAt`; Refunded refunds by `completedAt`) without payer, attempt, refund or Stripe identities. `REFUND_OPERATIONS` also exposes `findSucceededBookingPayment(request, scope)` so an authorized booking cancellation can build its refund instruction inside its own transaction while payment and attempt identities stay in Payments. The booking owner writes the booking confirmation notification inside `confirmPaidBooking`; Payments appends only refund outcome notifications. Owner outcome contract (approved by Ziad on 19 November 2026): `confirmPaidBooking` may answer `NotConfirmable` with `NotPendingPayment`, `HoldInvalidated` (a real cause is required), `HoldExpired`, `PolicyNotAccepted` or `ClaimsUnavailable`; a cause is present exactly for `HoldInvalidated` and is never invented. `PolicyNotAccepted` and `ClaimsUnavailable` get one full compensation refund with reason `UnconfirmableBookingPayment` (cause null; `PolicyNotAccepted` also logs `captured_without_policy_acceptance`). An outcome that breaks the cause rule is not refunded and stays flagged for reconciliation, and an owner error is retried within bounds. The new refund reason changes the `refunds` validator (Payments) and the Shared notification refund-message enum; both need Ziad's reviewed owner preflight and migration before shared development can store it. After a verified Stripe cancellation, the CancelIntent action stays Pending until the owner answers `expireUnpaidHold`, so the recovery worker resumes an interrupted expiry without calling Stripe again. The application composes the booking owners and Shared notification writer. [Lifecycle acceptance](../apps/api/test/account-lifecycle-http.test.mjs) uses those real operations with a local provider substitute to verify capture compensation and replay. [Settlement](../apps/api/test/payment-settlement.test.mjs) and [HTTP](../apps/api/test/payment-settlement-http.test.mjs) provider simulations also cover expiry and recovery. Live Stripe test-mode acceptance used real Flight and Hotel PaymentIntents and signed local replays of their provider events. Each booking confirmed and produced one verified refund and one notice on cancellation. Actual raw-byte capture and HMAC-SHA256 Stripe signature verification with300-second tolerance exist. Standard JSON parsing captures bytes before signature checking; only an authenticated event may be trusted. Unconfigured verification returns 503, an invalid signature 400 `STRIPE_SIGNATURE_INVALID`, and a validly signed body that is not a recognizable Stripe event 400 `STRIPE_EVENT_INVALID`; with PR #33 a valid signed request reaches the PAY-SETTLE controller described above.

#### PAY-INTENT to PAY-SETTLE handoff

This is the single source for these rules; code docstrings refer here. Stripe facts: API v1 retains idempotency keys for at least 24 hours and may remove them afterwards, so a resend can then execute a new request; a keyed `POST` answered with `500` has an indeterminate outcome, and that `500` is cached and replayed for the same key while it is retained ([idempotent requests](https://docs.stripe.com/api/idempotent_requests), [advanced error handling](https://docs.stripe.com/error-low-level)).

1. Every CreateIntent (and later CancelIntent/IssueRefund) action records `firstSubmittedAt` durably before its first external request and never replaces it. Its stored key may be resent only while `now - firstSubmittedAt` is under 23 hours (`PROVIDER_KEY_SAFE_RESEND_MILLISECONDS`).
2. After that window, or when `reconciliationRequired` is true (cached/replayed `500`, provider rejection, elapsed window), nothing is resent with the old key or a new key, and no new generation or intent is created to get past the error. The user receives 409 `PAYMENT_RECONCILIATION_REQUIRED`.
3. PAY-SETTLE reconciles such actions: it links an intent that arrives through a verified webhook or a provider read by its `metadata.paymentIntentAttemptId` (amount and currency checked first) and then clears the flag. Webhook handlers must accept objects never seen in an API response, because Stripe may create them during incident recovery. Unresolved outcomes require manual investigation before another payment attempt. If Stripe has no such object, "not created" is an explicit reconciliation decision (Dashboard or Stripe support), never a new request. PR #33 implements this through verified webhook events (PaymentIntent and Refund events, matched by stored id or metadata); it does not search Stripe by metadata. Refund and cancel actions follow rules 1 and 2 with their own stored keys: past the window a refund is flagged, and a cancel is replaced by a read of the verified intent state. As for intents, the adapter surfaces a refund's currency instead of rejecting it; a provider refund whose amount, currency or intent differs from the recorded refund is never marked Refunded and never notified: the refund stays Pending and its action is flagged (`integrity:provider_refund_mismatch`).
4. A flagged action stays visible (state Pending, `lastErrorCode`) until reconciled; bounded retries apply only to transient failures (network, 429, 502-504) inside the window. Concurrent failures cannot clear the flag; a successful response racing the flag does not clear it either. Each create/retry request key binds to its payment generation in the same transaction that selects it, before provider work. If its bound generation is cancelled, replaced or otherwise no longer usable, the request returns 409; a new request key may select a replacement only after verified cancellation and while the original hold remains valid. Keep payment request-key records without TTL for now; assess safe limits and retention separately without deleting financial or idempotency evidence. Owner evidence in [DEVELOPER_GUIDE.md](DEVELOPER_GUIDE.md) records the owner-only shared preflight and migration on 17 November 2026 and read-only readiness of all registered collection validators and required unique indexes on 18 November 2026; any later payment schema or index change needs the same dated owner evidence before it is treated as applied. CreateIntent checks the original hold deadline before each provider submission; a matching provider intent arriving after expiry is linked without returning a client secret. An unresolved submitted outcome at expiry or a provider amount/currency mismatch remains flagged for reconciliation. A database flag check cannot atomically prevent an external call that already passed the check; an in-flight result must be linked or left for verified reconciliation.

#### Approved business and integration rules

- C-03 is a user-approved **non-card operational metadata interpretation**, with course confirmation outstanding. Retain safe linkage/idempotence/recovery facts; no raw card data/client secrets/sensitive provider payloads. Never claim the literal course storage wording has been clarified by staff.
- One logical Payment references either Flight or Hotel booking through typed association. Amount/deadline/owner/currency derive from owning domain; client cannot assert paid status or amount. All charges/refunds EGP safe integer minor units, not preferred budget currency.
- Before intent creation owner explicitly accepts held policy snapshot with server timestamp/fingerprint. No external Stripe call inside retried MongoDB transaction. Browser uses Stripe test Elements; ephemeral clientSecret returned no-store only, never persisted/logged.
- Fixed original hold deadline remains authoritative. Retry reconciles same intent first; only verified cancelled intent can be replaced while hold valid. Provider idempotency + durable action prevents blind duplicate charge.
- Verify raw bytes/signature with configured Stripe secret before trusting event; persist safe receipt before acknowledge. Event ID dedups delivery, logical operation key dedups equivalent provider outcomes. Incomplete receipt stays recoverable; reordered failures cannot downgrade verified success.
- Succeeded-event time must be strictly before deadline **and** current booking/claims remain eligible/owned. Never revive released/expired/invalidated booking. Racing/late captured charge yields one full compensating refund with actual outcome.
- Positive whole-booking cancellation creates one logical refund linked to succeeded intent. Provider cancellation full original EGP amount; traveler tier from owning accepted policy. Pending/Refunded/Failed comes from verified provider state, not optimistic success.
- Final provider outcomes generate required refund notification; accurate Pending remains on booking reads; distinct verified later correction produces separate event. Receipt/action leases require fencing, bounded recoverable retry and visible final failure.
- Thin integration workflow calls Flights/Hotels public operations in same transaction scope for local effects; Payments never receives foreign models. No universal booking engine, nested transactions or external effects in retried callback.

#### Sprint slice

PAY-INTENT → PAY-SETTLE (hold slices are integration blockers for settlement). Existing focused foundation evidence is in [financial-foundation.test.mjs](../apps/api/test/financial-foundation.test.mjs); [persistence tests](../apps/api/test/persistence.test.mjs) and [server-validator tests](../apps/api/test/collection-validator.test.mjs) establish structural backstops only. Implemented backend acceptance is recorded in the coverage matrix and linked integration suites; shared-environment rollout and frontend acceptance remain separate.

### Itineraries

Requirement references: ITN-01/03/05/07/08/09/10/12/14/16/18/20/21/25/26; related ACC-09/11/12, GEN-08/12/13. ITN-27/28 are implemented backend bonuses: owner-only booking links feed the budget once through Flights/Hotels reads; cancelled links count the charged total minus successful refunds obtained through Payments' narrow snapshot read, while pending/failed refunds do not reduce outstanding cost. Public summaries and clones exclude links; unlinking leaves bookings unchanged. Owner PDF export reads one coherent snapshot and uses an embedded licensed Unicode font with Arabic shaping. Unsupported font characters fail explicitly; missing rates return 503. The new collection and BookingLink creation kind require the owner migration.

#### Current implementation

Private itinerary/activity/budget/transport/exchangeRateSnapshot/fxRefreshClaim definitions exist, with bounded ordered days, exact source amounts and root/immediate clone provenance. [Narrow contracts/pure rules](../apps/api/src/modules/itineraries/contracts.ts) provide approved foundation types. Implemented: owner-private create (Idempotency-Key, 30-day creation record), list, open, edit and delete of itineraries (ITN-01/03/20); add (Idempotency-Key, 30-day day creation record), edit, reorder and confirmed delete of days with child cleanup (ITN-05/07/08); add (Idempotency-Key in the shared 30-day child creation record), paged list, edit and confirmed delete of activities, with attraction-to-day-city agreement and parent-guarded child writes (ITN-10); the same lifecycle for budget entries (ITN-14) and intercity transport costs (ITN-16), keeping exact original amounts and currencies; and the budget summary (ITN-09/14), which counts entries, activity costs and transport costs once by category, day and consecutive-city group and converts each entry half-up with the newest complete stored rate snapshot (503 when none exists); and the daily FXRatesAPI refresh (ITN-18): the first conversion or `GET /api/fx/rates` of a UTC day takes the shared fxRefreshClaims claim, only the lease holder calls the provider and publishes a complete supported-currency snapshot, failures wait 15 minutes (or Retry-After) with at most three claims per UTC day, and everyone else is served the dated last complete cache. Live FXRatesAPI access and the authenticated rates endpoint were verified on isolated MongoDB. Public search and cloning (ITN-20/21) are implemented: guests and travellers search Public, Visible itineraries of non-deactivated authors with a literal case-insensitive keyword (title, country and city), inclusive duration and country/city filters applied before the page of ten; the read-only public view adds public activity pages and a budget summary in the signed-in viewer's currency or EGP for a guest without an access cookie (only an absent cookie means guest: through the Accounts OptionalAuthGuard a supplied empty, malformed, expired or revoked cookie is 401 and a suspended or temporary-password session 403, never a silent guest); cloning is exactly-once (Clone kind in itineraryChildCreationRecords), guarded on the source revision and, through Accounts' transaction-scoped guardPublicAuthor, on the author's account revision so a concurrent deactivation cannot commit a clone (suspended authors stay cloneable), copies days and children with new IDs into a private itinerary and stores root and immediate-source credit (cloneAttribution.sourceAuthorId added; the itineraries validator needs the owner setup after review, and owner-only db:preflight reports any historical clone lacking it for repair, never inventing provenance). For BON-02 favourites the module exports `PUBLIC_ITINERARY_TITLES.readPublicItineraryTitles(ids)` (at most 500 ids): the id and current title of the requested itineraries that are Public, Visible and of an author who is not deactivated, omitting the others without a reason. For the public author page (BLG-12) the module exports one read, PUBLIC_AUTHOR_ITINERARIES.listPublicByAuthor(authorId, page): that author's Public, Visible itineraries, newest first, as an ItineraryPage of ten; a deactivated author lists nothing and Accounts rejects an invalid or unknown author. Itinerary-context hotel and flight search (ITN-25/26) derives the city-group stay dates, the first-day city airports and the default travel dates, then calls the Hotels-owned HOTEL_SEARCH_OPERATIONS.searchStays (with the server clock) and the Flights-owned FlightSearchService.searchFlights through the application's single Hotels and Flights registrations and returns their results unchanged. Clone activities get fresh Shared media associations to the same immutable image bytes in the clone transaction. Detaching either image preserves the other association.
 Source: [itineraries](../apps/api/src/modules/itineraries).

#### Approved business and integration rules

- Owner-private by creation, title1..100, >=one reference country and calendar start date. Every day city belongs selected country; reject removal of used country. At most60 stable-ID ordered days; numbers/dates/grouping derive from start+position.
- All owner mutations guard parent and children; exact reorder permutation only. Delete day/parent atomically removes independent children/associations and recalculates totals; already-created clones survive.
- Activity plain text name/description, optional local time/cost; explicit null clears supported optional fields. Shared media max5 and clone association rules. Reference attraction must agree with day city where used.
- Retain original nonnegative decimal-string amount and supported currency for budget/activity/transport costs. Sum entries+activity costs+intercity exactly once, with category/day/consecutive-city group breakdown; child paging never truncates aggregate calculation.
- Convert each entry using exact decimal arithmetic, half-up to target minor unit **then sum**. User preference changes budget display, not booking EGP charges.
- First conversion per UTC day uses shared DB claim/lease; one complete supported-currency snapshot published, never mixed partial rates. If supported currencies change, an incomplete same-day snapshot may be replaced only by a complete response under the same bounded claim and transaction. Provider outage returns last complete cache/date; no cache visibly fails. FXRatesAPI secrets stay server-only; recorded live-provider evidence is scoped to its verified environment, and deployment configuration remains separate.
- Public search/detail requires Public+Visible+eligible author, applied before total/page; case-insensitive literal substring title/country/city and inclusive duration/location filters. Private flip/deactivation/hidden source immediately affects read/clone eligibility.
- Coherent clone rechecks source under guard, creates private independent parent/day/child IDs and target media associations; retain root original creator and immediate source attribution. Source delete/privacy edit cannot mutate legitimate clone. Deactivated original public name is Deleted user while internal provenance retained.
- Consecutive city-group hotel search derives checkin first day and checkout day after last; reuse Hotel search. Flights target airports in first-day city with explicit origin; transport normalizes start/last-day defaults then invokes Flights search.
- Ordinary admin role does not grant private itinerary read; narrow moderation evidence separate. Booking-budget linking and PDF remain optional and do not gate mandatory budgets.

#### Sprint slice

ITN-EDITOR → ITN-FX / ITN-PUBLIC; integration with catalog/media capabilities. Existing focused foundation evidence is in [domain-foundation.test.mjs](../apps/api/test/domain-foundation.test.mjs); [persistence tests](../apps/api/test/persistence.test.mjs) and [server-validator tests](../apps/api/test/collection-validator.test.mjs) establish structural backstops only. Implemented backend acceptance is recorded in the coverage matrix and linked integration suites; shared-environment rollout and frontend acceptance remain separate.

### Community

Requirement references: BLG-01/02/03/04/05/06/07/08/09/10/12; GEN-09/10 and related ACC-12/16, GEN-02/04/05/08/13. BLG-13 is implemented: the post author attaches one own currently Public, Visible itinerary or detaches it with null. Community uses Itineraries' public read and stores only the optional attachedItineraryId; every full-post read rechecks visibility and returns a public summary only. The posts validator requires the owner migration.

#### Current implementation

Private Post/Comment/Like/Report definitions and local constraints exist, including explicit publication timestamps, immutable identity associations and complete report-resolution evidence. [Narrow contracts/pure rules](../apps/api/src/modules/community/contracts.ts) declare safe public data. POST /api/posts (BLG-01) creates posts once per author and Idempotency-Key; GET /api/posts (BLG-02/09) serves the public ranked, keyword- and tag-filtered feed; GET /api/posts/mine (BLG-03) lists the author's own Draft/Published/Hidden posts; GET /api/tags/:tag/posts (BLG-08) serves the exact-tag page with the feed's visibility and ranking; PATCH /api/posts/:id (BLG-04/08) edits or unpublishes an own post under a server-side revision guard, keeping the first publishedAt and moderation state; DELETE /api/posts/:id (BLG-04) deletes an own post with its likes and comments after explicit confirmation, keeping reports and the creation record; GET /api/posts/:id (BLG-02) opens one post for guests through the Accounts OptionalAuthGuard, with own drafts/hidden posts for the author and published hidden or deactivated-author posts for administrators; POST/DELETE /api/posts/:id/like (BLG-06) keep one like per user on currently public posts and return the like count (the required Idempotency-Key is validated, while idempotence comes from the unique post+user like); likes and comments guard the post and its author inside their transaction, so a concurrent delete, hide or author deactivation cannot leave an orphan comment or a like on hidden content; POST /api/posts/:id/comments (BLG-05) comments once per author and Idempotency-Key on public posts, and GET /api/posts/:id/comments pages visible comments oldest first for anyone who may open the post; GET /api/comments/:id/mine, PATCH and DELETE /api/comments/:id (BLG-07) let the commenter read, edit and delete their own comment without reading its post; POST /api/reports (GEN-09) reports a visible Post, Comment, Review or Itinerary once per reporter and item. Community checks Review and Itinerary access through the owning domain. The admin report queue and direct moderation (GEN-10) use the owner’s operation and Shared AuditService to record state changes, report resolutions and audit evidence in the same transaction. The queue can filter by target kind and ID, including reports on deleted content. Review moderation updates the visible rating and preserves the lifetime tombstone on deletion. Itinerary moderation conceals unreported ordinary private itineraries and permits narrow evidence for reported items. The posts part of the BLG-12 author page exists as the internal listPublicByAuthor operation (newest first publication, deactivated or unknown author 404); GET /api/authors/:id composes a narrow Accounts public profile (name and join date), public post and itinerary reads, with independent postsPage and itinerariesPage controls; unknown or deactivated authors return 404 and suspended authors remain public. Source: [community](../apps/api/src/modules/community).

#### Approved business and integration rules

- Plain text title/body and explicit Draft/Published. Author from trusted actor. Publication and Visible/Hidden moderation are independent; editing hidden never unhides. Unpublish retains private interactions and first publishedAt; first publication date does not reset on republish.
- <=5 unique trimmed lowercase tags, each1..30. Search literal normalized case-insensitive substring in title/tags/author; clickable tag exact normalized equality. Public feed only Published+Visible+eligible author, filter before page10 and counts.
- Rank by publicly visible likes+comments descending, then first publication newest and stable ID. Deactivated authors posts/public author page disappear; retained visible comments/reviews show Deleted user and count. Suspended authors content remains unless separately moderated.
- Comment nonempty plain text<=500, current eligible parent for new interaction, chronological visible pages. Narrow author-owned comment read/edit/delete can work despite inaccessible parent without exposing parent content.
- Unique(post,user) like insert/remove idempotent under concurrency; cannot attach interactions to private/hidden parent through guessed ID. Counts are current visible aggregates, not stored unbounded arrays.
- Owner draft/published/hidden list and edit/delete; public author page shows safe name/join date and separately paged published posts/public itineraries only. Shared media verifies bytes/count/target permission.
- One report per reporter+typed Post/Comment/Review/Itinerary with nonempty reason and current visibility authorization. Admin open queue resolves Dismissed/Hidden/Deleted through target owner; complete resolution evidence and durable sanitized audit.
- Hidden target visible only author/admin. Narrow moderation evidence supports report/hidden content; never broad ordinary private-itinerary browse. Administrative orchestration cannot mutate another domain model.
- Content deletion preserves required audit/report identities; source deletion/visibility immediately prevents stale public interactions while bounded cleanup can recover. Optional attached itinerary does not gate mandatory post workflows.

#### Sprint slice

BLG-CONTENT → BLG-INTERACT / BLG-MODERATE; integrate Shared media/audit. Existing focused foundation evidence is in [domain-foundation.test.mjs](../apps/api/test/domain-foundation.test.mjs); [persistence tests](../apps/api/test/persistence.test.mjs) and [server-validator tests](../apps/api/test/collection-validator.test.mjs) establish structural backstops only. Implemented backend acceptance is recorded in the coverage matrix and linked integration suites; shared-environment rollout and frontend acceptance remain separate.

### Favourites

Requirement references: BON-02; related HTL-02/11, ITN-21, GEN-02/13. Owner: Ziad.

#### Current implementation

Reviewed backend implementation; owner schema/index migration remains pending. `GET/POST/DELETE /api/favourites` live in a small [favourites module](../apps/api/src/modules/favourites) that imports the application's single Accounts (guards), Hotels and Itineraries registrations; nothing imports it, so the module graph stays acyclic. Accounts was not used as the owner because Hotels and Itineraries already import Accounts. The module stores only `favourites` (`ownerId`, `kind`, `targetId`, `createdAt`; unique `ownerId+kind+targetId`; list index `ownerId, createdAt desc, _id desc`) and `favouriteCreationRecords` (owner/Idempotency-Key, fingerprint, favourite id, 30-day expiry with a housekeeping TTL index; the service compares the expiry itself). It reads target visibility and titles only through `PUBLIC_HOTEL_SUMMARIES` (Hotels) and `PUBLIC_ITINERARY_TITLES` (Itineraries); it never imports their persistence. Evidence: [favourites-http.test.mjs](../apps/api/test/favourites-http.test.mjs).

#### Business rules

- RegisteredUser alone, Active, without a temporary password, rechecked in the owning operation for every caller. Guests 401; staff 403 `ROLE_FORBIDDEN`; temporary-password sessions 403 `PASSWORD_CHANGE_REQUIRED`; a suspension revokes every session (401) and blocks sign-in (403 `ACCOUNT_SUSPENDED`).
- Saveable targets: an Active hotel (the public hotel-detail rule) and a Public, Visible itinerary whose author is not deactivated (the ITN-21 public-view rule); an own private itinerary is not saveable. Every other target, including the wrong kind for an id, gets one identical 404 `NOT_FOUND` with no reason.
- One favourite per owner, kind and target: a second save with a new key is 409 `STATE_CONFLICT`, also under concurrency (unique index backstop). The Idempotency-Key is decided before the target: the same key and input replay the stored favourite only while its target is still public (otherwise 404); other input with a used key is 409; a key whose favourite was removed is 409 (the catalog has no 410), so a removal is never undone by a retry. The key record and the favourite commit in one transaction.
- The list stores no title. Every read asks the owning domains which targets are public now and takes their current name or title; a target that became private, hidden, deleted, deactivated or whose author was deactivated is left out of items **and** total before the page of ten, and returns if it becomes public again. Order: newest `createdAt` first, then id descending. The read rechecks every saved target in batches of at most 500 ids per owning domain, so its cost grows with the number of favourites one traveller keeps; no business cap was added.
- DELETE needs exactly `{ "confirmed": true }`, removes only the actor's own favourite whatever the target's visibility, and is 404 for another owner's, a missing or an already removed favourite.

#### Migration notes for the owner

Two new collections with validators and indexes, applied only by Ziad's reviewed `db:preflight`/`db:migrate`: `favourites` (unique `{ownerId, kind, targetId}`, query index `{ownerId, createdAt: -1, _id: -1}`) and `favouriteCreationRecords` (unique `{ownerId, idempotencyKey}`, TTL `{expiresAt}` with `expireAfterSeconds: 0`). No existing collection, validator or record changes; preflight has nothing to adopt. The combined schema inventory contains 52 collections.

### Shared

Requirement references: GEN-01/07/08/12, GEN-01-B (email copies behind the identity bonus, see the email outbox below); cross-domain GEN-02/05/09/10/13, FLT-02, ITN-12, BLG-10.

#### Current implementation

Read-only reference API, explicit idempotent seeding and actual typed `airportFacts`/`cityFacts`/`countryFacts`/`attractionFacts`/`supportedCurrencyFacts`/`hotelCityFacts` service reads exist. Fact reads accept explicit transaction scope or null; hotel timezone derives from supplied city airport zones and rejects missing/ambiguous mapping. Shared private definitions cover MediaAsset/MediaFile/Notification/AuditRecord/IntegrationTask with named payloads and local constraints; [shared contract types](../apps/api/src/modules/shared/shared.contracts.ts) do not implement handlers. A narrow transactional writer records sanitized account-creation and temporary-password audit evidence, and an administrator-only endpoint reads filtered audit records; other audit-writing actions remain sprint work. Authorized media bytes/URLs, notifications/read status and durable fan-out workers remain sprint work. Source: [reference](../apps/api/src/modules/reference) and [shared](../apps/api/src/modules/shared).

#### Approved business and integration rules

- Preserve supplied country/city/airport/attraction IDs and timezone relationships; eight each, seven currencies. Validate whole snapshot before upsert; no arbitrary reference CRUD or deletion of unrelated shared records. Typed reference capability serves exact records/page10; PDF airports alias is separate planned route.
- MediaFile stores immutable actual JPEG/PNG binary<=5,000,000 bytes, digest/type/size; MediaAsset is independent authorized target association. Max5 per post/activity/hotel, max1 airline logo. Target guard prevents concurrent overflow; inspect bytes, not claimed extension/MIME alone.
- No per-laptop filesystem authority. URLs use Nest authorized target context; asset ID/readable URL does not permit attach or private read. Ordinary upload checks existing target permission and intended association first. Clone alone can create independent authorized destination association sharing immutable bytes.
- Detach original cannot remove legitimate clone file. Physical byte cleanup only when no valid association requires it; no premature TTL. No private path/credential exposure.
- Recipient-only Notification list/unread/read page10; unique(recipientId,sourceEventId) dedups one source event while allowing later distinct provider correction. Typed message kind and top-level kind agree; safe minimal booking/schedule/status facts.
- Refund notifications require verified final provider outcome; Pending visible on booking read, not invented success. Other required booking/account/provider/schedule events persist notification or durable work with source transition.
- Append-only audit captures safe actor/action/typed target/reason/time/correlation for required admin actions; persist atomically or durable proven recovery. Admin-only filtered page read; no full request/provider sensitive dumps.
- IntegrationTask source change is committed with immutable typed bounded payload, stable operation key, cursor, lease fencing, attempt/deadline/error state. Immediate source visibility/eligibility is authoritative; per-booking effects use owning operations and checkpoint only committed work. Do not mark completed before every required effect durable.
- Per-leg Flight revision membership and provider/account eligibility epochs supply source-time eligibility without unbounded recipient arrays. Multiple local processes coordinate through MongoDB, not in-memory locks. Financial receipt/action ownership stays Payments; Shared is not a generic workflow engine.

#### Email outbox (GEN-01-B)

- `emailOutbox` records each email with a unique `deliveryKey` per source event (for example `PasswordReset:<tokenId>`).
- Rows are written by `EmailOutboxWriter.enqueue` inside the owning transaction. The write is an upsert on `deliveryKey`, so a replayed event never aborts the caller and never queues a second message.
- Token-bearing payloads are sealed with AES-256-GCM using the server-only `EMAIL_PAYLOAD_KEY`; non-secret payloads are plain JSON of minimal facts.
- `EmailOutboxWorker`, in `EmailModule`, composed by the application with its Accounts registration:
  - Leases each due Pending row with its current claim time and a 60-second deadline, checks payload expiry immediately before SMTP, and records outcomes using the current completion time. Sends occur after commit through nodemailer with bounded connection, greeting and socket timeouts.
  - Fences every final write on its lease. A crashed worker's expired lease is recovered.
  - Retries transient failures after 30 s, 2 min, 10 min and 30 min, failing for good after five attempts. 5xx replies fail at once.
  - Expired content (`PAYLOAD_EXPIRED`), deactivated recipients (`RECIPIENT_UNAVAILABLE`) and tampered payloads (`PAYLOAD_INTEGRITY`) fail without sending.
  - Stores only sanitized codes such as `SMTP_451` and the printable final SMTP reply. Removes the payload when a row is Sent or Failed.
  - Polls every five seconds outside tests, and only while the bonus is enabled.
- Recipient addresses come from `AccountsService.readEmailRecipient` (the `EMAIL_RECIPIENT_DIRECTORY` port), so Shared never reads `users`.
- Every message keeps one stable Message-ID across retries.
- **Delivery limitation:** the database guarantees one queued message per source event, but ordinary SMTP cannot guarantee exactly-once inbox delivery. If a send succeeds but the reply or the final write is lost (timeout or crash), the row is retried, so the recipient may get a duplicate with the same Message-ID.
- GEN-01 notification copies: with the bonus enabled, `NotificationService.append` queues one email in the same transaction as the in-app notification.
  - Delivery key `Notification:<notificationId>`, so a replayed event queues nothing.
  - Open payload: a per-kind subject and the same plain sentence the in-app notice shows.
  - Covers every GEN-01 kind: booking confirmation/cancellation, refund outcome, flight schedule change, account status and provider status. A rolled-back source change leaves neither the notification nor its email.
  - The on/off flag reaches Shared's static module through the global `EmailFeatureModule` (`EMAIL_FEATURE`). Isolated fixtures without it keep copies off.
- Moderator invitations (ACC-13): `createModerator` queues `ModeratorInvitation:<userId>` in the account-creation transaction.
  - It names the role and links to `WEB_ORIGIN/login`.
  - It never contains the temporary password; the administrator transmits that separately.
- Live check against an Ethereal test inbox:
  1. Create a disposable account (`nodemailer.createTestAccount()` or ethereal.email).
  2. Put its `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS` and `SMTP_FROM` only in the ignored `apps/api/.env`.
  3. Run `npm run build --workspace @giu/api`, then from `apps/api` run `node test/live/identity-ethereal-check.mjs`.
  4. The check uses an isolated in-memory MongoDB and a fresh payload key. It prints only Ethereal preview URLs and step results.

#### Sprint slice

SHR-MEDIA, SHR-NOTIFY, SHR-AUDIT; integrate feature-owned capability contracts. Existing focused foundation evidence is in [financial-foundation.test.mjs](../apps/api/test/financial-foundation.test.mjs); [persistence tests](../apps/api/test/persistence.test.mjs) and [server-validator tests](../apps/api/test/collection-validator.test.mjs) establish structural backstops only. Implemented backend acceptance is recorded in the coverage matrix and linked integration suites; shared-environment rollout and frontend acceptance remain separate.
