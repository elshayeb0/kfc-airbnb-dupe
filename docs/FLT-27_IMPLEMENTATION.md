# FLT-27 — implementation design and release gates

Status: **in progress**. This document records proposed engineering decisions, not completed acceptance. The only exposed operation is the non-reserving modification quote. The pure financial and deadline rules are not yet wired to settlement. No active replacement hold, additional payment, refund or schema migration is enabled by this slice.

## Existing constraints

- FlightBooking segments, totals and accepted policy are immutable. Claims and membership arrays must match the active segments; provider events rely on membership revision intervals.
- Payments has one unique payment per booking; Refund has one unique refund per payment. Existing cancellation assumes a single succeeded payment.
- Stripe success is verified by Payments, not the browser. Existing webhook/recovery, account eligibility and provider lifecycle operations must remain fail-closed.
- Booking-linked itinerary costs and provider analytics consume booking and payment facts. Replacing a segment must not silently reattribute historical cash to a different airline.

## Proposed durable lifecycle (before exposing acceptance)

Use one persistent modification journal per operation with actor-scoped idempotency, a unique active operation per booking, original revision/segment/policy evidence, frozen replacement quote, bounded deadline, and exact reserved claim. Preserve immutable history. A controlled revision update of active booking state will require explicit schema and validator review; never bypass immutability with raw writes.

In one transaction reserve replacement inventory with a conditional capacity check, guard the original booking and account/provider eligibility, and record the journal. Do not release the original booked seats or their seat assignments while awaiting payment. Every expiry, cancellation, schedule change, provider/account invalidation and recovery path must release the replacement exactly once or reconcile a verified capture. Do not rely on TTL deletion to release counters. Existing overdue inventory reads must account for replacement holds.

Proposed maximum hold: 600 seconds, shortened to strictly before either affected departure; retries never extend it. A late webhook may be compensated even when the provider capture preceded the deadline if the replacement can no longer be safely applied. The pure decision rules deliberately fail closed.

## Financial design

Track each verified capture and each durable refund obligation with stable identities. Pending or ambiguous refunds consume available balance until reconciled; never retry ambiguous provider actions under a new idempotency key. Proposed refund allocation: newest capture first, stable payment-ID tie-break, exact integer USD cents. A future transactional allocator must reserve obligations against payment records before calling the provider. No provider call inside a database transaction.

For higher fares, verified capture of the exact difference and a still-valid claim are required before committing the booking. If invalidated, release the replacement and durably request compensation of the extra capture, not the original payment. Mismatched captures require reconciliation. For equal fares, no provider call. For lower fares, commit the replacement and durable refund obligation together; never describe a pending refund as completed. The decision helper only decides whether the operation is eligible to apply; it does not settle the lower-fare refund.

Preserve the original agreed policy evidence; proposed replacement terms require explicit acceptance. Exact policy basis for return-leg changes and cross-airline accounting must be reconciled before enabling mutations. Do not silently restrict the official same-route/same-cabin requirement to the original airline.

## Integration and release gates

1. Add journal schema, guarded inventory operations and lifecycle recovery together; use additive migration with strict validators and explicit migration/rollback evidence.
2. Extend payment/refund identities and cancellation across multiple captures and partial refunds. Review migration of existing unique indexes; do not drop constraints before replacement invariants and reconciliation are verified.
3. Apply replacement atomically: active segment/total, membership evidence, old/new counters, obsolete seat assignments, notification and durable financial obligation. Maintain existing booking reference and owner.
4. Reconcile provider revenue attribution, booking-linked budget amounts, e-ticket, cancellation and account lifecycle.
5. Add frontend selection, quote acceptance, payment and refund status; retain accessible error/retry behavior.
6. Test concurrent holds, replay, expiry boundaries, provider/account invalidation, wrong route/cabin, round-trip chronology, all three fare branches, repeated changes and later cancellation; verify genuine Stripe test-mode settlement separately from CI fixtures.

No shared Atlas migration or external financial transaction is authorized by this change. Do not merge the draft PR as full FLT-27.

## Lifecycle foundation — internal reservation slice

Adds the strict, additive flightModifications collection and internal reserveModification / expireUnpaidModification operations. The journal records original and replacement segment and policy snapshots, quote fingerprint, actor-scoped request key, bounded deadline and release evidence. A partial unique index enforces one Held journal per booking. A transaction guards the account, original booking and flight revisions and replacement airline, claims replacement capacity and creates the journal together. Expiry releases the replacement and marks the journal Released in one transaction. Existing booking evidence remains immutable. The internal operations have no HTTP route, no automatic worker hook, and no production caller. The next slice must connect expiry/invalidation and settlement before any production caller can reserve inventory. Schema setup and all regression evidence remain pending CI; no shared environment migration has been performed.

## Unpaid lifecycle integration

