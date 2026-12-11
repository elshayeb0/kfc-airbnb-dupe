# Milestone 2 acceptance: issue #83 (Journey Studio)

Part of #23. Requirement IDs: ITN-01, ITN-03, ITN-05, ITN-07, ITN-08, ITN-09, ITN-10, ITN-12, ITN-14, ITN-16, ITN-18, ITN-20, ITN-21, ITN-25, ITN-26, ITN-27, ITN-28, BON-02, ACC-10, GEN-05 (context: ACC-11, GEN-02–04, GEN-14–17).

## Scope and evidence labels

- **Tested release SHA:** `53ecac14fd5ccbe75dd4cc8c06f64aa55ee6c7ae` (`develop`, 11 Dec 2026). The baseline `bb2d0d2` is an ancestor; the only later commit is documentation.
- **Commit SHA of the new browser checks:** see the PR (the report is committed with them).
- **Environment:** Windows 11, Node v24.22.2, npm 11.21.2, Playwright Chromium 1.65.0 (headless), disposable MongoDB replica sets created by the test harness (`giu_airbnb_test_<32 hex>` names), Next.js development server and the built API. No shared database, no production access, no real payments, no secrets.
- **REAL** = the real browser drives the real Next.js UI against the real API and database. **SIMULATED** = a fixture stands in for an external provider (the FX snapshot or a payment result). **GENUINE** = a live external provider. Nothing in this report is GENUINE.
- **FX:** the harness seeds one synthetic USD snapshot dated today (EUR 0.5, GBP 0.8, EGP 50, …). Every converted amount below is SIMULATED; no FX provider key is configured in the test environment.
- **Status values:** PASS, NOT RUN, BLOCKED. BLOCKED is not PASS.

## What was added

- `tools/test-browser-journey-studio.mjs`: nine browser scenarios for the remaining Journey Studio acceptance gaps. Each scenario registers its own traveller, so lists, budgets and favourites are exact. The dialog-based deletions (itinerary, day, activity, transport cost) first prove that submitting without the confirmation tick is blocked, then wait for the real `DELETE` response. The inline image and budget-entry removals are exercised with the tick only; their unconfirmed submission was not tested.
- `tools/test-browser.mjs`: runs the new scenarios after the existing release remediation checks, so `npm run test:browser` and CI include them.

## Commands and actual results

| Command | Result |
|---|---|
| `node tools/check-environment.mjs` | Runtime versions match committed pins |
| `npm ci` | Success (local `node_modules` was older than the lockfile); no lockfile change |
| `npx playwright install chromium` | Local test browser installed; no repository change |
| `npm test` (full API suite, release `53ecac1`) | 796 tests, 796 pass, 0 fail, 0 cancelled, 0 skipped, 0 todo |
| `npm run test:browser` (release `53ecac1`, before this change) | Exit 1 in an existing Community/Hotels check, before any itinerary check; not reproduced on the next run (see "Out-of-scope note") |
| New Journey Studio scenarios (isolated run, same harness setup and FX fixture) | 9 of 9 PASS |
| Deliberate defect: hotel check-out set to the group's last day instead of the day after (`travel.tsx`) | Only ITN-25 failed, expecting `Check-in 2027-02-26 · Check-out 2027-02-27`; the other 8 passed; file restored, then 9/9 again |
| `npm run test:browser` with the new scenarios | Exit 0: every existing browser check, the release remediation checks and the nine Journey Studio scenarios passed |
| `check-project-plan`, `check-repository-hygiene`, `check-boundaries`, `typecheck`, `lint` | All exit 0 (boundaries: 449 source files). `tools/` has no ESLint configuration; `node --check` passed for both changed scripts |

## Checklist results

### 1. Editor and days (ITN-01, ITN-03, ITN-05, ITN-07, ITN-08, ITN-09, ITN-10, ITN-12)

