# Flights and flight bookings

## Responsibility and owner

Flights owns airlines, flight schedules, embedded cabins, seat inventory and flight bookings. Accountability: **Ahmed Dakroury**; the canonical full [owner table](../ARCHITECTURE.md#final-responsibility-map) defines coordinated contributions and merge authority.

## Requirement references

Mandatory owning-family records: FLT-01, FLT-02, FLT-03, FLT-04, FLT-05, FLT-06, FLT-08, FLT-09, FLT-11, FLT-12, FLT-15, FLT-17, FLT-19, FLT-21, FLT-22, FLT-23, FLT-25, FLT-26, FLT-29, FLT-30. Read exact source wording and dependency IDs in [requirements.json](../requirements/requirements.json); the original workbook is authoritative. Related cross-domain references: PAY-02, GEN-01, GEN-06, GEN-11, GEN-12, GEN-13, ACC-11, ACC-15. Bonus seat-selection/change scope remains excluded.

Bonus owning-family records are separate from mandatory scope: FLT-27, FLT-28.

## Implementation status

- **Implemented:** Private domain persistence and local constraints exist; complete feature workflows remain unimplemented.
- **Approved:** Only conventions explicitly recorded in [DECISIONS.md](../DECISIONS.md) and the approved foundation scope. This does not approve every proposed business operation below.
- **Proposed:** Remaining operation contracts, workflow guards and unimplemented persistence detail below; task-specific approval is still required.
- **Blocked or unresolved:** C-02, C-04, C-05; see the [contract-review register](../DECISIONS.md#contract-review-register). A gate blocks affected behavior, not unrelated work in this domain.

## Business rules and persistence design

The retained design notes preserve business invariants and unimplemented schema proposals. For implemented field types, validation and indexes, the linked source code is authoritative; update it when behavior changes. DTOs/Swagger own the implemented HTTP field contract. These notes are not evidence that a workflow has been implemented. Shared representations/transaction rules live in [architecture](../ARCHITECTURE.md#persistence-conventions).

### Airline

- `_id`: Stable provider identity.
- `name`: Required display name.
- `code`: Trimmed uppercase provider label; ObjectId is the provider identity. Do not impose an unrequested IATA format or global uniqueness rule.
- `logoAssetId`: One current logo association.
- `status`: Separate from moderator account status. Allowed values: Active / Deactivated.
- `extraBaggagePolicy`: Price per extra bag in UsdMinor, maximum extra bags, version.
- `cancellationPolicy`: Version and tiers of unique non-negative integer day threshold plus refund percentage 0..100.
- `revision`: Guard for operations that must serialize against provider changes.

Moderators are assigned through Accounts; do not embed moderator credentials or assume a provider has only one moderator. Current policy versions change explicitly; existing bookings retain accepted snapshots.

### Flight

- `_id`, `airlineId`: Flight and owning airline.
- `flightNumber`: Normalized flight number.
- `departureAirportCode`, `arrivalAirportCode`: Distinct supplied airports.
- `departureAt`, `arrivalAt`: Airport-local input resolved to UTC; arrival after departure.
- `departureLocalDate`: Server-derived at departure airport; used for duplicate detection.
- `status`: Departure deadline applies even if background status cleanup is delayed. Allowed values: Scheduled / Cancelled / Departed.
- `cabins`: Embedded categories; unique cabinClass within this flight; empty until categories are explicitly configured.
- `revision`: Coordinates booking operations and schedule/cancellation changes.

Reject past departure, invalid reference airports, and duplicate airline/flight-number/local-date combinations. Airports become immutable once any booking exists. Only Scheduled flights can be edited or booked; a flight with no qualifying configured cabin cannot be selected. A time change changes the effective schedule used by bookings and produces required notifications for Confirmed bookings.

### Embedded Cabin

Ziad approved embedding cabins in Flight during schema review. There are only four possible categories; they are read with their flight and every hold already coordinates with flight schedule/status changes. One Flight document can enforce its own capacity mutation atomically; a round trip still uses a transaction across both Flight documents and the booking. Do not create a CabinInventory collection or an extra cabin ID.

- `cabinClass`: Stable key within Flight; at most one of each class. Allowed values: Economy / PremiumEconomy / Business / First.
- `capacity`: Physical seats.
- `heldSeats`, `bookedSeats`: Transactionally maintained counters; sum cannot exceed capacity.
- `fareUsdMinor`: Current adult/child cabin fare.
- `freeBagCount`: Free baggage allowance.
- `maxBagWeightKg`: Applied to free and extra bags under the policy.
- `priceVersion`: Preview freshness.
- Parent Flight `revision`: Shared capacity/schedule/status mutation guard; no separate cabin revision.

Expired holds must be released/reconciled through Flights before stored counters are used as authoritative availability. Counter changes and booking transitions belong to one transaction. Capacity reduction must respect both booked and unexpired held seats.

### FlightBooking

- `_id`, `ownerId`: Reservation identity and traveler.
- `reference`: Server-assigned unique FLT-prefixed reference after confirmation.
- `status`: GEN-11 transition guard.
- `segments`: One-way or outbound/return; validated round-trip route/order.
- `passengers`: Full name, birth date, passport/ID; private booking data.
- `totalUsdMinor`: Server-calculated agreed total.
- `policySnapshot`: Outbound cancellation policy and versions; each segment retains its own airline baggage rules.
- `policyAcceptedAt`: Required before payment creation.
- `holdExpiresAt`: Ten minutes from successful hold creation; retry never extends it.
- `clientRequestKey`: Owner-scoped create-hold idempotency key.
- `requestFingerprint`: Hash of canonical mutation input; no raw sensitive request logging.
- `confirmedAt`, `completedAt`, `expiredAt`, `cancelledAt`: Transition evidence.
- `cancellation`: Actor/cause, calculated refund, accepted policy basis and time.
- `revision`: Conditional transition and integration coordination.

Each segment contains flight/airline IDs and cabin class, agreed fare/baggage breakdown, per-passenger classification for that segment, and its required seat count. The `(flightId, cabinClass)` pair identifies embedded inventory. Legs may belong to different airlines; derive the distinct airline set from the segments instead of storing another array. Passengers have stable internal IDs so the segment breakdown can reference them. Adults/children occupy a seat; infants do not and pay the required 10% fare. Enforce adult/infant constraints against the accepted per-segment age convention. Moderator reads are scoped to the moderator's airline/flight rather than revealing unrelated provider-private records.

Operational schedule values may change; the agreed monetary/policy snapshot does not. One round-trip booking has one payment/reference and is cancelled as a whole. Keep the e-ticket generated from authorized booking facts and effective schedules; never expose passport data through public DTOs.

**Engineering refinement:** Derive effective departure/completion times from current referenced Flight records inside Flights. Do not persist duplicate operational schedule fields on every booking in the initial schema. Preserve the selected schedule in the immutable snapshot for evidence. This avoids an edit leaving stale booking dates or requiring an all-bookings rewrite. Apply current schedule joins before date grouping/filtering/pagination; completion and cancellation operations recheck the flight guards. A measured need for materialized dates would require a separate revision/recovery design.

#### Embedded passenger and segment fields

These are bounded booking snapshots, not separately editable passenger profiles or foreign live documents.

| Embedded value | Fields and validation |
| --- | --- |
| PassengerSnapshot | `passengerId: ObjectId`, `fullName: non-empty string`, `dateOfBirth: LocalDate`, `passportOrIdNumber: non-empty string`; reject a birth date after the relevant departure date |
| FlightSegmentSnapshot identity | `flightId`, `airlineId: ObjectId`; `cabinClass` from the fixed set; `flightNumber`, `departureAirportCode`, `arrivalAirportCode` captured for the accepted selection |
| FlightSegmentSnapshot schedule | `selectedDepartureAt`, `selectedArrivalAt: Instant` preserve the accepted schedule; operational reads use current effective schedule facts through Flights |
| FlightSegmentSnapshot pricing | `cabinFareUsdMinor: positive UsdMinor`, `priceVersion: integer`, `passengerCharges: PassengerSegmentCharge[]`, `seatCount: integer`, `totalUsdMinor: positive UsdMinor`; totals and seat count derive from charges |
| PassengerSegmentCharge | `passengerId: ObjectId`, `category: Adult / Child / Infant`, `occupiesSeat: boolean` derived from category, `fareUsdMinor: UsdMinor`, `extraBagWeightsKg: positive decimal[]`, `extraBaggageUsdMinor: UsdMinor`; exactly one charge per booked passenger per segment |
| Segment baggage policy | `version: integer`, `freeBagCount: integer`, `maxBagWeightKg: positive decimal`, `extraBagUnitPriceUsdMinor: positive UsdMinor`, `maxExtraBagCount: integer`; validate each supplied extra bag and array length |
| Outbound cancellation policy | `version: integer`, `tiers: CancellationTier[]`; each tier has `daysBeforeDeparture: non-negative integer` and `refundPercentage: number in 0..100`, with unique thresholds |

The booking total sums segment fare and extra-baggage charges exactly once. Compute each infant fare as 10% of the captured cabin fare with the explicit common rounding rule; do not reprice an accepted hold from later provider values.

Ziad approved rejecting schedule changes that invalidate any existing booking's age/seat eligibility or round-trip order. Flights must inspect affected bookings and coordinate the time edit with hold/confirmation mutations through the same guard; a read-only precheck is insufficient. FLT-06's immediate pending-hold release still needs C-02's lifecycle clarification in the [contract-review register](../DECISIONS.md#contract-review-register).

For a round trip, require reverse airport endpoints and return departure after outbound arrival. An edit checks both legs against current schedules and coordinates with edits to the other referenced leg; otherwise two individually acceptable edits can jointly invalidate the trip. Required schedule-change notifications need a durable source revision/work record or an atomic delivery plan, to be specified in the cross-domain contract. Do not rely on fire-and-forget delivery.

### Index proposal

| Collection | Keys in order | Purpose / constraint |
| --- | --- | --- |
| flights | `(airlineId, flightNumber, departureLocalDate)` unique | Source duplicate-flight rule |
| flights | `(departureAirportCode, arrivalAirportCode, departureLocalDate, status, departureAt, _id)` | Route/date search and stable departure ordering |
| flights | `(status, departureAt, _id)` | Departure transitions and candidate due work |
| flightBookings | `(ownerId, clientRequestKey)` unique | Retry-safe creation |
| flightBookings | `reference` partial unique where its BSON type is string | Confirmation references; multiple pending nulls permitted |
| flightBookings | `(ownerId, status, createdAt descending, _id descending)` | Owner history candidates; current schedule still determines date grouping |
| flightBookings | `(segments.flightId, status, _id)` | Own-flight moderator reads and affected-booking lookup; one array path |
| flightBookings | `(status, holdExpiresAt, _id)` | Expiry/reconciliation candidates |

Cabin-class uniqueness is an intra-document constraint, not a unique multikey index. The reviewed Flight validator enforces max four, allowed unique classes, integer counters, and `heldSeats + bookedSeats <= capacity`. Actual updates include guarded capacity checks; a validator is a backstop. Price/duration sorting requires a query plan over qualifying embedded cabins; the route index does not claim to solve it.

Do not TTL-delete flight bookings. Verify same-key/different-payload conflicts, both-leg rollback, birthday-driven different return seat demand, price preservation, schedule edits, provider cancellation, and stale expiry/payment races.

## Public operations and dependencies

| Operation | Consumes | Produces |
| --- | --- | --- |
| `previewFlightBooking` | authenticated actor, selected segments/cabins, passenger and baggage input, server time | Typed priced summary, policy versions, freshness fingerprint; no inventory reservation |
| `createFlightHold` | actor, selection, expected preview fingerprint, request key, server time/transaction scope | PendingPayment booking summary, ten-minute deadline, trusted payment facts |
| `acceptFlightPolicies` | owner actor, booking ID, displayed snapshot version, server time | Recorded acceptance |
| `confirmFlightBooking` | trusted verified payment facts, booking ID, server time/transaction scope | Confirmed booking or an explicit expired/ineligible outcome for compensation |
| `cancelFlightBooking` | authorized traveler/provider operation, booking ID, server time/transaction scope | Cancelled booking and immutable refund instruction, if positive |
| `expireFlightBooking` | booking ID, expected current hold state, server time/transaction scope | Idempotent release outcome |
| `readFlightBookingSummary` | actor scope, booking ID | Authorized read DTO; no Mongoose document |

No operation accepts a client-supplied owner, confirmed state, price, or successful-payment assertion as authority. The integration layer coordinates Payments; Flights owns its reservation rules.

No domain may import a foreign Mongoose model. Compose narrow typed operations/read DTOs and keep unresolved cross-module behavior visible in the assigned issue.

## Implementation and verification references

The foundation registers private `Airline`, `Flight`, and `FlightBooking` Mongoose schemas with explicit collections and the declared source indexes. Local validation covers the four unique embedded cabin classes, safe integer prices/counters, capacity sums, distinct airports, UTC schedule ordering, valid calendar dates, unique passenger IDs, bounded segments, captured charge/seat totals, and booking totals. No cabin collection is created. Captured financial/policy fields are immutable after creation.

Airline baggage policy uses `version`, `extraBagUnitPriceUsdMinor`, and `maxExtraBagCount`. Cancellation evidence uses `actorId`, `cause`, `refundUsdMinor`, `policyVersion`, and `occurredAt`. These are typed persistence shapes; public input contracts remain separate.

Booking creation, capacity guards/transactions, age classification, current-reference checks, round-trip eligibility, holds/expiry, payments, schedule changes and notifications remain unimplemented. C-02 still gates the affected cancellation behavior. Explicit setup generates MongoDB type/required/enum validators from the Mongoose schemas, enriches numeric and string bounds from their metadata, and adds domain-owned server checks for cabin uniqueness/count/capacity, distinct airports and arrival ordering. Raw-driver mutation rejection is covered by the isolated integration test. Booking arithmetic/eligibility, guarded writes and cross-record transactions still require owning operations; server validation does not complete those workflows.

- [Owning source](../../apps/api/src/modules/flights/)
- [Existing persistence.test.mjs](../../apps/api/test/persistence.test.mjs)
- [Existing collection-validator.test.mjs](../../apps/api/test/collection-validator.test.mjs)

Future acceptance scenarios above remain requirements for their implementation issues. The existence of an index/model or a proposed API name does not prove transaction safety or endpoint coverage.
