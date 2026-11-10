# Contributing

Read [README](../README.md), complete [setup](SETUP.md), then read your assigned issue and its domain reference. [Architecture](ARCHITECTURE.md) owns responsibility/boundaries; [decisions](DECISIONS.md) owns scope and unresolved gates. GitHub Issues and [GIU Airbnb | Engineering Board](https://github.com/users/elshayeb0/projects/4) own live tasks and progress.

## GitHub and contribution rules

- The repository is public: `elshayeb0/kfc-airbnb-dupe`. The Project retains the name `GIU Airbnb | Engineering Board`. Contributor invitations have been sent; verify acceptance before assigning teammate issues.
- Long-lived branches: `main` for stable milestone releases; `develop` for integration.
- Short-lived feature/fix/refactor/docs branches originate from current `develop`. Follow the course's requirement-ID naming convention.
- Ziad approves teammates' PRs and is the only merger into `develop` and `main`.
- **Active owner-bootstrap exception:** Ziad can edit and push directly to develop or main without opening a PR or obtaining independent approval. Reviewer invitations and mandatory PR rules are not prerequisites for his current setup work. This exception stays active until Ziad explicitly changes it; no date, issue closure or assistant automatically ends it.
- Teammates continue to use feature branches and PRs reviewed/merged by Ziad. Independent review of Ziad's changes is welcome during bootstrap, but is not a gate. Revisit the normal owner-PR policy when Ziad decides bootstrap has ended.
- CI, source/secret hygiene, focused commits and preservation of unrelated work still apply. Prefer develop for routine integration and keep main's state deliberate; the bootstrap exception permits owner updates to either branch.
- The active branch ruleset targets main/develop: PRs with one Code Owner approval, dismissal of stale approvals, Repository checks, deletion protection and force-push protection. Ziad has an **Always allow** bypass preserving direct owner updates. Conversation resolution and strict up-to-date checks are off. Preserve this bypass during bootstrap; broader collaborator bypasses require explicit configuration work.
- CODEOWNERS alone does not require every listed owner to approve. Any domain-owner signoff beyond GitHub's built-in rule must be an explicit review policy/check.
- PRs are short: issue/requirements, resulting behavior, meaningful decisions/contracts, actual verification, AI contribution.
- Use conventional commits with relevant requirement IDs. Preserve meaningful individual contributions and pair-work attribution.
- Secrets protection combines ignored local files, scanning where available, checks, and review. Neither `.gitignore` nor hooks can guarantee that no secret is ever committed. A CI failure after a public push does not undo exposure.

## Branch naming

Branch from current develop using `feature/<REQ-ID>-<description>`, `fix/<REQ-ID>-<description>`, `refactor/<description>` or `docs/<description>`. Teammates submit PRs to develop. Only Ziad merges and promotes develop into main; his active bootstrap direct-update exception above remains in force.

## Issue readiness and dependency rules

Each implementation issue must state its requirement IDs, one accountable owner, allowed scope, contract references, prerequisites, acceptance scenarios, verification, and CRAFT briefing.

Distinguish:

1. **Blocking predecessors:** implementation that must be merged first.
2. **Contract prerequisites:** agreed types, states, schemas, and operation behavior that permit parallel work.
3. **Integration dependencies:** another feature with which the completed slice must work.
4. **Shared-file coordination:** package/lockfiles, application wiring, shared types, index setup, or cross-domain contracts.

Do not convert the workbook's dependency column directly into blocking edges. It contains functional cycles, including FLT-11/FLT-22 and relationships involving GEN-11. Resolve these into foundational contracts and a cycle-free implementation sequence. Dependencies reduce conflicts; focused branches, synchronization, and coordinated shared-file edits remain necessary.

## Project board and metadata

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

### View definitions

Ziad reports the Project setup finalized. These are the agreed view definitions; current membership/status remains manual and has not been independently inspected through the UI.

| View | Layout and filter | Display |
| --- | --- | --- |
| All Work \| Board | Board, grouped by Status; filter `repo:elshayeb0/kfc-airbnb-dupe is:issue` | Cards show assignees, labels and milestone. Keep Done visible initially. |
| All Work \| Table | Table; filter `repo:elshayeb0/kfc-airbnb-dupe is:issue` | Title, Status, Assignees, Labels, Milestone; Sub-issues progress when useful. |
| PR Review \| Queue | Table; filter `repo:elshayeb0/kfc-airbnb-dupe is:pr is:open` | Title, Status, Assignees and Reviewers where available. An empty queue is expected until PR items are added. |

Keep existing cards and update status from actual issue acceptance; do not reset completed work to Backlog. Issue #1's backend foundation is complete; #2 still needs Atlas verification. Add new issues and PRs manually while workflows are off. The issue remains the accountable work item. Area labels serve as components; no extra Component or Iteration field is required.

### Label and issue metadata rules

- Areas: accounts, flights, hotels, payments, itineraries, community, shared, foundation.
- Work kinds: setup, feature, bug, docs, tracking. Reserve tracking for parent/tracking issues.
- Additional qualifiers: accessibility; triage labels duplicate, invalid, question, wontfix.
- Normally select one area and one work kind, one accountable assignee, and the relevant course milestone. Cross-domain contributors coordinate through the issue and review; the owning domain remains accountable.
- Use the Project task (CRAFT) form with `[AREA]` titles and exact course requirement IDs in Context. Setup work without direct course IDs says so explicitly. The form does not automatically populate sidebar metadata or Project status.
- Milestones represent the two course delivery dates. Their exact submission times remain unconfirmed. Proposed sprint windows are planning guidance, not additional milestones.


Basis: [GitHub Projects guidance](https://docs.github.com/en/issues/planning-and-tracking-with-projects/learning-about-projects/best-practices-for-projects) and [iteration fields](https://docs.github.com/en/issues/planning-and-tracking-with-projects/understanding-fields/about-iteration-fields). Exact settings/permissions need verification on the created repository/Project.

## AI-assisted work and CRAFT


Give each teammate a reusable task briefing and a reliable way to resume work. The project requires understanding and review of submitted code; using an AI tool does not transfer responsibility for it.


### Begin a task

1. Read `AGENTS.md`, the architecture and decisions, the assigned issue, relevant requirement IDs, and the owning module's contract.
2. Inspect the current branch, working changes, implementation, and dependency versions. A chat summary does not establish current code behavior.
3. Confirm actual prerequisites. Coordinate changes to shared files and contracts before parallel implementation.
4. Give the assistant the CRAFT brief below. Ask it to identify assumptions and cite the relevant project sources before changing business behavior.

### CRAFT brief

```text
Context:
Read AGENTS.md and issue <number> / task <identifier>.
Relevant requirements: <IDs>.
Read <domain contract>, <existing implementation>, and current manifests.
Prerequisites already merged: <references or None>.
Approved contract dependencies: <references or None>.
Shared files requiring coordination: <paths or None>.

Role:
Act as a NestJS/TypeScript engineer working within <domain>.
Explain decisions and unfamiliar concepts clearly; the developer must be able
to explain and modify the result.

Ask:
Implement <one bounded behavior> within <allowed scope>.

Format:
State the intended behavior and important assumptions.
Implement the focused change and explain meaningful design decisions.
Report changed contracts, exact checks run, actual outcomes, and unverified work.
Provide the material AI-log entry.

Thresholds:
Done when <observable success and failure criteria>.
Respect ownership, authorization, transaction, privacy, and version rules.
No unrelated refactors, invented requirements, new dependencies, or service
setup outside this issue's authorized scope.
Surface unresolved business rules before implementing dependent behavior.
```

The issue should supply the values; teammates should not need to reconstruct the system from a large chat transcript. Root instructions hold universal rules. Domain contracts hold module-specific decisions. The task supplies only its own scope and acceptance criteria.

### Build and verify

- Work in a small reviewable slice. Define a meaningful failing integration/smoke scenario first where it is needed, then implement and verify it.
- Trace a slice through DTO validation, owning-domain operations, persistence, controller, API documentation, and verification. Frontend pages join their feature in milestone two.
- Keep business calculations in pure functions and explain their inputs and assumptions.
- Use current primary framework/provider documentation for the installed versions when researching behavior.
- Review the result against the requirement, MVC boundaries, ownership, security, and existing code. Run the checks rather than relying on an assistant's completion claim.
- Log important accepted and rejected AI suggestions. The developer reviews the diff and understands the code before sharing a change by PR or an authorized direct owner update under the current workflow policy.

### AI_PROMPTS.txt

Record material assistance throughout development: date, student, tool, requirement/task IDs, important prompt text or a clearly labelled summary, how output was used, review decisions, and actual verification.

For a long conversation, a chronological account of material contributions is acceptable under the course description. Do not copy secrets or entire irrelevant conversations. Distinguish proposals from approved decisions and completed implementation.

The root log is the submission artifact. Until a validated consolidation mechanism is chosen, contributors append their own clearly delimited entries and coordinate nearby edits; no assumption that every tool records prompts automatically. If merge conflicts arise, preserve both contributions in chronological order.

### Context and optional tools

Use a fresh task-focused session when old context becomes misleading. Restore it from current canonical project files, not from an unverified memory summary. Keep useful explanations; token optimization should remove repeated context, not the reasoning students need to learn.

Skills are reusable task playbooks; MCP servers connect assistants to tools or documentation; hooks automate local checks; subagents provide bounded investigation or review. These are optional personal tools. CI and repository rules provide the shared executable checks.

Spec Kit is a possible aid for planning and consistency checks, not an installed dependency or a mandatory teammate workflow. Lab 3 describes graded constitution/spec/plan/task artifacts; confirm submission mechanics with staff and preserve the underlying reviewed artifacts regardless of tool choice.

## Verification and delivery

Trace each required backend behavior through requirement -> issue -> contract/API operation -> verification scenario -> PR -> evidence. Keep frontend-only obligations visible for milestone two rather than marking all 104 workbook rows complete after backend delivery.

Verify permission/ownership rejection, validation, search/pagination, capacity and room overlap races, round-trip/multi-room rollback, expiry, duplicate webhooks/refunds, provider cancellation, price/policy preservation, review eligibility, private/hidden/draft visibility, budget recalculation, and clone independence.

Prefer meaningful integration/smoke checks and real MongoDB/Stripe test behavior. Use focused unit tests for stable datasets and pure calculations when needed. Do not invent passing results, production guarantees, or performance claims. Define measurable workload checks before claiming performance readiness.

Release small coherent workflows, not one ticket per PDF route. Finish mandatory backend work before bonuses; integrate early. A contract task can start before Atlas or unrelated course answers; a coding issue needs its own approved behavior and merged blockers. Do not assign completed reference/authentication starter work again. The original launch package and delivery-window estimates are [historical planning](archive/foundation/repository-launch.md), not a second backlog.
