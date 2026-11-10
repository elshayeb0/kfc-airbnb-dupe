# Reference and shared capabilities

## Responsibility and owner

Shared delivery consists of focused reference, media, notification and audit capabilities, not a universal domain engine. Accountability: **Yaseen Zaki**; the canonical full [owner table](../ARCHITECTURE.md#final-responsibility-map) defines coordinated contributions and merge authority.

## Requirement references

Mandatory owning-family records: GEN-01, GEN-05, GEN-07, GEN-08, GEN-12, GEN-13, FLT-02. Read exact source wording and dependency IDs in [requirements.json](../requirements/requirements.json); the original workbook is authoritative. Related cross-domain references: Provider/content-media requirements use these capabilities through their owning domains. Financial calculations remain with Payments, and FX behavior with Itineraries.

Bonus owning-family records are separate from mandatory scope: GEN-01-B.

## Implementation status

- **Implemented:** Reference seed/read APIs and private reference/media/notification/audit persistence exist; media delivery, notifications/audit operations and IntegrationTask handlers do not.
- **Approved:** Only conventions explicitly recorded in [DECISIONS.md](../DECISIONS.md) and the approved foundation scope. This does not approve every proposed business operation below.
- **Proposed:** Remaining operation contracts, workflow guards and unimplemented persistence detail below; task-specific approval is still required.
- **Blocked or unresolved:** C-02, C-03; see the [contract-review register](../DECISIONS.md#contract-review-register). A gate blocks affected behavior, not unrelated work in this domain.

## Business rules and persistence design

The retained design notes preserve business invariants and unimplemented schema proposals. For implemented field types, validation and indexes, the linked source code is authoritative; update it when behavior changes. DTOs/Swagger own the implemented HTTP field contract. These notes are not evidence that a workflow has been implemented. Shared representations/transaction rules live in [architecture](../ARCHITECTURE.md#persistence-conventions).

### Reference records

| Record | Fields | Relationship |
| --- | --- | --- |
| Country | `_id = code`, `name`, `currencyCode` | Exact supplied country identifier; supported currency |
| City | `_id = city_id`, `name`, `countryCode` | Exact city identifier and valid country |
| Airport | `_id = iata_code`, `name`, `cityId`, `countryCode`, `timeZone` | Exact airport identifier; city/country relationship and valid IANA zone |
| Attraction | `_id = attraction_id`, `name`, `cityId` | Exact attraction identifier and valid city |
| SupportedCurrency | `_id = currency code`, display/precision metadata | Deduplicated codes from countries; EUR appears for two countries but is one currency |

The [reference snapshot](../requirements/reference-data.json) preserves original field names/values. The normalized storage naming above is a proposal; identifiers and meanings cannot change. Seed validates all references and airport time zones, then performs idempotent upserts. Ordinary runtime users/providers cannot edit reference datasets.

City time-zone enrichment for hotel creation is derived explicitly from matching seeded airports when unambiguous. An unknown/ambiguous mapping raises an error; do not guess a country-wide zone. Additional future cities require a reviewed mapping.

### MediaAsset and associations

- `_id`, `uploadedBy`: Asset identity and uploader.
- `uploadTargetKind`, `uploadTargetId`: Immutable intended attachment scope validated against its owner at upload.
- `storageKey`: Safe internal file key, never a client path.
- `mimeType`: Validate actual bytes/type, not only extension. Allowed values: image/jpeg / image/png.
- `byteSize`: Enforce request/file limits.
- `contentHash`: Immutable byte identity/integrity metadata.
- `createdAt`: Upload evidence.

Targets own their bounded asset-ID associations: at most five for a post/activity/hotel, one airline logo. Enforce limits at attachment time under the target's mutation guard, including simultaneous uploads. File storage and database associations have separate failure handling; a failed association must not appear as an attached file.

Ordinary attachment requires permission to mutate the target **and** an asset uploaded for that same target. Knowing an asset ID, being able to read its URL, or submitting someone else's ID is insufficient. The uploader field is audit evidence, not the sole permission rule: authorized moderators of the same provider can manage that provider's assets. Upload endpoints validate the existing intended target before accepting bytes; no unrestricted attach-by-ID operation is proposed.

Only the authorized itinerary-clone workflow may create a cross-owner/target association without a new upload. It verifies the source's eligible association and current public access under the coherent clone guard, then creates the independent destination association. Normal post/activity edits cannot invoke that exception. A clone's legitimate association remains usable after the original is removed or made private.

Serve through authorized target context/visibility, not a public URL that exposes private itinerary images merely because a caller knows an asset ID. Return safe served URLs; never internal disk paths. Independent clone associations may reference immutable bytes, so removing an original association cannot delete a still-referenced clone image. Defer physical cleanup until no allowed association needs the bytes.

### Notification

- `_id`, `recipientId`: Notification and recipient.
- `sourceEventId`: Stable originating business-event identity.
- `kind`: Booking confirmation/cancellation/refund, schedule change, required account/provider status events.
- `subjectKind`, `subjectId`: Resource reference for an authorized destination.
- `messageData`: Required details without credentials or unrelated private fields.
- `createdAt`, `readAt`: Ordering and read state.

Unique `(recipientId, sourceEventId)` prevents duplicate required notifications without suppressing distinct later changes. Recipient-only list/unread-count/mark-read operations use account identity from authentication. Email and social-like/follow/DM notifications are outside this mandatory scope.

### AuditRecord

- `_id`, `actorId`: Record and administrative actor.
- `action`: Suspension/reactivation, provider status change, moderation/deletion and other required important actions.
- `targetKind`, `targetId`: Affected resource.
- `occurredAt`, `correlationId`: Event timing and safe diagnostic link.
- `context`: Reason/status changes and safe evidence, not secret/full request dumps.

Audit is append-only through its public interface. Important admin operations persist audit evidence atomically with their change, or through a durable proven recovery path. Content may later be removed without destroying the audit identity/context. Audit access is role-restricted and paginated.

### IntegrationTask

**Engineering proposal:** A small MongoDB-backed work record handles required effects spanning many bookings/recipients, especially flight schedule notifications and flight-cancellation settlement. One NestJS process can run the worker; multiple local instances claim safely. This adds no message broker, microservice or general-purpose workflow engine. Directly bounded effects, such as one booking confirmation's notification, can be inserted in the same transaction instead.

| Field | Type | Meaning / invariant |
| --- | --- | --- |
| `_id` | ObjectId | Work identity |
| `operationKey` | non-empty string | Unique stable source-change identity |
| `kind` | FlightScheduleNotification / FlightCancellationSettlement / ProviderStatusNotification | Closed set with a distinct single-purpose handler per kind |
| `subjectId`, `sourceRevision` | ObjectId / integer | Owning-domain resource and originating change |
| `payload` | named discriminated payload | Immutable safe facts needed by that handler; no arbitrary executable names, secrets or unbounded recipient array |
| `occurredAt` | Instant | Source event time; distinct from processing time |
| `state` | Pending / Processing / Completed / Failed | Internal work state, never a replacement booking status |
| `processedThroughId` | ObjectId or null | Stable batch cursor, advanced only with committed effects |
| `attemptCount`, `nextAttemptAt` | integer / Instant or null | Bounded retry scheduling |
| `leaseToken`, `leaseUntil` | string / Instant or null | Atomic claim and stale-worker fencing |
| `lastErrorCode`, `correlationId` | sanitized strings or null | Visible failure/recovery context |

The application workflow persists the task with the owning-domain source change. Handlers enumerate bounded pages through public owner operations, apply idempotent effects, and checkpoint progress transactionally. Recipients are selected from explicit source-time eligibility facts, not an unstable offset over a changing list. Notifications reuse the originating event identity. Do not mark work Completed before every required effect is durable.

Flight cancellation hides the flight/prevents new holds immediately. Its per-booking settlement uses Flights' operations, and cannot be reported fully settled merely because the source flight changed. Booking reads/financial handlers must check the cancelled source flight and reconcile through Flights so they cannot confirm or show a stale valid booking while settlement catches up. C-02 still gates pending-booking state semantics, and C-03 gates financial recovery metadata; the task record does not silently resolve either. Exact handler contracts and source-time selection belong to the next contract task.

### Index proposal and checks

- Canonical reference `_id` keys; City country and Airport city indexes for lookups.
- Unique MediaAsset storage key; no premature asset TTL that can break references.
- Unique Notification `(recipientId, sourceEventId)`; recipient/read/date index for unread and chronological lists.
- Audit date/actor/action/target indexes based on required filters and actual query plans.
- Unique IntegrationTask operation key; `(state, nextAttemptAt, leaseUntil)` for recoverable work.

Verify seed reruns, missing/incorrect references, duplicate currency collapse, media bytes/size/count/path safety, private media access, cross-target/cross-owner attach rejection, authorized clone media independence, repeated notification events, foreign-recipient reads, mark-read idempotence and durable admin audit evidence.

## Public operations and dependencies

The implemented reference operation is `ReferenceService.list(kind, page)`, exposed by `GET /api/reference/:kind?page=1` with countries/cities/airports/attractions/currencies and page size ten. Its [DTOs](../../apps/api/src/modules/reference/reference.dto.ts) own the response fields and its [service](../../apps/api/src/modules/reference/reference.service.ts) owns validation/read behavior. Source seeding is explicit and idempotent.

Media attachment/read authorization calls the target owner; recipient notification operations and append-only audit access still need scoped public contracts. IntegrationTask handlers/selection contracts remain deferred. Do not export these persistence models as a shared mutation API or assume reference completion implements other capabilities.

No domain may import a foreign Mongoose model. Compose narrow typed operations/read DTOs and keep unresolved cross-module behavior visible in the assigned issue.

## Implementation and verification references

The focused shared module registers private `MediaAsset`, `Notification`, and `AuditRecord` schemas. References are owned by the separate reference module. Media has an immutable target/storage identity, JPEG/PNG and 5 MiB metadata limits, and a unique storage key. Notifications have a unique recipient/event index, closed subject/kind sets, and strict embedded message discriminators for booking confirmation/cancellation, refund, flight schedule and account/provider status. Top-level `kind` must match `messageData.kind`; each discriminator has its own named safe fields. Audit context contains a reason and optional previous/next status, with a closed administrative action/target set and chronological index.

These structural shapes do not implement upload-byte inspection, file storage/serving, target access, attachment limits, delivery, administrative atomicity, or audit authorization. Message/subject eligibility remains the responsibility of future owning operations. `IntegrationTask` remains deferred until its handler/selection contracts are reviewed. Payment operational metadata remains absent under C-03. Explicit setup generates MongoDB type/required/enum and string/numeric metadata bounds, including media byte limits. Embedded notification discriminators are expanded from the registered Mongoose schemas into exact-kind MongoDB variants, retaining their required payload fields and numeric/string bounds. A server expression also requires top-level kind to equal messageData.kind. Real raw-driver tests reject missing payloads, mismatched kinds and negative refunds while accepting valid booking/refund messages. These local backstops do not establish delivery, access or administrative atomicity.

- [Owning source](../../apps/api/src/modules/reference/) and [shared persistence](../../apps/api/src/modules/shared/)
- [Existing reference.test.mjs](../../apps/api/test/reference.test.mjs)
- [Existing persistence.test.mjs](../../apps/api/test/persistence.test.mjs)
- [Existing collection-validator.test.mjs](../../apps/api/test/collection-validator.test.mjs)

Future acceptance scenarios above remain requirements for their implementation issues. The existence of an index/model or a proposed API name does not prove transaction safety or endpoint coverage.
