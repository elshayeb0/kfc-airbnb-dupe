# Itinerary, budget, transport, and exchange-rate fields

**Status:** Proposed. Read [conventions](CONVENTIONS.md). Requirements: ITN-01..26 mandatory, ACC-09/11/12, GEN-08/12/13. Booking linking and itinerary PDF export remain deferred bonuses.

## Implemented persistence coverage

Private `Itinerary`, `Activity`, `BudgetEntry`, `TransportCost`, `ExchangeRateSnapshot`, and `FxRefreshClaim` schemas are registered with explicit collections and the indexes below. Validation covers unique supplied day IDs, the 60-day bound, required cities, country-list uniqueness, title/photo limits, valid dates/times, closed categories, and finite non-negative Decimal128 budget amounts without converting them to binary floating point. FX rates use a typed Decimal128 map with positive values, uppercase currency-code keys and a USD base rate of one. Clone attribution captures `originalItineraryId`, `originalAuthorId`, and `authorName`.

Reference membership, supported-currency completeness, child/parent association, privacy, cloning, day mutations, conversions and FX fetch/lease operations remain unimplemented. Explicit setup generates MongoDB type/required/enum and metadata-bound validators. Domain server checks enforce at most 60 unique day IDs and non-empty unique country choices; Decimal128 metadata supplies non-negative amounts and positive FX rates, bounded to finite values. Raw-driver negative/nonfinite amount and day-bound rejection is integration-tested. Guarded parent/child transactions remain necessary. No FX service or fabricated cache data is provided.


## Itinerary and embedded day

| Field | Type | Meaning / invariant |
| --- | --- | --- |
| `_id`, `ownerId` | ObjectId | Parent and owner |
| `title` | non-empty string, max 100 | Required title |
| `countryCodes` | non-empty ReferenceId[] | Supplied supported countries, no duplicates |
| `startDate` | LocalDate | Calendar start date |
| `days` | ItineraryDay[0..60] | Ordered bounded array with stable IDs |
| `visibility` | Private / Public | Explicitly Private on creation |
| `moderationState` | Visible / Hidden | Independent of sharing preference |
| `cloneAttribution` | immutable object or null | Original itinerary ID, original author ID and safe attribution snapshot |
| `revision` | non-negative integer | Coordinates day edits and related child mutations |

An ItineraryDay has `_id`, `cityId`, and `notes`. Day number and date derive from array position/startDate. The source requires a city for each day. Define country/city consistency in the itinerary contract; do not silently auto-remove unrelated countries or days.

Creation need not add a fabricated first day. Operations requiring a first/last day reject an empty itinerary with an actionable validation error. The 60-day cap must hold under concurrent additions, not just a controller count check.

## Activity

| Field | Type | Meaning / invariant |
| --- | --- | --- |
| `_id`, `itineraryId`, `dayId` | ObjectId | Child and stable parent/day association |
| `name`, `description` | strings | Required name; description per activity contract |
| `time` | LocalTime or null | Optional itinerary-local time, not a timezone-free UTC instant |
| `cost` | currency amount or null | Optional non-negative DecimalAmount plus supported currency |
| `imageAssetIds` | ObjectId[0..5] | Target-owned immutable media references |

The source attraction records can supply suggestions/reference lookup; they do not forbid custom named activities. An optional `attractionId` may link a valid supplied attraction without replacing the activity's own fields.

## BudgetEntry

| Field | Type | Meaning / invariant |
| --- | --- | --- |
| `_id`, `itineraryId`, `dayId` | ObjectId | Entry and parent/day |
| `category` | Food / Accommodation / LocalTransport / Activities | Required source category |
| `amount` | DecimalAmount | Non-negative original amount |
| `currency` | supported currency | Original amount's unit, not forced to USD |
| `description` | string or null | Optional explanatory label |

## TransportCost

| Field | Type | Meaning / invariant |
| --- | --- | --- |
| `_id`, `itineraryId`, `dayId` | ObjectId | Intercity cost and associated day |
| `mode` | non-empty string | Transport mode |
| `fromCityId`, `toCityId` | ReferenceId | Valid reference cities |
| `amount`, `currency` | DecimalAmount / supported currency | Non-negative original cost |

Budget totals include BudgetEntry amounts, Activity costs under Activities, and intercity TransportCost amounts exactly once. Derive totals/groupings in one calculator rather than creating duplicate editable expense entries or independent running totals. Manual booking-cost estimates remain possible; automatic confirmed-booking links are outside this mandatory design.

## ExchangeRateSnapshot and refresh coordination

