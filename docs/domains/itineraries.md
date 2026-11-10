# Itineraries, budgets and FX

## Responsibility and owner

Itineraries owns planning days/children, budgets, conversion, privacy and independent cloning. Accountability: **Renad Osama**; the canonical full [owner table](../ARCHITECTURE.md#final-responsibility-map) defines coordinated contributions and merge authority.

## Requirement references

Mandatory owning-family records: ITN-01, ITN-03, ITN-05, ITN-07, ITN-08, ITN-09, ITN-10, ITN-12, ITN-14, ITN-16, ITN-18, ITN-20, ITN-21, ITN-25, ITN-26. Read exact source wording and dependency IDs in [requirements.json](../requirements/requirements.json); the original workbook is authoritative. Related cross-domain references: ACC-09, ACC-11, ACC-12, GEN-08, GEN-12, GEN-13. Automatic booking linking and PDF export remain deferred bonuses.

Bonus owning-family records are separate from mandatory scope: ITN-27, ITN-28.

## Implementation status

- **Implemented:** Private domain persistence and local constraints exist; complete feature workflows remain unimplemented.
- **Approved:** Only conventions explicitly recorded in [DECISIONS.md](../DECISIONS.md) and the approved foundation scope. This does not approve every proposed business operation below.
- **Proposed:** Remaining operation contracts, workflow guards and unimplemented persistence detail below; task-specific approval is still required.
- **Blocked or unresolved:** C-05; see the [contract-review register](../DECISIONS.md#contract-review-register). A gate blocks affected behavior, not unrelated work in this domain.

## Business rules and persistence design

The retained design notes preserve business invariants and unimplemented schema proposals. For implemented field types, validation and indexes, the linked source code is authoritative; update it when behavior changes. DTOs/Swagger own the implemented HTTP field contract. These notes are not evidence that a workflow has been implemented. Shared representations/transaction rules live in [architecture](../ARCHITECTURE.md#persistence-conventions).

### Itinerary and embedded day

- `_id`, `ownerId`: Parent and owner.
- `title`: Required title.
- `countryCodes`: Supplied supported countries, no duplicates.
- `startDate`: Calendar start date.
- `days`: Ordered bounded array with stable IDs.
- `visibility`: Explicitly Private on creation. Allowed values: Private / Public.
- `moderationState`: Independent of sharing preference. Allowed values: Visible / Hidden.
- `cloneAttribution`: Original itinerary ID, original author ID and safe attribution snapshot. The design requires an immutable object or null. The foundation captures these fields; enforcing immutability in future clone/update operations remains part of the proposed contract.
- `revision`: Coordinates day edits and related child mutations.

An ItineraryDay has `_id`, `cityId`, and `notes`. Day number and date derive from array position/startDate. The source requires a city for each day. Define country/city consistency in the itinerary contract; do not silently auto-remove unrelated countries or days.

Creation need not add a fabricated first day. Operations requiring a first/last day reject an empty itinerary with an actionable validation error. The 60-day cap must hold under concurrent additions, not just a controller count check.

### Activity

- `_id`, `itineraryId`, `dayId`: Child and stable parent/day association.
- `name`, `description`: Required name; description per activity contract.
- `time`: Optional itinerary-local time, not a timezone-free UTC instant.
- `cost`: Optional non-negative DecimalAmount plus supported currency.
- `imageAssetIds`: Target-owned immutable media references.

The source attraction records can supply suggestions/reference lookup; they do not forbid custom named activities. An optional `attractionId` may link a valid supplied attraction without replacing the activity's own fields.

### BudgetEntry

- `_id`, `itineraryId`, `dayId`: Entry and parent/day.
- `category`: Required source category. Allowed values: Food / Accommodation / LocalTransport / Activities.
- `amount`: Non-negative original amount.
- `currency`: Original amount's unit, not forced to USD.
- `description`: Optional explanatory label.

### TransportCost

- `_id`, `itineraryId`, `dayId`: Intercity cost and associated day.
- `mode`: Transport mode.
- `fromCityId`, `toCityId`: Valid reference cities.
- `amount`, `currency`: Non-negative original cost.

Budget totals include BudgetEntry amounts, Activity costs under Activities, and intercity TransportCost amounts exactly once. Derive totals/groupings in one calculator rather than creating duplicate editable expense entries or independent running totals. Manual booking-cost estimates remain possible; automatic confirmed-booking links are outside this mandatory design.

### ExchangeRateSnapshot and refresh coordination

- `_id`: Snapshot identity.
- `baseCurrency`: Proposed common provider-rate base; not a restriction on budget input currencies.
- `cacheDay`: Successful fetch's cache bucket; coordinates once-per-day behavior.
- `rateDate`: Actual source rate date shown to users, distinct from fetch date.
- `rates`: Positive decimal rates, base rate exactly one.
- `fetchedAt`, `provider`: Provenance.

Use a small database-backed refresh claim so multiple local app instances do not independently refresh the same day. Failed requests use bounded retries/warnings; required last-cached behavior preserves the real rate date. With no usable cache/rate, return an explicit unavailable result rather than invented rates or a false zero budget. Configure supported currencies from the source data; do not expose all provider currencies automatically.

#### FxRefreshClaim

One coordination record per provider/base/day keeps refresh ownership separate from successful rate history. It is not a snapshot with fabricated empty rates.

- `_id`: Deterministic `FXRatesAPI:USD:<UTC cache day>`.
- `state`: Internal refresh workflow, not budget state. Allowed values: Ready / Refreshing / Succeeded / Failed.
- `leaseToken`, `leaseUntil`: Atomic claimant and deadline; only the current claimant can publish/acknowledge.
- `attemptCount`, `nextAttemptAt`: Bounded retry scheduling after provider failure.
- `snapshotId`: Set only with the committed valid snapshot.
- `lastErrorCode`: Actionable failure without credentials or provider dumps.

Create/acquire the daily claim explicitly; no process-local flag controls correctness. Fetch outside a transaction, validate every required rate, then atomically insert the uniquely keyed snapshot and mark the still-owned claim Succeeded. A stale worker cannot overwrite a newer result. A failed claim is not a usable rate snapshot; reads use the last valid snapshot. This targets one successful refresh per day, with bounded retry attempts and possible recovery calls rather than claiming the network can deliver exactly once.

Rates mean units of the named currency per one USD. Convert using `amount * rates[target] / rates[source]`, retaining decimal arithmetic. One budget response uses one complete snapshot, not different rate dates per entry. Proposed display policy: round each converted entry to the target currency's minor unit, then sum those values into day/category/group/grand totals so displayed parts reconcile. Do not sum already-rounded subtotals back into the same total a second time. The original stored amount is never replaced by its conversion.

An empty budget has a real zero total; nonzero entries already in the requested currency do not need an exchange rate. If no conversion is needed, report that fact and no fabricated rate date rather than making the calculation fail solely because the cache is empty. If any required nonzero conversion cannot be calculated from one usable snapshot, return an explicit unavailable conversion outcome; do not silently omit those entries from the total.

### Mutation, clone, and access rules

- Validate both itinerary ownership and the child/day association on each child operation. Child IDs are not authorization.
- Day deletion/reorder/start-date edits update order and dependent records consistently. Child creation/deletion and day changes coordinate through the parent revision/transaction so concurrent operations cannot create orphaned day references.
- Actual child edits update the parent's updatedAt for ITN-03 ordering. A guard-only revision increment is not a content edit and must not change that timestamp.
- Group consecutive same-city days at read time. A city visited again later forms a distinct group.
- Clone a public itinerary into a new private parent and new child/day IDs, preserving attribution and original amounts. Do not share mutable child records or copy the original owner's private booking references.
- Clone reads are a coherent snapshot and coordinate with the source parent guard. Recheck public/moderation/author eligibility before commit so cloning cannot slip past a privacy change or produce half of an edit. Do not change the source's content-update timestamp merely because someone cloned it.
- Independent image associations can reference immutable files. Original deletion or privacy changes must not break a completed clone.
- Public reads enforce publication visibility, moderation and deactivated-author rules; private reads remain owner-only as required.
- Hotel/flight search reuse goes through their published search contracts. Itineraries does not query foreign room/flight models.

### Index proposal and checks

- Itinerary `(ownerId, updatedAt descending, _id descending)` for newest-updated owner lists.
- Visibility/moderation and chosen keyword/country/city/duration search indexes after the query semantics are fixed.
- Activities/BudgetEntry/TransportCost `(itineraryId, dayId)` for complete parent reads and cleanup.
- Unique FX snapshot `(baseCurrency, cacheDay)` plus `(baseCurrency, fetchedAt descending)` for last usable rates.
- FxRefreshClaim's deterministic `_id` supplies daily uniqueness; state/next-attempt/lease indexes support due retries.

Do not assume a text index implements arbitrary substring matching or derived city search. Verify day add/reorder/delete races, 60-day limit, mixed currencies, zero versus unavailable amounts, rate-date/outage behavior, repeated-city groups, privacy transitions, clone independence, and itinerary-context search dates.

## Public operations and dependencies

No itinerary mutation/search/clone/budget endpoints are implemented yet. Their contracts must cover the mutation/access rules above. Accounts supplies trusted actors/preferred currency, Shared supplies reference/media capabilities, and itinerary-context flight/hotel searches call the owning search contracts. FX provider/cache operations stay within Itineraries; they do not depend on Stripe or automatic booking-budget linking. C-05 gates affected search semantics, not unrelated owned planning operations.

No domain may import a foreign Mongoose model. Compose narrow typed operations/read DTOs and keep unresolved cross-module behavior visible in the assigned issue.

## Implementation and verification references

Private `Itinerary`, `Activity`, `BudgetEntry`, `TransportCost`, `ExchangeRateSnapshot`, and `FxRefreshClaim` schemas are registered with explicit collections and the declared source indexes. Validation covers unique supplied day IDs, the 60-day bound, required cities, country-list uniqueness, title/photo limits, valid dates/times, closed categories, and finite non-negative Decimal128 budget amounts without converting them to binary floating point. FX rates use a typed Decimal128 map with positive values, uppercase currency-code keys and a USD base rate of one. Clone attribution captures `originalItineraryId`, `originalAuthorId`, and `authorName`.

Reference membership, supported-currency completeness, child/parent association, privacy, cloning, day mutations, conversions and FX fetch/lease operations remain unimplemented. Explicit setup generates MongoDB type/required/enum and metadata-bound validators. Domain server checks enforce at most 60 unique day IDs and non-empty unique country choices; Decimal128 metadata supplies non-negative amounts and positive FX rates, bounded to finite values. Raw-driver negative/nonfinite amount and day-bound rejection is integration-tested. Guarded parent/child transactions remain necessary. No FX service or fabricated cache data is provided.

- [Owning source](../../apps/api/src/modules/itineraries/)
- [Existing persistence.test.mjs](../../apps/api/test/persistence.test.mjs)
- [Existing collection-validator.test.mjs](../../apps/api/test/collection-validator.test.mjs)

Future acceptance scenarios above remain requirements for their implementation issues. The existence of an index/model or a proposed API name does not prove transaction safety or endpoint coverage.
