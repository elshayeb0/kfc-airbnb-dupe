# Current project status

**As of 11 December 2026 · Cairo**

[AERO is deployed on Render Free](https://aero-giu.onrender.com) at [`b0491c6e4f55a5389aaefe14f292cafec305fa62`](https://github.com/elshayeb0/kfc-airbnb-dupe/commit/b0491c6e4f55a5389aaefe14f292cafec305fa62). The local `release/m2-final-consolidation` branch starts at that revision and incorporates PRs #97, #90, #93, #95 and #96. PR #94 (Community) and PR #92 (shared systems issue #86) are in the checkpoint ancestry. Read the [Milestone 2 acceptance ledger](requirements/MILESTONE_2_ACCEPTANCE.md) for evidence at each revision and [deployment](DEPLOYMENT.md) for configuration and operational limits.

## EGP application contract

Flight and hotel charges, payment and refund obligations, and provider analytics use EGP integer minor units and neutral field names. Itinerary amounts retain their original currencies, and the seven-currency FX snapshots retain USD as the base. The runtime validates the `aero_eval_egp_` database name, evaluation date and generation, identity, schema validators and indexes. Use an owner-prepared compatible database. The populated evaluation data was outside this consolidation and its scenario coverage remains unverified here.

## Implementation and release gates

| Area | Status |
| --- | --- |
| Aero product and design | Discovery, accounts, flights, hotels, checkout, Journey Studio, Community, moderation, notifications and administration are integrated. The approved design system and themes are governed by [DESIGN.md](../apps/web/DESIGN.md). Final workflow and accessibility acceptance are open under [#23](https://github.com/elshayeb0/kfc-airbnb-dupe/issues/23). |
| Public deployment | The owner checkpoint records seven successful route responses and backend readiness. Exact deployed role, checkout, settlement and lifecycle acceptance remains open under [#31](https://github.com/elshayeb0/kfc-airbnb-dupe/issues/31). Render Free cold starts and interrupted worker timers apply. |
| Stripe and FX | The historical Journey Studio report records genuine Stripe test-mode payments and signed refund webhooks in USD, plus live FXRatesAPI refresh. Current EGP provider qualification remains open. CI and focused reconciliation use simulated provider state. Missing FX credentials use the latest complete rate cache when present. |
| FLT-27 flight changes | Source is integrated and gated. Deployment keeps `FLT27_ENABLED` and `FLT27_ISOLATED_ACCEPTANCE_ENABLED` disabled. Keep [#25](https://github.com/elshayeb0/kfc-airbnb-dupe/issues/25) open pending genuine higher-, lower- and equal-fare qualification and explicit activation approval. |
| Optional identity | Google OAuth and SMTP identity capabilities require approved opt-in configuration. Earlier isolated Google and verification/reset mail evidence retains its original environment scope. Notification copies and invitation delivery remain unverified. |
| Course interpretation | Keep [#87](https://github.com/elshayeb0/kfc-airbnb-dupe/issues/87) open for PAY-01 C-03 operational metadata and [#88](https://github.com/elshayeb0/kfc-airbnb-dupe/issues/88) open for GEN-05 continuous filmstrip scope. Both await staff decisions. |
| Dependency advisory | Keep [#89](https://github.com/elshayeb0/kfc-airbnb-dupe/issues/89) open for the moderate MongoDB driver OIDC advisory [GHSA-c5cf-gf4q-92vj](https://github.com/advisories/GHSA-c5cf-gf4q-92vj). |

The [workbook](course-material/sources/Final_%20SP1_Reviewed_Requirements.xlsx) controls requirement wording. The [coverage ledger](requirements/foundation-coverage.json) records implementation and scoped evidence. FLT-27 and the deployment bonus still carry deferred coverage status pending their acceptance gates.

## Navigation

- [Team workflow and verification boundaries](DEVELOPER_GUIDE.md)
- [Architecture and domain rules](BACKEND.md)
- [Requirement definitions and provenance](requirements/requirements.json)
- [Milestone 2 acceptance evidence](requirements/MILESTONE_2_ACCEPTANCE.md)
- [Current issue plan](sprint-tasks.json)
- [Deployment runbook and status](DEPLOYMENT.md)
- [Repository map](REPOSITORY_STRUCTURE.md)
