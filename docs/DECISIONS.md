# Scope, decisions and unresolved questions

This is the canonical decision register. The course workbook/PDF remain authoritative. User-approved conventions are distinct from engineering proposals and from completed implementation. Resolving a decision does not mark its implementation complete.

## Sources and precedence

1. `Final_ SP1_Reviewed_Requirements.xlsx`: authoritative individual requirements; 104 mandatory and 11 bonus rows.
2. `Project Description.pdf`: architecture, milestone coverage, API expectations, Git workflow, AI policy, and deliverables. Read together with the workbook.
3. `Mock Data.xlsx`: reference records and identifiers used in evaluation; eight records each for countries, cities, airports, and attractions; seven distinct supported currencies.
4. `Course Slides/`: six labs for course concepts, examples, and assessment/workflow context. Simplified examples do not override final security or business requirements.
5. This decision register: current agreed project choices, not a replacement specification.

Readable source snapshots live in `docs/requirements/`. They retain source hashes and are derived references, not independently editable requirements. The PDF lists 119 method/path entries, of which 110 are mandatory and nine optional. Supporting operations still require explicit API design. Functional coverage, not endpoint count, determines completeness.

## Goals, deadlines, and scope

- Deliver the complete mandatory NestJS/MongoDB backend, verified business transactions, and Swagger demonstration for **20 November 2026**.
- Deliver Next.js frontend and integration for **11 December 2026**.
- Submission times are not given in the supplied PDF; verify them with the course.
- Use a maintainable, understandable application that teammates can develop and explain. Do not claim production maturity or performance without evidence.
- Complete mandatory work before optional features. Mandatory itinerary budgeting and FX conversion stay in milestone one.
- Automatic booking-to-itinerary budget linking (ITN-27) is deferred until the mandatory backend is complete and reviewed.
- The required blog can be presented as a public travel-community feed in milestone two, retaining full post pages and mandatory search/pagination/visibility rules.
- DMs, account following, personalized recommendations, and other social-network APIs belong to a **separate future extension milestone owned by Ziad**, with no current delivery date or extra teammate assignment.
- Docker packaging is entirely optional engineering work and is not itself a listed grading bonus. It is not required for development, tests on teammates' computers, or milestone submission.
- Cloud deployment is an official optional bonus. No deployment commitment has been made; its evaluation conditions must be reviewed before choosing it.

## Agreed business conventions

| Decision | Agreed behavior |
| --- | --- |
| Booking currency | USD for all flight/hotel prices, payments, and refunds (PAY-04) |
| Budget currencies | Retain each expense's original supported currency; convert totals to the user's preferred currency using backend FX rates (ITN-14/18, ACC-09) |
| FX outage | Use the last cached rates with their date, as explicitly required; invent no rates when no cache exists |
| Flight cancellation days | Complete 24-hour periods before the departure instant; cancellation closes at departure |
| Hotel cancellation days | Local calendar-day difference; cancellation closes at the start of the hotel's check-in date |
| Passenger age | Evaluate each flight segment on its local departure date; classifications, seat demand, and fares can differ on the return segment |
| Incompatible flight schedule edits | Reject time changes that invalidate an existing booking's passenger eligibility, seat requirements, or round-trip order; allow compatible edits with required notifications |
| Cabin persistence | Embed the fixed, at-most-four cabin records in Flight; no separate CabinInventory collection. Ziad approved this during schema review on 10 November 2026 |
| Flight completion | After the final segment's scheduled arrival |
| Hotel completion | At the configured local checkout time on the checkout date |
| Late successful payment | Once an expired booking has released inventory, keep it Expired; issue one full USD refund, record the actual refund outcome, and notify the traveler |

The cancellation/age/completion conventions resolve omissions in the supplied wording. They are user-approved project conventions, not quotations of a more detailed course rule. A later authoritative clarification must be reconciled explicitly.

Booking states remain Pending Payment, Confirmed, Completed, Expired, and Cancelled, with the transitions specified by GEN-11. Supporting payment/refund/work-item states are separate. Provider deactivation, moderator suspension, registered-user suspension, self-deactivation, and moderation visibility are distinct operations; preserve the different consequences in their requirements.

## Contract-review register

C-01 is approved. C-02/C-03 require authoritative course interpretation; C-04/C-05/C-06 require the named contract decisions. No question is silently resolved by moving it here. The table preserves the existing question IDs and proposed implementation gates.

| ID | Question and source basis | Recommendation / implementation gate |
| --- | --- | --- |
| C-01 — resolved | FLT-05 permits schedule edits; FLT-12/19 and the accepted per-segment age convention determine eligibility and seats. What if an edit crosses a birthday or invalidates round-trip order? | Ziad approved rejecting changes that invalidate any existing booking, while permitting compatible edits and required notifications. Record this as a project convention and reconcile any later course clarification. Do not grandfather classifications, add charges, or reassign seats silently. |
| C-02 | FLT-06 releases pending holds when a Scheduled flight is cancelled; GEN-11 names timeout as the PendingPayment -> Expired trigger. What state represents an early release? | Obtain an authoritative interpretation. Then specify the local transition, durable PaymentIntent cancellation, and compensation for concurrent successful payment. Do not silently introduce early Expired or PendingPayment -> Cancelled. |
| C-03 | PAY-01 literally limits stored payment information to Stripe payment ID, amount, currency and status. Does this permit safe linkage, deduplication, retry and audit metadata? | Ask course staff to confirm that operational metadata is permitted. The proposed payment/receipt/action fields depend on that interpretation; the engineering rationale does not itself override the source. No card data or client secrets are proposed for storage. |
| C-04 | ACC-12/15/16 distinguish self-deactivation, provider deactivation and suspension, but leave unexpired holds incompletely specified. | Define confirmation eligibility, remaining hold validity, account/provider guards, and late-payment compensation without invalidating existing Confirmed bookings or inventing lifecycle transitions. Keep this distinct from C-02 flight cancellation. |
| C-05 | FLT-15 does not define the price-filter basis; keyword search semantics and ITN-01/05 country/day-city consistency need explicit contracts. | Choose inclusive comparison units and matching rules before search issues become ready. Do not assume a text index supplies arbitrary substring behavior or auto-remove itinerary countries/days. |
| C-06 | HTL-16/18 require an all-room atomic reservation, with no supplied upper bound on room-night work. | Review and document explicit resource bounds against course expectations. Never split or truncate an accepted atomic reservation silently. |

## Other open inputs

- Exact public preview/hold/retry HTTP contracts and auxiliary operations; settle the affected contract before its coding issue is Ready.
- Atlas provisioning/verification (issue #2), Stripe test setup and FXRatesAPI access. Reference/authentication local tests do not verify those providers.
- Contributor invitation acceptance before assignment, and exact course submission times.
- Spec Kit submission mechanics: confirm the graded constitution/spec/plan/task artifact expectations with staff; no mandatory tool installation is agreed.
- Production hosting and browsers beyond the verified Chromium path need their own evidence.

## Decision maintenance

Update this register when Ziad or course staff resolves a question. Record the authority, affected requirement IDs and owning domain link; update the domain contract and affected issues together. Keep detailed feature behavior in [domain references](ARCHITECTURE.md#recommended-document-model), not competing copies in this register. Architecture and the seven-person accountability table live in [ARCHITECTURE.md](ARCHITECTURE.md). GitHub Issues/Projects own assignments, prerequisites and current delivery progress.
