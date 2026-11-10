# Flights and flight booking fields

**Status:** Proposed. Follow [common conventions](CONVENTIONS.md) and [the design](../superpowers/specs/2026-11-09-backend-data-design.md). Requirement families: FLT-01..30, PAY-02, GEN-01/06/11/12/13, ACC-11/15. Human ownership is in [the project plan](../PROJECT_PLAN.md).

## Implemented persistence coverage

The foundation registers private `Airline`, `Flight`, and `FlightBooking` Mongoose schemas with explicit collections and the indexes listed below. Local validation covers the four unique embedded cabin classes, safe integer prices/counters, capacity sums, distinct airports, UTC schedule ordering, valid calendar dates, unique passenger IDs, bounded segments, captured charge/seat totals, and booking totals. No cabin collection is created. Captured financial/policy fields are immutable after creation.

Airline baggage policy uses `version`, `extraBagUnitPriceUsdMinor`, and `maxExtraBagCount`. Cancellation evidence uses `actorId`, `cause`, `refundUsdMinor`, `policyVersion`, and `occurredAt`. These are typed persistence shapes; public input contracts remain separate.

Booking creation, capacity guards/transactions, age classification, current-reference checks, round-trip eligibility, holds/expiry, payments, schedule changes and notifications remain unimplemented. C-02 still gates the affected cancellation behavior. Explicit setup generates MongoDB type/required/enum validators from the Mongoose schemas, enriches numeric and string bounds from their metadata, and adds domain-owned server checks for cabin uniqueness/count/capacity, distinct airports and arrival ordering. Raw-driver mutation rejection is covered by the isolated integration test. Booking arithmetic/eligibility, guarded writes and cross-record transactions still require owning operations; server validation does not complete those workflows.


## Airline

| Field | Type | Meaning / invariant |
| --- | --- | --- |
| `_id` | ObjectId | Stable provider identity |
| `name` | string | Required display name |
| `code` | non-empty string | Trimmed uppercase provider label; ObjectId is the provider identity. Do not impose an unrequested IATA format or global uniqueness rule |
| `logoAssetId` | ObjectId or null | One current logo association |
| `status` | Active / Deactivated | Separate from moderator account status |
| `extraBaggagePolicy` | embedded object | Price per extra bag in UsdMinor, maximum extra bags, version |
| `cancellationPolicy` | embedded object | Version and tiers of unique non-negative integer day threshold plus refund percentage 0..100 |
| `revision` | non-negative integer | Guard for operations that must serialize against provider changes |

Moderators are assigned through Accounts; do not embed moderator credentials or assume a provider has only one moderator. Current policy versions change explicitly; existing bookings retain accepted snapshots.

## Flight

| Field | Type | Meaning / invariant |
| --- | --- | --- |
| `_id`, `airlineId` | ObjectId | Flight and owning airline |
| `flightNumber` | string | Normalized flight number |
| `departureAirportCode`, `arrivalAirportCode` | ReferenceId | Distinct supplied airports |
| `departureAt`, `arrivalAt` | Instant | Airport-local input resolved to UTC; arrival after departure |
| `departureLocalDate` | LocalDate | Server-derived at departure airport; used for duplicate detection |
| `status` | Scheduled / Cancelled / Departed | Departure deadline applies even if background status cleanup is delayed |
| `cabins` | Cabin[0..4] | Embedded categories; unique cabinClass within this flight; empty until categories are explicitly configured |
| `revision` | non-negative integer | Coordinates booking operations and schedule/cancellation changes |

Reject past departure, invalid reference airports, and duplicate airline/flight-number/local-date combinations. Airports become immutable once any booking exists. Only Scheduled flights can be edited or booked; a flight with no qualifying configured cabin cannot be selected. A time change changes the effective schedule used by bookings and produces required notifications for Confirmed bookings.

## Embedded Cabin

Ziad approved embedding cabins in Flight during schema review. There are only four possible categories; they are read with their flight and every hold already coordinates with flight schedule/status changes. One Flight document can enforce its own capacity mutation atomically; a round trip still uses a transaction across both Flight documents and the booking. Do not create a CabinInventory collection or an extra cabin ID.

