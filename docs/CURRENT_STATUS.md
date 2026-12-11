# Current project status

**As of 11 December 2026 · Cairo**

**Repository:** `elshayeb0/kfc-airbnb-dupe` · **Verified integrated application baseline:** [`bb2d0d20a058ba2bdbf7130c0ad18cf80bee1dc2`](https://github.com/elshayeb0/kfc-airbnb-dupe/commit/bb2d0d20a058ba2bdbf7130c0ad18cf80bee1dc2)

This was the `develop` revision verified before the documentation update. The documentation commit advances `develop`; use the branch for its current HEAD and this SHA as the verified application baseline.

This page is the current implementation and acceptance entry point. Read it before taking an issue. The [requirements workbook](course-material/sources/Final_%20SP1_Reviewed_Requirements.xlsx) and [workbook-derived records](requirements/requirements.json) remain authoritative for requirement wording; the [coverage ledger](requirements/foundation-coverage.json) preserves requirement-level evidence and status. Historical checkpoints below keep their original revision and environment.

## Evaluation currency foundation

The owner-approved evaluation source uses EGP transactions and neutral monetary field names, while FX snapshots retain their USD base and seven itinerary currencies. Runtime and setup configuration refuse legacy application database names; only a fresh `aero_eval_egp_` target is permitted outside isolated tests. No existing database or provider history has been migrated. `evaluation:plan` is offline planning only and reports the missing official Luxor/LXR data; live seed/reset, genuine EGP Stripe and final evaluation acceptance remain outstanding. The historical release evidence below predates this cutover.

## Integrated release

- PR [#76](https://github.com/elshayeb0/kfc-airbnb-dupe/pull/76) integrated the Aero frontend; PR [#77](https://github.com/elshayeb0/kfc-airbnb-dupe/pull/77) integrated Google authentication. Both are ancestors of `develop`.
- PR [#78](https://github.com/elshayeb0/kfc-airbnb-dupe/pull/78) documented functional acceptance repairs; its remediation was incorporated in Aero release PR [#80](https://github.com/elshayeb0/kfc-airbnb-dupe/pull/80). PR #80 and creative checkpoint [`2f8fb08517b46ce3ac43c81431e7a042268e2362`](https://github.com/elshayeb0/kfc-airbnb-dupe/commit/2f8fb08517b46ce3ac43c81431e7a042268e2362) are in the current release ancestry.
- PR [#79](https://github.com/elshayeb0/kfc-airbnb-dupe/pull/79) merged FLT-27 implementation at this baseline. Implementation is present and integrated; production activation and genuine provider qualification remain disabled and outstanding. See [FLT-27 implementation and gates](FLT-27_IMPLEMENTATION.md) and [owner issue #25](https://github.com/elshayeb0/kfc-airbnb-dupe/issues/25).
- `release/aero-demo` points to `bb2d0d20a058ba2bdbf7130c0ad18cf80bee1dc2`. This is a release candidate branch, not evidence of public deployment.

### What the release evidence establishes

[CI run 48720995056](https://github.com/elshayeb0/kfc-airbnb-dupe/actions/runs/48720995056) completed successfully against the exact application baseline above. All executed repository checks passed; the pull-request-convention step was skipped because the workflow ran on a push. The backend runner reported **796 passed, 0 failed, 0 cancelled, 0 skipped, and 0 todo**. The run also passed repository boundaries, planning/link validation, hygiene, real isolated MongoDB behavior and browser checks. The browser log includes representative payment and FLT-27 contracts using synthetic provider state, paginated data, validation recovery, mobile smoke, and keyboard filmstrip reordering. These are integrated CI checks, not course acceptance or genuine payment/refund transactions. CI did not establish exhaustive role, accessibility, provider, production, or populated shared-database acceptance.

Earlier genuine provider evidence remains scoped to its own checkpoints: Google OAuth reports 69/69 isolated checkpoints in [Google release notes](GOOGLE_AUTH_RELEASE.md), and SMTP verification/reset mail was delivered through a disposable Ethereal inbox in the 28 November evidence recorded in [AI_PROMPTS.txt](../AI_PROMPTS.txt). Neither is an exact-`bb2d0d2` provider acceptance. Google OAuth is configuration controlled. SMTP identity and email features are opt-in through `BONUS_IDENTITY_ENABLED`; production settings are not published here.

## Implementation, availability, and acceptance

| Area | Current state |
| --- | --- |
| Aero web product | Implemented and integrated across discovery, accounts, flights, hotels, checkout, Journey Studio, Community, moderation, notifications and administration. CI verifies representative behavior; final populated acceptance is still open. |
| Design system | Locked to the approved Aero direction and creative checkpoint. Fix scoped defects using existing tokens and shared components; do not independently redesign shared components. See [DESIGN.md](../apps/web/DESIGN.md). |
| Google OAuth | Implemented and integrated; availability depends on backend provider configuration. Earlier live-provider evidence is not exact-release evidence. |
| SMTP identity and email | Implemented as an opt-in capability. Earlier genuine email verification/reset evidence is not exact-release evidence; production SMTP configuration and the current-release email workflows remain to qualify. |
| Stripe and FX | Checkout and settlement are integrated. Genuine Stripe browser payment and signed webhook evidence is configuration-dependent; CI uses synthetic provider state and exact-release provider acceptance remains open. FXRatesAPI refresh requires `FX_RATES_API_KEY`; without it, the existing complete snapshot is used or the endpoint reports unavailable. No keys are recorded in documentation. |
| FLT-27 flight changes | Implementation is integrated. This completion candidate adds a default-disabled deployment gate while preserving isolated acceptance. Shared-development additive schema and explicitly authorized financial index transition passed with 3,289 existing records preserved. Genuine-provider qualification awaits the independent EGP cutover; production activation remains disabled. See [configuration and checkpoint scope](FLT-27_IMPLEMENTATION.md#completion-candidate-and-deployment-configuration). |
| Frontend coverage statuses | Across 116 unique requirement records: 104 `implemented`, 7 `partial-starter`, 3 `not-applicable`, and 2 `deferred`. These are frontend coverage statuses, not full acceptance totals. FLT-27's source is integrated, but its coverage/API-operation status remains deferred and full acceptance is unverified. Preserve that status under the existing validator; do not reimplement the source or promote the requirement. |
| Production deployment | Not deployed. Render hosting is blocked by the account billing restriction tracked in [#31](https://github.com/elshayeb0/kfc-airbnb-dupe/issues/31). At the latest production Atlas checkpoint, schema migration and startup-readiness checks passed using setup credentials; the checkpoint reported 40 records and zero detected migration issues. Deployed application connectivity using a runtime database user is unverified because no public service has been launched. This is separate from shared-development Atlas readiness. |
| Dependency security | The moderate MongoDB driver OIDC advisory [GHSA-c5cf-gf4q-92vj](https://github.com/advisories/GHSA-c5cf-gf4q-92vj) remains open for owner review in [#89](https://github.com/elshayeb0/kfc-airbnb-dupe/issues/89). A successful CI run is not an audit-clean claim. |

## Remaining Milestone 2 acceptance

Master issue [#23](https://github.com/elshayeb0/kfc-airbnb-dupe/issues/23) remains open. The six teammate acceptance issues below are assigned for evidence and scoped defect repair. **Each teammate must produce at least one meaningful, non-empty commit and one PR to `develop` referencing their issue and requirement IDs**, even when their result is an evidence report. A PR must state the tested SHA, environment, commands, actual outcome, and distinguish genuine from simulated provider evidence.

| Issue | Assignee | Acceptance area |
| --- | --- | --- |
| [#81](https://github.com/elshayeb0/kfc-airbnb-dupe/issues/81) | `ahmeddakroury` | Flights and airline workflows |
| [#82](https://github.com/elshayeb0/kfc-airbnb-dupe/issues/82) | `yousefelharany` | Hotels and reservation workflows |
| [#83](https://github.com/elshayeb0/kfc-airbnb-dupe/issues/83) | `renadosama-16001737` | Journey Studio, budgets and itinerary workflows |
| [#84](https://github.com/elshayeb0/kfc-airbnb-dupe/issues/84) | `hanaahmed19` | Community, media and moderation |
| [#85](https://github.com/elshayeb0/kfc-airbnb-dupe/issues/85) | `Ahmed-Saadallah1` | Checkout, payments, refunds and expiry |
| [#86](https://github.com/elshayeb0/kfc-airbnb-dupe/issues/86) | `yassinzaki16005309` | Notifications, media and audit |

Use the existing product and tests first. Reproduce and fix scoped defects; do not reimplement integrated workflows or repeat already scoped passing checks without a reason. Preserve the shared Aero design system. Keep mutations on disposable test data; teammates do not run shared database setup, migration, cleanup, production access or real-money transactions.

Owner follow-ups remain open: [#25](https://github.com/elshayeb0/kfc-airbnb-dupe/issues/25) for FLT-27 qualification/activation, [#31](https://github.com/elshayeb0/kfc-airbnb-dupe/issues/31) for deployment, [#87](https://github.com/elshayeb0/kfc-airbnb-dupe/issues/87) for course interpretation of PAY-01 C-03 metadata, [#88](https://github.com/elshayeb0/kfc-airbnb-dupe/issues/88) for GEN-05 continuous filmstrip pagination interpretation, and [#89](https://github.com/elshayeb0/kfc-airbnb-dupe/issues/89) for the MongoDB advisory. No course decision is recorded for PAY-01 C-03 or GEN-05 filmstrip scope.

## Navigation

- [Team workflow and verification boundaries](DEVELOPER_GUIDE.md)
- [Architecture and domain rules](BACKEND.md)
- [Requirement definitions and provenance](requirements/requirements.json)
- [Milestone 2 acceptance evidence](requirements/MILESTONE_2_ACCEPTANCE.md)
- [Current issue plan](sprint-tasks.json)
- [Deployment runbook and status](DEPLOYMENT.md)
- [Repository map](REPOSITORY_STRUCTURE.md)
