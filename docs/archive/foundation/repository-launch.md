> Historical launch package and delivery-window estimates, not a live backlog or current setup instructions. Use [contributing](../../CONTRIBUTING.md) and GitHub Issues/Projects for current work.

# Repository launch and first delivery batch

**State:** Documentation published to [kfc-airbnb-dupe](https://github.com/elshayeb0/kfc-airbnb-dupe). Main/develop, the universal CRAFT task form, CI, 18 labels and both course milestones exist. The active branch ruleset preserves Ziad's Always allow bypass. Foundation issues [#1](https://github.com/elshayeb0/kfc-airbnb-dupe/issues/1) and [#2](https://github.com/elshayeb0/kfc-airbnb-dupe/issues/2) are assigned to Ziad with the Backend milestone and foundation/setup labels. Ziad manages the existing [GIU Airbnb | Engineering Board](https://github.com/users/elshayeb0/projects/4); Ziad reports the Project setup finalized; subsequent statuses are maintained manually. The [project plan](../../ARCHITECTURE.md) owns scope, responsibilities, the active owner-bootstrap exception and milestone deadlines. The application foundation now exists; see [setup](../../SETUP.md). The cloud application environment remains unconfigured.

## Start now

1. Keep the published baseline current, preserving approved/proposed/open decision status and excluding ignored private material, credentials and generated files. Ziad may update it directly under the current bootstrap policy.
2. Use the existing branches, templates, CI, labels and milestones. Keep the Project usable with its current three views. Mandatory PR rules and reviewer invitations do not block owner setup or issue preparation; any future rules must respect the active bootstrap exception.
3. Create the first bounded setup/contract issues below. Use real issues for assignable work and explicit dependencies; keep the remaining mandatory feature backlog visible without pretending every item is Ready.
4. Merge the native runtime foundation and reference slice, then release domain implementation slices as their own contracts/prerequisites are ready. Continue integration throughout the milestone.

Repository publication does not depend on completing every contract. Implementation still depends on the particular issue's prerequisites. Course questions stay attached to affected work; they do not block unrelated domains.

## Current project configuration

Ziad retained the name `GIU Airbnb | Engineering Board`, removed inherited custom fields and milestone-filtered views, and disabled all inherited workflows.

- Current fields: GitHub's Status and Sub-issues progress. Status values: Backlog, Ready, In Progress, In Review, Done, Blocked.
- Current views: All Work | Board; All Work | Table; PR Review | Queue.
- All Project workflows are off. Update statuses manually for now.
- Keep assignees, domain labels and the two course milestones on repository issues; adding custom Project fields is not a prerequisite for assigning work.
- Priority can be stated in the issue body as Critical, High or Normal until a field is useful.
- **Deferred side note:** the Iteration field and richer views can be added later. The delivery windows below remain planning targets, not mandatory Project configuration or teammate-hour commitments.

### Status meanings

| Status | Meaning |
| --- | --- |
| Backlog | Captured work awaiting scope, contract, prerequisite, or scheduling review. |
| Ready | One accountable owner, clear scope and acceptance criteria, relevant requirement/contract references, and no unresolved blocker preventing the next work step. |
| In Progress | The owner has started the task. |
| In Review | A PR or design deliverable is awaiting Ziad's review. |
| Done | Acceptance evidence is checked and the result is accepted; code/document changes are on the intended branch. Owner direct updates follow the bootstrap exception and do not require a PR. |
| Blocked | An explicit external input or predecessor prevents progress; record the reason and linked blocker, then return to the appropriate status when cleared. |

Use native issue dependencies where available and retain explicit prerequisite links in the issue body. Coordination alone is not a blocker. Parent/sub-issue links describe a work breakdown; they do not establish execution order. Avoid treating issue closure or a green documentation check as proof of application completeness.

### View setup for Ziad to apply

Project settings below are the agreed target; the signed-in Project UI has not been independently verified. Save each view after changing it.

| View | Layout and filter | Display |
| --- | --- | --- |
| All Work \| Board | Board, grouped by Status; filter `repo:elshayeb0/kfc-airbnb-dupe is:issue` | Cards show assignees, labels and milestone. Keep Done visible initially. |
| All Work \| Table | Table; filter `repo:elshayeb0/kfc-airbnb-dupe is:issue` | Title, Status, Assignees, Labels, Milestone; Sub-issues progress when useful. |
| PR Review \| Queue | Table; filter `repo:elshayeb0/kfc-airbnb-dupe is:pr is:open` | Title, Status, Assignees and Reviewers where available. An empty queue is expected until PR items are added. |

Add existing repository issues #1 and #2 manually and initially set both to Backlog. Adding an item does not start implementation. PRs also need manual addition while auto-add workflows are off. Their issue remains the accountable work item; adding its PR to the queue does not create another task. Area labels serve as components; no extra Component or Iteration field is required.

### Label and issue metadata rules

- Areas: accounts, flights, hotels, payments, itineraries, community, shared, foundation.
- Work kinds: setup, feature, bug, docs, tracking. Reserve tracking for parent/tracking issues.
- Additional qualifiers: accessibility; triage labels duplicate, invalid, question, wontfix.
- Normally select one area and one work kind, one accountable assignee, and the relevant course milestone. Cross-domain contributors coordinate through the issue and review; the owning domain remains accountable.
- Use the Project task (CRAFT) form with `[AREA]` titles and exact course requirement IDs in Context. Setup work without direct course IDs says so explicitly. The form does not automatically populate sidebar metadata or Project status.
- Milestones represent the two course delivery dates. Their exact submission times remain unconfirmed. Proposed sprint windows are planning guidance, not additional milestones.


Basis: [GitHub Projects guidance](https://docs.github.com/en/issues/planning-and-tracking-with-projects/learning-about-projects/best-practices-for-projects) and [iteration fields](https://docs.github.com/en/issues/planning-and-tracking-with-projects/understanding-fields/about-iteration-fields). Exact settings/permissions need verification on the created repository/Project.

## First issue package

These keys are local planning references, not course requirement IDs or assigned GitHub issue numbers. Replace dependencies with actual issue links after creation. Named owners are the agreed people; GitHub handles/invitations are required only for actual GitHub assignment.

| Key | Issue / owner | Immediate output and acceptance | Blocking prerequisites |
| --- | --- | --- | --- |
| R1 | Verify published baseline and usable repository/Project — Ziad | Current approved/proposed documents; board/repository association checked; existing milestones/labels, branches and templates usable; clean clone/check evidence; documented owner direct-update authority. Stricter rules/workflows may follow later | Publication exists; remaining board association and current-state cleanup are bounded follow-ups |
| R2 | [#1 — Bootstrap compatible native backend environment](https://github.com/elshayeb0/kfc-airbnb-dupe/issues/1) — Ziad | Verified pinned Node/npm/NestJS/Mongoose/TypeScript versions and lockfile; local scripts; strict types; lint/build; configuration check; Nest startup and Swagger; no global CLI or Docker prerequisite | Published baseline; bounded bootstrap brief and native layout decisions. Reviewer invitations, rulesets, iteration fields and full R1 administrative completion are not blockers |
| R3 | [#2 — Configure Atlas development/test isolation](https://github.com/elshayeb0/kfc-airbnb-dupe/issues/2) — Ziad | Atlas application connection and isolated real test database; backend-only credentials; explicit cleanup guard; no shared application reset | Atlas access/credentials; R2 for runtime integration. Provisioning can begin alongside R2 |
| R4 | Reference data and reviewed setup operations — Yaseen | Idempotent source-ID seed; seven currencies; timezone/reference validation; explicit index/validator setup approach; isolated database smoke evidence; no destructive shared reset | R2; Atlas/test portion of R3. Contract/fixture review can begin earlier |
| R5 | Demonstrate one reference backend slice — Ziad with Yaseen | Reference lookup through DTO, domain operation, persistence, controller and Swagger; actual integration check; standard errors; clear CRAFT example and AI-log entry | R2, R4; agreed narrow endpoint contract |
| R6 | Configure Stripe test mode and signed webhook development — Saadallah with Ziad | Backend-only credential configuration, verified signature/raw-body path, safe local forwarding and documented real test setup; no invented financial persistence exception | Stripe access/credentials; R2 for runtime integration; affected persistence still gated by Q1 |
| R7 | Configure FX provider access — Renad with Ziad | Backend-only FXRatesAPI configuration and verified supported rate format; daily cache/claim contract coordinated with D5 | FX access/credentials; R2 for runtime integration; no dependency on Stripe setup |
| D1 | Accounts and authorization contract — Ziad | Registration/login/me/session/profile/role ownership contracts; temporary passwords; errors; cookie/local-transport decisions; minimum verification scenarios | Existing requirements/schema; affected open account-hold rule remains separate |
| D2 | Flight catalog, embedded cabins and booking contract — Ahmed Dakroury | Flight/cabin DTOs and operations; per-segment ages; atomic both-leg hold; schedule guards; request-key behavior; normal-path verification scenarios | Existing requirements/schema; reference-data contract; payment interface coordinated with D4 |
| D3 | Hotel catalog, calendar and reservation contract — Youssef | Room/range inputs, overlap rules, room-night claims, per-room allocation, all-room hold, reviews and scenarios | Existing requirements/schema; reference-data contract; payment interface coordinated with D4 |
| D4 | Payment/refund integration contract and critical review — Ahmed Saadallah | Trusted booking facts, policy acceptance, intent retry/replacement, verified webhook outcomes, idempotency/recovery and compensation contract; identify exact C-02/C-03-dependent work | Existing requirements/schema; coordinated interfaces with D2/D3; course clarification blocks affected implementation, not drafting |
| D5 | Itinerary/day/budget/FX contract — Renad | Parent/day/child rules, independent clone, exact source-currency calculations and conversion outcomes; identify and settle this issue's remaining input assumptions | Existing requirements/schema; reference/media contracts coordinated with D7 |
| D6 | Community and reporting contract — Hana | Post/comment/like/report inputs, visibility, duplicate rules, search/ranking/pagination and owner/admin scopes | Existing requirements/schema; accounts/media read interfaces coordinated with D1/D7 |
| D7 | Shared capability contracts — Yaseen | Read-only reference interface, target-scoped uploads, notifications, audit and narrowly typed durable work interfaces; small tasks rather than one shared mega-module | Existing requirements/schema; coordinate required identity/integration types with Ziad |
| Q1 | Resolve course wording with authoritative guidance — Ziad | Written answers for C-02/C-03, reflected in the owning design and affected issue acceptance criteria; no assumed override | Course response; blocks only affected transition/financial persistence decisions |

R/D issues above are a first release package, not the full implementation backlog. Contract outputs are concrete reviewable types/operations/scenarios, not open-ended research. Keep their review short and apply the existing PR/CRAFT templates. Assign subsequent coding slices against those outputs.

## Release implementation incrementally

After the foundation and the relevant contract are merged:

- Accounts: registration, seeded administration and role/session enforcement.
- Flights: airline/flight/cabin management and search, then atomic holds and payment integration.
- Hotels: hotel/room/calendar management and search, then multi-room reservation and payment integration.
- Itineraries: owned itinerary/day/activity operations and mandatory calculator/FX; no booking-link dependency.
- Community: posts/comments/likes and visibility, then reporting/search/author integration.
- Shared: reference APIs, target-scoped media and recipient notifications/audit as their consuming slices need them.

Each coding issue identifies its own blocker links, approved contract references, integration dependencies, shared files, acceptance criteria and verification. Full implementation concurrency needs explicit shared-file ownership; contract tasks can start while the single bootstrap owner establishes the common environment.

## Proposed backend delivery windows

All dates are Africa/Cairo calendar dates. Exact submission time remains unknown. Replan from demonstrated progress; no guaranteed completion or assumed hours per teammate.

| Iteration | Dates | Intended exit evidence |
| --- | --- | --- |
| Foundation and first slices | 10–12 November 2026 | Repository/board usable; clone/start/configuration baseline; relevant contracts reviewed; reference slice and initial domain paths working |
| Core workflows and integration | 13–16 November 2026 | Mandatory normal paths integrated; booking/payment work advanced as clarifications permit; real database and Stripe test checks begin early |
| Completion and submission readiness | 17–20 November 2026 | Remaining mandatory behavior, race/failure/permission checks, clean-clone rehearsal, Swagger walkthrough, contribution/AI records and submission preparation |

These dates expose schedule risk; they do not justify leaving integration until the final window or dropping mandatory requirements. Keep automatic booking-budget linking, Docker, social extensions and other bonuses in a later backlog.

## Meaning of working

Repository readiness means teammates can find the rules, pick assigned Ready issues, branch, run defined checks and submit reviewable PRs. Application readiness additionally requires verified clean-clone startup, correct API behavior, authorization, real transaction/failure evidence and mandatory requirement traceability. These are separate acceptance outcomes.

## Inputs for publication

The repository name is settled: `elshayeb0/kfc-airbnb-dupe`. Actual teammate GitHub handles are needed for invitations/assignees/CODEOWNERS, but their absence does not block owner bootstrap or preparing named issue bodies. Package versions are pinned in committed manifests. Service credentials remain operational setup; never put credentials in issues or documentation.
