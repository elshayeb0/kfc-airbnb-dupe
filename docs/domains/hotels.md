# Hotels and reservations

## Responsibility and owner

Hotels owns hotels, physical rooms, availability, room-night claims, reservations and reviews. Accountability: **Youssef Koury**; the canonical full [owner table](../ARCHITECTURE.md#final-responsibility-map) defines coordinated contributions and merge authority.

## Requirement references

Mandatory owning-family records: HTL-01, HTL-02, HTL-03, HTL-04, HTL-05, HTL-06, HTL-08, HTL-09, HTL-10, HTL-11, HTL-12, HTL-15, HTL-16, HTL-17, HTL-18, HTL-20, HTL-21, HTL-22, HTL-23, HTL-24. Read exact source wording and dependency IDs in [requirements.json](../requirements/requirements.json); the original workbook is authoritative. Related cross-domain references: PAY-02, PAY-03, GEN-01, GEN-08, GEN-11, GEN-12, GEN-13, ACC-11, ACC-15.

Bonus owning-family records are separate from mandatory scope: HTL-26.

## Implementation status

- **Implemented:** Private domain persistence and local constraints exist; complete feature workflows remain unimplemented.
- **Approved:** Only conventions explicitly recorded in [DECISIONS.md](../DECISIONS.md) and the approved foundation scope. This does not approve every proposed business operation below.
- **Proposed:** Remaining operation contracts, workflow guards and unimplemented persistence detail below; task-specific approval is still required.
- **Blocked or unresolved:** C-04, C-05, C-06; see the [contract-review register](../DECISIONS.md#contract-review-register). A gate blocks affected behavior, not unrelated work in this domain.

## Business rules and persistence design

The retained design notes preserve business invariants and unimplemented schema proposals. For implemented field types, validation and indexes, the linked source code is authoritative; update it when behavior changes. DTOs/Swagger own the implemented HTTP field contract. These notes are not evidence that a workflow has been implemented. Shared representations/transaction rules live in [architecture](../ARCHITECTURE.md#persistence-conventions).

### Hotel

- `_id`: Stable provider identity.
- `name`, `address`, `description`: Required profile values validated by the provider contract.
- `cityId`, `countryCode`: City/country relationship validated from reference data.
- `timeZone`: Explicit validated hotel time zone; derive current seed-city mapping from airport zones and reject ambiguous/missing mappings.
- `starClass`, `amenities`: Profile search/display data.
- `photoAssetIds`: Target-owned media associations.
- `status`: Independent of moderator account state. Allowed values: Active / Deactivated.
- `checkInTime`, `checkOutTime`: Required provider policy.
- `cancellationPolicy`: Version and unique day-threshold/refund-percentage tiers.
- `revision`: Guard where provider changes affect new reservations.

Hotel rating/count are derived from eligible current reviews. If later materialized for performance, updates/rebuilds need explicit owning-domain consistency checks; a cache is not the only copy of a review.

### Room

- `_id`, `hotelId`: Individually bookable unit and its provider.
- `roomNumber`: Unique within hotel.
- `type`: Room category; not a pool of interchangeable rooms.
- `bedCount`, `maxOccupancy`: Room capacity.
- `nightlyPriceUsdMinor`: Current price, not historical reservation price.
- `status`: Search eligibility. Allowed values: Active / Deactivated.
- `priceVersion`: Preview freshness.
- `hasReservationHistory`: Server-maintained, permanently true after first reservation/hold; supports the never-reserved deletion rule.
- `revision`: Shared guard for reservation and calendar/room mutations.

Room deletion is allowed only when it has never been reserved. Deactivation/blocking must reject conflicting Confirmed or unexpired PendingPayment reservations. Preserve the different HTL-05 and HTL-06 restrictions when editing availability versus blocking/removing a room.

### RoomAvailabilityRange

- `_id`, `roomId`: Stable calendar-range identity and parent.
- `kind`: Explicit calendar intent. Allowed values: Bookable / Blocked.
- `startDate`, `endDate`: Half-open interval; end after start.
- `revision`: Conditional range edits.

Keep ranges separate so history/editing does not grow a room document without bound. Bookable ranges for a room cannot overlap; blocked-range changes must respect current reservations. These overlap rules require a room-guarded transaction, not an ordinary unique index on two dates.

### RoomNightInventory

- `_id`, `roomId`, `bookingId`: Claim identity, physical unit, current reservation owner.
- `stayDate`: One occupied night; checkout date is excluded.
- `state`: Inventory state, not booking lifecycle. Allowed values: Held / Booked.
- `holdExpiresAt`: Required for Held; null for Booked.

Unique `(roomId, stayDate)` supplies one winning claim per physical room/night. Confirmation and release must condition on `bookingId`. A stale expiry job cannot delete claims now owned by another booking. There is no TTL index on these business claims.

Create claims only for accepted reservations, not for every possible room/date. For example, check-in 2026-11-20 and checkout 2026-11-23 claims the 20th, 21st and 22nd. Booked past claims may remain as history; they are not a separate editable calendar. Release deletes only the cancelled/expired reservation's claims, while HotelBooking preserves its history. A new hold may reconcile a stale claim through the old booking's expiry operation before attempting its own unique insert.

### HotelBooking

- `_id`, `ownerId`, `hotelId`: Reservation identity, traveler and single provider.
- `reference`: Unique HTL-prefixed reference after confirmation.
- `status`: GEN-11 transitions.
- `checkInDate`, `checkOutDate`: Shared stay dates for every selected room.
- `rooms`: Distinct room IDs, agreed nightly price, occupancy and assigned adults/children.
- `nightCount`, `totalUsdMinor`: Derived stay duration and server-calculated total.
- `policySnapshot`: Cancellation tiers, accepted check-in/out times and IANA zone, policy version.
- `policyAcceptedAt`: Required before payment.
- `holdExpiresAt`: Ten-minute all-room hold.
- `effectiveCheckInAt`, `effectiveCompletionAt`: Derived using accepted dates/time-zone/time policy; cancellation eligibility still uses check-in local date.
- `clientRequestKey`, `requestFingerprint`: Owner-scoped idempotency and input comparison.
- `confirmedAt`, `completedAt`, `expiredAt`, `cancelledAt`: Transition evidence.
- `cancellation`: Whole-reservation cancellation and immutable refund basis.
- `revision`: Conditional transition guard.

Enforce at least one adult per reservation, each room's maximum occupancy, children's ages 0..17, one hotel/date range, and the total as the sum of room nights at captured prices. The source does not require an adult in every individual room. Partial reservation cancellation is not supported.

#### Embedded room and policy fields

| Embedded value | Fields and validation |
| --- | --- |
| RoomReservationSnapshot identity | `roomId: ObjectId`, `roomNumber`, `type: string`; each selected room appears once |
| RoomReservationSnapshot capacity | `bedCount`, `maxOccupancy: positive integer`; accepted room facts, not a live Room document |
| RoomReservationSnapshot guests | `adultCount: non-negative integer`, `childrenAges: integer[]` with each age 0..17; guests do not exceed accepted occupancy; reservation-wide adult total is at least one. Do not invent an adult or positive-guest minimum for every individual room |
| RoomReservationSnapshot pricing | `nightlyPriceUsdMinor: positive UsdMinor`, `priceVersion: integer`, `stayTotalUsdMinor: positive UsdMinor`; stay total equals captured nightly price multiplied by shared night count |
| Accepted hotel policy | `version: integer`, `timeZone: TimeZone`, `checkInTime`, `checkOutTime: LocalTime`, `tiers: CancellationTier[]`; each tier has unique `daysBeforeCheckIn: non-negative integer` and `refundPercentage: number in 0..100` |

Do not add guest names or identity documents merely to mirror flight passengers: HTL-16 requires per-room adult/child allocation and ages. Review any extra personal-data requirement separately.

### Review

- `_id`, `hotelBookingId`, `hotelId`, `authorId`: Server-validated completed reservation, provider and traveler.
- `rating`: One rating per reservation, regardless of room count.
- `body`: Optional, at most 1000 characters.
- `moderationState`: Enforce author/admin exception for hidden content. Allowed values: Visible / Hidden.

Only the reservation owner may create/edit/delete its review, after completion at the accepted local checkout time. The hotel and author IDs derive from the booking, not trusted client claims. Moderator replies are deferred bonus scope.

All edits/deletes/moderation affecting a review recalculate public rating/count from eligible visible Review records. Hidden reviews are excluded from public rating/count under this proposed visibility convention; author/admin detail access does not make them public again. A deleted user's visible review still contributes and displays the required author label. No separate editable rating totals are stored initially.

### Index proposal

| Collection | Keys in order | Purpose / constraint |
| --- | --- | --- |
| rooms | `(hotelId, roomNumber)` unique | Room identifier within one hotel |
| rooms | `(hotelId, status, nightlyPriceUsdMinor, _id)` | Candidate rooms; calendar/occupancy still need validation |
| roomAvailabilityRanges | `(roomId, kind, startDate, endDate)` | Coverage/blocked overlap candidates; not an overlap constraint |
| roomNightInventory | `(roomId, stayDate)` unique | One accepted claim per physical room/night |
| roomNightInventory | `(bookingId, _id)` | Claim conversion/release |
| hotelBookings | `(ownerId, clientRequestKey)` unique | Retry-safe reservation creation |
| hotelBookings | `reference` partial unique where its BSON type is string | Confirmation references |
| hotelBookings | `(ownerId, status, checkInDate, _id)` | Owner grouped reservation lists |
| hotelBookings | `(hotelId, status, checkInDate, _id)` | Own-provider reservation lists |
| hotelBookings | `(status, holdExpiresAt, _id)` | Expiry candidates |
| hotelBookings | `(status, effectiveCompletionAt, _id)` | Completion candidates |
| reviews | `hotelBookingId` unique | One review per completed reservation |
| reviews | `(hotelId, moderationState, createdAt descending, _id descending)` | Public newest-first reviews |
| hotels | `(cityId, status, _id)` and `(countryCode, status, _id)` | Alternative location searches |

Search must find enough free rooms for the whole stay and a feasible combined occupancy. A location index does not solve that calculation. Do not treat room type as pooled quantity or check only the first night's availability.

Bookability requires complete coverage of `[checkInDate, checkOutDate)` by the union of Bookable ranges, no Blocked overlap, no current claim, and an active room/hotel. Adjacent Bookable ranges may cover one stay without overlapping each other. Use the same eligibility calculation in search, preview and hold; the hold rechecks under the room guard. HTL-12's price filter uses the cheapest qualifying room's nightly price, not the sum of the selected rooms.

Verify adjacent stays, all-night/all-room rollback, reservation-vs-calendar races, room deletion history, expired-claim replacement, partial-cancellation rejection, and one review per completed reservation.

## Public operations and dependencies

- `previewHotelBooking`: actor + hotel/rooms/dates/guest allocation + server time -> validated priced summary/fingerprint, without a claim.
- `createHotelHold`: actor + selection + expected fingerprint + request key + server time/transaction scope -> one PendingPayment reservation and all night claims, or no effects.
- `acceptHotelPolicies`: owner + booking/snapshot version + server time -> acceptance record.
- `confirmHotelBooking`: verified trusted payment facts + booking + time/scope -> whole-reservation confirmation or explicit compensation outcome.
- `cancelHotelBooking`: authorized owner + booking + time/scope -> whole-reservation cancellation and immutable positive refund instruction when applicable.
- `expireHotelBooking`: expected hold + booking + time/scope -> idempotent release of only its claims.
- Calendar mutations and room deactivation/deletion use the same room guard as reservation operations.

No domain may import a foreign Mongoose model. Compose narrow typed operations/read DTOs and keep unresolved cross-module behavior visible in the assigned issue.

## Implementation and verification references

The foundation registers private `Hotel`, `Room`, `RoomAvailabilityRange`, `RoomNightInventory`, `HotelBooking`, and `Review` schemas and their declared source indexes. Validation covers safe integer prices/capacities, half-open date ordering, held/booked claim deadlines, captured guest occupancy and reservation-wide adults, unique selected rooms, captured room/stay totals, rating/body bounds and bounded hotel photos. Physical room-night uniqueness and one review per reservation are real unique indexes applied only by explicit setup.

Cancellation evidence uses `actorId`, `cause`, `refundUsdMinor`, `policyVersion`, and `occurredAt`. Historical room and policy fields are immutable after booking creation. These persistence shapes do not settle future public mutation contracts.

No booking/calendar transactions, range-overlap enforcement, ownership/eligibility, reference relationships, review eligibility, payments, expiry or lifecycle operations are implemented. Explicit setup generates MongoDB type/required/enum and metadata-bound validators, with domain server checks for range/stay/instant ordering and Held/date versus Booked/null room-night deadlines. Isolated raw-driver rejection tests verify these local backstops. Guest/price snapshot arithmetic and cross-record eligibility still require owning operations; index uniqueness alone does not prove complete booking concurrency.

- [Owning source](../../apps/api/src/modules/hotels/)
- [Existing persistence.test.mjs](../../apps/api/test/persistence.test.mjs)
- [Existing collection-validator.test.mjs](../../apps/api/test/collection-validator.test.mjs)

Future acceptance scenarios above remain requirements for their implementation issues. The existence of an index/model or a proposed API name does not prove transaction safety or endpoint coverage.