| Field | Type | Meaning / invariant |
| --- | --- | --- |
| `cabinClass` | Economy / PremiumEconomy / Business / First | Stable key within Flight; at most one of each class |
| `capacity` | positive safe integer | Physical seats |
| `heldSeats`, `bookedSeats` | non-negative safe integer | Transactionally maintained counters; sum cannot exceed capacity |
| `fareUsdMinor` | positive UsdMinor | Current adult/child cabin fare |
| `freeBagCount` | non-negative integer | Free baggage allowance |
| `maxBagWeightKg` | positive decimal | Applied to free and extra bags under the policy |
| `priceVersion` | non-negative integer | Preview freshness |
| Parent Flight `revision` | non-negative integer | Shared capacity/schedule/status mutation guard; no separate cabin revision |

Expired holds must be released/reconciled through Flights before stored counters are used as authoritative availability. Counter changes and booking transitions belong to one transaction. Capacity reduction must respect both booked and unexpired held seats.

## FlightBooking

| Field | Type | Meaning / invariant |
| --- | --- | --- |
| `_id`, `ownerId` | ObjectId | Reservation identity and traveler |
| `reference` | string or null | Server-assigned unique FLT-prefixed reference after confirmation |
| `status` | booking state | GEN-11 transition guard |
| `segments` | FlightSegmentSnapshot[1..2] | One-way or outbound/return; validated round-trip route/order |
| `passengers` | PassengerSnapshot[] | Full name, birth date, passport/ID; private booking data |
| `totalUsdMinor` | positive UsdMinor | Server-calculated agreed total |
| `policySnapshot` | immutable embedded object | Outbound cancellation policy and versions; each segment retains its own airline baggage rules |
| `policyAcceptedAt` | Instant or null | Required before payment creation |
| `holdExpiresAt` | Instant | Ten minutes from successful hold creation; retry never extends it |
| `clientRequestKey` | non-empty string | Owner-scoped create-hold idempotency key |
| `requestFingerprint` | string | Hash of canonical mutation input; no raw sensitive request logging |
| `confirmedAt`, `completedAt`, `expiredAt`, `cancelledAt` | Instant or null | Transition evidence |
| `cancellation` | embedded object or null | Actor/cause, calculated refund, accepted policy basis and time |
| `revision` | non-negative integer | Conditional transition and integration coordination |

Each segment contains flight/airline IDs and cabin class, agreed fare/baggage breakdown, per-passenger classification for that segment, and its required seat count. The `(flightId, cabinClass)` pair identifies embedded inventory. Legs may belong to different airlines; derive the distinct airline set from the segments instead of storing another array. Passengers have stable internal IDs so the segment breakdown can reference them. Adults/children occupy a seat; infants do not and pay the required 10% fare. Enforce adult/infant constraints against the accepted per-segment age convention. Moderator reads are scoped to the moderator's airline/flight rather than revealing unrelated provider-private records.

Operational schedule values may change; the agreed monetary/policy snapshot does not. One round-trip booking has one payment/reference and is cancelled as a whole. Keep the e-ticket generated from authorized booking facts and effective schedules; never expose passport data through public DTOs.

**Engineering refinement:** Derive effective departure/completion times from current referenced Flight records inside Flights. Do not persist duplicate operational schedule fields on every booking in the initial schema. Preserve the selected schedule in the immutable snapshot for evidence. This avoids an edit leaving stale booking dates or requiring an all-bookings rewrite. Apply current schedule joins before date grouping/filtering/pagination; completion and cancellation operations recheck the flight guards. A measured need for materialized dates would require a separate revision/recovery design.

### Embedded passenger and segment fields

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

Ziad approved rejecting schedule changes that invalidate any existing booking's age/seat eligibility or round-trip order. Flights must inspect affected bookings and coordinate the time edit with hold/confirmation mutations through the same guard; a read-only precheck is insufficient. FLT-06's immediate pending-hold release still needs C-02's lifecycle clarification in the [contract-review register](../superpowers/specs/2026-11-09-backend-data-design.md#contract-review-register).

For a round trip, require reverse airport endpoints and return departure after outbound arrival. An edit checks both legs against current schedules and coordinates with edits to the other referenced leg; otherwise two individually acceptable edits can jointly invalidate the trip. Required schedule-change notifications need a durable source revision/work record or an atomic delivery plan, to be specified in the cross-domain contract. Do not rely on fire-and-forget delivery.

## Public operation proposal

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

## Index proposal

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