| Item | Evidence | Status |
|---|---|---|
| Create from the UI; invalid input refused with values kept | New: no destination blocks submit with "Choose at least one destination country."; title `Studio café – رحلة` and date kept; then created as Private with EG+GB | PASS (REAL) |
| Edit itinerary | New: Trip settings → Save itinerary; API shows the new title | PASS (REAL) |
| Delete itinerary with confirmation | New: dialog submit without the tick is blocked; ticked → `DELETE` 2xx, redirect to My itineraries, itinerary 404 | PASS (REAL) |
| Listing order and 10/11 pagination (ITN-03) | New: 11 trips → page 1 shows trips 11…02 newest first, "Page 1 of 2"; page 2 shows trip 01, Next disabled | PASS (REAL) |
| Add and edit days (ITN-05) | New: first day from the empty state, second from the filmstrip; day 3 notes edited and shown | PASS (REAL) |
| 60-day limit (ITN-05) | New: 60 days → filmstrip lists 60 days and no "Add day"; 61st `POST` → 409 `STATE_CONFLICT` | PASS (REAL) |
| Reorder through the day editor (ITN-08) | New: day 3 moved to position 2; IDs and notes kept, dates follow positions | PASS (REAL) |
| Keyboard filmstrip reorder (ITN-08, GEN-14) | Existing release check "GEN-05 / GEN-14 filmstrip keyboard reorder" (rerun in the full suite) | PASS (REAL) |
| Pointer drag-and-drop on the filmstrip | Not automated | NOT RUN |
| Delete day, renumbering and dates (ITN-07) | New: dialog submit without the tick is blocked; day 1 then deleted (`DELETE` 2xx); remaining days renumber 1–2, first date becomes the start date | PASS (REAL) |
| City groups after changes (ITN-09) | New: Cairo, London, Cairo → three groups; after the move → Cairo 2 days (check-in start, check-out start+2) and London 1 day; shown in the budget's City stays | PASS (REAL) |
| Activity edit and delete (ITN-10) | New: inspector edit shows "Activity saved."; dialog submit without the tick is blocked, then the confirmed delete (`DELETE` 2xx) removes it and the empty state is shown | PASS (REAL) |
| Activity create with cost validation (ITN-10, GEN-02) | Existing browser check "GEN-02 planner validation passed" (rerun in the full suite) | PASS (REAL) |
| Activity images: upload, wrong type, 5-image limit, removal (ITN-12) | New: a text file named `.png` is rejected and nothing is attached; a PNG uploads (201); a 6th image → 409 `IMAGE_LIMIT_REACHED`; at 5 images the upload form is hidden; removing one with the inline confirmation ticked leaves 4 and the form returns (unconfirmed submission not tested) | PASS (REAL) |
| Image over 5 MB | Backend GEN-13 upload checks only; not repeated in the browser | NOT RUN (browser) |

### 2. Budgets and FX (ITN-14, ITN-16, ITN-18)

| Item | Evidence | Status |
|---|---|---|
| Budget entry add, edit, delete (ITN-14) | New: Food USD 20 added, edited to 25, later deleted with the inline confirmation ticked and the empty state shown (unconfirmed submission not tested) | PASS (REAL) |
| Transport add, edit, delete (ITN-16) | New: Train Cairo → London on day 2, USD 30 edited to 35; dialog submit without the tick is blocked, then the confirmed delete (`DELETE` 2xx) removes it | PASS (REAL) |
| Activity cost counted once; category, daily and city totals | New: activity USD 10 + Food 25 + Train 35 → Activities 10.00 (not 20), total 70.00, days 35.00/35.00, Cairo 35.00 / London 35.00; studio panel shows the total | PASS (REAL) |
| Preferred non-USD currency and rate date (ITN-18) | New: profile set to EUR → every total halves (35.00 total), panel shows EUR and "Exchange rates · today" | PASS (SIMULATED rates) |
| Cached fallback during a provider outage | Backend: "ITN-18: during an outage the dated last cache is served, with at most three claims per UTC day"; "with no complete cache a failed refresh answers 503" | PASS (SIMULATED provider, backend) |
| Cached-rate label in the browser | Needs a provider outage with an older snapshot; not staged in the shared browser fixture | NOT RUN |
| Live FX provider | No FX key in the test environment; live key check is Ziad's | BLOCKED |

### 3. Public and travel integration (ITN-20, ITN-21, ITN-25, ITN-26, ACC-10, GEN-05)

