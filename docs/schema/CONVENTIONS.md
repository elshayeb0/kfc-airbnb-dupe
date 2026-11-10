# Field and persistence conventions

**Status:** Proposed engineering design. User-approved business conventions are in `../PROJECT_PLAN.md`. No models or indexes have been implemented.

## Field types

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

## Boundary rules

Domain models and persistence operations are private. Public inputs/results use named strict types and never expose a Mongoose document. Shared transactional operations may accept an opaque infrastructure transaction scope; the scope does not expose another domain's model. Critical workflows use one shared MongoDB transaction rather than nested independent commits.

Controllers apply format validation and explicit field allowlists. Owning-domain operations enforce business rules for all callers. Database constraints supply uniqueness and concurrency backstops. A `ref` annotation is not a foreign key: validate referenced records and relationships.

### Enforcement responsibilities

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

Basis: [MongoDB schema validation](https://www.mongodb.com/docs/manual/core/schema-validation/), [transaction stale reads and write conflicts](https://www.mongodb.com/docs/manual/core/transactions-production-consideration/), [Mongoose validation caveats](https://mongoosejs.com/docs/validation.html), and [Mongoose transaction restrictions](https://mongoosejs.com/docs/transactions.html). These are design references; package versions remain unselected.

Pure rules receive their inputs, including the server-selected effective time, explicitly. Never accept a client-selected clock, booking owner, trusted payment outcome, or calculated financial total as authority.

## State families

- Account: Active, Suspended, Deactivated.
- Provider: Active, Deactivated; separate from moderator account state.
- Flight: Scheduled, Cancelled, Departed.
- Booking: PendingPayment, Confirmed, Completed, Expired, Cancelled. Display PendingPayment as “Pending Payment”.
- Refund: Pending, Refunded, Failed.
- Post publication: Draft, Published.
- Content moderation: Visible, Hidden; independent of publication. Deletion follows the owning resource's retention policy.
- Inventory claims and background-work processing have their own states; they do not introduce new booking lifecycle states.

Booking transitions follow GEN-11. State changes condition on the current state and relevant deadlines, so retries cannot confirm/cancel/release twice. Customer-visible state must reflect expiry even when a housekeeping worker is delayed; reconcile overdue records through the owner operation.

## Historical and mutable information

Keep accepted financial/policy facts in immutable booking snapshots. Current provider policies and prices remain on their providers/embedded cabins or rooms. Current flight schedules are operational data: Flights derives effective booking dates/completion timing from current Flight records, without rewriting accepted prices, policies or selected-schedule snapshots.

Use separate image associations for itinerary clones while referencing immutable media bytes. Removing an original association must not break a clone. Private media reads must honor the owning content's visibility.

## Uniqueness and query indexes

- Use partial unique indexes for identifiers assigned later, such as booking references or Stripe IDs. Multiple missing/null values must not collide.
- Use disjoint `FLT-` and `HTL-` booking-reference prefixes, plus uniqueness within each booking collection, to keep references unique across both domains.
- Each mutable idempotent operation records its request key and a request fingerprint. Reusing a key with different input is a conflict; retrying the same input returns the same operation/resource without extending the hold.
- Indexes belong to the owning model and are applied through reviewed explicit setup commands. Do not rely on each local server to build or destructively synchronize them.
- Query indexes must correspond to a documented filter/sort. Verify explain plans before adding speculative indexes; computed availability and interaction ranking need a query design as well.
- Paginated reads use the required page size ten, with `_id` as a stable final tie-breaker. Apply visibility, author-status and permission filters before pagination and total counts; filtering a page afterwards gives incorrect results.
- A unique multikey index does not enforce unique cabin classes or tags within one document. Enforce those bounded-array constraints in the owning operation and collection validator. Do not compound indexes across two independently array-valued paths.
- TTL is for housekeeping, not business transitions. Never TTL-delete booking/payment/refund history. Authorization and expiry compare real deadlines before effects.

## Dates, calculations, and daily boundaries

The accepted conventions are maintained in `../PROJECT_PLAN.md`. Their persistence consequences are:

- Flight segment snapshots contain per-segment passenger categories, seat demand, and price calculations.
- Flight duplicate detection uses the departure airport's local departure date, alongside the airline and flight number.
- Hotel stays use `[checkInDate, checkOutDate)`. Room nights exclude checkout day; adjacent stays are allowed.
- Hotel bookings retain the relevant time zone, check-in/out times, and policy snapshot. Local-date cancellation eligibility is distinct from checkout-time completion.
- Itinerary dates and city groups derive from start date and ordered stable day IDs; do not store independently editable day numbers/dates.
- DST-invalid local flight times are rejected. Ambiguous local times require an explicit validated offset/choice, not silent guessing.

## Retention and deletion

Keep financial and booking records, accepted policies, processing receipts needed for idempotence, and audit evidence. Account deactivation retains identity references and renders the required “Deleted user” labels. A room with reservation history cannot be physically deleted. Content deletion and cascading child cleanup are owning-domain operations; itinerary clones remain independent.

## Deliberate limits of this proposal

The field tables describe the broader design. Each domain coverage section identifies implemented persistence; these tables alone do not declare complete business operations or finalized HTTP DTOs. Package versions come from committed manifests/lockfile. Source ambiguities, resource-limit choices, public route adjustments, and setup inputs remain visible in the design's open items. Do not silently convert them into undocumented business restrictions.
