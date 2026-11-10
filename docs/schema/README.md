# Schema review and proposed baseline

**Reviewed:** 10 November 2026. **Status:** The approved foundation includes real domain-local Mongoose models, explicit collection validators/indexes, and isolated persistence/auth/reference tests. Owning documents distinguish implemented persistence from proposed business operations. Payment recovery collections and integration work records remain deferred. Ziad approved embedding cabins; approval of the complete schema is still separate. The [project plan](../PROJECT_PLAN.md) owns agreed business decisions and human responsibilities. The [design register](../superpowers/specs/2026-11-09-backend-data-design.md#contract-review-register) owns unresolved questions.

An independent builder reviewed the complete proposal and mandatory descriptions. Its follow-up confirmed the media-attachment, payment-retry and hotel guest-allocation corrections with no new important contradiction. Source-interpretation gates remain explicit; review does not replace runtime verification.

## Recommended document model

Use domain-owned collections for independently queried or potentially growing records. Embed small values that belong to one aggregate and change together. Preserve accepted booking facts as snapshots; derive current views from their owning source. This follows [MongoDB's modeling guidance](https://www.mongodb.com/docs/manual/data-modeling/best-practices/) and the agreed modular monolith.

| Domain | Explicit collection names | Embedded values / design reason |
| --- | --- | --- |
| [Identity](IDENTITY.md) | users, authSessions | Role/provider assignment and registration consent belong to User. Sessions are separate for independent expiry/revocation. |
| [Flights](FLIGHTS.md) | airlines, flights, flightBookings | Flight embeds at most four cabins. Booking embeds one/two segment snapshots and passenger charges; no separate inventory/passenger-profile collection. |
| [Hotels](HOTELS.md) | hotels, rooms, roomAvailabilityRanges, roomNightInventory, hotelBookings, reviews | Separate physical rooms and sparse room/night claims; reservation embeds its accepted room/guest/price/policy facts. |
| [Payments](PAYMENTS.md) | payments, paymentIntentAttempts, refunds, stripeEventReceipts, pendingPaymentActions | One logical payment per typed booking; provider-intent generations retain identities for safe retries. Processing/recovery metadata is proposed subject to C-03, not a course-approved exception. |
| [Itineraries](ITINERARIES.md) | itineraries, activities, budgetEntries, transportCosts, exchangeRateSnapshots, fxRefreshClaims | Itinerary embeds at most 60 ordered stable-ID days; growing child records and daily rate/refresh coordination stay separate. |
| [Community](COMMUNITY.md) | posts, comments, likes, reports | Tags/images are bounded Post arrays. Comments/likes/reports are separate so posts cannot grow without bound. |
| [Shared capabilities](SHARED.md) | countries, cities, airports, attractions, supportedCurrencies, mediaAssets, notifications, auditRecords, integrationTasks | Exact source identifiers; separate assets, recipient notifications, append-only admin audit and narrowly typed durable fan-out work. |

This is a collection inventory, not a service-per-collection architecture or a separate issue per collection. Each domain document contains its canonical fields and indexes; this page does not repeat those dictionaries.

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

These are logical references and cardinalities, not MongoDB-enforced foreign keys. Cross-domain references never grant permission to import another module's Mongoose model. Embedded values are described in the field documents rather than drawn as separate collections.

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

The [common conventions](CONVENTIONS.md) define DTO/operation/database/transaction enforcement, integer/decimal representations, safe update rules, pagination and migration ownership.

## Requirement coverage and boundaries

All 104 mandatory descriptions were reread during this review. Domain documents cover their persistence needs and identify behavioral verification scenarios. This is **design coverage**, not implementation acceptance or proof that each requirement passes.

- ACC identity/access, FLT inventory/bookings, HTL inventory/reservations/reviews, PAY financial outcomes, ITN planning/budget/FX and BLG interactions map to the linked owners above.
- GEN-01/07/08/09/10/11/12/13 require notifications, audit, media, reports/moderation, lifecycle, reference setup and backend enforcement.
- GEN-02/03/04/05 and GEN-14..17 also impose API/frontend behavior; they do not justify extra collections. Cookie security and role scopes require contracts and real integration checks, not merely fields.
- Automatic booking-to-budget links, social graphs/DMs, real-time messaging and recommendation stores remain outside this schema's mandatory scope.

## What can be settled now

The ownership boundaries, embedded cabin choice, identifier/money/time representations, collection layout, historical snapshots, sparse room-night claims and enforcement responsibilities are concrete enough to review as the core baseline.

The [contract register](../superpowers/specs/2026-11-09-backend-data-design.md#contract-review-register) remains authoritative for unresolved business/course inputs. In particular, C-02 and C-03 cannot be presented as solved by a schema diagram. Read-path/filter semantics, final resource bounds, remaining handler/HTTP types are required before their dependent implementation issues become ready.

After Ziad reviews this proposal, the next artifact is the precise public operation/API contract with a cycle-free implementation dependency plan. Product scaffolding is implemented under the approved foundation design; cloud service configuration remains operational work. See [setup](../SETUP.md) and [authentication contract](../api/ACCOUNTS.md).
