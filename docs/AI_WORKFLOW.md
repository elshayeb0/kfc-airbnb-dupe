# AI-assisted task workflow

## Purpose

Give each teammate a reusable task briefing and a reliable way to resume work. The project requires understanding and review of submitted code; using an AI tool does not transfer responsibility for it.

## Begin a task

1. Read `AGENTS.md`, the current project plan, the assigned issue, relevant requirement IDs, and the owning module's contract.
2. Inspect the current branch, working changes, implementation, and dependency versions. A chat summary does not establish current code behavior.
3. Confirm actual prerequisites. Coordinate changes to shared files and contracts before parallel implementation.
4. Give the assistant the CRAFT brief below. Ask it to identify assumptions and cite the relevant project sources before changing business behavior.

## CRAFT brief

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

## Build and verify

- Work in a small reviewable slice. Define a meaningful failing integration/smoke scenario first where it is needed, then implement and verify it.
- Trace a slice through DTO validation, owning-domain operations, persistence, controller, API documentation, and verification. Frontend pages join their feature in milestone two.
- Keep business calculations in pure functions and explain their inputs and assumptions.
- Use current primary framework/provider documentation for the installed versions when researching behavior.
- Review the result against the requirement, MVC boundaries, ownership, security, and existing code. Run the checks rather than relying on an assistant's completion claim.
- Log important accepted and rejected AI suggestions. The developer reviews the diff and understands the code before sharing a change by PR or an authorized direct owner update under the current workflow policy.

## AI_PROMPTS.txt

Record material assistance throughout development: date, student, tool, requirement/task IDs, important prompt text or a clearly labelled summary, how output was used, review decisions, and actual verification.

For a long conversation, a chronological account of material contributions is acceptable under the course description. Do not copy secrets or entire irrelevant conversations. Distinguish proposals from approved decisions and completed implementation.

The root log is the submission artifact. Until a validated consolidation mechanism is chosen, contributors append their own clearly delimited entries and coordinate nearby edits; no assumption that every tool records prompts automatically. If merge conflicts arise, preserve both contributions in chronological order.

## Context and optional tools

Use a fresh task-focused session when old context becomes misleading. Restore it from current project files, not from an unverified memory summary. Keep useful explanations; token optimization should remove repeated context, not the reasoning students need to learn.

Skills are reusable task playbooks; MCP servers connect assistants to tools or documentation; hooks automate local checks; subagents provide bounded investigation or review. These are optional personal tools. CI and repository rules provide the shared executable checks.

Spec Kit is a possible aid for planning and consistency checks, not an installed dependency or a mandatory teammate workflow. Lab 3 describes graded constitution/spec/plan/task artifacts; confirm submission mechanics with staff and preserve the underlying reviewed artifacts regardless of tool choice.