| Item | Evidence | Status |
|---|---|---|
| Public/private transition and search removal (ITN-20) | New: set Public in Trip settings → guest search finds it; set Private → guest search shows "No public itineraries match this search.", public API 404 and the page shows an error, not the trip | PASS (REAL) |
| Search filters (ITN-21) | New: keyword; country GB excludes; EG + Cairo + 2–2 days includes; minimum 3 days excludes; min 5 > max 2 is refused with the values kept | PASS (REAL) |
| Clone attribution, content and independence (ITN-21) | New: second traveller clones from the public page → private copy, "Originally by Journey publisher. Copied from Journey publisher.", activity copied, new day IDs; editing and deleting a day of the copy leaves the source unchanged | PASS (REAL) |
| Guest login return to the public itinerary (ACC-10) | Existing browser check "ACC-10 public itinerary return passed" (rerun in the full suite; password sign-in only, not Google) | PASS (REAL) |
| City-stay hotel dates (ITN-25) | New: Cairo, Cairo, London → Cairo stay check-in start / check-out start+2, London check-in start+2 / check-out start+3; search returns 200 | PASS (REAL) |
| Flight outbound/return defaults (ITN-26) | New: outbound = start date; round-trip return = last day; the request carries both dates; Return flights section shown | PASS (REAL) |
| 11+ public days, daily and city totals in pages of ten (GEN-05) | Existing release check "GEN-05 long itinerary paging passed" (60 days, six ten-row pages; rerun in the full suite) | PASS (REAL, synthetic FX) |
| Continuous filmstrip interpretation (GEN-05) | Not redesigned; owner issue #88 | Flagged to Ziad |

### 4. Bonuses (ITN-27, ITN-28, BON-02)

| Item | Evidence | Status |
|---|---|---|
| Link legitimate confirmed bookings in the browser (ITN-27) | No genuine confirmed test bookings: #85 reports no Stripe test keys | BLOCKED |
| Linking, budget once, cancellation/refund effects (ITN-27) | Backend: "ITN-27: the owner links own Confirmed bookings to a day; each feeds the budget once…"; "a cancelled booking retains its cost until refunded…" | PASS (SIMULATED bookings, backend) |
| Owner PDF download and accented Latin text (ITN-28) | New: Download itinerary PDF saves `itinerary-<id>.pdf`; starts with `%PDF-`; extracted text contains "Café Cairo" | PASS (REAL) |
| Arabic rendering in the PDF (ITN-28) | The title also held `–`, Arabic and `✓` and the download succeeded, so the font accepted those characters (unsupported glyphs answer 400). Correct Arabic shaping and display were not independently verified | NOT RUN |
| Foreign download refused (ITN-28) | New: another traveller → 404 | PASS (REAL) |
| Save, list and remove a public itinerary favourite (BON-02) | New: Save to favourites → "Saved."; listed under Saved places & plans; removed; API total 0 | PASS (REAL) |

### 5. Own-domain quality checks

| Item | Evidence | Status |
|---|---|---|
| Invalid input and retained values | Create form and public search range above | PASS (REAL) |
| Destructive confirmation, unconfirmed submission blocked | Dialog-based deletions: itinerary, day, activity, transport cost | PASS (REAL) |
| Destructive confirmation, inline removals | Image and budget entry removed with the tick; unconfirmed submission not tested | PASS (REAL, confirmed path only) |
| Empty and error states | Activities, expenses, transport, favourites, search empty states; private public page error | PASS (REAL) |
| Loading states | Shown briefly; not asserted | NOT RUN |
| Keyboard and focus | New: Escape closes a clean activity editor and returns focus to its trigger; inspector heading receives focus | PASS (REAL) |
| Phone (375 px) and tablet (768 px) | New: public list, My itineraries, studio and public page have no horizontal page scroll | PASS (REAL) |
| Mobile navigation menus and visual consistency | Manual walkthrough | NOT RUN |

## Out-of-scope note

- The first local `npm run test:browser` on the unchanged release failed in the existing check "itinerary and review moderation use current owning-domain operations": after opening a hotel review by ID, the "Review evidence" heading did not appear within 30 s (page HTTP 200). The same check passed on the next full run and in CI run 48720995056 on `bb2d0d2`. It is recorded as a one-off local timeout in Community/Hotels moderation, not a reproducible defect. No itinerary defect was found.

## Follow-ups

- ITN-27 genuine booking walkthrough: needs confirmed test bookings from #85 (Stripe test keys from Ziad).
- ITN-18 live provider and browser cached-rate label: needs an authorized FX key and a staged outage.
- GEN-05 filmstrip: course interpretation remains with Ziad (#88).
