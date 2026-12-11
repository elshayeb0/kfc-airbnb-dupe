# Milestone 2 acceptance: issue #81 (Flights)

Part of #23. Requirement IDs: FLT-01, FLT-02, FLT-03, FLT-04, FLT-05, FLT-06, FLT-08, FLT-09, FLT-11, FLT-12, FLT-15, FLT-17, FLT-19, FLT-21, FLT-22, FLT-23, FLT-25, FLT-26, FLT-28, FLT-29, FLT-30, GEN-06, GEN-11 (context: ACC-10, ACC-11, GEN-02–05, GEN-14–17).

## Scope and evidence labels

- **Tested release SHA:** `1b8b6847cba9cd1e6399cf7a6e036a5bd167b20a` (`develop`, 11 Dec 2026). The baseline `bb2d0d2` is an ancestor. Before the PR, the branch merged later `develop` `b19d78e` (#92: shared notifications, browser styles and tests; no Flights source change). CI reruns the full API and browser suites on the PR head.
- **Commit SHA of the new browser checks:** see the PR (the report is committed with them).
- **Environment:** Windows 11, Node v24.22.2, npm 11.21.2, Playwright Chromium 1.65.0 (headless), disposable MongoDB replica sets created by the test harness (`giu_airbnb_test_<32 hex>` names), Next.js development server and the built API. No shared database, no production access, no real payments, no secrets.
- **REAL** = the real browser drives the real Next.js UI against the real API and database. **SIMULATED** = a fixture stands in for an external provider. **GENUINE** = a live external provider. Nothing in this report is GENUINE.
- **Confirmed bookings:** the new scenarios hold through the real API, then confirm through the real Flights payment-booking operation (`recordPolicyAcceptance` and `confirmPaidBooking`) with a synthetic provider success, the same fixture as the existing release-remediation check. The booking, its reference, seats and inventory are produced by real domain code; the payment itself is SIMULATED.
- **Status values:** PASS, NOT RUN, BLOCKED. BLOCKED is not PASS.

## What was added

- `tools/test-browser-flights.mjs`: five browser scenarios for Flights gaps without browser coverage. Before this change the only browser seat check used a route-mocked synthetic booking, and cancellation, e-ticket download, the moderator manifest/CSV and the airline logo had no browser check.
- `tools/test-browser.mjs`: runs the new scenarios after the Journey Studio checks, so `npm run test:browser` and CI include them.
- No application, schema, contract, dependency or shared-database change.

## Commands and actual results

| Command | Result |
|---|---|
| `node tools/check-environment.mjs` | Runtime versions match committed pins |
| `npm ci` | Needed: local `node_modules` predated the lockfile (`google-auth-library`, `jspdf`, `nodemailer` missing, so `tsc` failed). No lockfile change |
| `npx playwright install chromium` | Local test browser installed; no repository change |
| `npm run test:browser`, first run with dependencies installed | Exit 1 in the existing first smoke check (`getByText('Egypt')` hidden for 30 s) while Turbopack was still settling after `npm ci`; before any Flights check. Not reproduced on the next run |
| `npm run test:browser`, next run | Every existing check passed; new FLT-28 and FLT-23/25 scenarios PASS; FLT-29 and FLT-26 failed on two wrong expectations in the new test (the CSV quotes every cell; a repeated owner cancel intentionally replays `200` instead of `409`, see `cancelByTraveler`). The test was corrected, not the application |
| `npm run test:browser` with the corrected scenarios and the added logo scenario | Exit 1: every existing check and four Flights scenarios passed (FLT-28, FLT-23/25, FLT-29, FLT-26). The logo scenario's first upload passed, but the test then waited for a second upload that was never sent: after a save the airline editor returns collapsed, hiding the upload form. The test now reopens the editor; see "Observations" |
| `npm run test:browser`, final | Exit 0: every existing browser check, the release remediation and Journey Studio checks, and all five Flights scenarios passed |
| `npm test` (full API suite) | 796 tests: 792 pass, 4 fail, 0 cancelled/skipped/todo. All four failures are in `flights-settlement-http` and returned `401` instead of `201` immediately after the preceding test in that file took 1,022 s instead of about 1 s (the machine stalled), so the file's shared session expired. Rerunning that file alone (`node --test test/flights-settlement-http.test.mjs`): 9 of 9 pass. No API code changed in this PR; CI runs the full suite again |
| `npm run typecheck`, `npm run lint`, `npm run check:boundaries` (449 source files), `check-project-plan`, `check-repository-hygiene` | All exit 0. `tools/` has no ESLint configuration; `node --check` passed for the new script |

## Checklist results

### 1. Airline and flight management (FLT-01, FLT-02, FLT-03, FLT-04, FLT-05, FLT-08, FLT-09)

| Item | Evidence | Status |
|---|---|---|
| Airline creation, unique code, public profile, moderator-only edits (FLT-01, ACC-11) | API: `flights-airlines-http` (4 tests); browser: "GEN-02 airline validation passed: duplicate code associated with its field and corrected" | PASS (REAL) |
| Airline logo upload, display, one-logo limit and confirmed removal (FLT-01) | API: `media-routes-http` airline logo route; new: the moderator uploads a PNG in Edit profile and policies (`201`), the profile shows "<airline> logo" and a traveller's airline read carries the media URL; a second upload → `409` "An airline can have only one logo"; Remove logo → Confirm remove logo (`DELETE` 2xx) removes it and the airline read has `logo: null` | PASS (REAL) |
| Predefined airports, read-only, pages of ten (FLT-02) | API: "FLT-02 the predefined airports are listed read-only, ten per page" | PASS (REAL, API) |
| Schedule: local time → UTC, DST gap and repeated hour, duplicates (FLT-03) | API: `flights-flights-http` (6 FLT-03 tests) and `flights-time` (DST gap, repeated local time with explicit offset); browser: "GEN-02 flight schedule validation passed: real same-airport rejection and successful correction" | PASS (REAL) |
| Cabin limits and capacity above committed seats (FLT-04) | API: "FLT-04 cabins are validated, unique per class…", "FLT-04/05 cabin edits keep capacity above committed seats…", "FLT-04 capacity is compared with booked plus live held seats…" | PASS (REAL, API) |
| Policy edits, versions and two-decimal refund rule (FLT-08, FLT-09) | API: `flights-catalog` (6 tests), "FLT-01/08/09 the assigned moderator… configures policies over HTTP"; browser: "GEN-05 airline tier paging passed: … all eleven rows submitted" | PASS (REAL) |
| Existing bookings protected on schedule change (FLT-05) | API: "FLT-05 airports lock once any booking exists…", "a booked round trip keeps its return after the outbound arrival", concurrent leg edits | PASS (REAL, API) |
| Schedule-change notice (FLT-05, GEN-01) | API: "FLT-05/GEN-01 a compatible schedule change reaches the confirmed traveller", "…notifies each Confirmed traveler once…"; in-app display is #86's scope | PASS (REAL, API) |

### 2. Search and quote (FLT-11, FLT-12, FLT-15, FLT-17, FLT-19, FLT-21, GEN-06)

| Item | Evidence | Status |
|---|---|---|
| Populated search, no match, seats shown (FLT-11, FLT-17) | API: `flights-search-http` (9 tests), including Scheduled/bookable only, overdue vs live holds and invalid input; browser: "GEN-02 flight search validation passed" | PASS (REAL) |
| Combined price/duration/departure filters, sorting and pages of 10 (FLT-15) | API: "FLT-15 inclusive adult-fare filter, min > max error, price/duration/departure sorts and pages of 10" | PASS (REAL, API) |
| Combined filters and sorting through the search UI | No browser check | NOT RUN (browser) |
| Round-trip cabin and child/infant rules (FLT-12) | API: "FLT-12 a round trip evaluates each passenger type on that leg", "FLT-12/19 invalid passenger mixes…", round-trip page and cabin filter | PASS (REAL, API) |
| Local airport times (GEN-06) | API: "GEN-06 shows stored instants in airport-local time with the right offset"; detail view: "FLT-17 flight details show … local times" | PASS (REAL, API) |
| Baggage validation, pricing and exact USD summary (FLT-19, FLT-21) | API: "FLT-19/21 preview prices adults, children, infants and extra baggage…", impossible dates/missing nested input; browser: "GEN-02 passenger validation passed: earlier passenger reopened, field error associated and both passengers retained" | PASS (REAL) |

### 3. Booking lifecycle (FLT-06, FLT-22, FLT-23, FLT-25, FLT-26, FLT-29, FLT-30, GEN-11)

| Item | Evidence | Status |
|---|---|---|
| Hold for exactly 10 minutes, expiry releases inventory, never revived (FLT-22, GEN-11) | API: "FLT-22 hold reserves seats for exactly 10 minutes…", "FLT-22/GEN-11 an overdue hold expires, releases its seats…", fresh clock per transaction attempt | PASS (REAL, API) |
| Last-seat concurrency and round-trip rollback (FLT-12, FLT-22) | API: "two travelers racing for the last seat give exactly one hold", "a round trip holds both legs or none", "…its outbound claim in the same transaction rolls back" | PASS (REAL, API) |
| Confirmation issues one reference; expired holds cannot confirm (FLT-23) | API: `flights-service-http` and `flights-settlement-http` (departure cut-off, eligibility, delayed settlement) | PASS (SIMULATED provider) |
| E-ticket download from the booking page (FLT-23) | New: on a confirmed booking, Download e-ticket saves `e-ticket-<id>.pdf` starting with `%PDF-` | PASS (REAL, SIMULATED payment) |
| History groups and detail (FLT-25) | API: "FLT-25 bookings are grouped as Upcoming, Past, Cancelled, PendingPayment and Expired…"; new: the booking is listed under Upcoming, the Cancelled group is empty, and after cancellation it is listed under Cancelled | PASS (REAL, SIMULATED payment) |
| Traveller cancellation with confirmation, quote and seat release (FLT-26) | New: Review cancellation opens "Cancel the entire booking?" with "Quoted refund USD 0.00"; Confirm cancellation → `200`, status Cancelled, "Cancelled by user", no further cancel or seat actions; cabin `availableSeats` rises by exactly 2 and no seat assignments remain; a repeated cancel replays Cancelled without releasing seats again | PASS (REAL, SIMULATED payment) |
| Tier and full refund amounts (FLT-26, PAY-03) | API: "FLT-26/PAY-03 a refundable cancellation requests the tier refund…", "a fractional tier on an odd total requests exactly the Payments basis-point refund"; #85 reports the Payments side | PASS (SIMULATED provider) |
| Genuine paid confirmation and refund | No Stripe test keys (#85 reports the same) | BLOCKED |
| Moderator manifest and CSV (FLT-29) | API: "FLT-29 the assigned moderator lists a flight…"; new: the moderator opens the flight in Airline management, the passenger manifest lists the booking reference, Export passenger CSV saves `passengers-<flightId>.csv` with the header and all three passengers, and no document numbers | PASS (REAL, SIMULATED payment) |
| Airline cancellation of a flight (FLT-06) | API: "FLT-06 cancelling a flight hides it and invalidates pending holds on both legs", "…cancels its Confirmed bookings whole with a 100% refund and a notice…" | PASS (SIMULATED provider) |
| Only Scheduled flights editable; departure eligibility (FLT-30) | API: "FLT-30 only Scheduled flights are editable…", "departed bookings cannot be cancelled", departure cut-off before hold expiry | PASS (REAL, API) |

### 4. Seat-selection bonus (FLT-28)

| Item | Evidence | Status |
|---|---|---|
| Seat selection on a confirmed booking through the UI | New: owner chooses 1A for the second passenger; it shows as "Karim Seat · <flight> seat 1A" and survives a page reload | PASS (REAL, SIMULATED payment) |
| Invalid seat feedback and retained values | New: `9Z` → `400`, the seat field is marked invalid and described by "Seat 9Z does not exist in this cabin"; the typed value is kept | PASS (REAL) |
| Taken seat feedback | New: `2A`, held by another traveller's confirmed booking → `409`, inline "This seat is already taken; choose another seat"; passenger choice kept | PASS (REAL) |
| Persistence and inventory consistency | New: changing 1A → 3B leaves exactly one assignment (`3B`) for the booking; the other traveller keeps `2A`; cancellation removes every assignment of the booking | PASS (REAL) |
| Passenger-specific feedback (infant / not applicable) | API: "FLT-28 an infant does not occupy a seat…"; browser (synthetic booking): "GEN-02 seat validation browser contract passed…" | PASS (REAL API; browser SIMULATED booking) |
| Concurrency, cut-off, idempotency | API: `flights-seats-http` (11 tests) | PASS (REAL, API) |
| FLT-27 activation | Out of scope by the issue; tracked in #25 | NOT RUN (deferred) |

### 5. Own-domain quality checks

| Item | Evidence | Status |
|---|---|---|
| Invalid input and retained values | Seat form (new), passenger, schedule, airline and tier forms (existing) | PASS (REAL) |
| Destructive confirmation | Booking cancellation goes through the quote dialog and its explicit Confirm cancellation | PASS (REAL) |
| Empty states | New: "No flight bookings" for an empty history group | PASS (REAL) |
| Guest login return, role access | API role tests and route gates; no Flights-specific guest-return browser check | NOT RUN (browser) |
| Loading and error states, keyboard/focus, desktop/tablet/mobile navigation, visual consistency | Not automated for Flights pages; manual walkthrough not performed | NOT RUN |

## Observations

- Airline management: after a successful logo upload in "Edit profile and policies" the airline is reloaded and the disclosure returns collapsed (observed in the browser run; other saves in the same panel call the same reload and were not checked separately), so a moderator must reopen it for the next change. No data is lost and every rule holds; it is a usability note for Ziad, not a functional defect, and no application change was made.

## Follow-ups

- Genuine Stripe confirmation and refund evidence: needs test keys from Ziad (#85).
- Browser checks for search filters/sorting, guest return to a flight and Flights responsive layouts are not automated yet.
- No reproducible Flights defect was found in the scenarios actually run.