| Field | Type | Meaning / invariant |
| --- | --- | --- |
| `_id` | ObjectId | Snapshot identity |
| `baseCurrency` | literal USD | Proposed common provider-rate base; not a restriction on budget input currencies |
| `cacheDay` | LocalDate in UTC | Successful fetch's cache bucket; coordinates once-per-day behavior |
| `rateDate` | provider date/time | Actual source rate date shown to users, distinct from fetch date |
| `rates` | explicitly validated supported-currency rate map | Positive decimal rates, base rate exactly one |
| `fetchedAt`, `provider` | Instant / literal FXRatesAPI | Provenance |

Use a small database-backed refresh claim so multiple local app instances do not independently refresh the same day. Failed requests use bounded retries/warnings; required last-cached behavior preserves the real rate date. With no usable cache/rate, return an explicit unavailable result rather than invented rates or a false zero budget. Configure supported currencies from the source data; do not expose all provider currencies automatically.

### FxRefreshClaim

One coordination record per provider/base/day keeps refresh ownership separate from successful rate history. It is not a snapshot with fabricated empty rates.

| Field | Type | Meaning / invariant |
| --- | --- | --- |
| `_id` | string | Deterministic `FXRatesAPI:USD:<UTC cache day>` |
| `state` | Ready / Refreshing / Succeeded / Failed | Internal refresh workflow, not budget state |
| `leaseToken`, `leaseUntil` | string / Instant or null | Atomic claimant and deadline; only the current claimant can publish/acknowledge |
| `attemptCount`, `nextAttemptAt` | non-negative integer / Instant or null | Bounded retry scheduling after provider failure |
| `snapshotId` | ObjectId or null | Set only with the committed valid snapshot |
| `lastErrorCode` | sanitized string or null | Actionable failure without credentials or provider dumps |

Create/acquire the daily claim explicitly; no process-local flag controls correctness. Fetch outside a transaction, validate every required rate, then atomically insert the uniquely keyed snapshot and mark the still-owned claim Succeeded. A stale worker cannot overwrite a newer result. A failed claim is not a usable rate snapshot; reads use the last valid snapshot. This targets one successful refresh per day, with bounded retry attempts and possible recovery calls rather than claiming the network can deliver exactly once.

Rates mean units of the named currency per one USD. Convert using `amount * rates[target] / rates[source]`, retaining decimal arithmetic. One budget response uses one complete snapshot, not different rate dates per entry. Proposed display policy: round each converted entry to the target currency's minor unit, then sum those values into day/category/group/grand totals so displayed parts reconcile. Do not sum already-rounded subtotals back into the same total a second time. The original stored amount is never replaced by its conversion.

An empty budget has a real zero total; nonzero entries already in the requested currency do not need an exchange rate. If no conversion is needed, report that fact and no fabricated rate date rather than making the calculation fail solely because the cache is empty. If any required nonzero conversion cannot be calculated from one usable snapshot, return an explicit unavailable conversion outcome; do not silently omit those entries from the total.

## Mutation, clone, and access rules

- Validate both itinerary ownership and the child/day association on each child operation. Child IDs are not authorization.
- Day deletion/reorder/start-date edits update order and dependent records consistently. Child creation/deletion and day changes coordinate through the parent revision/transaction so concurrent operations cannot create orphaned day references.
- Actual child edits update the parent's updatedAt for ITN-03 ordering. A guard-only revision increment is not a content edit and must not change that timestamp.
- Group consecutive same-city days at read time. A city visited again later forms a distinct group.
- Clone a public itinerary into a new private parent and new child/day IDs, preserving attribution and original amounts. Do not share mutable child records or copy the original owner's private booking references.
- Clone reads are a coherent snapshot and coordinate with the source parent guard. Recheck public/moderation/author eligibility before commit so cloning cannot slip past a privacy change or produce half of an edit. Do not change the source's content-update timestamp merely because someone cloned it.
- Independent image associations can reference immutable files. Original deletion or privacy changes must not break a completed clone.
- Public reads enforce publication visibility, moderation and deactivated-author rules; private reads remain owner-only as required.
- Hotel/flight search reuse goes through their published search contracts. Itineraries does not query foreign room/flight models.

## Index proposal and checks

- Itinerary `(ownerId, updatedAt descending, _id descending)` for newest-updated owner lists.
- Visibility/moderation and chosen keyword/country/city/duration search indexes after the query semantics are fixed.
- Activities/BudgetEntry/TransportCost `(itineraryId, dayId)` for complete parent reads and cleanup.
- Unique FX snapshot `(baseCurrency, cacheDay)` plus `(baseCurrency, fetchedAt descending)` for last usable rates.
- FxRefreshClaim's deterministic `_id` supplies daily uniqueness; state/next-attempt/lease indexes support due retries.

Do not assume a text index implements arbitrary substring matching or derived city search. Verify day add/reorder/delete races, 60-day limit, mixed currencies, zero versus unavailable amounts, rate-date/outage behavior, repeated-city groups, privacy transitions, clone independence, and itinerary-context search dates.