Adds bounded automatic expiry in the integrated runtime (disabled in test compositions), transactional release hooks for booking cancellation, flight cancellation/schedule change and account/provider invalidation, and release-reason evidence. These are unpaid-only operations: the journal has no provider capture/intent yet. Before wiring payment creation, add durable payment-aware release and compensation semantics. No public acceptance endpoint, financial mutation or shared database change is enabled. Remaining work includes automatic read-side expiry alignment, provider-policy and cabin-change revalidation, completed-booking handling, atomic application, payment and frontend integration, and runtime qualification.

## Internal equal-fare settlement slice

Adds an internal equal-fare transaction with explicit owner confirmation, accepted quote fingerprint, verified original-payment port lookup, booking revision/claim validation, current flight and airline terms checks, unchanged leg chronology, atomic old/new counter movement, old seat assignment release, and an Applied journal with closed historical membership evidence. Active segment snapshots become mutable only through this owning service; passenger identity, amount, policy, and original booking reference remain unchanged in this slice. No HTTP route or production caller enables settlement. Same-airline, unchanged cancellation-policy and equal-fare restrictions are temporary internal safety gates, not the final FLT-27 requirements. A real notification contract, historical membership event consumers, financial operation identities, partial refunds, cross-provider revenue and price-change booking totals still require integration. The existing test payment port is a stand-in, not verified Stripe evidence.

## Payment-operation identity and funding preparation (draft)

Payment and Refund acquire an optional modificationId; the initial payment and original cancellation refund keep the missing/null slot. New compound unique indexes distinguish adjustments, plus a partial unique index prevents reuse of a modification payment identity. The payment's frozen terms bind its exact positive delta, deadline and quote fingerprint. Existing rows need no fabricated modification fields. The new funding service reads real successful-attempt evidence and reserves all prior refund amounts in its available-balance calculation, including unresolved/failed refunds. It can transactionally prepare the additional logical payment, intent generation and CreateIntent action, and calculates lower-fare allocations. No provider submission or durable fare-difference refund issuance is enabled by this slice. Original payment/retry/expiry/success and refund handlers fail closed on adjustment records until dedicated dispatch is implemented. Legacy cancellation refunds take the same payment revision guard and reject adjusted financial histories until multi-capture cancellation is connected.

**Migration blocker:** the existing shared database still has unique indexes on payments(bookingKind, bookingId) and refunds(paymentId). General db:setup intentionally never drops indexes. Create/verify the replacement unique indexes with writers stopped, review data and rollback evidence, then separately authorize removal of only the two superseded indexes. Do not activate adjustment writers until all dispatch/recovery and reader/cancellation integrations are qualified. No shared migration/index drop was executed here. Fresh isolated databases use the new schema indexes. Until the full feature is qualified, keep PR #79 draft and do not merge.

## Stripe adjustment dispatch foundation

Adds an optional owning-domain ModificationPaymentOwner contract to the existing payment composition. The internal submitModificationPayment method reuses the existing provider idempotency, uncertain-outcome and intent-linking machinery; checks accepted owner facts before and after provider I/O; and cannot create a replacement generation on replay. Signed-success dispatch delegates to the modification owner in the same payment transaction, never original booking confirmation. An unapplied capture creates a durable full refund of the additional charge using the existing refund worker and notification path. Verified intent cancellation routes to the modification owner instead of the initial hold. The application does not yet supply this owner contract, so all adjustment provider operations remain disabled. Tests use the existing simulated Stripe and explicit owner stand-in; real Flights claim mutation and genuine Stripe test-mode evidence are still required. Lower-fare durable obligations and multi-payment cancellation remain outstanding. No public endpoint or real provider submission is enabled.

## Lower-fare obligation reservation (internal)

The payment-owned reserveFareDifference operation validates the original confirmed booking and frozen terms, allocates the exact negative delta across verified captures, revision-guards all captures, and creates each Pending refund plus its IssueRefund action in the caller's transaction. Stored terms and operation identities fence replay; every unresolved obligation reduces the next refundable balance. The outer Flights owner must apply the replacement in the same transaction and handle applied-operation replay. Refund dispatch is still intentionally disabled for this reason until that owner and cancellation are connected. Nullable policy integers now validate null explicitly without dropping the database integer backstop. No synthetic cancellation policy values, external refund calls, public route or shared migration are introduced. The expanded test uses strict isolated MongoDB and synthetic capture evidence, including transaction rollback and duplicate reservation rejection.

## Flights financial settlement adapter (internal)

The Flights owner now implements the modification-payment owner contract and uses a narrow application funding adapter to resolve the real Payments service. Positive-delta acceptance binds an exact payment identity in the journal; lower-fare application reserves refund obligations in the same transaction as booking/inventory replacement. Verified capture settlement separates business preflight from mutation; a released/expired or no-longer-eligible claim is compensated, and unexpected mutation errors abort the whole caller transaction. The journal records financial kind, amount and payment/refund identities; strict DB rules continue to reconcile active booking totals and historical application evidence. Same-airline and unchanged-policy safety gates remain. The production BookingOwnerAdapter intentionally does not advertise modificationPayments yet; there is no public mutation endpoint and no lower-fare provider dispatch. Cancellation, provider attribution, read-side/notification integration and fully composed payment/flight acceptance must qualify before enabling that contract.
