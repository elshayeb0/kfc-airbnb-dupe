# Aero — Milestone 2 release handoff

**Status date:** 2026-12-10 (Cairo). **Owner:** Ziad Elshayeb, technical lead. **Repository:** elshayeb0/kfc-airbnb-dupe. **Deadline:** 2026-12-11. This is a continuation checkpoint, not submission approval. Application/test baseline: deee760; the documentation commit adding this file is its child. Verify actual branch refs when resuming.

## 1. Resume here — branch governance

| Ref | Verified checkpoint before this documentation commit |
|---|---|
| main | `505e64ee5ef26b7f1c62f7049e4a5513f82972e6` |
| develop | `0bf13e98affdbeea593b97998903214ad61e4894` |
| feature/WEB-02-aero-foundation (PR #76) | `376b2b7afd2228fe4f4a2c865aa836839aab5598` |
| fix/GEN-05-consolidated-pagination (tested candidate) | `deee76005195e135932a2330b9b6ad7cb7b55b30` |
| Original final-form candidate, replayed for CI | `bc74d6ad013abeef0df6d803650176b287c95237` (historical) |

[PR #76](https://github.com/elshayeb0/kfc-airbnb-dupe/pull/76) is open, draft, mergeable, unmerged; target develop. Title: feat(WEB-01): deliver aero milestone 2 frontend and integrated workflows; issue #23 remains subject to owner acceptance. GEN-05 is nine commits ahead, zero behind WEB-02 before this documentation commit. No automatic permission to integrate, mark ready, merge, close issue #23 or promote develop to main. Never force push, rewrite history, bypass checks, change shared data without explicit approval, or add closing keywords before acceptance. Inspect exact refs before every write; use expected SHA and non-force update. Only develop promotes to main.

Workflow: one immediate actionable step per response; owner executes local verification, assistant inspects GitHub and writes only authorized candidate scope. Preserve original checkout and untracked assets. Independent clone/worktree, pinned Node 24.22.2/npm 11.21.2, fresh disposable MongoDB 8.0.38 replica set, dynamic API/web ports, no shared Atlas or copied secrets for isolated tests. Original local WEB-02 checkout historically f25a017 with untracked assets; current local state not checked. Candidate verification clone is separate (owner log). Never commit environment files, credentials, tokens, private demo access, transient build products or logs containing sensitive material.

## 2. Product and engineering context

Aero: GIU Software Project I travel platform, Next.js 16.4.6, React 19, TypeScript, Tailwind 4, GSAP, Three.js/R3F; NestJS/MongoDB backend. Accounts/authentication, flights, hotels, checkout, Journey Studio, Community, moderation/admin, notifications. Locked art direction Orbital Passage × Atmospheric Descent, Manrope/Instrument Serif, Horizon/Opal/Afterglow, acrylic search, atmospheric depth, continuous filmstrip. Desktop-first 1440-class, not ultrawide baseline; tablet/phone/keyboard acceptance required. Preserve semantic tokens, shared primitives, approved boards and drag-and-drop; avoid redesign or unapproved dependency changes. Earlier M1 backend work documented in [backend guide](BACKEND.md), [developer guide](DEVELOPER_GUIDE.md), [coverage matrix](requirements/foundation-coverage.json). Ledger below covers every M2 commit reachable from candidate but not develop baseline, not all pre-M2 history.

## 3. Engineering chronology

- Foundation through f25a017 (26 commits): cinematic home/shell, semantic tokens, liquid cursor, shared forms/workspaces, booking and checkout, all domain features, accessibility and academic/design records. Recovery bundle/untracked assets preserved separately; restore rehearsal not established.
- 280be07 development dependency remediation (mongodb-memory-server, cross-spawn/minimatch); production dependencies unchanged by that remediation. Earlier owner-reported clean install/audit, 653/653 real isolated backend tests and browser/build checks at f25a017. Transient reference visibility failure passed on rerun; cause not established. Known deprecations do not justify unapproved refactors.
- Gate 1 historical isolated production runtime: genuine Stripe test-mode hotel USD 240 full refund and flight USD 200 / 75% USD 150 refund, signed settlement/refunds, inventory restoration, notifications/PDF ticket, live FX and unsigned webhook rejection. Earlier evidence, not final exact-release acceptance.
- GEN-02: 12 commits 5bf7bbe through 611bcf5; field association/retention/recovery across accounts, nested hotel tiers/availability/guests, flight provider/search/passenger, planner/admin/media and regression. Cold-route timeout and duplicate post keys corrected in 611bcf5, full local browser passed. CI cancelled at old 15-minute limit; owner approved 30-minute limit at abb20e1, both workflows passed.
- Google auth: 7aa942e on earlier branch base, ee3c23a integration merge, PR #77 merge at 85953ab. Provider-subject identity, explicit consent, verified email, registered-traveller-only OAuth, privileged passwords, safe same-origin returns, atomic OAuth transaction/identity/session completion, bounded TTL, refresh/logout, passwordless recovery, local rate limits. No email auto-link or unrestricted enrollment without operational recovery approval. Earlier isolated live provider 69/69 reported checkpoints (not independent tests), 775/775 backend tests. See [Google release notes](GOOGLE_AUTH_RELEASE.md).
- Step 17B: exact isolated final-form changes from bc74d6a replayed on Google integration with no file overlap, 6c44667. Three files: flight bookings, itinerary trip and browser harness. Seat DTO/semantic errors retain selected passenger/seat, ambiguous state errors general. Synthetic seat browser test verifies invalid/taken seat, passenger field, general conflict and corrected response; ten real backend seat tests passed. Real guest password login returns to source public itinerary and creates independent private clone. No claim of live Google return or genuine browser seat allocation from these tests.
- Step 17C/D: 376b2b7 docs-only reconciliation, all 116 records, 133 original evidence entries preserved, all original coursework fields and legacy verification flags retained. Scoped frontend sources, representative verification and remaining criteria added without schema/checker change. CI independently verified (section 5).
- Step 18 GEN-05: audit at 376b2b7 identified unpaginated long public days, daily/city ledgers, moderation evidence, amenities, policy tiers, passenger charges/assigned seats, selected/quoted rooms, editable tiers/ranges/guest assignments and invoice lines (per passenger/segment or room); comments accumulated ten-row API pages. Shared PaginatedList/ListPages/PaginatedFields and IndexedFields implement ten-row presentation, retained off-page enabled/mounted fields, indexed error reveal, complete payload and financial totals. Strict server-page replacement for comments, retained report drafts. Existing paginated resource lists unchanged. Filmstrip full SortableContext, keyboard/select navigation and drag-and-drop unchanged per owner authorization; no course-approved exemption. 15 frontend source files and one browser harness, +568/-78 at deee760.

## 4. Exact M2 commit ledger

All 53 commits returned by GitHub compare from develop baseline 0bf13e98affdbeea593b97998903214ad61e4894 to deee76005195e135932a2330b9b6ad7cb7b55b30. Ordered as returned in topological history; merge parents shown. Subsequent docs-only handoff commit excluded. [Full comparison](https://github.com/elshayeb0/kfc-airbnb-dupe/compare/0bf13e98affdbeea593b97998903214ad61e4894...deee76005195e135932a2330b9b6ad7cb7b55b30).

| # | Full commit SHA | Subject | Parent(s), abbreviated |
|---:|---|---|---|
| 1 | `530c8fb9ebae6b2a9b34088e8948ff7b3e62a268` | feat(web): establish aero frontend and integrated product workflows | `0bf13e9` |
| 2 | `d38bec92abd599a6c9d1ca331d2f84f37b01de53` | feat(web): integrate aero liquid glass cursor RC-04.1 | `530c8fb` |
| 3 | `19fb2208aaa85f5f0d17f7de6d82cdb97029f502` | build(web): add sortable interactions and map rendering dependencies | `d38bec9` |
| 4 | `97e3da0a53e75356d39b24d9c2064f695589d195` | feat(design): establish canonical aero semantic tokens | `19fb220` |
| 5 | `91eba5b2e39682af980298d0f8b901c075826120` | build(api): update mongoose to 9.12.2 | `97e3da0` |
| 6 | `26e53c9e393d1e809ba68f52330956f8dad85d7e` | feat(design): establish shared action and form primitives | `91eba5b` |
| 7 | `eb33c112586fbf495742a96280b0cb4f98b732b9` | feat(design): establish shared interaction and workspace system | `26e53c9` |
| 8 | `f34ea1e147d16e1ba3c3176889da494570ca61c1` | feat(web): integrate cinematic homepage and responsive application shell | `eb33c11` |
| 9 | `ec8db15440ac7b347e0d917025e4416547d9df6b` | fix(web): improve shared API error presentation | `f34ea1e` |
| 10 | `0dead65ac903267139edd418cea44f410e36b69e` | feat(web): establish shared booking and checkout infrastructure | `ec8db15` |
| 11 | `056224603f069eee5054cc7177dd788d5ad00179` | feat(flights): refine discovery reservation and management workflows | `0dead65` |
| 12 | `3fbb2c5245fe0236052c862e1aef4b4bc9b05ab4` | feat(hotels): refine discovery reservation and provider workflows | `0562246` |
| 13 | `85386a33dec1d97d73084861b9dc98b6c94f481b` | feat(itineraries): integrate journey studio and atlas workflows | `3fbb2c5` |
| 14 | `ed861fc1bedec1a9d5f243fbe5807e9e6bd355fa` | feat(accounts): refine authentication profile and session workflows | `85386a3` |
| 15 | `912db0be28939cf5f0581fcdc00b2f3d175f543e` | feat(community): refine story discovery authoring and reading workflows | `ed861fc` |
| 16 | `aff66a79c5c2b8ed4299acc7f351743ad0fdca01` | feat(admin): refine administration and moderation workspaces | `912db0b` |
| 17 | `3af2b9bd5722c03ac39162ac05b8c63a0e0d1dcc` | feat(notifications): refine inbox and booking navigation | `aff66a7` |
| 18 | `ca61a9fb2ba12a62c336cc77efe710e892469d4f` | test(web): strengthen browser workflow and accessibility regression coverage | `3af2b9b` |
| 19 | `998c8aec4942a95ca3ffbfb37046e195890e3c59` | chore(web): normalize journey studio stylesheet whitespace | `ca61a9f` |
| 20 | `a67625893e123f782ed5e0e9bce5067717e93371` | docs(design): preserve aero visual direction and approved reference boards | `998c8ae` |
| 21 | `18c942539510ad7ea5be08bdc63707b7c1bf29ee` | docs(ai): record milestone 2 AI-assisted development | `a676258` |
| 22 | `e8a45458f7379ceac972e1524064739ad6635bd7` | docs(readme): present aero milestone 2 product and engineering overview | `18c9425` |
| 23 | `460f7a8f33482302f642d5ed2789ec2393ad4e58` | test(web): align browser regression workflows with aero frontend | `e8a4545` |
| 24 | `280be0793846b3a596236fed015f07cd90016fdc` | build(deps): remediate development dependency vulnerabilities | `460f7a8` |
| 25 | `ca060ccd34a3cda1c94bd4bc297f486d9a2a71ff` | docs(readme): record milestone 2 verification and security evidence | `280be07` |
| 26 | `f25a017ad0bd880231b0629d723685d870be0ca6` | docs(ai): record release verification and functional acceptance | `ca060cc` |
| 27 | `5bf7bbe2949af79654654d080b18812b659f3c65` | fix(GEN-02): associate profile validation errors with fields | `f25a017` |
| 28 | `31af6b25c97bab41fad7eb6aa7476f4c0cf592da` | fix(GEN-02): associate account security and recovery validation with fields | `5bf7bbe` |
| 29 | `79edf0cb1337b04001e749711d3af0ef369a486d` | fix(GEN-02): associate hotel property and room validation with fields | `31af6b2` |
| 30 | `b91f6138d67457e3e001a7721ba488a07856e26e` | fix(GEN-02): scope structured feedback to planner and review controls | `79edf0c` |
| 31 | `19dbefbff53ee416bee23e67aa4305bc04a71f2f` | fix(GEN-02): associate nested hotel policy and availability feedback | `b91f613` |
| 32 | `b40234f8e85d6636f781cb128dfa61dd67939854` | fix(GEN-02): retain flight validation paths and scope provider feedback | `19dbefb` |
| 33 | `7058fd29a983b856ff4022269c9e415b5ad0de9c` | fix(GEN-02): expose structured flight and hotel search validation | `b40234f` |
| 34 | `90446cba4cbd22a092c98a5b856caaf5bcbc0858` | fix(GEN-02): connect planner searches, admin filters and media validation | `7058fd2` |
| 35 | `26cb7b187778447fc75a1a7c49f3ed8ede50dc8f` | fix(GEN-02): prevent stale feedback and recover invalid stay details | `90446cb` |
| 36 | `302ef117f4dd07d9b46577d898d44850f6a33e81` | test(GEN-02): verify consolidated validation across application domains | `26cb7b1` |
| 37 | `8d5186611eda51153cc2858acd67e3a6b013dd85` | test(GEN-02): stabilize consolidated browser selectors | `302ef11` |
| 38 | `611bcf5a6d89c8edee98a835d617e96f02202e43` | fix(GEN-02): stabilize post keys and cold-route browser navigation | `8d51866` |
| 39 | `abb20e13e8c3e931bb254922902516ed94bf424c` | ci: extend repository verification timeout to 30 minutes | `611bcf5` |
| 40 | `7aa942e15455920a856e3dd987f0c325d8fc0a91` | feat(accounts): implement secure Google authentication lifecycle | `3fbb2c5` |
| 41 | `ee3c23ace7657fb3d96eb1a26e8857983782159b` | merge(accounts): integrate Google authentication into aero | `abb20e1`, `7aa942e` |
| 42 | `85953ab53c5ac6e99a20c253144f0177409ed7a8` | Merge pull request #77 from elshayeb0/integration/ACC-google-auth | `abb20e1`, `ee3c23a` |
| 43 | `6c44667f6071a758b0e7bdeaa760a55cdf2cb59b` | fix(WEB-02): complete seat feedback and guest itinerary return | `85953ab` |
| 44 | `376b2b7afd2228fe4f4a2c865aa836839aab5598` | docs(WEB-01): reconcile milestone 2 requirement coverage and evidence | `6c44667` |
| 45 | `c4fcf3c69ac7863d11c2999c7c61732fe008b1e7` | feat(GEN-05): add fixed-size list and retained-field pagination | `376b2b7` |
| 46 | `3a3baa13d394461f9c758ef0e7cf56f19f38d8ea` | fix(GEN-05): paginate itinerary ledgers and flight summaries | `c4fcf3c` |
| 47 | `1aa4ecbaad27b1275eb897e2e69c6c2d7a31e117` | fix(GEN-05): paginate hotel collections and preserve indexed provider forms | `3a3baa1` |
| 48 | `1d248b8d274d9974067cc82e8c85e04f594c372e` | fix(GEN-05): enforce ten-row comment and target-report pages | `1aa4ecb` |
| 49 | `e9d55f38efb7218dde358e0e335df2c0beb289ab` | test(GEN-05): exercise strict pages and cross-page form retention | `1d248b8` |
| 50 | `686aaaab1bf7337b711625d288d60c3f2435842a` | test(GEN-05): verify target-report pagination and retained drafts | `e9d55f3` |
| 51 | `6d240157d4f1549bde49a5b0e29f76c61c0633f2` | test(GEN-05): synchronize pagination assertions with API and rendered pages | `686aaaa` |
| 52 | `7923976bcd814073b5507f23654fa5824e2bf7ac` | test(GEN-05): seed isolated FX fixture and verify exact paginated budgets | `6d24015` |
| 53 | `deee76005195e135932a2330b9b6ad7cb7b55b30` | test(GEN-05): locate filmstrip day picker without combined option label text | `7923976` |

## 5. Verification evidence and provenance

Independently retrieved GitHub CI:

| Checkpoint | Repository checks | Issue reference | Result |
|---|---|---|---|
| 611bcf5 | [48450715186](https://github.com/elshayeb0/kfc-airbnb-dupe/actions/runs/48450715186) | [48450715011](https://github.com/elshayeb0/kfc-airbnb-dupe/actions/runs/48450715011) | Repo cancelled at 15 min; issue passed |
| abb20e1 | [48453207459](https://github.com/elshayeb0/kfc-airbnb-dupe/actions/runs/48453207459) | [48453207476](https://github.com/elshayeb0/kfc-airbnb-dupe/actions/runs/48453207476) | 20/20 steps passed |
| 6c44667 | [48464987073](https://github.com/elshayeb0/kfc-airbnb-dupe/actions/runs/48464987073) | [48464987052](https://github.com/elshayeb0/kfc-airbnb-dupe/actions/runs/48464987052) | 20/20 steps; 775/775 backend; full browser |
| 376b2b7 | [48467785112](https://github.com/elshayeb0/kfc-airbnb-dupe/actions/runs/48467785112) | [48467785118](https://github.com/elshayeb0/kfc-airbnb-dupe/actions/runs/48467785118) | 20/20 steps; 775/775 backend; full browser; planning/hygiene passed |

Job 148884101144 at 376b2b7 independently rechecked: zero failed/skipped/cancelled backend tests; exact requirement/API coverage, closed field shapes, local refs, status consistency, cycle-free blockers. 104 mandatory, 11 workbook bonus, 1 deployment bonus, 119 coursework operations, 32 supporting operations, 351 named shapes, 29 sprint briefs. Planning/source/link check 12 Markdown docs and 153 local links. Hygiene 677 tracked files (limited credential-pattern detection). Structural validators do not establish behavior. Binary coursework workbook not independently re-extracted in Step 17C. 6c44667 logs had 124 deprecated Mongoose new-option warnings, one node-domexception deprecation, zero vulnerabilities, no duplicate React keys or navigation timeout.

Owner-executed isolated GEN-05 evidence: supplied local logs, not GitHub Actions. Step 18A at 686aaaa passed clean clone, runtime pins, npm ci, both audits (zero vulnerabilities), node syntax, 429 source files boundary check, requirements/repository validation, full typecheck/lint, both builds (24/24 static routes), Chromium installation. Subsequent three commits only changed tools/test-browser.mjs; application source identical. Step 18G at deee760 passed full browser suite and final tracked diff guard (generated next-env.d.ts excluded). Candidate did not rerun separate 775 backend tests. Local logs are not committed or independently rerun by assistant.

### Failed browser attempts and corrections

| Attempt | Evidence | Correction and resolution |
|---|---|---|
| 18A / 686aaaa / verification.log | Comment boundary actual 10 vs expected 1 | 6d24015: real POST/GET/DELETE response IDs/cardinality and retrying page/row assertions; 18C comments PASS |
| 18C / 6d24015 / verification-18c.log | Daily totals locator timeout line 1698; FX provider_not_configured; backend needs complete snapshot even for zero expenses | 7923976: seven-currency Decimal128 snapshot, nonzero expenses, real budget response; 18E budget PASS |
| 18E / 7923976 / verification-18e.log | Filmstrip exact getByLabel timeout line 1820; budget assertions and 60 controls reached | deee760: label span/native select, exact option identities and selected day; 18G PASS |
| 18G / deee760 / verification-18g.log | Complete browser and final integrity PASS | Isolated acceptance, not integrated CI |

Three failed candidate runs, not four distinct executions. Selector/timing attribution supported by source and later successful runs, not a recording of failed DOM. FX diagnosis confirmed by fixture and real API. Do not suppress assertions or increase timeouts to hide missing prerequisites.

### Final regression evidence

- Comments: real API 10/1/0/10 ordered IDs, create/delete/last-page recovery; edits and focus checks retained.
- Hotel tiers: 11 rows, native hidden required control, real 400 tiers.10.daysBefore, retained values, corrected full payload. Airline: 11 rows, 10/1 visible, first/last edited and complete FormData.
- Public itinerary 60 ordered days, six pages of ten. Real budget API 60 days/60 one-day city groups, USD 43.25. Four real expenses: day 1 USD 12.34, day 11 USD 3.21, day 31 EUR 10.10 -> USD 20.20, day 60 EGP 375 -> USD 7.50. Each of six pages of both independent ledgers matches API date/amount rows; total unchanged. Synthetic fixture rates USD 1, EUR 0.5, EGP 50, AED 4, GBP 0.8, JPY 150, SAR 3.75; exact supported-currency set, fresh disposable DB only; not live market data.
- Filmstrip: all 60 controls/options in order, day 60 selected, unique aria-current. Filmstrip file unchanged; cross-boundary drag runtime acceptance remains separate.
- Moderation: synthetic 21-report read responses, 10/10/1 display and retained draft; earlier real moderation actions separate; not a real 21-report population.
- GEN-02 profile/security, hotels, flights, synthetic seat, planner, Community image and recovery DTO; ACC-10 real password-login/clone all passed. Final marker: PASS: GEN-05 isolated browser verification. No live SMTP/Stripe in this suite.

## 6. Requirements status

[Official snapshot](requirements/requirements.json), [coverage](requirements/foundation-coverage.json), [acceptance](requirements/MILESTONE_2_ACCEPTANCE.md). 116 = 104 mandatory + 11 workbook bonus + 1 PDF deployment. Backend 109 implemented, 5 N/A (ACC-10, GEN-14–17), 2 deferred. Legacy requiredVerification 109 verified-full-requirement (backend scoped), 7 not-run-full. Frontend 104 implemented, 7 partial, 3 N/A, 2 deferred, 0 planned. Mandatory 95 implemented/7 partial/2 backend-only, workbook bonuses 9 implemented/1 backend-only/1 deferred, PDF deployment deferred. Implementation counts, not grades or full course acceptance. Previous 53 records with representative evidence overlap; GEN-05 already included. Preserve all original coursework and legacy evidence.

GEN-05 mandatory row 89: The system shall paginate every list longer than 10 rows (page size 10). Latest candidate fixes known ordinary data lists, partial-starter retained pending exact integrated CI and broader acceptance. No waiver for filmstrip; course clarification of interactive navigation/selectors/visualizations vs data rows remains open. Range/room/guest/invoice/seat/amenity boundary cases and broader list verification remain. Audit of major rendering paths was not exhaustive line-by-line all TSX review.

Other partial records: ACC-10 all restricted-action destinations, GEN-02 exhaustive field feedback, GEN-14–17 navigation/usability/responsiveness/accessibility/consistency. PAY-01 C-03 owner-approved safe operational non-card metadata vs literal four-field wording needs course confirmation, not backend rewrite. FLT-27 and PDF-7.3 optional deferred. ACC-18, GEN-13, GEN-01-B frontend N/A does not remove backend obligations.

## 7. Separate runtime track — coordination and latest reports

These results are reported from the other execution conversation; not independently replayed/reprocessed here. Pin evidence to actual revision and journal before final acceptance; do not mutate shared data or replay financial operations from GEN-05.

- Gate 2A: 980/980 operations reported verified; 62 accounts, 8 airlines/160 flights/320 cabins, 32 hotels/160 rooms/160 ranges, 14,400 room-nights; 18 media assets, 86 deferred by owner; prior content retained. Media bytes/licensing not independently verified. Verification-only replay is not mutation idempotency.
- Gate 2B at f25a017: 356/356 operations, 24 itineraries (16 authored, 8 clones), 120 days/activities/budget entries each, 24 transport, 60 posts (56 published/4 draft), 8 attachments, 40 favourites; original 1,137 records preserved, owner budgets 24/24, guest budgets 8/8, PDF 2/2 and unauthorized PDF 2/2; reported replay zero writes. Reconcile complete journal and authenticated browser acceptance; population does not alone prove every journey.
- Gate 2C: latest other-chat report 14 bookings (7 flight + 7 hotel), 6 confirmed, 4 cancelled, 4 expired; 10 test-mode Stripe payments, 4 refunds, gross USD 3,318, refunded USD 1,184, net USD 2,134; 2 itinerary booking links, notification/analytics checks passed. Historical runtime before GEN-05; verify exact journal revision (reported f25a017). Two natural completion scenarios deferred because historical dates passed. No fake timestamps or transaction replay. Earlier separate evidence not exact integrated candidate acceptance.
- Shared Atlas readiness: other-track migration/readiness reported at 376b2b7; prior report describes 1,839 original records preserved, three OAuth collections added, password auth/linked booking/EGP conversion/logout smoke. Reconcile actual migration journal, scope and current version; do not blindly rerun migration. Earlier planning report of 52 collections and 97 indexes is historical, not final OAuth schema proof.
- Integrated Google OAuth replay latest other-chat report PASS at 376b2b7 in dedicated auth development DB; one new/revoked session reported. Distinguish from earlier 69/69 isolated checkpoints, from shared Atlas migration and from unrestricted production enrollment. Verify underlying log and operational recovery approval. Exact post-GEN-05 replay remains separate.
- **SMTP scope update (owner authorization December 10): full SMTP integration approved in the other execution conversation.** It owns configuration, genuine email verification, password recovery and email-notification acceptance. Approved, not completed. Record exact implementation/configuration revision, actual delivery/verification/reset outcomes, failure handling, and notification evidence before closing gate. Do not expose SMTP credentials, recipient secrets or tokens; keep secrets out of Git and chat. If SMTP work changes WEB-02 or another shared ref, coordinate with GEN-05 before any integration; compare/replay candidate as needed rather than overwrite. This handoff neither configures SMTP nor authorizes writes outside its three documentation files.

Keep demo credentials private and journals with owner. No secret values or private credential paths in this record.

## 8. Next execution order

1. Step 19 docs-only verification in isolated clone: fetch exact new docs commit, confirm parent deee760, exactly three docs/matrix files, no application change. Run node tools/check-project-plan.mjs and node tools/check-repository-hygiene.mjs, git diff --check, verify references and unchanged evidence. Coordinate SMTP track branch status. Do not integrate without owner authorization.
2. After owner authorizes integration for CI only: inspect PR #76 and refs. If WEB-02 still 376b2b7 and candidate accepted docs child, non-force fast-forward with expected SHA. If SMTP or another change advanced WEB-02, stop, compare and reconcile without discarding either track; reverify combined source. Do not merge develop/main.
3. Check both workflows at exact new head. Inspect actual backend count, GEN-05 and GEN-02/ACC-10 browser markers, planning/links/hygiene/issue reference. Do not infer green CI from earlier runs.
4. Reconcile Gate 2B/2C and migration journals and Google/SMTP exact revisions against integrated release. Complete remaining authenticated/role, linked booking, actual financial/notification evidence, scope decisions (GEN-05 and PAY-01/C-03), Google operational readiness and SMTP acceptance. Responsive/visual/accessibility review desktop, tablet, phone, keyboard. No duplicate transaction/population writes.
5. Final README, DEVELOPER_GUIDE.md (stale Community status), sprint-tasks.json (WEB-01 partial), GOOGLE_AUTH_RELEASE.md, AI_PROMPTS.txt (append actual chronology without secrets), coverage/acceptance. Preserve requirements snapshot and validator; no false full-verification status. Verify issue #23/PR metadata.
6. Owner review and explicit approval for draft change/merge into develop; separately authorize develop-to-main promotion and submission. Final CI at actual final revision. Public deployment remains deferred unless owner changes scope.

Stop on ref mismatch, unexpected files, failed CI, unresolved mandatory acceptance or overlapping execution-track edits. Preserve evidence. No force pushes, suppressed assertions, silent requirement changes, secret commits or destructive database operations.

## 9. Continuation source of truth

Use this handoff with Git history, exact CI logs, coverage matrix and acceptance addendum, then owner logs and separate execution journals. The newest scoped evidence supersedes historical observations only within its verified revision. Conversation memory is supplementary, not authoritative. Update this document with actual future commit IDs/results as they are obtained. Do not assume a pending gate is complete because it is implemented or authorized.
