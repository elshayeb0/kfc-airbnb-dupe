# Milestone 2 acceptance: issue #82 (Hotels)

Part of #23. Requirement IDs: HTL-01 to HTL-06, HTL-08 to HTL-12, HTL-15 to HTL-18, HTL-20 to HTL-24, HTL-26 (bonus), GEN-11 (context: ACC-10, ACC-11, GEN-02 to GEN-05, GEN-14 to GEN-17). HTL-07, HTL-13, HTL-14 and HTL-19 have no record in `docs/requirements/requirements.json`, so they are not claimed here.

Related issue: #82

## Scope and evidence labels

- **Evidence revisions:** application baseline `b19d78e51493e4603923baddf949e933763df823` (merge of PR #92; `bb2d0d2` is an ancestor). Initial submitted QA evidence: `870450b8722c4c2576d2aa75c6f0affd70433e79`. Revised walkthrough: `da464c626f1b1bad118bf26f1448cb6646127e42`; revised report and screenshots: `6bff22de986f26ef204072ad88c44e20e3a7835f`. Runs were reported against the branch working tree, not independently reproduced from a clean checkout of these SHAs. Subsequent owner documentation reconciliation changes no executable code and makes no new test-run claim.
- **Environment:** Windows 11, Node v24.22.2, npm 11.21.2, Playwright Chromium 1.65.0 (headless), disposable MongoDB replica sets created by the test harness (`giu_airbnb_test_<32 hex>` names), Next.js development server and the built API. No shared Atlas data, no production access, no real payments, no live Stripe or SMTP, no secrets. Provider settings are blanked by `isolatedProviderEnvironment`.
- **REAL** = the real browser drives the real Next.js UI against the real API and database. **SIMULATED** = a stand-in replaces an external provider or a time/payment event (payment confirmation, stay completion and forced 500/delay responses are written or injected by the test). **GENUINE** = a live external provider. Nothing in this report is GENUINE.
- **Status values:** PASS, FAIL, BLOCKED, NOT RUN. BLOCKED is not PASS. "Reported" means a finding is recorded and escalated, not fixed here.
- **Assignee note:** prepared at the course professor's approval while the assignee was unavailable; the original QA commits were authored by the assignee's account. Subsequent documentation reconciliation is by the repository owner, not the assignee.

## What was added

- `apps/api/test/hotel-bookings-http.test.mjs`: "HTL-05/16 a room price change leaves held and confirmed reservations at their accepted price and applies to new holds".
- `apps/api/test/hotel-reservations-http.test.mjs`: "HTL-23/24 reviews list newest first, ten per page, and the average is the mean of the visible ratings".
- `tools/test-browser-hotels.mjs`: standalone hotel walkthrough (`node tools/test-browser-hotels.mjs <output-directory>`, after the API build). It starts its own disposable database, API and web server and records PASS/FAIL/OBSERVED per check with screenshots on failure. A defect already escalated to the owner (H5b, N1b) is recorded as `FAIL (known, escalated)` and does not change the exit code. The review round added checks N1 to N7 (see [Review round](#review-round-remaining-scenarios)). It is not wired into `npm run test:browser`, like the #86 walkthrough.
- `docs/qa/m2-issue-82/*.png`: sanitized screenshots (synthetic users at `example.com`, no cookies or tokens).

Both new API tests were also run against deliberately wrong expectations (accepted price, new price, page-2 content, average); all four copies failed as expected and were deleted.

## Commands and actual results

| Command | Result |
|---|---|
| `node tools/check-environment.mjs` | Runtime versions match committed pins |
| `npm ci` | Exit 0 (only a `core-js` install-script warning); no lockfile change |
| Six hotel API suites at `b19d78e` (before the new tests) | 56 tests, 56 pass |
| The two changed suites with the new tests | 18 tests, 18 pass |
| `node tools/test-browser-hotels.mjs <dir>` (run 6, first submission) | 17 PASS, 0 FAIL, 2 OBSERVED, exit 0 |
| `node tools/test-browser-hotels.mjs <dir>` (run 12, review round) | 29 PASS, 0 unexpected FAIL, 2 FAIL (known, escalated: H5b, N1b), 1 OBSERVED (N5b), exit 0. The phone-menu observation became the explicit check N6c (PASS) |
| `npm run lint --workspace @giu/api`, typecheck (API; web with `API_INTERNAL_URL=http://localhost:4000` because the fresh clone has no `.env.local`) | Exit 0 |
| `npm test` (full API suite, this branch) | 805 tests, 805 pass, 0 fail, 0 cancelled, 0 skipped |
| `npm run test:browser` (this branch, with `API_INTERNAL_URL` set inline) | Exit 0 |
| `npm run check:boundaries`, `npm run lint`, `npm run typecheck`, `node tools/check-project-plan.mjs`, `node tools/check-repository-hygiene.mjs` | All exit 0 (boundaries: 449 source files). `tools/` has no ESLint configuration; `node --check tools/test-browser-hotels.mjs` passed |

Earlier walkthrough runs 1 to 5 failed for script reasons only (a stand-in violated the real collection validator, moderator landing page, hotel availability window too short, collapsed review panel, paged moderator list, a stand-in cancellation with no payment record). None was a product defect except the observation below.

## Checklist results

### 1. Catalog, rooms, policies (HTL-01 to HTL-06, HTL-08 to HTL-10)

| Item | Evidence | Status |
|---|---|---|
| Hotel profile, zone from city, inactive visibility (HTL-01, HTL-02) | API: "HTL-01 administrator creates an unconfigured hotel…", "HTL-01/02 visibility of inactive hotels…", "HTL-02 optional authentication…". Browser H3: the details page shows profile and amenities | PASS (REAL) |
| Policies and check-in/out times (HTL-09, HTL-10) | API: "HTL-09/10 assigned moderator versions the policies…", "HTL-10 accepted refund percentages…". Browser H3: times and cancellation tiers shown | PASS (REAL) |
| Rooms, calendar ranges, reservation protection (HTL-03 to HTL-06) | API: "HTL-03/04/05/06/08 rooms, calendar ranges and the moderator calendar respect reservations", "HTL-05/06 concurrent calendar replacements…", "HTL-05/06/18 a calendar block and real hold cannot both commit…" | PASS (REAL) |
| Duplicate room number refused at its field with values kept; reserved room delete needs the confirmation box and is then refused (HTL-03, HTL-06, GEN-03) | Browser H8 | PASS (REAL) |
| Moderator calendar shows Booked (with reference), Available, Held and Blocked nights (HTL-08) | Browser H7 (the Booked reference is written by a SIMULATED confirmation) | PASS (REAL UI, SIMULATED confirmation) |
| Price change keeps accepted prices on held and confirmed reservations; new holds use the new price (HTL-05, HTL-16) | New API test | PASS (REAL) |

### 2. Search and selection (HTL-11, HTL-12, HTL-15, HTL-16)

| Item | Evidence | Status |
|---|---|---|
| Search, sort, price and rating filters, whole-stay free rooms (HTL-11, HTL-12) | API: "HTL-11/12/15 search counts whole-stay free rooms…", "HTL-12 price is the cheapest room…". Browser H1 | PASS (REAL) |
| No-match and invalid dates (HTL-11, GEN-02, GEN-04) | Browser H2: "No stays match this search."; reversed dates give an error at the field | PASS (REAL) |
| Twelve rooms page 10 then 2, selection kept across pages, keyboard use (HTL-15, GEN-05) | Browser H4 | PASS (REAL) |
| A valid single-room assignment totals nights x price; preview reserves nothing (HTL-16) | Browser H5 (this check no longer claims the over-capacity feedback), API "HTL-16/18 preview reserves nothing…" | PASS (REAL) |
| Over-capacity feedback at the field (GEN-02, HTL-16) | Browser H5b, see [Finding H5b](#finding-h5b) | FAIL (known, escalated; not fixed) |
| Guest is offered sign-in and returns to the same hotel and dates (ACC-10) | Browser H6 (password sign-in) | PASS (REAL) |

### 3. Holds, confirmation, expiry (HTL-17, HTL-18)

| Item | Evidence | Status |
|---|---|---|
| Ten-minute hold, concurrent holds, fresh time per attempt, release of own claims only (HTL-18) | API: "HTL-16/18 preview reserves nothing; the hold claims…", "HTL-18 concurrent overlapping holds…", "HTL-18 expiry releases only…", "HTL-18 every hold transaction attempt uses fresh time…", "HTL-18 expireUnpaidHold…" | PASS (SIMULATED expiry time) |
| Confirmation rechecks deadline and owned claims, one notification, rollback on failure (HTL-17) | API: "HTL-17 confirmation rechecks…", "HTL-17/18 confirmation needs exactly every selected room…", "HTL-17 a failing notification rolls the whole confirmation back" | PASS (SIMULATED payment fact) |
| Genuine payment through Stripe test mode | #85 reports no Stripe test keys; coordinate there | BLOCKED |

### 4. History, cancellation, moderator list (HTL-20 to HTL-22, GEN-11)

| Item | Evidence | Status |
|---|---|---|
| History groups, filters, empty group message (HTL-20, GEN-04) | API "HTL-20/22 owner groups, scoped details…"; browser H9 | PASS (REAL) |
| Cancellation quote uses accepted tier, local days, half-up cents (HTL-21) | API "HTL-21 cancellation quote…" | PASS (REAL) |
| Cancel needs a dialog with refund and a confirmation; Escape keeps the reservation; confirming sets Cancelled; Cancelled group updated (HTL-21, GEN-03, GEN-11) | Browser H10, H10b. The dialog on the Nile Palace stay shows the $200.00 quote. The cancellation itself ran on a Budget Inn stay whose policy quotes $0.00, because a positive refund needs a recorded payment | PASS (REAL UI, SIMULATED confirmation; refund intent only) |
| Positive refund is handed to Payments once and replays by key (HTL-21) | API "HTL-21 cancellation releases the nights once, hands a positive refund to Payments…" with a refund-port stand-in | PASS (SIMULATED refund port) |
| Owning operation requires explicit confirmation for every caller (GEN-03, GEN-11) | API "HTL-21 the owning cancel operation itself requires explicit confirmation…" | PASS (REAL) |
| Moderator list shows guest and status, pages (Page 1 of 2), travellers get no management page (HTL-22, ACC-11) | Browser H11 | PASS (REAL) |
| Genuine refund through Stripe | #85 | BLOCKED |

### 5. Reviews and replies (HTL-23, HTL-24, HTL-26)

| Item | Evidence | Status |
|---|---|---|
| One lifetime review per completed stay, edits and deletes update the rating (HTL-23, HTL-24) | API "HTL-23/24 one lifetime review per completed stay…" | PASS (REAL) |
| Newest first, ten per page, average is the mean of the visible ratings (HTL-24, GEN-05) | New API test: 11 reviews, page 1 holds the ten newest, page 2 the oldest, page 3 empty, mean 40/11, then 3.6 after a delete | PASS (REAL) |
| Review create, edit, delete with confirmation, paging in the browser (HTL-23, HTL-24, GEN-03, GEN-05) | Browser H12 (the completed stays are SIMULATED by past timestamps) | PASS (REAL UI, SIMULATED completion) |
| Assigned moderator replies once, others get no reply control (HTL-26) | API "HTL-26 …" suite (8 tests); browser H13 | PASS (REAL) |

### 6. Shared quality checks

| Item | Evidence | Status |
|---|---|---|
| Error state (GEN-04, GEN-16) | Browser H14: a forced 500 shows its message in an alert | PASS (SIMULATED response) |
| Loading state (GEN-16) | Browser H14: a forced delay shows "Loading…" until results arrive | PASS (SIMULATED delay) |
| Layout at 1440, 768, 390 px, no horizontal overflow for search, details and reservations (GEN-14, GEN-15, GEN-17) | Browser H15; screenshots below | PASS (REAL) |
| Phone menu keyboard behavior | Browser N6c, see [Review round](#review-round-remaining-scenarios) | PASS (REAL) |
| Visual consistency with the Aero tokens | Manual review of the screenshots, see [GEN-17 review](#gen-17-manual-aero-review) | PASS with documented deviations |
| Natural 10-minute hold expiry and real stay completion | Covered by backend tests with past timestamps; no real-time wait was run | NOT RUN |

## Finding H5b

**GEN-02: the over-capacity error is not shown inline.** With 3 adults in a 2-person room on the reservation form, submit is blocked before the application's message "The assigned guests exceed this room's maximum occupancy." can appear. The input state recorded by the walkthrough: value `3`, `rangeOverflow: true`, `aria-invalid` not set, `aria-describedby` not set, `validationMessage` "Value must be less than or equal to 2." The only feedback is the browser's own bubble. Probable cause: native `max` validation on the adults input runs before the form's own validation; not confirmed in code.

- **Impact:** the value is kept and the rule is enforced (the backend rejects it: "HTL-16/18 invalid parties, roles, stale previews and taken nights are rejected with nothing held"), but the inline message and field error semantics expected by GEN-02 are missing.
- **Status:** reported, not fixed here. It is a product-code change in `apps/web/src/features/hotels/`, outside this QA issue. Escalated to Ziad. Run 6 recorded it as OBSERVED; the revised walkthrough (run 12) records it as FAIL (known, escalated). Known failures are excluded from the unexpected-failure exit code, not from the acceptance findings.

## Review round: remaining scenarios

Added after the owner's review. All checks are in `tools/test-browser-hotels.mjs` (run 12, REAL browser against the real API and a disposable database unless noted).

| Assigned scenario | Check and evidence | Status |
|---|---|---|
| HTL-01 / GEN-08 moderator profile and photos | **N1**: the assigned moderator edits name, description and amenities, reloads (persisted), uploads a file that is not an image (refused with an alert at the field, count stays 0/5), uploads five PNGs (the upload form disappears at 5/5), removes four with the confirmation tick (a submit without the tick is blocked by the form). The public page shows the new name, description, an amenity, the photo gallery ("Photo 1 of 5") and a hotel without photos reads "No property photos available." | PASS (REAL) |
| HTL-01 profile round trip | **N1b**: saving the profile form with the amenities field untouched corrupts the amenities, see [Finding N1b](#finding-n1b) | FAIL (known, escalated; not fixed) |
| HTL-05 / HTL-06 room management | **N2**: the moderator edits a room (type), then tries to block a night that has a confirmed reservation (rejected with the overlapping date in an alert) and to deactivate the confirmed room and the pending-hold room (both rejected: "The room has confirmed or pending reservations"); the calendar is unchanged afterwards. On a free room the same UI blocks a night (calendar shows Blocked) and deactivates it (the guest page then lists 11 rooms). The delete safeguard stays in H8 | PASS (REAL) |
| HTL-05 / HTL-16 price preservation in the UI | **N3**: the moderator reprices rooms 101 (confirmed reservation) and 102 (pending hold) from $100 to $300 in the UI. The traveller's reservation details still show "nights at $100.00" for both, and the confirmed reservation explicitly shows $200.00; the pending reservation total is covered by the API regression but was not separately asserted in this browser check; a new search for other dates quotes room 101 at $300.00 per night, $600.00 for the stay, and the preview total is $600.00. The API test remains the backend evidence | PASS (REAL) |
| HTL-09 booking summary | **N4**: "Check-in 14:00 · Check-out 11:00 (Africa/Cairo)" appears in the reservation preview, on the reservation details page and on the checkout page of a pending hold | PASS (REAL) |
| HTL-16 / GEN-02 guest assignment | **N5**: zero adults gives "A reservation needs at least one adult." at the Adults field (`aria-invalid`), values kept; children ages `abc` and `18` give the age message at their field with the typed values kept; two rooms with zero adults in the first and one adult in the second is accepted (the rule is per reservation, not per room). **N5b** (OBSERVED): the script sets a negative adult count and records the input's native validity state and validation message. It does not attempt submission for this case; interception by native `min` validation is a suspected mechanism similar to H5b, not an independently verified submit-path defect | PASS (REAL), N5b OBSERVED |
| GEN-14 / GEN-16 keyboard, focus, dialog, mobile navigation | **N6a**: 35 Tab presses on the search page (at least 10 recorded focus stops required; uniqueness is not asserted), every focused control shows an outline or box shadow. **N6b**: the cancellation dialog takes focus, Tab and Shift+Tab never reach the page behind it (native modal; focus may pass to the browser's own UI), Escape closes it and focus returns to "Review cancellation". **N6c**: at 390 px the menu opens from the keyboard, the first Tab lands in the menu, Escape closes it (`aria-expanded=false`) and focus returns to the toggle. Earlier: H4 keyboard room selection, H10 Escape | PASS (REAL) |
| GEN-17 Aero consistency | **N7** captures the moderator workspace and the reservation preview at 1440, 768 and 390 px (no horizontal overflow); manual review below | PASS with deviations |

### Finding N1b

**HTL-01: the profile form corrupts the amenities when it is saved without editing them.** The amenities textarea is pre-filled with the list joined by a literal backslash and `n` (`apps/web/src/features/hotels/provider.tsx`, `defaultValue={hotel?.amenities.join('\\n')}`), but the submit handler splits the field on a real newline. Saving the form with only the hotel name changed therefore stores "WiFi\nPool\nSpa" as one amenity. Evidence: after the revert save in N1, the textarea shows `WiFi\nPool\nSpa` on one line and the public page lists a single amenity `"WiFi\\nPool\\nSpa"` (screenshot `moderator-1440.png` shows the textarea). The data written by the test is restored afterwards. Reported, not fixed here: it is a product-code change for the owner to schedule.

### GEN-17 manual Aero review

Method: the screenshots in this folder were reviewed by the report's author, assisted by an AI model that viewed them, at 1440, 768 and 390 px for hotel search, hotel details, the reservation preview, the reservation history and the moderator workspace. This is a visual inspection of full-page captures, not a pixel comparison with the design source. The shared tokens, the glass navigation bar, gradient background, rounded white panels, serif display headings, blue links and pill buttons are used consistently across these screens, and the layouts reflow without horizontal overflow (also asserted by H15 and N7). Deviations, documented and not redesigned:

1. **"Report review" renders as a dark-blue pill with white underlined text and no padding**, so the label looks clipped, on every guest review (hotel details, all widths). It differs from the other secondary buttons.
2. **The moderator calendar and "Manage room" panel identify rooms by their 24-character database id**, not by room number. The id wraps over several lines at 390 px.
3. **The amenities textarea shows `WiFi\nPool\nSpa` on one line** (N1b).
4. **Two capture artifacts, not defects:** the "Skip to content" link appears in the middle of the full-page captures because keyboard focus was on it when the page was captured, and the photo preview in the moderator workspace is stretched to the panel width because the test photo is a 1x1 PNG. A real photo was not reviewed.

## Screenshots

Sanitized, synthetic data. Search results, hotel details and the traveller's reservations at three widths, plus the open phone menu.

| | 1440 px | 768 px | 390 px |
|---|---|---|---|
| Search | ![Search 1440](m2-issue-82/search-1440.png) | ![Search 768](m2-issue-82/search-768.png) | ![Search 390](m2-issue-82/search-390.png) |
| Hotel details | ![Hotel 1440](m2-issue-82/hotel-1440.png) | ![Hotel 768](m2-issue-82/hotel-768.png) | ![Hotel 390](m2-issue-82/hotel-390.png) |
| Reservations | ![Reservations 1440](m2-issue-82/reservations-1440.png) | ![Reservations 768](m2-issue-82/reservations-768.png) | ![Reservations 390](m2-issue-82/reservations-390.png) |

Moderator workspace (profile and photos open, room editor open) and the reservation preview:

| | 1440 px | 768 px | 390 px |
|---|---|---|---|
| Moderator | ![Moderator 1440](m2-issue-82/moderator-1440.png) | ![Moderator 768](m2-issue-82/moderator-768.png) | ![Moderator 390](m2-issue-82/moderator-390.png) |
| Preview | ![Preview 1440](m2-issue-82/preview-1440.png) | ![Preview 768](m2-issue-82/preview-768.png) | ![Preview 390](m2-issue-82/preview-390.png) |

Phone menu open: ![Menu open 390](m2-issue-82/menu-open-390.png)

## Owner remediation — implementation pending verification

After the recorded run 12, the owner authorized targeted product corrections on this branch: HTL-01 uses actual newline delimiters when pre-filling amenities; the hotel guest-assignment form opts into application-managed validation (including empty, negative, fractional and over-capacity adult counts); HTL-08 calendar responses include `roomNumber` alongside the unchanged internal `roomId`, and the moderator calendar/editor render the room number; the Review report trigger uses the existing compact secondary Aero Button. The calendar response DTO, closed JSON contract and frontend type are updated together. No database schema, booking/inventory rule, dependency or authorization change.

The dedicated walkthrough now asserts H5b, N1b and N5b as ordinary failures if the expected behavior is absent; calendar labels and report-button appearance/focus are also checked. Historical results and screenshots above describe the pre-remediation revision, not the corrected application. New runtime and visual acceptance have not been executed by the owner through the GitHub connector; do not promote these findings to PASS until the new checks run. Genuine Stripe and natural lifecycle acceptance remain separate.

## Follow-ups

- Real Stripe payment, refund and webhook evidence for hotel reservations: needs Stripe test keys from Ziad (#85). BLOCKED here.
- H5b (GEN-02 inline over-capacity message), N1b (amenities corrupted by an unchanged profile save), N5b (negative-count native validity observation; verify actual submit behavior), and the visual deviations above: decision and fixes belong to Ziad.
- Natural hold expiry and stay completion in real time: not run; simulated by timestamps.
