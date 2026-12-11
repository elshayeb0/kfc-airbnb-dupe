# Milestone 2 acceptance: issue #84 (Community publishing, interactions and moderation)

Part of #23. Requirement IDs: BLG-01, BLG-02, BLG-03, BLG-04, BLG-05, BLG-06, BLG-07, BLG-08, BLG-09, BLG-10, BLG-12, BLG-13, GEN-09, GEN-10, ACC-10, ACC-11 (context: GEN-02, GEN-04, GEN-05, GEN-14).

## Scope and evidence labels

- **Tested release SHA:** `1b8b684` (`develop`, 11 Dec 2026). The issue baseline `bb2d0d2` is an ancestor.
- **Commits in this PR:** `a1e4038` (photo gallery fix), `0fb1617` (browser checks), `05f5846` (this report), `b0c5ae0` (merge of `develop` by the reviewer), `3a97ed3` (deactivated author browser check, review follow-up) and the commit that updates this report.
- **Integrated CI evidence:** PR head `b0c5ae0` passed [Repository checks run 48850570252](https://github.com/elshayeb0/kfc-airbnb-dupe/actions/runs/48850570252) (job 150214570682, 19 min 55 s) on 11 Dec 2026: the full API suite reported **803 tests, 803 passed, 0 failed, 0 cancelled, 0 skipped, 0 todo**, and the browser step printed `Community acceptance passed (issue #84)` after 14 of 14 Community scenarios. Follow-up commit `3a97ed3`: [Repository checks run 48858881207](https://github.com/elshayeb0/kfc-airbnb-dupe/actions/runs/48858881207) (job 150244053196, 21 min 11 s) succeeded: 803 passed, 0 failed, and 15 of 15 Community scenarios, including the new deactivated author check.
- **Environment:** Windows 11, Node v24.22.2, npm 11.21.2, Playwright 1.65.0 with headless Chromium, disposable MongoDB replica sets created by the test harness (`giu_airbnb_test_<32 hex>` names), Next.js development server and the built API. No shared database, production access, payments or secrets.
- **REAL** = the real browser or HTTP client drives the real application and database. **SIMULATED** = a fixture stands in for something the test does not perform. Nothing here uses a GENUINE external provider.
- **Simulated parts:** hotel reviews are stored directly in the disposable database, because a genuine one needs a completed paid stay; the feed outage is an interrupted browser request.
- **Status values:** PASS, FAIL, BLOCKED, NOT RUN. Only PASS means verified.

## Defect found and fixed

**BLG-10, story photo gallery.** On a story with two or more photos, Previous/Next and the arrow keys did nothing and the photos were stacked down the page.

- **Cause:** `story-photo-gallery.tsx` was added in `912db0b` without any styles for its track and frames, so there was nothing to scroll.
- **Expected:** "Photo 2 of 4" after Next. **Actual before the fix:** "Photo 1 of 4" at 1440, 768 and 375 px, with clicks and with the keyboard.
- **Fix (`a1e4038`):** a scroll-snap track with one photo per view in `community.css`, using existing design tokens. No component or shared style changed.
- **After:** "Photo 2 of 4" at all three widths, with and without reduced motion. The BLG-10 scenario failed before the fix and passes after it.

## What was added

- `tools/test-browser-community.mjs`: fifteen scenarios (fourteen in the first submission, plus the deactivated author check from the review). Each registers its own travellers.
- `tools/test-browser.mjs`: runs them after the Journey Studio checks, so `npm run test:browser` and CI include them.

## Commands and actual results

| Command | Result |
|---|---|
| `node tools/check-environment.mjs` | Runtime versions match committed pins |
| `npm ci`, `npm run build` | Success; no lockfile change |
| First isolated run of the first eleven Community scenarios, before the fix | 10 PASS, 1 FAIL (BLG-10 gallery, above) |
| `npm run test:browser` with the fix and all fourteen scenarios | Exit 0: existing checks, release remediation, Journey Studio and 14 of 14 Community scenarios |
| `check:boundaries`, `typecheck`, `lint`, `check-project-plan`, `check-repository-hygiene` | All exit 0 |
| `npm test` (full API suite) | Not finished locally; the integrated CI result is used. CI at `b0c5ae0`: 803 passed, 0 failed, 0 cancelled, 0 skipped |
| CI browser step at `b0c5ae0` | Existing checks, release remediation, Journey Studio and 14 of 14 Community scenarios passed |
| CI at `3a97ed3` (adds the deactivated author scenario) | Exit 0: 803 passed, 0 failed; 15 of 15 Community scenarios passed |

## Checklist results

"New" is a scenario added here. "Existing" is a check already in `tools/test-browser.mjs`, rerun in the same full run.

### 1. Content and browsing

| Item | Evidence | Status |
|---|---|---|
| Draft, then publish (BLG-01) | New: an empty story is refused at its field with title and tags kept; the draft is 404 for guests and absent from search; publishing makes it public | PASS (REAL) |
| Story page content (BLG-02) | New: title, author, date, tag, paragraphs; typed markup is shown as text | PASS (REAL) |
| Populated feed, 10/11 paging (BLG-02, GEN-05) | New: 11 matching stories show 10 then 1, and Next is disabled on page 2 | PASS (REAL) |
| Personal drafts and published listing (BLG-03) | New: draft badge and friendly empty list. Existing: 11 stories paged, deleting the last one returns to a valid page | PASS (REAL) |
| Ownership, edit, unpublish, delete (BLG-04) | New: another traveller sees no Edit/Delete, gets "Post not found" on the edit page and 404 from the API; unpublishing keeps the like, comment and first publication date; Cancel in the dialog deletes nothing, then confirmed delete gives 404 | PASS (REAL) |
| Tag count and length (BLG-08) | New: 6 tags and a 31-character tag are refused at the field with the value kept; 5 tags including one of 30 characters are accepted; the tag link opens the exact tag page and the old tag page is empty | PASS (REAL) |
| Search ranking (BLG-09) | New: scores 2 and 1 come first, then equal scores newest first; matches title, tag and author name; drafts excluded; special characters are literal; "no results" message | PASS (REAL) |
| Author page, independent paging (BLG-12) | New: name, join date, 11 stories and 11 itineraries paged separately; draft and private itinerary hidden; unknown author shows an error | PASS (REAL) |
| Deactivated author page (BLG-12) | New (`3a97ed3`): a guest sees the author's page and story; the author deactivates their own account through the real API (ACC-12); the guest then gets 404 from `/api/authors/:id`, the "Author unavailable" page without the name or story, and "Post not found" on the story page. The API suite (`community-author-posts.test.mjs`) also covers it | PASS (REAL, CI run 48858881207) |

### 2. Interactions and media

| Item | Evidence | Status |
|---|---|---|
| Comment boundaries: empty, 500, 501 (BLG-05) | New: blank refused at the field; typing stops at 500 and 500 is accepted; 501 sent to the API gives 400 | PASS (REAL) |
| Chronological comments and 10/11 paging (BLG-05, GEN-05) | New: order. Existing: ten-row pages | PASS (REAL) |
| Like and unlike (BLG-06) | New: a repeated like stays at 1, a second traveller makes 2, unlike returns to 1, state survives reload | PASS (REAL) |
| Own comment edit and delete (BLG-07) | New: empty edit refused, Cancel restores the text, another person's comment cannot be changed (404). Existing: successful edit and confirmed delete | PASS (REAL) |
| Guest sign-in return (ACC-10) | New: from a story back to the same story, and from "Write a story" back to the form (password sign-in, not Google) | PASS (REAL) |
| Image count, size and removal (BLG-10) | New: 5 accepted, 6th gives 409 `IMAGE_LIMIT_REACHED`; a file one byte over 5 MB gives 413; "Keep image" removes nothing, confirmed removal leaves 4. Existing: wrong file type refused with 415 | PASS (REAL) |
| Draft image privacy (BLG-10) | New: readable by the author, refused to a guest, public after publishing | PASS (REAL) |
| Photo gallery (BLG-10) | New: Next button and End key | PASS (REAL) after the fix |
| Wider media boundaries | Belongs to #86; not repeated | NOT RUN |

### 3. Reporting and moderation

The matrix covers Post, Comment, Itinerary and Review with five actions each (20 cases): dismiss, hide or delete through a report, and hide or delete directly. Reports and moderation actions in the matrix are sent through the real API.

| Item | Evidence | Status |
|---|---|---|
| Review and itinerary reports (GEN-09) | New: both browser forms refuse an empty reason, then confirm the report | PASS (REAL; SIMULATED review) |
| Duplicate reporting (GEN-09) | New: "You already reported this." for review and itinerary; 409 for a second report on every kind | PASS (REAL; SIMULATED review) |
| Resulting visibility (GEN-10) | New, all 20 cases: dismissed content stays public, hidden and deleted content is not public | PASS (REAL; SIMULATED review) |
| Hidden content stays visible to its author and administrators (GEN-10) | New: administrators can read every hidden kind; authors can read their hidden post, comment and itinerary | PASS (REAL) |
| Author's view of their own hidden review (GEN-10) | Code inspection at `b0c5ae0`, see "GEN-10 hidden hotel review" below. The author has no way to read a hidden review | FAIL (defect in Hotels, outside Community) |
| Genuine hotel review from a completed paid stay (GEN-09, GEN-10) | Depends on #85, see "Genuine hotel review dependency" below | BLOCKED |
| Audit (GEN-10) | New: exactly one audit record with the right action and reason in each of the 20 cases | PASS (REAL; SIMULATED review) |
| Moderation in the browser (GEN-10) | New: a reported story is hidden, its author sees the notice, and editing does not make it public. Existing: queue, dismiss, hide, delete, itinerary and review evidence pages | PASS (REAL) |
| Role access (ACC-11) | New: a traveller gets 403 on every kind; an administrator cannot write stories; a guest gets 401 | PASS (REAL) |

Administrative actions ran only on synthetic targets in the disposable database, with an administrator created there by the project's seed command.

### 4. Itinerary attachment bonus (BLG-13)

| Item | Evidence | Status |
|---|---|---|
| Attach an eligible public itinerary | New: only the public itinerary is offered; it is attached from the edit page | PASS (REAL) |
| Public summary | New: a guest sees the title linking to the public itinerary | PASS (REAL) |
| Concealed after privacy change or deletion | New: both remove it from the public story, and the story stays public | PASS (REAL) |
| Detach | New: detached from the edit page and gone from the public story | PASS (REAL) |

### 5. Own-domain quality checks

| Item | Evidence | Status |
|---|---|---|
| Loading, error and empty states | New: loading text, error with a working Retry on the feed, empty My stories, search and tag pages | PASS (SIMULATED outage) |
| Destructive confirmation | Story, image, and moderation hide in the browser; existing check for comments | PASS (REAL) |
| Phone (375 px) and tablet (768 px) | New: feed, new story, My stories, story, edit, author and tag pages have no sideways scroll | PASS (REAL) |
| Keyboard and focus | Existing: skip link, like, report, comment edit/delete, story and moderation dialogs. New: gallery | PASS (REAL) |
| Menus, light/dark themes and visual consistency with Aero on desktop, tablet and phone | Manual walkthrough not done yet: it needs the application running with a local database, and there is no deployed environment (Render is blocked, #31). Automated layout checks above cover sideways scrolling only | NOT RUN |

## GEN-10 hidden hotel review

GEN-10 requires hidden content to stay visible to its author and to administrators. For hotel reviews, administrators can read hidden reviews through the moderation evidence view (covered above). Authors cannot.

- **Where:** `apps/api/src/modules/hotels/hotel-reviews.service.ts` and `apps/web/src/features/hotels/reviews.tsx`, owned by Hotels (Youssef Koury, `docs/BACKEND.md`). Nothing in Community is involved.
- **API:** the only review read is `GET /api/hotels/:id/reviews` (`listHotelReviews`), which returns `moderationState: 'Visible'` reviews only. There is no single-review read and no list of the caller's own reviews. The hotel booking view does not include its review. `PATCH /api/reviews/:id` still returns a hidden review to its author, but only to someone who already knows its ID.
- **Web:** "Manage your review" is shown inside the public review list. Once a review is hidden it leaves that list, so the author can no longer see, edit or delete it in the application.
- **Expected:** the author can still read their hidden review, marked as hidden, as Community already does for hidden posts, comments and itineraries. **Actual:** the review disappears for its author as it does for everyone else.
- **Action:** recorded here for the Hotels owner to fix in the Hotels module, coordinated through this PR; not changed here, because it is outside Community and outside this acceptance assignment.

## Genuine hotel review dependency (#85)

The review cases above use reviews stored directly in the disposable database (SIMULATED). A genuine review needs a completed, paid hotel stay. That depends on the Stripe test-mode checkout evidence in #85 (Payments), which is still in Backlog on 11 Dec 2026, so a genuine review is BLOCKED until #85 provides a completed test booking. Once it does, the same report, hide and author-view checks should be repeated with that review.

## Follow-ups

- Manual walkthrough of the Community pages on desktop, tablet and phone in light and dark themes (NOT RUN, see section 5).
- Hidden hotel review not visible to its author (GEN-10): Hotels fix, owner Youssef Koury.
- Genuine hotel review: BLOCKED on #85.
