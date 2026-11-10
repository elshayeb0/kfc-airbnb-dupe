# Payments and refunds

## Responsibility and owner

Payments owns provider integration, verified financial outcomes and proposed recovery records; booking owners mutate their own inventory. Accountability: **Ahmed Saadallah**; the canonical full [owner table](../ARCHITECTURE.md#final-responsibility-map) defines coordinated contributions and merge authority.

## Requirement references

Mandatory owning-family records: PAY-01, PAY-02, PAY-03, PAY-04. Read exact source wording and dependency IDs in [requirements.json](../requirements/requirements.json); the original workbook is authoritative. Related cross-domain references: FLT-22, FLT-23, FLT-26, HTL-17, HTL-18, HTL-21, GEN-01, GEN-11, GEN-13.

## Implementation status

- **Implemented:** No payment operational collections, Stripe adapter or settlement handlers are implemented. All financial record tables below are proposals.
- **Approved:** Only conventions explicitly recorded in [DECISIONS.md](../DECISIONS.md) and the approved foundation scope. This does not approve every proposed business operation below.
- **Proposed:** Remaining operation contracts, workflow guards and unimplemented persistence detail below; task-specific approval is still required.
- **Blocked or unresolved:** C-02, C-03; see the [contract-review register](../DECISIONS.md#contract-review-register). A gate blocks affected behavior, not unrelated work in this domain.

## Business rules and persistence design

The retained design notes preserve business invariants and unimplemented schema proposals. For implemented field types, validation and indexes, the linked source code is authoritative; update it when behavior changes. DTOs/Swagger own the implemented HTTP field contract. These notes are not evidence that a workflow has been implemented. Shared representations/transaction rules live in [architecture](../ARCHITECTURE.md#persistence-conventions).

### Payment

| Field | Type | Meaning / invariant |
| --- | --- | --- |
| `_id` | ObjectId | Internal payment identity |
| `bookingKind`, `bookingId` | Flight / Hotel plus ObjectId | Typed reservation association; not a client-selected collection name |
| `payerId` | ObjectId | Trusted immutable owner from booking facts |
| `amountUsdMinor` | positive UsdMinor | Trusted held-booking total |
| `currency` | literal USD | Platform transaction currency |
| `activeAttemptId` | ObjectId or null | Single current PaymentIntentAttempt; guarded pointer, not an unbounded array |
| `successfulAttemptId` | ObjectId or null | Verified successful provider intent used for confirmation/refund |
| `revision` | non-negative integer | Serializes attempt creation/replacement and final outcome |

There is one logical Payment per booking. Separate PaymentIntentAttempt records retain provider identities across allowed retries, rather than overwriting an old Stripe ID or embedding unbounded attempt history. A record represents one Stripe PaymentIntent generation, not every card-decline event or webhook delivery.

### PaymentIntentAttempt

| Field | Type | Meaning / invariant |
| --- | --- | --- |
| `_id`, `paymentId` | ObjectId | Provider-intent record and logical payment |
| `sequence` | positive integer | Serial generation within that Payment |
| `stripePaymentIntentId` | string or null | Assigned after successful intent creation |
| `stripeStatus` | Stripe PaymentIntent status or null | Provider truth; null before intent creation is known |
| `providerCreateKey` | string | Stable operation identity for interrupted/retried intent creation |
| `lastAttemptOutcome` | Pending / Succeeded / Failed or null | User-visible attempt information; never invent a Stripe `failed` PaymentIntent status |
| `lastErrorCode` | sanitized string or null | Safe diagnosis, not a full sensitive provider payload |
| `succeededAt`, `cancelledAt` | Instant or null | Verified provider outcome times |
| `revision` | non-negative integer | Processing coordination |

Reuse the current intent for ordinary recoverable failures. Stripe can terminally cancel an intent after its variable confirmation limit; PAY-01 still permits retry until the hold expires. **Engineering recommendation:** permit a replacement generation only after trusted provider retrieval verifies the old intent is terminally cancelled, and booking validity/policy acceptance are rechecked. Serialize replacement under the Payment guard, preserve the prior record, and issue a new generation-specific create key. Never replace an unknown, processing, actionable or succeeded intent. Never extend the booking hold.

Confirmation/refund facts identify the exact attempt as well as the Payment. Late events for an older attempt cannot overwrite current-attempt state or downgrade a successful payment. Stripe's status vocabulary belongs to the adapter and pinned SDK; attempt failure is distinct from PaymentIntent status. [Stripe documents the terminal confirmation limit](https://docs.stripe.com/api/payment_intents/confirm).

**Source-interpretation gate:** PAY-01 says only Stripe payment ID, amount, currency and status are stored. Additional safe linkage/recovery metadata below is an engineering proposal requiring course clarification, not an established exception. Resolve C-03 in the [contract-review register](../DECISIONS.md#contract-review-register) before implementing these persisted structures.

Persist no card details, access/refresh credentials, or client secrets. A payment client secret may be returned securely for the owner's payment UI when required, but is not logged/stored in this model.

### Refund

| Field | Type | Meaning / invariant |
| --- | --- | --- |
| `_id`, `paymentId`, `paymentIntentAttemptId` | ObjectId | Refund, logical payment and its verified successful provider intent |
| `bookingKind`, `bookingId`, `recipientId` | typed association / ObjectId | Trusted linkage for authorized reads and notifications |
| `operationKey` | string | Stable payment-and-cause identity; reused for provider retries |
| `amountUsdMinor` | positive UsdMinor | Frozen refund instruction; never exceeds the paid amount |
| `reason` | UserCancellation / ProviderCancellation / ExpiredBookingPayment | Explicit financial cause |
| `policyBasis` | embedded safe snapshot | Cancellation tier, remaining-day calculation and quote evidence where applicable |
| `status` | Pending / Refunded / Failed | Actual result; Pending is not money already returned |
| `stripeRefundId` | string or null | Set when Stripe's refund identity is known |
| `lastErrorCode`, `completedAt` | sanitized string / Instant or null | Recovery evidence |

Zero refund amounts do not create a Stripe Refund request. The booking still records its cancellation calculation. A full late-payment refund is separate from booking state: Expired stays Expired.

The mandatory whole-booking model needs at most one logical Refund per Payment, including late-success compensation. Make paymentId unique as well as operationKey; derive the logical operation identity from the payment's final booking disposition, not each webhook delivery. A conflicting amount/cause is a reconciliation error, not permission to create a second refund. Provider-call retries remain attempts to complete that logical instruction. Multiple partial refunds would require a separate approved design.

Financial tier selection and percentage arithmetic can be small pure shared functions maintained with Payments; Flights/Hotels supply domain-owned eligibility, time basis and accepted policy. Keep these functions independent of Stripe and Mongoose.

### StripeEventReceipt

| Field | Type | Meaning / invariant |
| --- | --- | --- |
| `_id` | ObjectId | Local receipt |
| `stripeEventId` | string | Unique delivery/event identity |
| `eventType`, `providerObjectId` | strings | Safe routing/deduplication context |
| `receivedAt`, `processedAt` | Instant / Instant or null | Processing evidence |
| `state` | Received / Processing / Processed / Failed | Durable work state |
| `attemptCount`, `nextAttemptAt` | integer / Instant or null | Retry scheduling |
| `leaseToken`, `leaseUntil` | string / Instant or null | Atomic multi-process claim/fencing |
| `lastErrorCode` | sanitized string or null | Visible recovery outcome |

Verify the raw-body signature before accepting trusted payment facts. Receipt uniqueness is necessary but not sufficient: domain confirmation/refund operations must remain idempotent if a worker crashes after an effect and before marking the receipt processed. Do not mark a failed/incomplete event permanently successful to suppress retries. Keep no full sensitive webhook payload by default; retrieve verified provider facts through the adapter as needed.

### PendingPaymentAction

| Field | Type | Meaning / invariant |
| --- | --- | --- |
| `_id`, `paymentId` | ObjectId | Work item and logical payment |
| `paymentIntentAttemptId`, `refundId` | ObjectId or null | Named association required by the action kind; intent create/cancel targets an attempt, refund targets its immutable instruction |
| `kind` | CreateIntent / CancelIntent / IssueRefund | Typed action; each has its own single-purpose handler |
| `operationKey` | string | Unique, stable financial operation identity |
| `state` | Pending / Processing / Succeeded / Failed | Recoverable work lifecycle |
| `attemptCount`, `nextAttemptAt` | integer / Instant or null | Bounded retries with warnings and explicit final failure |
| `leaseToken`, `leaseUntil` | string / Instant or null | Only current claimant may acknowledge work |
| `lastErrorCode`, `correlationId` | strings or null | Sanitized actionable diagnosis |
| `firstSubmittedAt`, `lastAttemptAt` | Instant or null | Persist before provider submission to bound ambiguous recovery |

Persist required actions with the originating state change. Perform Stripe calls outside the MongoDB transaction. Retry a financial action with its same provider idempotency identity; never retry it as a new charge/refund. The existing NestJS app can host the worker; no broker or separate deployment is required for this proposal.

Stripe's idempotency retention is not permanent. Within a bounded retry window, retain identical request parameters and the same operation key. If an outcome remains unknown near/beyond the provider's documented retention window, stop blind creation retries, reconcile through known provider identities/correlation, and record an explicit Failed/reconciliation-required outcome if it cannot be proven safe. Do not claim an eternal exactly-once guarantee from an idempotency header. Never replace an unknown action with a fresh operation key.

Failed work is not proof that Stripe rejected a financial operation. An unknown submission outcome leaves the financial result pending until verified; only a verified terminal refund failure sets Refund.status to Failed. Keep the operational error visible without falsely telling the user money was returned or definitively failed.

Webhook acknowledgement follows durable verified receipt acceptance. Re-deliveries of an unfinished receipt must leave it eligible for recovery rather than silently dropping its work. Separate Stripe event IDs can describe the same business outcome: unique local payment/refund operation identity and guarded booking transitions prevent duplicate effects. Reordered failure events cannot downgrade a verified successful payment. These metadata proposals remain subject to C-03.

Basis: [Stripe webhook delivery and duplicates](https://docs.stripe.com/webhooks) and [Stripe idempotent-request retention](https://docs.stripe.com/api/idempotent_requests).

### Index proposal and checks

- Unique Payment `(bookingKind, bookingId)`.
- Unique PaymentIntentAttempt `(paymentId, sequence)` and providerCreateKey; partial unique Stripe PaymentIntent ID when assigned.
- Unique Refund paymentId and operationKey; partial unique Stripe refund ID when assigned.
- Unique Stripe event ID; receipt/action state/next-attempt/lease indexes for due work.
- Payment/refund booking/owner read indexes as required by authorized detail queries.

Verify real Stripe test success/failure/retry, verified-cancelled intent replacement, unknown-outcome replacement rejection, concurrent retries, old-attempt events, wrong owner, missing policy acceptance, invalid signatures, mismatched amount/currency/payment association, duplicate/reordered events, interrupted calls, concurrent worker claims, hold expiry, and one late-success refund effect. Raw-card handling is outside the backend contract.

## Public operations and dependencies

- `createBookingPayment`: owner actor + booking ID/kind + request key -> payment DTO/client payment setup based on trusted booking facts.
- `retryBookingPayment`: owner actor + existing payment ID -> current valid intent retry information, or a serialized replacement after verified terminal cancellation; same hold deadline.
- `verifyStripeEvent`: raw body + signature + configured webhook secret -> trusted typed provider facts or explicit verification error.
- `requestRefund`: immutable trusted refund instruction + transaction scope -> one durable refund operation.
- `readPayment` / `readRefund`: authorized actor + financial ID -> safe read DTO scoped to the associated booking/permissions.

A thin workflow calls the appropriate booking owner. There is no public “set booking Confirmed” endpoint and no direct mutation of foreign inventory from Payments.

No domain may import a foreign Mongoose model. Compose narrow typed operations/read DTOs and keep unresolved cross-module behavior visible in the assigned issue.

## Implementation and verification references

No implemented payment verification exists. Future issues require real Stripe test-mode evidence as specified above; persistence tests for booking snapshots are not payment acceptance.

Future acceptance scenarios above remain requirements for their implementation issues. The existence of an index/model or a proposed API name does not prove transaction safety or endpoint coverage.
