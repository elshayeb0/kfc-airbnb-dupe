# Milestone 2 acceptance: issue #83 (Journey Studio)

Part of #23. Related: #85 (booking evidence), #88 (GEN-05 filmstrip interpretation). Requirement IDs: ITN-01, ITN-03, ITN-05, ITN-07, ITN-08, ITN-09, ITN-10, ITN-12, ITN-14, ITN-16, ITN-18, ITN-20, ITN-21, ITN-25, ITN-26, ITN-27, ITN-28, BON-02, ACC-10, GEN-05 (context: ACC-11, GEN-02–04, GEN-14–17).

## Scope and evidence labels

- **Tested base:** `develop` at `1b8b684` (merge of PR #91), plus this follow-up's commits; the PR gives the final commit SHA. The first round (PR #91) was tested on `53ecac1`.
- **Machine:** Windows 11, Node v24.22.2, npm 11.21.2, Playwright Chromium 1.65.0.
- **Environment A, harness:** `npm run test:browser` and an isolated run of the same harness setup. A disposable MongoDB replica set (`giu_airbnb_test_<32 hex>`) is seeded with one synthetic USD rate snapshot dated today (EUR 0.5, GBP 0.8, EGP 50, …).
- **Environment B, local walkthrough:** a dedicated local replica set on `127.0.0.1:27027` (MongoDB 8.0.38, replica set `renadqa`) with a fresh `giu_airbnb_renad_qa_<8 hex>` database. The host and database name were checked before `npm run db:init` and `npm run seed:admin`. The previous shared-Atlas env file was kept untouched in an ignored backup, and nothing ran against shared Atlas or production. Synthetic airline, flight, hotel and traveller data was created only through admin, moderator and traveller APIs.
- **Environment C, simulated outage:** a separate disposable replica set started by the harness code, with no `FX_RATES_API_KEY`, so the API uses its existing `UnconfiguredFxRatesProvider`, which always fails.
- **External providers:** Renad's own Stripe sandbox (test-mode `sk_test_` key, Stripe CLI 1.56.2 listener forwarding the webhook events the app handles to `http://localhost:4000/api/payments/webhook`) and Renad's own FXRatesAPI server token (free plan). Secrets were typed by Renad into ignored env files and never displayed, logged or committed. The only card used was Stripe's official test card `4242 4242 4242 4242`.
- **Evidence labels:**
  - **REAL:** a real browser or HTTP client drives the real UI, API and database.
  - **SIMULATED:** a fixture or controlled failure stands in for an external provider.
  - **GENUINE:** a live external provider (Stripe sandbox, FXRatesAPI).
- **Status values:** PASS, FAIL, NOT RUN, BLOCKED.
- Sanitized screenshots are in [`evidence/m2-issue-83`](evidence/m2-issue-83). They hold only synthetic data: no card data, keys, client secrets or personal data.

## What changed in this follow-up

- `tools/test-browser-journey-studio.mjs` gained five browser scenarios, for 14 in total:
  - pointer drag with persistence, selection, dates, city groups and keyboard cancel;
  - pointer drag at the 10/11-day boundary and at the 60-day limit;
  - images over 5 MB;
  - inline removals without the confirmation tick;
  - loading, failure and retry states with controlled delays.
- **Defect fix:** `apps/web/src/features/itineraries/journey-filmstrip.tsx` and `studio-workspace.module.css` now suspend scroll snapping only while a day is dragged. The design is unchanged. See the defect section below.
- `docs/qa/evidence/m2-issue-83/`: eight sanitized screenshots.

## Commands and actual results

| Command | Result |
|---|---|
| `node tools/check-environment.mjs` | Runtime versions match committed pins |
| `npm ci`, `npx playwright install chromium` | Success; no lockfile change |
| `npm run check:config` (environment B) | Valid; database enabled; the QA database name |
| `npm run db:init`, `npm run seed:admin` (environment B only) | Migration and reference seed completed; admin seeded without printing credentials |
| New scenarios, isolated harness run, before the fix | 13 of 14 PASS. The 60-day scenario failed: dragging day 1 onto day 2 saved day 1 at a later position |
| `npm run check` | Exit 0: check:env, check:repo, check:boundaries (449 source files), typecheck, lint, build, and `npm test` with 796 tests, 796 pass, 0 fail, 0 cancelled, 0 skipped, 0 todo |
| `npm run test:browser`, first run with the fix | Exit 1: the existing release check "GEN-05 / GEN-14 filmstrip keyboard reorder" counted two `[data-dragging="true"]` elements, because the first version of the fix reused the per-day attribute name on the list. Renamed to `data-reordering` |
| `npm run test:browser`, final | Exit 0: every existing browser and release remediation check (including the filmstrip keyboard reorder) and all 14 Journey Studio scenarios passed |
| `npm run typecheck`, `npm run lint`, `check:repo`, `check:boundaries`, `check-project-plan`, `git diff --check` after the rename | All exit 0 |
| CI on `e9d6013` and `bed21c0` | Failed: the keyboard-cancel step sent ArrowLeft and Escape before the dnd-kit keyboard sensor attached its key listener (it attaches one task after pickup), so both keys were dropped and the grip stayed pressed. Reproduced locally with 20× CPU throttling |
| Isolated keyboard-cancel sequence that waits for each announcement | 15/15 runs (10 at 20× CPU throttling, 5 unthrottled): "Over day 3." → "Over day 2." → "Move cancelled.", grip released, `data-reordering` cleared, no `PATCH` |
| Journey Studio scenarios with the readiness-aware check, three consecutive runs | 14/14 PASS in each run |
| `npm run test:browser` with the readiness-aware check | Exit 0: all existing browser and release remediation checks plus all 14 Journey Studio scenarios PASS |
| CI on `f5e100b` and `8f67e7e` (announcement-based readiness) | Failed: grip pressed, only "Over day 3."; ArrowLeft produced no move |
| Linux reproduction: Playwright `v1.65.0-jammy` image, Ubuntu 22.04.5, Node 24.22.2, 2 CPUs and 7 GB | Control keyboard test passes with geometry identical to CI; the 3-day strip cannot scroll (`scrollWidth` = `clientWidth` = 1012); the unchanged check passed 8/8, so the failure is specific to GitHub's runner |
| Listener-based readiness on Windows: Journey Studio three runs; `npm run check`; `npm run test:browser` | 14/14 each run; 803/803 API tests; exit 0 |

## Defect found and fixed: filmstrip auto-scroll on long itineraries (ITN-08, GEN-05)

- **Reproduction (REAL, environment B, 60-day itinerary, 1440×900):**
  - Picking up day 1 and holding still did not scroll.
  - Moving the pointer one frame to the right, slowly (20 steps of 40 ms) or quickly, made the strip scroll from 5 px to 11,223 px (slow) or 6,561 px (fast), although the pointer stayed in the left half of the strip.
  - The drop was saved at position 42 (slow) or 25 (fast) instead of 2.
- **Cause, isolated by changing one variable:** with only `scroll-snap-type` disabled through an injected style, the same drag left the strip at 0 px and saved day 1 at position 2. Mandatory snapping turns each small dnd-kit auto-scroll step into a whole-frame jump, which dnd-kit reads as further movement, so the scroll keeps going.
- **Fix:** while a day is picked up, the list carries `data-reordering="true"` and snapping is off. It returns when the drag ends or is cancelled.
- **After the fix:** the same slow drag left the strip at its snapped position (5 px) and saved day 1 at position 2. Snapping, the continuous filmstrip and the design are unchanged.
- **Regression:** "GEN-05 pointer drag at the 10/11-day boundary and at the 60-day limit" covers it.

## Checklist results

### 1. Editor and days (ITN-01, ITN-03, ITN-05, ITN-07, ITN-08, ITN-09, ITN-10, ITN-12)

| Item | Evidence | Status |
|---|---|---|
| Create from the UI; invalid input refused with values kept | No destination blocks submit with "Choose at least one destination country."; title `Studio café – رحلة` and date kept; then created as Private | PASS (REAL) |
| Edit and delete itinerary | Trip settings → Save itinerary; delete dialog blocks submit without the tick, then `DELETE` 2xx and the itinerary is 404 | PASS (REAL) |
| Listing order and 10/11 pagination (ITN-03) | 11 trips → page 1 newest first, "Page 1 of 2"; page 2 holds the oldest, Next disabled | PASS (REAL) |
| Add and edit days; 60-day limit (ITN-05) | Days added from the empty state and the filmstrip; at 60 days there is no "Add day"; a 61st `POST` → 409 `STATE_CONFLICT` | PASS (REAL) |
| Reorder through the day editor (ITN-08) | Day 3 moved to position 2; IDs and notes kept, dates follow positions | PASS (REAL) |
| Keyboard filmstrip reorder (ITN-08, GEN-14) | Existing release check (day 10 ↔ 11) plus a new check: Space picks up; the test waits until dnd-kit's `handleKeyDown` listener is registered on the document (read via DevTools, because the sensor attaches it one task after pickup and keys sent sooner are dropped) and "Over day 3." is announced. ArrowLeft is confirmed by "Over day 2.", Escape by "Move cancelled." (recorded as the live region is written). Afterwards the grip is released, no day is marked as dragging, `data-reordering` clears, the listener is removed, no `PATCH` is sent, and the displayed and saved order are unchanged | PASS (REAL) |
| Pointer drag reorder: persistence, selection, dates, city groups | Day 3 (London) dragged onto day 1: one `PATCH …/days/reorder` → 200, "Day moved to position 1.", the moved day stays selected, frames renumber; after reload and through the API the order is London, Cairo, Cairo, dates are start…start+2, city groups London 1 / Cairo 2 | PASS (REAL) |
| Pointer drag at 10/11 and 60 days | 60-day trip: day 11 → 10, day 60 → 59 and day 1 → 2, each saved exactly and persisted. Failed before the fix (see the defect section) | PASS (REAL, after fix) |
| Delete day, renumbering and dates (ITN-07) | Dialog blocks submit without the tick; after delete the remaining days renumber and dates follow the start date | PASS (REAL) |
| City groups after changes (ITN-09) | Cairo, London, Cairo → three groups; after a move → Cairo 2 days / London 1 day with check-in and check-out dates | PASS (REAL) |
| Activity edit and delete (ITN-10) | Inspector edit "Activity saved."; dialog blocks submit without the tick, then confirmed delete | PASS (REAL) |
| Activity images: wrong type, 5-image limit, removal (ITN-12) | A text file named `.png` is rejected and nothing attached; a 6th image → 409 `IMAGE_LIMIT_REACHED`; at 5 images the upload form is hidden | PASS (REAL) |
| Image over 5 MB in the browser (ITN-12) | 5,300,008-byte PNG through the upload form → 413 `IMAGE_TOO_LARGE`, the form shows "Image must not exceed 5,000,000 bytes", still "Images (1)", attachment IDs unchanged | PASS (REAL) |
| Inline image removal without the tick (ITN-12) | Submit without the tick: the checkbox reports `valueMissing`, no `DELETE` request is sent, still "Images (1)"; ticked → `DELETE` 2xx, "Images (0)" | PASS (REAL) |

### 2. Budgets and FX (ITN-14, ITN-16, ITN-18)

| Item | Evidence | Status |
|---|---|---|
| Budget entry add, edit, delete (ITN-14) | Food USD 20 added, edited to 25, deleted | PASS (REAL) |
| Inline budget-entry removal without the tick (ITN-14) | Submit without the tick: no `DELETE`, "USD 12.00" still shown; ticked → `DELETE` 2xx, entry gone, API total 0 | PASS (REAL) |
| Transport add, edit, delete (ITN-16) | Train Cairo → London USD 30 → 35; dialog blocks submit without the tick, then confirmed delete | PASS (REAL) |
| Costs counted once; category, daily, city totals | Activity 10 + Food 25 + Train 35 → Activities 10.00, total 70.00, days 35.00/35.00, Cairo/London 35.00 | PASS (REAL, synthetic FX) |
| Preferred EUR in the harness (ITN-18) | Every total halves with the synthetic EUR 0.5 rate; panel shows EUR | PASS (SIMULATED rates) |
| Live provider through the project client (ITN-18) | `FxRatesApiProvider` → `api.fxratesapi.com`: success, base USD, rate time 2026-12-11 17:22 UTC, EUR 0.9277341793, EGP 54.2457092487, AED/GBP/JPY/SAR present. The token travels in a Bearer header, never in the URL | PASS (GENUINE) |
| Live rates in the app (ITN-18) | Fresh database, no synthetic snapshot: `GET /api/fx/rates` → cache day 2026-12-11, `usingCachedRates: false`, same rates. Trip with USD 100.00 Food and EGP 500.00 Activities, profile EUR → 92.77 + 8.55 = EUR 101.32, checked by hand against the stored snapshot; Journey Studio shows EUR 101.32 ([screenshot](evidence/m2-issue-83/itn18-live-fx-studio.png)) | PASS (REAL + GENUINE) |
| Cached rates during a provider outage (ITN-18) | Environment C with only a complete snapshot from 2026-12-02: `/api/fx/rates` → `usingCachedRates: true`; summary EUR 55.00 (50.00 + 5.00); studio shows EUR 55.00 and, inside Budget breakdown, "Cached exchange rates · 2026-12-02" ([screenshot](evidence/m2-issue-83/itn18-cached-rates-studio.png)) | PASS (SIMULATED provider failure) |
| No complete cache (ITN-18) | Same database with every snapshot removed: summary → 503 `FX_RATES_UNAVAILABLE`; studio shows "Exchange rates unavailable · Original amounts are still shown in the plan." with Retry loading ([screenshot](evidence/m2-issue-83/itn18-no-cache-studio.png)) | PASS (SIMULATED) |

### 3. Public and travel integration (ITN-20, ITN-21, ITN-25, ITN-26, ACC-10, GEN-05)

| Item | Evidence | Status |
|---|---|---|
| Public/private transition and search removal (ITN-20) | Public → guest search finds it; Private → no match, public API 404 | PASS (REAL) |
| Search filters and clone (ITN-21) | Keyword, country, city and duration filters; invalid range refused with values kept; clone attribution, copied content and independence | PASS (REAL) |
| Guest login return to the public itinerary (ACC-10) | Existing browser check (password sign-in) | PASS (REAL) |
| City-stay hotel dates and flight defaults (ITN-25, ITN-26) | Cairo stay start…start+2, London start+2…start+3; outbound = start, return = last day | PASS (REAL) |
| Long itinerary paging of daily and city totals (GEN-05) | Existing release check: 60 days, six ten-row pages | PASS (REAL, synthetic FX) |
| Continuous filmstrip | Kept as designed (locked decision); pointer and keyboard interaction tested above. The course interpretation stays in #88; this report does not claim full GEN-05 acceptance | Recorded in #88 |

### 4. Bonuses (ITN-27, ITN-28, BON-02)

| Item | Evidence | Status |
|---|---|---|
| Genuine checkout (prerequisite for ITN-27) | Environment B: a traveller held a hotel stay (USD 85.00) and a flight (USD 150.00), then paid each in the real checkout: accepted the provider policies, opened the Stripe Payment Element, chose Card, paid with `4242 4242 4242 4242`. The checkout shows "Booking confirmed" ([hotel](evidence/m2-issue-83/itn27-hotel-checkout-confirmed.png), [flight](evidence/m2-issue-83/itn27-flight-checkout-confirmed.png)). The webhook receipts store two signed `payment_intent.succeeded` events (`evt_…` / `pi_…`) as Processed, and the bookings are Confirmed (`HTL-6B1C3267FB2D3FDC52C11631`, `FLT-FE44AD2336`) | PASS (GENUINE Stripe sandbox) |
| Link confirmed bookings and count each once (ITN-27) | As the owner: hotel → Cairo day, flight → London day. Budget 0.00 → 235.00 (Accommodation 85.00, Intercity transport 150.00); links report `countsInBudget: true`. Linking the hotel again → 409 `BOOKING_ALREADY_LINKED`. Another traveller linking it → 404, nothing linked | PASS (REAL + GENUINE bookings) |
| Eligible cancellation and provider refund (ITN-27) | Quotes: hotel 8,500 cents (7-day 100% tier), flight 7,500 (7-day 50% tier). After cancel both are Cancelled with refunds Pending, and the budget stays 235.00 (pending refunds do not reduce cost, per BACKEND.md). Signed `refund.created`, `refund.updated` and `charge.refund.updated` events (`re_…`) were Processed for both, the refunds became Refunded, and the budget became 75.00: hotel 0.00 (`countsInBudget: false`), flight 75.00 retained | PASS (GENUINE Stripe sandbox) |
| Notices (ITN-27) | Traveller notifications: BookingConfirmed ×2, BookingCancelled ×2, "Your refund of USD 85.00 for hotel booking HTL-… was completed.", "Your refund of USD 75.00 for flight booking FLT-FE44AD2336 was completed." | PASS (REAL) |
| Owner PDF download and accented Latin text (ITN-28) | `itinerary-<id>.pdf`, starts with `%PDF-`, contains "Café Cairo"; another traveller → 404 | PASS (REAL) |
| Arabic rendering in the PDF (ITN-28) | PDF exported from the studio button and its page rendered with pdf.js 5.5.207. Title, notes, activity name and description in Arabic show joined letters in the right contextual forms, right-to-left word order and no missing-glyph boxes; "Café Cairo 2027" is correct ([zoom](evidence/m2-issue-83/itn28-arabic-zoom.png)) | PASS (REAL, visual) |
| Save, list and remove a public itinerary favourite (BON-02) | "Saved.", listed, removed, API total 0 | PASS (REAL) |

### 5. Own-domain quality checks (GEN-14)

| Item | Evidence | Status |
|---|---|---|
| Invalid input and retained values | Create form and public search range | PASS (REAL) |
| Destructive confirmation | Dialog deletions and inline removals: unconfirmed submission sends nothing; confirmed path works | PASS (REAL) |
| Loading state | Budget-summary response held by a controlled route → the Trip budget panel shows "Loading…", then the real total after release | PASS (REAL, controlled delay) |
| Error and recovery | Next budget-summary read answered 500 by a controlled route → alert and "Retry loading"; route removed, Retry → real total, no alert | PASS (REAL, SIMULATED failure) |
| Empty states | Activities, expenses, transport, favourites, search | PASS (REAL) |
| Keyboard and focus | Escape closes a clean activity editor and returns focus; a 14-step Tab walk in every viewport and theme shows a focus indicator on each control; the skip link is off-screen until focused | PASS (REAL) |
| Desktop 1440×900, tablet 768×1024, mobile 375×812 in daybreak (light) and dusk (dark) | Environment B, `colorScheme` light/dark → `data-theme` daybreak/dusk. In all six combinations: no horizontal page scroll before or after switching Journey / Travel & bookings / Trip settings; the studio workspace switcher replaces the site menu and works at each size. Screenshots reviewed ([light mobile](evidence/m2-issue-83/gen05-light-mobile.png), [dark mobile](evidence/m2-issue-83/gen05-dark-mobile.png)) | PASS (REAL, manual review) |
| Contrast | Approximate WCAG ratios against solid backgrounds: headings and body 12.9–19.4 in both themes. Light-theme muted labels look pale (about 2.4:1 by the same method); no formal audit tool was run | NOT RUN (formal audit) |

## Observations, not changed

These are not defects under the documented rules. They are recorded for the owner's decision, without redesign:

- **Cached-rate label:** the label appears only after opening Budget breakdown; the headline total does not show that rates are cached. In the narrow panel the date wraps at the hyphen ("2026-" / "12-02").
- **Over-5 MB message:** the rejection message appears three times in the upload form (field, summary and notice).
- **Mixed-direction PDF line:** in `18:30 جولة في خان الخليلي - 250.00 EGP` (as stored), the Unicode bidi algorithm pulls `250.00` into the Arabic run, so the amount displays left of the name, apart from `EGP`. This is correct bidi behaviour, but it reads awkwardly.
- **Earlier timeout:** in the first round, one local `npm run test:browser` run timed out once in an existing Community/Hotels moderation check. It passed on the next runs and in CI.

## Remaining

- GEN-05: the course interpretation of the continuous filmstrip stays in #88. Full GEN-05 acceptance is not claimed.
- A formal contrast audit of the light theme's muted labels was not run.
