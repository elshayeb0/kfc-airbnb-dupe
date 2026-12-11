# M2 QA #86: shared systems (notifications, media, audit, reference data)

Acceptance report for issue #86. Results are per requirement: **PASS**, **FAIL**, **BLOCKED** or **NOT VERIFIED**. A result is PASS only if a test or walkthrough was actually run and its output checked. Evidence is marked **genuine** when it comes from real application behaviour against a throwaway database, and **SIMULATED** when a provider or response was replaced (for example a forced HTTP 500 or a recording notification port).

## Summary

| Requirement | Result | Main evidence |
|---|---|---|
| GEN-01 in-app notifications | **PASS** (navigation unread count added, F-1) | New API tests 1, 6, 7; walkthrough W1–W6, W9; browser suite; baseline suite |
| GEN-05 pagination (10 / 11) | **PASS** | New API tests 1, 4; walkthrough W2, W3, W10 |
| GEN-08 media rules | **PASS** | New API tests 2, 3; baseline media suites |
| ITN-12 activity images | **PASS** | New API test 3; baseline |
| BLG-10 post images | **PASS** (baseline evidence only) | Baseline media suites; browser suite |
| GEN-07 audit log | **PASS** (readable reason fixed, F-4) | New API test 4; walkthrough W10–W15; browser suite; baseline |
| GEN-12 reference data, committed snapshot | **PASS** | New API test 5 (reads every page) |
| GEN-12 reference data, shared Atlas | **NOT VERIFIED** | Out of bounds for this QA (see Blockers) |
| GEN-01-B email copy | Queue **PASS**; verification and reset delivery **PASS on 28 November evidence**; notification and invitation delivery **NOT VERIFIED** | Baseline queue tests; recorded Ethereal check (see GEN-01-B) |
| Booking confirmation and refund with a genuine Stripe payment | **BLOCKED** | No approved test-mode provider run (same as #85) |
| ACC-10, GEN-02, GEN-03, GEN-04, GEN-14 to GEN-17 (frontend) | See [Frontend requirement IDs](#frontend-requirement-ids) | Walkthrough; `npm run test:browser` |
| ACC-11 booking and itinerary access | Not tested here; owned by #81/#82/#83 | Related evidence only |

No FAIL is open. Ziad's review of the first version of this report asked for F-1 to F-4 to be fixed; they are fixed on this branch and covered by tests (see [Review fixes](#review-fixes-f-1-to-f-4)).

## Tested revision and environment

- **Application under test:** `develop` at `53ecac14fd5ccbe75dd4cc8c06f64aa55ee6c7ae` ("docs: reconcile Aero integrated release status"), plus this branch's review fixes. `53ecac1` was the tip of `develop` when the branch was created.
- **Issue baseline:** `bb2d0d20a058ba2bdbf7130c0ad18cf80bee1dc2` (merge of PR #79). `git merge-base --is-ancestor` confirms it is an ancestor of `53ecac1`. Exactly one commit separates them, and it changes only documentation and text files (`*.md`, `AI_PROMPTS.txt` and two documentation JSON files), not application code.
- **Branch:** `docs/m2-issue-86-shared-systems`, created from that revision. The first commits add tests and this report only. The review-fix commits change the notification wording, the navigation, the admin audit view and the tests listed under [Review fixes](#review-fixes-f-1-to-f-4); no schema, dependency or stored data changed.
- **Test commits on the branch:**

| Commit | Content |
|---|---|
| `f5e28ed` | test(GEN-05): 10/11 notification paging and unread count after mark-read |
| `f15812a` | test(GEN-08): hotel five-image limit and moderator-scoped removal |
| `c631e86` | test(ITN-12): activity five-image limit and owner-only image changes |
| `3e98aa4` | test(GEN-07): suspension audit scope, filters and 10/11 paging |
| `a405db5` | test(GEN-12): seeded reference relationships; orphan airports and attractions rejected |
| `adf11b7` | test(GEN-01): traveller flight cancellation notifies the owner once |
| `1a94b42` | test(GEN-01): airline deactivation notifies affected travellers and moderators once |

- **Machine:** Windows 11, Node 24.22.2 and npm 11.21.2. `node tools/check-environment.mjs` reported "Runtime versions match committed pins" before every run.
- **Database:** every run used a throwaway in-memory MongoDB 8.0.38 replica set (`mongodb-memory-server`, database names `giu_airbnb_test_<random>`). The shared development Atlas database and production were not accessed. No shared seed, migration or cleanup was run.
- **Browser:** Playwright 1.65.0 with Chromium, against `next dev` (Next.js 16.4.6) and an API process started outside the repository folder, so `apps/api/.env` was not loaded.
- **Data:** synthetic users, providers, flights and bookings only. No real money, no SMTP and no Stripe calls.
- **Run date:** 2026-12-11.

## Commands and overall results

| Command (from repository root unless noted) | Revision | Result |
|---|---|---|
| `node tools/check-environment.mjs` | each run | Versions match pins |
| `npm ci` | `53ecac1` | Completed |
| `npm test` (baseline) | `53ecac1` | 796 tests, 796 pass, 0 fail, 0 skipped (about 14.3 min) |
| `npm test` (branch, with the 7 new tests) | `1a94b42` | 803 tests, 803 pass, 0 fail, 0 cancelled, 0 skipped (about 13.6 min) |
| `npm test` (branch, with the review fixes) | review fixes | 803 tests, 803 pass, 0 fail, 0 cancelled, 0 skipped (about 13.4 min) |
| `npm run test:browser` | review fixes | Exit 0: every checkpoint passed, including the three new ones (GEN-01 navigation unread count, GEN-02 audit filter validation, GEN-07 audit wording) |
| `npm run check:boundaries`, `typecheck`, `lint`, `build`, `check:config` | review fixes | Each exit 0 |
| `node tools/test-browser-shared-systems.mjs <output-directory>` (walkthrough) | review fixes | Run 5: 21 PASS, 1 OBSERVED, exit 0 |
| `node tools/check-project-plan.mjs`, `node tools/check-repository-hygiene.mjs` | review fixes | Both `"status": "passed"` |

Full CI on the PR is the final check.

## New regression tests

Each test was run on its own and passed. Each was also checked for **sensitivity**: an unsaved copy with one deliberately wrong expectation was run, and it failed as expected, so the test can detect the regression it targets.

| # | File and test | Verifies | Run | Sensitivity check |
|---|---|---|---|---|
| 1 | `apps/api/test/notifications-http.test.mjs`: "GEN-05/GEN-01 exactly 10 notifications fit one page; the 11th opens page 2, and mark-read persists and lowers the unread count by one" | 10 notices: total 10, page 2 empty. 11: page 1 has 10 newest-first, page 2 has only the oldest. Unread count 11 → 10, unchanged on a repeated mark-read; `readAt` persists and other notices stay unread. | file 6/6 pass | Expected unread changed to 11: 1 fail |
| 2 | `apps/api/test/media-routes-http.test.mjs`: "GEN-08/GEN-13 a hotel takes five images, rejects the sixth, frees a slot on removal, and refuses other moderators" | 5 uploads → 201; the 6th → 409 `IMAGE_LIMIT_REACHED`, count stays 5. Another hotel's moderator → 403 `PROVIDER_FORBIDDEN` on upload and removal, and the image is still served byte-identical. Owner removal → 204, count 4, URL 404; a new upload → 201, count 5. | file 7/7 pass | 6th upload expected 201: 1 fail |
| 3 | `apps/api/test/itineraries-public.test.mjs`: "ITN-12/GEN-08 an activity takes five images, rejects the sixth, and only its owner can attach or remove" | Same limit on an activity. A non-owner reader → 403 `MEDIA_FORBIDDEN` on upload and removal. Public images unchanged and in upload order. Removal frees a slot. | file 14/14 pass | 6th upload expected 201: 1 fail |
| 4 | `apps/api/test/account-lifecycle-http.test.mjs`: "GEN-07/GEN-05 administrator suspensions are audited once each, scoped by filters and paged ten at a time" | 11 suspensions plus one repeat give exactly 11 records: page 1 has 10, page 2 has the oldest, page 3 is empty. Each record has action, actor, `User` target, reason and a correlation ID, with no extra fields. Filters `targetKind=Airline` and `action=AccountReactivated` each return 0. | file 9/9 pass | Expected total 12: 1 fail |
| 5 | `apps/api/test/reference.test.mjs`: "GEN-12 every seeded reference record links to existing records and every city can host a hotel", plus two invalid-snapshot cases | Reads **every page** of each reference list until the reported total, and checks no record repeats. Every city links to a country; every airport to a city in the same country, with a time zone; every attraction to a city. Every country has a currency and at least one city, and the currency set equals the countries' currencies. All 8 cities can host a hotel. An airport or attraction pointing to a missing city is rejected before any write (0 collections created). | file 4/4 pass | FRA airport removed from a copy: 1 fail. Paging: with an unsaved page size of 3, the new helper passes and the earlier one-page check fails (3 read, 8 expected). |
| 6 | `apps/api/test/flights-service-http.test.mjs`: "FLT-26/GEN-01 a traveller cancellation notifies the owner once, in the cancelling transaction" | A traveller cancels a Confirmed flight booking. A second request with a **different** `Idempotency-Key` takes the already-cancelled path. Exactly one cancellation notice goes to the owner, written in the same transaction. | file 19/19 pass | Notice kind filter changed: 1 fail |
| 7 | `apps/api/test/account-lifecycle-http.test.mjs`: "GEN-01/ACC-15 airline deactivation notifies its affected travellers and moderators once, and nobody else" | The traveller with a live hold and the airline's moderator each get one `ProviderStatusChange` notice (status and reason). A bystander traveller gets none. Repeating the deactivation adds nothing. The holder's inbox shows exactly one provider notice, worded "The airline associated with this notification has been deactivated. Reason: …". | file 10/10 pass | Old wording expected: 1 fail |

Test 6 uses a recording notification port, so the recipient, kind and transaction are genuine but the notice store is **SIMULATED**. Test 7 uses the real notification store end to end. With the reference snapshot's 8 records per list and the default page size, test 5 still reads one page in CI; the page-size-3 run above shows the helper follows further pages.

## Review fixes (F-1 to F-4)

Ziad reviewed the first version of this report and asked for these fixes. Each is limited to display or wording: no schema, stored record, administrator-entered reason, dependency or recipient rule changed.

| ID | Fix | Files | Tests |
|---|---|---|---|
| F-1 | The "Updates" navigation link shows the unread count as a badge, on desktop and in the phone menu. It reuses `GET /notifications/unread-count`, refreshes on navigation and when the inbox marks a notice as read, and its accessible name is "Updates, N unread". When the count is 0 or cannot be read, no badge is shown (the inbox page reports read failures). | `apps/web/src/components/traveler-links.tsx`, `apps/web/src/features/notifications/inbox.tsx`, `apps/web/src/app/globals.css` | Browser suite "GEN-01 navigation unread count passed" (2 → 1 after mark-read, phone menu at 390 px); walkthrough W9, W19 |
| F-2 | Provider status notices use neutral wording: "The airline associated with this notification has been deactivated. Reason: …" ("hotel" for hotels; "suspended" and "reactivated" for the other statuses). The email subject is "Provider status update". Recipients and duplicate prevention are unchanged. | `apps/api/src/modules/shared/notification-view.ts`, `notification.service.ts`, `email-feature.ts` | New test 7; `notification-email-http` (subject and hotel wording in the queued email). `notifications-http`, `notification-email-http` and `account-lifecycle-http` together: 21/21 pass |
| F-3 | An invalid actor ID in the audit filter shows an inline message, "Enter a 24-character actor ID using only the digits 0-9 and the letters a-f.", with `aria-invalid` and `role=alert`, through the existing `ValidatedInput` and validation feedback. The typed value is kept and no audit request is sent until it is valid. | `apps/web/src/features/administration/operations.tsx` | Browser suite "GEN-02 audit filter validation passed"; walkthrough W15 |
| F-4 | When an audit record's reason equals its action code (for example `AccountCreated`), the admin page shows it readably ("Account Created"). Stored records and the API response are unchanged; reasons typed by an administrator are shown as written. | `apps/web/src/features/administration/operations.tsx` | Browser suite "GEN-07 audit wording passed"; walkthrough audit-readable-reason |

Notices already stored re-render with the new F-2 wording, because the text is built when the notice is read. Emails already queued before the change keep the text they were queued with.

### F-5: isolate external integrations in the browser scripts

Ziad's final review asked for preventive hardening; it is not evidence that any external service was reached. Both browser scripts (`tools/test-browser.mjs` and `tools/test-browser-shared-systems.mjs`) built the isolated API environment from the inherited `process.env`, so provider settings exported in a developer's terminal could have enabled external integrations during isolated runs.

- **Fix:** `apps/api/test/helpers.mjs` exports `isolatedProviderEnvironment` (`BONUS_IDENTITY_ENABLED=false`; `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` and `FX_RATES_API_KEY` empty). Both scripts spread it after `process.env` and `testEnvironment(database)`. `testEnvironment` and every test that configures provider substitutes are unchanged; no browser script configured any of these four settings.
- **Verification with dummy inherited settings (no real credentials, no external contact):** with `BONUS_IDENTITY_ENABLED=true`, `STRIPE_SECRET_KEY=sk_test_dummy123`, `STRIPE_WEBHOOK_SECRET=whsec_dummy123` and `FX_RATES_API_KEY=dummyfxkey12345` inherited, the API's own `readConfig` gave identity on, Stripe key, webhook secret and FX key all set without the override (and a configuration error when identity alone was inherited), and identity off with all three keys unset with it. `npm run test:browser` with those dummy settings exported: exit 0. The walkthrough with the same settings: 21 PASS, 1 OBSERVED, exit 0.

## Requirement-by-requirement results

### GEN-01: in-app notifications (unread count, list, mark as read)

**PASS.** The unread count (in the navigation and on the inbox page), the list and mark-as-read work end to end in the browser and over HTTP.

| Event | Result | Evidence |
|---|---|---|
| Booking confirmation | PASS (simulated payment) | Baseline: `hotel-settlement-http` "HTL-17 confirmation … writes one notification" and "a failing notification rolls the whole confirmation back"; `flights-schedule-http` "PAY-01/GEN-01 … a paid hold is not confirmed: the whole confirmation rolls back". The payment is a signed test event, not a genuine Stripe payment. |
| Cancellation | PASS | New test 6 (traveller flight). Baseline: `flights-service-http` FLT-06 (provider cancellation with notice) and `account-lifecycle-http` "HTL-21/PAY-03/GEN-01". |
| Refund | PASS (simulated provider) | Baseline: `notifications-http` refund-notice rendering; `financial-foundation` "every Payments refund reason … can be stored as a refund notification"; `payment-settlement` PAY-03 tests (bounded retries, one notice per outcome, idempotent refunds). |
| Flight schedule change | PASS | Baseline: `flights-settlement-http` "FLT-05/GEN-01 a time change notifies each Confirmed traveler once, in the same transaction as the edit"; `flights-schedule-http` FLT-05 tests. |
| Account suspension | PASS, genuine | Walkthrough W2: ten real administrator suspend and reactivate actions produced ten `AccountStatusChanged` items in the traveller's inbox. |
| Provider suspension | PASS, genuine | New test 7. Walkthrough W3: a real airline deactivation produced the traveller's 11th notice, in the neutral wording (F-2). |
| Recipient scope | PASS | New test 7 (a bystander gets nothing). Baseline: `notifications-http` "notifications are recipient-only: no session is 401, another recipient sees nothing and gets 404". |
| No duplicate notices | PASS | New tests 4, 6 and 7 (repeats add nothing). Baseline: `notification-writer` "a replay returns the same id". |
| No duplicate provider transactions | PASS (simulated provider) | Baseline: `payment-settlement` "PAY-03 cancellation refunds … are idempotent"; `hotel-settlement-http` "HTL-21 … hands a positive refund to Payments and replays by key". |
| Unread badge in the navigation | PASS | F-1 fix. Browser suite "GEN-01 navigation unread count passed"; walkthrough W9 and W19. |

### GEN-05: pagination, 10 per page

**PASS** for the lists in scope. Inbox: new test 1, walkthrough W2 (exactly 10, no pager) and W3 (11 → two pages). Audit log: new test 4 and walkthrough W10 (11+ records → "Page 1 of 2"). The browser suite also covers comments, itineraries, reports and tiers (`GEN-05 … passed` lines).

### GEN-08, ITN-12, BLG-10: media

**PASS.**

| Rule | Evidence |
|---|---|
| JPG and PNG accepted; up to 5 MB accepted; over 5 MB rejected | Baseline `media-validation`: "accepts a valid image exactly at the 5 MB limit", "rejects files larger than 5 MB" |
| Wrong types and false images rejected | Baseline `media-validation`: unsupported MIME type, MIME not matching the bytes, no image signature, corrupted JPEG. Browser suite: "GEN-02 community image validation passed: actual unsupported image rejection and recovery". |
| 5 per hotel | New test 2 |
| 5 per activity (ITN-12) | New test 3 |
| 5 per post (BLG-10), including two simultaneous uploads | Baseline `media-storage-http`: concurrent 6th upload gives `[201, 409]` and 5 stored |
| 1 logo per airline | Baseline `media-routes-http` "GEN-13 airline logo: one logo only (409 IMAGE_LIMIT_REACHED)" |
| Removal | New tests 2 and 3. Baseline `media-service` "post author can attach and remove images". |
| Authorization | New tests 2 and 3. Baseline `media-service`: another user cannot change post images; drafts and hidden posts are not readable. |
| Served by URL, bytes unchanged | Baseline `media-http` and `media-storage-http`. New test 2 compares bytes after a refused change. |

### GEN-07: audit log of administrator actions

**PASS.**

- **Suspensions:** new test 4; walkthrough W10–W15 (real actions shown in the admin audit view, filtered by action and target type, empty state, invalid date range, invalid actor ID).
- **Deletions:** baseline `community-moderation` and `hotel-reservations-http` assert `ContentDeleted` and `ContentHidden` records.
- **Access and transactions:** baseline `accounts` "GEN-07 audit reads reject other roles …" and "commits and rolls back with the caller transaction".
- **Readable reasons:** F-4 fix; browser suite "GEN-07 audit wording passed".

### GEN-12: reference data

**PASS for the committed reference snapshot** (new test 5, which reads every page). It has 8 countries, 8 cities, 8 airports, 8 attractions and 7 currencies; France and Germany share EUR. Every relationship resolves, and nothing inconsistent needs reporting.

**NOT VERIFIED for the shared Atlas database.** It was deliberately not accessed. Ziad should run a read-only count of the reference collections on Atlas and compare it with the snapshot.

### GEN-01-B: email copy of notifications (bonus)

- **Queue behaviour: PASS (baseline).** `notification-email-http` (5 tests) and `identity-http` GEN-01-B tests: one email per notification kind; replays add nothing; a rolled-back change leaves no email; bounded retries keep one Message-ID; deactivated recipients are skipped; disabled mode queues nothing. The provider-status copy now has the subject "Provider status update" and the neutral wording (F-2).
- **Verification and password-reset delivery: genuinely verified on 28 November.** `docs/CURRENT_STATUS.md` records that SMTP verification and reset mail was delivered through a disposable Ethereal inbox in the 28 November evidence. Its source entry in `AI_PROMPTS.txt` (ACC-02, ACC-07 and GEN-01-B, issue #24) states that a live check against a disposable Ethereal inbox delivered the verification and reset emails, verified the address and reset the password. The route is the documented check `apps/api/test/live/identity-ethereal-check.mjs` (`docs/BACKEND.md`, "Email outbox (GEN-01-B)"). `docs/CURRENT_STATUS.md` notes this is not an exact-`bb2d0d2` provider acceptance.
- **Notification copy and moderator-invitation delivery: NOT VERIFIED.** No live check covers them, and this QA pass sent no email (no SMTP operation was approved).
- **Follow-up:** agree with Ziad how to verify notification copies and invitations against a disposable test inbox.

## Frontend checks

Walkthrough run 5 (`tools/test-browser-shared-systems.mjs`) used real API data unless marked SIMULATED.

| ID | Check | Result | Expected vs actual |
|---|---|---|---|
| W1 | Inbox empty state | PASS | New traveller: "Your inbox is empty." and "0 unread", as expected. |
| W2 | Exactly 10 notices | PASS | One page, no pager, "10 unread", as expected. |
| W3 | 10 / 11 paging and provider wording | PASS | Page 1 has 10 newest-first; page 2 has only the oldest. Next moves focus to the results and is disabled on the last page. The airline deactivation reads "The airline associated with this notification has been deactivated. Reason: Walkthrough provider check". |
| W4 | Mark as read, keyboard | PASS | Enter on "Mark as read": count 11 → 10, focus moves to the message, and "Read" persists after reload. |
| W5 | Error state | PASS (SIMULATED 500) | Alert "Synthetic failure" with "Retry loading"; retrying recovers the list. |
| W6 | Loading state | PASS (SIMULATED 1.5 s delay) | "Loading…" shows until the list arrives. |
| W7 | Guest return after login | PASS | A guest opening `/notifications` is asked to sign in and returns to `/notifications`. The browser suite covers the same for itineraries (ACC-10). |
| W8 | Role access | PASS | A traveller opening `/admin` sees "Administrators only". |
| W9 | Unread count in navigation | PASS | The link reads "Updates, 11 unread", then "Updates, 10 unread" after mark-as-read without a reload; the badge shows 10. |
| W10 | Audit view populated and paged | PASS | 10 rows, "Page 1 of 2", page 2 reachable. The moderator-creation record reads "Account Created", never "AccountCreated". |
| W11 | Filter by action | PASS | Action = AccountSuspended shows exactly the 5 real suspensions. |
| W12 | Filter by target type | PASS | Action = ProviderStatusChanged and Target type = Airline shows the one airline deactivation with its reason. |
| W13 | Empty filter result | PASS | "No audit records match these filters." |
| W14 | Invalid input, values kept | PASS | A reversed date range shows "The end date cannot be before the start date." and keeps the typed dates. |
| W15 | Invalid actor ID | PASS | Inline message "Enter a 24-character actor ID using only the digits 0-9 and the letters a-f." with `aria-invalid=true` and `role=alert`; the typed value is kept. |
| W16–W18 | Layout at 1440, 768 and 390 px | PASS | No horizontal overflow on the inbox or audit view; filters reflow and long IDs wrap inside the card. |
| W19 | Phone menu, keyboard | PASS | At 390 px the menu opens from the keyboard (`aria-expanded=true`) and shows "Updates, 10 unread". |
| W20 | Phone menu, Escape | OBSERVED | After Escape, the toggle reports `aria-expanded=false`, as expected. |

From the browser suite (`npm run test:browser`, which CI runs):

- **Navigation unread count:** "GEN-01 navigation unread count passed" (F-1).
- **Audit filter validation:** "GEN-02 audit filter validation passed" (F-3), including that an invalid actor ID sends no audit request.
- **Audit wording:** "GEN-07 audit wording passed" (F-4).
- **Destructive confirmation:** "My stories shows the draft, and deleting needs a confirmation" and "story and moderation confirmations move focus in and back out". It does not apply to the inbox or audit view, which have no destructive actions.
- **Invalid input with values kept:** registration, profile, password, hotel, airline, administrator, flight and planner forms ("GEN-02 … validation passed" lines).
- **Keyboard and focus:** skip link, liking and reporting, comment editing, and confirmations.
- **Layout:** hotel pages at 1440, 768 and 390 px; feed and moderation at tablet and phone widths.

**Visual consistency: PASS (by inspection).** The screenshots use the existing Aero header, buttons, cards and type scale with no unstyled elements; the unread badge uses the existing Aero colour tokens. The round "N" badge is the Next.js development indicator, not part of the application.

**Screenshots** (walkthrough run 5, in [`m2-issue-86/`](m2-issue-86/)). They contain only synthetic data: walkthrough text and generated IDs, with no email addresses, credentials or tokens.

| Page | 1440 px | 768 px | 390 px |
|---|---|---|---|
| Inbox, page 1 of 2, after one mark-as-read ("10 unread", navigation badge 10) | [inbox-1440.png](m2-issue-86/inbox-1440.png) | [inbox-768.png](m2-issue-86/inbox-768.png) | [inbox-390.png](m2-issue-86/inbox-390.png) |
| Admin audit log, filters cleared, page 1 of 2 | [admin-audit-1440.png](m2-issue-86/admin-audit-1440.png) | [admin-audit-768.png](m2-issue-86/admin-audit-768.png) | [admin-audit-390.png](m2-issue-86/admin-audit-390.png) |
| Phone menu opened from the keyboard, "Updates" with badge 10 | | | [menu-open-390.png](m2-issue-86/menu-open-390.png) |

## Frontend requirement IDs

The issue lists these IDs for checks in this domain (the inbox, the admin audit view and shared navigation). Results apply to those pages only. Rows marked "by inspection" are judgements from the screenshots, not automated assertions.

| ID | Requirement (short) | Evidence | Result |
|---|---|---|---|
| ACC-10 | A guest attempting a restricted action is sent to log in and returned | W7 (return to the inbox); browser suite ACC-10 (return to a public itinerary) | **PASS within scope.** `docs/RELEASE_HANDOFF.md` lists "ACC-10 all restricted-action destinations" as partial; the booking, review and post returns belong to #81, #82 and #84. |
| ACC-11 | Bookings and private itineraries are owner-only; others get 403/404 | Not tested here. Related: notifications are recipient-only (401/404) and media changes are owner-only (403); see new tests 2, 3 and 7. | **Not tested here.** Owned by #81, #82 and #83. |
| GEN-02 | Field-level validation messages on all forms | W14 (date range), W15 (actor ID); browser suite "GEN-02 … validation passed" lines, including the audit filter | **PASS within the tested forms.** Only the audit filter form and the forms named in the browser suite's GEN-02 lines were tested, not every form in the application. |
| GEN-03 | Confirmation before destructive actions | Browser suite: story deletion and moderation confirmations; existing API tests require explicit confirmation | **PASS (existing evidence).** The inbox and audit view have no destructive actions. |
| GEN-04 | Friendly empty states | W1 "Your inbox is empty."; W13 "No audit records match these filters." | **PASS** |
| GEN-14 | Clear structure and navigation; returning or cancelling without losing data | W3 (paging), W9 (navigation count), W16–W19 (navigation and phone menu at three widths) | **PASS for navigation and paging only:** the inbox and audit view at three widths and the phone menu. Going back or cancelling without losing unrelated data was not tested here. |
| GEN-15 | Intuitive interface, clear labels, few steps | Labelled filters; one-step mark-as-read (W4) | **PASS by inspection** |
| GEN-16 | Loading, success and error feedback; responsive; understandable errors and recovery | W4 (success), W5 (error and Retry, SIMULATED), W6 (loading, SIMULATED), W14 and W15 (error messages), W16–W18 (responsive) | **PASS** (error and loading SIMULATED) |
| GEN-17 | Consistent palette, type, spacing and components | Screenshots at 1440, 768 and 390 px using the existing Aero components | **PASS by inspection** |

## Coordination still needed

| With | Item |
|---|---|
| #81 Flights, #82 Hotels | Link their booking confirmation, cancellation and schedule-change notification evidence; ACC-10 booking and review return; ACC-11 booking access |
| #85 Payments | Genuine Stripe confirmation and refund evidence (BLOCKED here and there) |
| #83 Journey Studio, #84 Community | Domain-specific media checks (activity and post images); ACC-10 post return; ACC-11 private itineraries |
| Ziad | Read-only check of the shared Atlas reference data. How to verify notification-copy and invitation email delivery. |

## Blockers and items not verified

- **Genuine Stripe payment and refund:** BLOCKED. There was no approved test-mode provider run; confirmation and refund evidence uses signed test events and stand-in providers (same status as #85).
- **GEN-01-B notification-copy and invitation delivery:** NOT VERIFIED. Verification and reset delivery rests on the 28 November Ethereal evidence; no live check covers notification copies or invitations.
- **Shared Atlas reference data:** NOT VERIFIED; needs a read-only count by Ziad.

## Reproducing

```sh
node tools/check-environment.mjs
npm ci
npm test                       # whole API suite, throwaway databases
npm run test:browser           # browser suite, throwaway database (run by CI)
cd apps/api && npm run build && node --test --test-concurrency=1 test/notifications-http.test.mjs
```

The QA walkthrough is a committed Playwright script, run by hand from the repository root after `npm run build --workspace @giu/api`:

```sh
node tools/test-browser-shared-systems.mjs <output-directory>
```

It uses the same isolation as `tools/test-browser.mjs` (a throwaway database, the API started outside the repository, `next dev`, and `seed-admin.js` against the throwaway database only) and writes screenshots and `results.json` only into the output directory. It is not part of CI.
