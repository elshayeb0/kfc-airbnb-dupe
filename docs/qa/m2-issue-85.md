# Milestone 2 acceptance: issue #85 (checkout, payments, refunds and expiry)

Part of #23. Requirement IDs: PAY-01, PAY-02, PAY-03, PAY-04, FLT-06, FLT-22, FLT-23, FLT-26, HTL-17, HTL-18, HTL-21, GEN-11, BON-01.

## Scope and evidence labels

- **Tested release SHA:** `53ecac14fd5ccbe75dd4cc8c06f64aa55ee6c7ae` (`develop`, 11 Dec 2026). The verified baseline `bb2d0d2` is an ancestor.
- **Commit SHA of the regression test:** `be2c9f1`. The report itself is added in the following commit on the same branch (see the PR for the final head SHA).
- **Environment:** Windows, Node v24.22.2, npm 11.21.2, disposable MongoDB 8.0.38 replica sets created by the test harness (`giu_airbnb_test_` names). `DATABASE_ENABLED=false`; no shared database, no production access.
- **Stripe:** no Stripe test keys were available. No genuine provider call was made.
- **SIMULATED** = the existing or new test uses a fake Stripe gateway or schema-validated fixtures. **GENUINE** = a real Stripe test-mode call. Nothing in this report is GENUINE.
- **Status values:** PASS (simulated), NOT RUN, BLOCKED. BLOCKED is not PASS.

## Commands and actual results

| Command | Result |
|---|---|
| `node tools/check-environment.mjs` | Runtime versions match committed pins |
| `npm ci` | Success; 2 moderate advisories pre-existing (tracked in #89), not changed |
| Payment tests (7 files) | 91 tests, 91 pass, 0 fail, 0 cancelled, 0 skipped, 0 todo |
| `npm test` (full API suite) | 796 tests, 796 pass, 0 fail, 0 cancelled, 0 skipped, 0 todo |
| `npm run test:browser` | Exit 0; first run needed `npx playwright install chromium` (no repo files changed) |
| New test `payments-refund-reconciliation.test.mjs` | 1 pass; deliberately broken assertion (`27001`) failed with `27000 !== 27001`, restored version passes |
| `check-project-plan`, `check-repository-hygiene`, `check-boundaries` | All passed (hygiene: 706 tracked files; boundaries: 449 source files) |

## Checklist results

### 1. Policies and checkout (PAY-01, PAY-02, PAY-04, FLT-23, HTL-17)

| Item | Evidence | Status |
|---|---|---|
| Reject missing policy acceptance | `payment-intent`: "PAY-01/02 rejects foreign, unaccepted, invalidated, non-pending and expired holds before any payment or provider effect" | PASS (simulated) |
| Stored timestamp and fingerprint | `payment-intent`: "PAY-02 acceptance requires the held fingerprint and keeps the first server timestamp" | PASS (simulated) |
| USD amount from trusted booking facts | `payment-intent`: "PAY-01/04 creates one USD payment ... without persisting [the client secret]" | PASS (simulated) |
| Signed webhook confirmation | `payment-settlement-http`: "signed success confirms once" | PASS (simulated) |
| Genuine Stripe Elements checkout, flight and hotel | No Stripe test keys in this environment | BLOCKED |
| Checkout UI walkthrough (policy screen, Elements, retained values) | No checkout lines in the automated browser log | NOT RUN (manual) |

### 2. Failure and expiry (PAY-01, FLT-22, HTL-18, GEN-11)

| Item | Evidence | Status |
|---|---|---|
| Declined payment, retry before deadline | `payment-intent`: "retry reuses a declined intent ..."; `payment-settlement`: "declines stay retryable" | PASS (simulated) |
| Natural expiry, verified intent cancellation | `payment-settlement`: "expiry asks the owner to release the hold once and cancels the open intent" | PASS (simulated) |
| Flight inventory release | `flights-holds-http`: "FLT-22/GEN-11 an overdue hold expires, releases its seats" | PASS (simulated) |
| Hotel inventory release | `hotel-bookings-http`: "HTL-18 expiry releases only the expired booking's own claims, once" | PASS (simulated) |
| Duplicate webhook / idempotency | `payment-settlement`: "despite duplicate events"; Idempotency-Key tests in `payment-intent` | PASS (simulated) |
| Late-capture recovery | `payment-settlement`: "a success at the original deadline is never confirmed and is refunded in full exactly once" | PASS (simulated) |
| Late settlement never revives inventory | `flights-settlement-http`: "PAY-01/FLT-23 delayed settlement ..." | PASS (simulated) |
| Genuine provider expiry/cancellation | No Stripe test keys | BLOCKED |

### 3. Refunds and reconciliation (PAY-03, FLT-06, FLT-26, HTL-21, BON-01)

| Item | Evidence | Status |
|---|---|---|
| Full cancellation refund, idempotent | `payment-settlement`: "cancellation refunds follow the accepted tier, are idempotent" | PASS (simulated) |
| Pending/failed/verified refund status | `payment-settlement`: "a Pending refund stays visible until a verified provider result" | PASS (simulated) |
| Hotel cancellation refund (HTL-21) | `hotel-settlement-http`: "HTL-21 cancellation releases the nights once, hands a positive refund to Payments" | PASS (simulated) |
| Gross/refunded/net analytics | `admin-analytics-http` (BON-01 tests, seeded rows) | PASS (simulated) |
| **New:** summary and analytics reconcile per booking | `payments-refund-reconciliation.test.mjs`: Refunded/Pending/Failed bookings; analytics counts only Refunded; net = gross - refunded (USD 270.00 of 300.00) | PASS (simulated) |
| Genuine test-mode full and partial refund | No Stripe test keys | BLOCKED |
| In-app refund notice (browser) | Notification asserted in settlement tests only | NOT RUN (manual) |
| Booking evidence for #81/#82/#83/#86 | Requires genuine bookings | BLOCKED |

Finding while writing the new test: the refunds collection has a unique index on `(paymentId, modificationId)`, so an original payment has at most one refund. This is intended and is not a defect.

### 4. Course interpretation (PAY-01)

C-03 (safe operational metadata) is owner-approved but not course-confirmed. Tracked in #87. No payment metadata was deleted or weakened.

### 5. Cross-cutting UI checks

Guest login return and role access, invalid input and retained values, destructive confirmation, empty/error/loading states, 10/11 pagination, desktop/tablet/mobile navigation, keyboard and focus on checkout and booking screens: **NOT RUN (manual)**. The automated browser suite does not mention checkout. Hotel pages at 1440/768/390px passed in the existing suite (GEN-14/15/16). `TODO: record manual results with sanitized screenshots.`

## Follow-ups

1. Ask Ziad for authorized Stripe test-mode keys, delivered privately into the ignored `apps/api/.env`. Then run the BLOCKED genuine scenarios and update this file.
2. Run the manual checkout UI checklist (section 5).
3. Raise nothing as a defect: no reproducible defects were found in the scenarios actually run (simulated provider only).