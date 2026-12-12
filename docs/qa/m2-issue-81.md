# Milestone 2 acceptance: issue #81 (Flights)

Part of #23. Requirement IDs: FLT-01, FLT-02, FLT-03, FLT-04, FLT-05, FLT-06, FLT-08, FLT-09, FLT-11, FLT-12, FLT-15, FLT-17, FLT-19, FLT-21, FLT-22, FLT-23, FLT-25, FLT-26, FLT-28, FLT-29, FLT-30, GEN-06, GEN-11, ACC-10, ACC-11, GEN-05, GEN-14, GEN-15, GEN-16, GEN-17 (context: GEN-01, GEN-02–04).

## Scope and evidence labels

- **Tested release:** `develop` `3988ae3` (11 Dec 2026, includes #92 and #94), merged into this branch without rewriting history. Local runs used `b19d78e`; the later merge changed only Community files. The first round ran on `1b8b684`. The baseline `bb2d0d2` is an ancestor of both. The commit SHAs of the checks are listed on PR #95.
- **Environment:** Windows 11, Node v24.22.2, npm 11.21.2, Playwright Chromium 1.65.0 (headless), disposable MongoDB replica sets created by the test harness (`giu_airbnb_test_<32 hex>` names), Next.js development server and the built API. No shared database, no production access, no real payments, no secrets.
- **Evidence labels:**
  - **REAL BROWSER:** the real browser drives the real Next.js UI against the real API and database.
  - **API:** HTTP or domain tests without a browser.
  - **SIMULATED:** a fixture stands in for an external provider or for the passage of time.
  - **GENUINE:** a live external provider. This branch produced no GENUINE evidence. Genuine Stripe evidence from #93 is cited where it applies, and is not counted as PASS here until it is accepted there.
- **Confirmed bookings:** the scenarios hold through the real API. Confirmation then goes through the real Flights payment-booking operation (`recordPolicyAcceptance` and `confirmPaidBooking`) with a synthetic provider success, the same fixture as the existing release-remediation check. The booking, reference, seats and inventory come from real domain code; only the payment is SIMULATED.
- **Status values:** PASS, FAIL, NOT RUN, BLOCKED. BLOCKED is not PASS.

## What was added

`tools/test-browser-flights.mjs` has eleven real-browser scenarios, run by `tools/test-browser.mjs` so that `npm run test:browser` and CI include them:

| # | Scenario |
|---|---|
| 1 | FLT-28 seat choice on a confirmed booking |
| 2 | FLT-23 / FLT-25 e-ticket download and history groups |
| 3 | FLT-29 moderator manifest and passenger CSV |
| 4 | FLT-01 airline logo |
| 5 | FLT-26 confirmed cancellation |
| 6 | FLT-11 / 15 / 17, GEN-05 / 06 populated search, filters, sorting, pages and local times |
| 7 | FLT-12 / 19 / 21 round-trip reservation, passenger rules, baggage and exact quote, then hold |
| 8 | ACC-10 / 11 guest sign-in return, roles and ownership |
| 9 | FLT-30 / GEN-11 departure and arrival eligibility (simulated clock) |
| 10 | FLT-04 / 06 moderator cabin management and flight cancellation |
| 11 | GEN-14–17 layouts at 1440/768/390 px, keyboard, focus, loading, error and retry |

Layout screenshots from scenario 11 are in `docs/qa/m2-issue-81/`, at `<page>-<width>.png`. They hold synthetic test data only and show no document numbers. No application, schema, contract, dependency or shared-database change was made.

## Commands and actual results

| Command | Result |
|---|---|
| `node tools/check-environment.mjs` | Runtime versions match committed pins |
| `npm ci`, `npx playwright install chromium` | Needed once: local `node_modules` predated the lockfile. No repository change |
| `npm run test:browser`, round 1 (scenarios 1–5) | Final run exit 0, after test-only fixes for: quoted CSV cells, the intentional `200` replay of a repeated owner cancel, and the airline editor returning collapsed after a save. An earlier run failed in the existing home-page smoke check while Turbopack settled after `npm ci`; it did not reproduce |
| `npm test`, round 1 | 796 tests, 792 pass. The 4 failures in `flights-settlement-http` returned `401` after the machine stalled for 1,022 s and the file's shared session expired. That file passed 9/9 on its own, and CI on `ab7c3c6` passed 803/803 |
| `FLIGHTS_EVIDENCE_DIR=docs/qa/m2-issue-81 npm run test:browser`, round 2, first run | Scenarios 1–10 PASS and every existing check passed. In scenario 11, all layouts and screenshots passed, but keyboard airport selection failed: the test pressed ArrowDown and Enter before the airport directory had loaded. The test now waits for the suggestion, as a keyboard user would |
| `FLIGHTS_EVIDENCE_DIR=docs/qa/m2-issue-81 npm run test:browser`, round 2, final | Locally, the next three runs stopped at the existing home-page smoke check before any Flights check (see the out-of-scope note). The final browser result is CI on the PR head: [CI run 48869904076](https://github.com/elshayeb0/kfc-airbnb-dupe/actions/runs/48869904076) on `2be38c1` (this branch with `develop` `3988ae3`): Repository checks pass, API 803/803, every existing browser check and all eleven Flights scenarios PASS |
| `npm test`, round 2 | 803 tests, 803 pass, 0 fail/cancelled/skipped/todo |
| `npm run typecheck`, `npm run lint`, `npm run check:boundaries`, `check-project-plan`, `check-repository-hygiene` | All exit 0 (boundaries: 449 source files); `node --check` passes for the Flights script (`tools/` has no ESLint configuration) |

## Checklist results

### 1. Airline and flight management (FLT-01, FLT-02, FLT-03, FLT-04, FLT-05, FLT-08, FLT-09)

| Item | Evidence | Status |
|---|---|---|
| Airline creation, unique code, public profile, moderator-only edits (FLT-01, ACC-11) | API: `flights-airlines-http` (4 tests). Browser: "GEN-02 airline validation passed: duplicate code associated with its field and corrected" | PASS (REAL BROWSER) |
| Airline logo (FLT-01) | Scenario 4: PNG upload (`201`) shown as "<airline> logo"; a traveller's airline read carries the media URL; a second upload → `409` "An airline can have only one logo"; Remove logo → Confirm remove logo (`DELETE` 2xx) → `logo: null`. API: `media-routes-http` | PASS (REAL BROWSER) |
| Predefined airports, read-only, pages of ten (FLT-02) | API: "FLT-02 the predefined airports are listed read-only, ten per page". Browser: the airport picker lists the seeded directory (scenario 11) | PASS (API + REAL BROWSER) |
| Schedule: local time → UTC, DST gap and repeated hour, duplicates (FLT-03) | API: `flights-flights-http` (6 FLT-03 tests), `flights-time` (DST gap, repeated hour). Browser: "GEN-02 flight schedule validation passed: real same-airport rejection and successful correction" | PASS (API + REAL BROWSER) |
| Cabin add and edit; capacity above committed seats (FLT-04) | Scenario 10: the moderator adds Economy (capacity 5, USD 99.50) through Add cabin category, then edits the fare to USD 120.00; the flight shows "5 seats remaining"; a traveller's quote uses USD 120.00. API: "FLT-04 cabins are validated, unique per class…", "FLT-04/05 cabin edits keep capacity above committed seats…" | PASS (REAL BROWSER + API) |
| Policy edits, versions, two-decimal refund rule (FLT-08, FLT-09) | API: `flights-catalog` (6 tests), "FLT-01/08/09 … configures policies over HTTP". Browser: "GEN-05 airline tier paging passed: … all eleven rows submitted" | PASS (API + REAL BROWSER) |
| Existing bookings protected on schedule change (FLT-05) | API: "FLT-05 airports lock once any booking exists…", round-trip chronology, concurrent leg edits | PASS (API) |
| Schedule-change notice (FLT-05, GEN-01) | API: "FLT-05/GEN-01 a compatible schedule change reaches the confirmed traveller"; #86 report, "Flight schedule change: PASS" | PASS (API, reconciled with #86) |

### 2. Search and quote (FLT-11, FLT-12, FLT-15, FLT-17, FLT-19, FLT-21, GEN-05, GEN-06)

| Item | Evidence | Status |
|---|---|---|
| Populated search, 10/11 pagination (FLT-11, GEN-05) | Scenario 6: eleven DXB → HND flights on one date → "11 matching flights", 10 cards on page 1, Next → page 2 with the eleventh, Next disabled, Previous returns | PASS (REAL BROWSER) |
| Local airport times (GEN-06, FLT-17) | Scenario 6: the first card shows `00:15`, `datetime` `…T00:15+04:00` (Dubai) and arrival `…T13:45+09:00` (Tokyo). API: "GEN-06 shows stored instants in airport-local time…" | PASS (REAL BROWSER) |
| Combined price filter and sorting (FLT-15) | Scenario 6: minimum 300, maximum 800, Highest fare → request carries `30000/80000/PriceDesc`, "6 matching flights", fares 800…300 in order; Shortest duration within the same range puts the shortest flight first | PASS (REAL BROWSER) |
| Invalid range keeps values (GEN-02) | Scenario 6: 900 > 200 → inline "Minimum fare must be less than or equal to maximum fare.", values kept, no search request sent | PASS (REAL BROWSER) |
| No-match state | Scenario 6: minimum 6000 → "0 matching flights" and "No matching flights" | PASS (REAL BROWSER) |
| Cabin filter and clearing | Scenario 6: Business → "1 matching flight" at USD 5,000.00; Clear filters → 11 again | PASS (REAL BROWSER) |
| Round trip, per-leg cabins (FLT-12) | Scenario 7: the outbound and return lists each choose a cabin; Continue carries `out/cabin/back/returnCabin`. API: "FLT-12 round trip returns independent outbound and return pages…" | PASS (REAL BROWSER) |
| Adult/child/infant rules and prices (FLT-12, FLT-19) | Scenario 7: an adult, a 6-year-old child and a 1-year-old infant are shown as Adult/Child/Infant; the infant pays 10% (USD 30.00 and USD 25.00) and holds no seat (`seatCount` 0 on both legs). API: "FLT-12/19 invalid passenger mixes…" (no adult, more infants than adults) | PASS (REAL BROWSER; mix rejection API) |
| Baggage validation and pricing, retained values (FLT-19, GEN-02) | Scenario 7: a 30 kg extra bag (cabin maximum 23 kg) → `400`; traveller 1 reopens with the error on the weight and name, document and weight kept; travellers 2 and 3 keep their documents; 20 kg is accepted at USD 30.00 per leg | PASS (REAL BROWSER) |
| Exact USD summary and hold (FLT-21, FLT-22) | Scenario 7: segment totals USD 660.00 and USD 555.00, booking total USD 1,215.00 (= 121,500 minor from the API quote); Hold seats and continue → `201`, checkout URL, booking PendingPayment with the same total | PASS (REAL BROWSER) |

### 3. Booking lifecycle (FLT-06, FLT-22, FLT-23, FLT-25, FLT-26, FLT-29, FLT-30, GEN-11)

| Item | Evidence | Status |
|---|---|---|
| Hold for exactly 10 minutes, expiry releases inventory, never revived (FLT-22, GEN-11) | API: "FLT-22 hold reserves seats for exactly 10 minutes…", "FLT-22/GEN-11 an overdue hold expires, releases its seats…", fresh clock per attempt | PASS (API) |
| Last-seat concurrency and round-trip rollback (FLT-12, FLT-22) | API: "two travelers racing for the last seat give exactly one hold", "a round trip holds both legs or none", outbound rollback when the return is lost | PASS (API) |
| Confirmation and one reference (FLT-23) | API: `flights-service-http`, `flights-settlement-http`. Browser scenarios 1–5 and 9 use domain-confirmed bookings with references | PASS (SIMULATED payment) |
| Genuine Stripe confirmation (FLT-23) | #93 (Renad's own Stripe sandbox, head `f5e100b`, `docs/qa/m2-issue-83.md`): a signed `payment_intent.succeeded` webhook confirmed a flight booking (USD 150). Pending Ziad's acceptance of #93; no keys were available on this branch (asked on #95) | BLOCKED here (GENUINE evidence pending in #93) |
| E-ticket (FLT-23) | Scenario 2: Download e-ticket saves `e-ticket-<id>.pdf` starting with `%PDF-` | PASS (REAL BROWSER) |
| History groups and detail (FLT-25) | Scenario 2: Upcoming lists the booking and Cancelled is empty; scenario 5: Cancelled lists it after cancellation; scenario 9: Past lists a completed trip and Upcoming no longer does. API: "FLT-25 bookings are grouped as Upcoming, Past, Cancelled, PendingPayment and Expired…" | PASS (REAL BROWSER) |
| Traveller cancellation with confirmation and seat release (FLT-26) | Scenario 5: "Cancel the entire booking?" shows "Quoted refund USD 0.00"; Confirm cancellation → `200`, Cancelled, "Cancelled by user"; `availableSeats` +2 exactly once; a repeated cancel replays without releasing seats again | PASS (REAL BROWSER, SIMULATED payment) |
| Tier and full refund amounts (FLT-26, PAY-03) | API: "FLT-26/PAY-03 a refundable cancellation requests the tier refund…", fractional tier on an odd total; #85 report (simulated provider) | PASS (SIMULATED provider) |
| Genuine refunds (FLT-26, FLT-06) | #93 settled a 50% flight tier refund by signed refund webhooks (pending acceptance). A genuine full refund for an airline cancellation was not run anywhere | BLOCKED (tier: GENUINE evidence pending in #93; full: no keys) |
| Cancellation notice (GEN-01) | API (from #86): "FLT-26/GEN-01 a traveller cancellation notifies the owner once, in the cancelling transaction"; FLT-06 provider cancellation with a notice | PASS (API, reconciled with #86) |
| Moderator manifest and CSV (FLT-29) | Scenario 3: the manifest lists the booking reference; Export passenger CSV saves `passengers-<flightId>.csv` with the header and all three passengers, and no document numbers | PASS (REAL BROWSER) |
| Airline cancels a flight (FLT-06) | Scenario 10: Cancel flight → Confirm flight cancellation → `200` Cancelled; a traveller's pending hold is invalidated (`FlightCancelled`) and the cabin has 0 held seats. API: "FLT-06 … cancels its Confirmed bookings whole with a 100% refund and a notice…" | PASS (REAL BROWSER for holds; Confirmed bookings SIMULATED provider) |
| Natural departure eligibility (FLT-30, GEN-11) | Scenario 9: with departure moved one hour into the past and the flight still in the air, Review cancellation → `409` and the alert "…cannot be cancelled once the outbound flight has departed", with no dialog; Save seat → `409` "Seat choice closes one hour before departure"; the booking stays Confirmed. After arrival it is Completed, listed under Past, and offers no cancellation or seat choice. API: "departed bookings cannot be cancelled", "departure cuts off confirmation…", "FLT-30 only Scheduled flights are editable…" | PASS (REAL BROWSER, SIMULATED clock) |

### 4. Seat-selection bonus (FLT-28)

| Item | Evidence | Status |
|---|---|---|
| Seat selection on a confirmed booking | Scenario 1: 1A chosen for the second passenger is shown and survives a reload | PASS (REAL BROWSER, SIMULATED payment) |
| Invalid and taken seats, retained values | Scenario 1: `9Z` → `400` inline "Seat 9Z does not exist in this cabin"; `2A` (another traveller's) → `409` inline "This seat is already taken…"; values kept | PASS (REAL BROWSER) |
| Persistence and inventory consistency | Scenario 1: 1A → 3B leaves only `3B`; the other traveller keeps `2A`; cancellation removes every assignment | PASS (REAL BROWSER) |
| Cut-off, concurrency, idempotency, infants | Scenario 9 (cut-off); API: `flights-seats-http` (11 tests) | PASS |
| FLT-27 activation | Out of scope for #81; tracked in #25 | NOT RUN (deferred) |

### 5. Access, layouts and quality (ACC-10, ACC-11, GEN-14–17)

| Item | Evidence | Status |
|---|---|---|
| Guest sign-in returns to the flight action (ACC-10) | Scenario 8: a guest opening a reservation sees "Sign in to continue."; the link's `returnTo` is the exact reservation path; after signing in the browser returns there with "Traveller 1 of 1" | PASS (REAL BROWSER) |
| Role restrictions (ACC-11) | Scenario 8: an airline moderator on a reservation and a traveller on Airline management both see "This action is unavailable for your account." with no form | PASS (REAL BROWSER) |
| Ownership (ACC-11) | Scenario 8: another traveller opening the owner's booking gets an error and none of its reference or passengers. API: "FLT-25 unauthorized refunded booking reads return 404 without invoking Payments" | PASS (REAL BROWSER) |
| Desktop, tablet and mobile (GEN-15, GEN-16) | Scenario 11: search, flight detail, history and booking detail at 1440, 768 and 390 px, and Airline management at 1440 and 390 px, have no horizontal page scroll; screenshots in `docs/qa/m2-issue-81/` | PASS (REAL BROWSER) |
| Keyboard and visible focus (GEN-14) | Scenario 11: typing "dub", ArrowDown and Enter choose DXB; Tab reaches the swap button, which matches `:focus-visible` with a visible focus ring; Enter swaps the airports and swaps them back | PASS (REAL BROWSER, CI run 48869904076) |
| Loading, error and retry (GEN-17) | Scenario 11: a slow failing search shows "Loading…", then the alert "Flight search is temporarily unavailable"; searching again succeeds and clears the alert | PASS (REAL BROWSER, CI run 48869904076) |
| Destructive confirmation | Booking cancellation dialog (scenario 5), flight cancellation confirm (scenario 10), logo removal confirm (scenario 4) | PASS (REAL BROWSER) |
| Empty states | "No flight bookings" (scenario 2), "No matching flights" (scenario 6) | PASS (REAL BROWSER) |
| Aero visual consistency | Screenshots show the shared Aero header, typography, panels and controls on every Flights page; checked visually, not by an automated rule | PASS (visual review of screenshots) |
| Mobile navigation menu and screen readers | Not exercised for Flights pages | NOT RUN |

## Observations

- After a successful logo upload in "Edit profile and policies", the airline is reloaded and the disclosure comes back collapsed. This was seen in the browser run. Other saves in the same panel call the same reload but were not checked separately. No data is lost; it's a usability note, not a functional defect, and no application change was made.
- A departed booking (scenario 9) still shows "Review cancellation" and the seat form until it is completed, because the page shows them for any Confirmed booking. Both actions are refused by the API with clear messages, so no rule is broken. Hiding them after departure would be a UI refinement.
- By code reading only (not run): the API serves the e-ticket for Confirmed and Completed bookings, but the booking page shows Download e-ticket only while Confirmed. This is a usability note and was not changed.

## Out-of-scope note

- The existing first browser smoke check (`tools/test-browser.mjs`: `getByText('Egypt')` on the home page) failed three times locally before any Flights check ran. "Egypt" is a label in the home page's auto-rotating destination carousel, so the check passes only when that card is showing. This is a pre-existing timing flake outside Flights, so it is escalated to Ziad rather than changed here.

## Follow-ups

- Genuine Stripe evidence:
  - Flight confirmation and the tier refund: cite or accept #93's sandbox run. Ziad decides.
  - Full refund for an airline cancellation: needs test keys or an owner-run session. I asked on #95.
- No reproducible Flights defect was found in the scenarios actually run.
