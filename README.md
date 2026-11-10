# kfc-airbnb-dupe

Software Project I, Winter 2026. Current stage: architecture and field-level data design. There is no application implementation or configured external environment yet.

## Start here

- [Current project plan and agreed decisions](docs/PROJECT_PLAN.md)
- [Repository launch and first issue package](docs/REPOSITORY_LAUNCH.md)
- [Backend data design and schema index](docs/superpowers/specs/2026-11-09-backend-data-design.md)
- [Schema review, collection layout, and relationship diagrams](docs/schema/README.md)
- [AI task workflow and CRAFT brief](docs/AI_WORKFLOW.md)
- [Agent instructions](AGENTS.md)
- [AI contribution log](AI_PROMPTS.txt)

The authoritative functional source is `Final_ SP1_Reviewed_Requirements.xlsx`, read together with `Project Description.pdf`. `Mock Data.xlsx` supplies the reference identifiers used in evaluation. The course labs supply learning and workflow context; the final specification takes precedence when examples differ.

## Milestones

- Backend and Swagger evaluation: **20 November 2026**.
- Frontend and integration: **11 December 2026**.
- The sources do not specify submission times. Confirm them through the course channel.

## Current validation

With Node.js installed, run:

```sh
node tools/check-project-plan.mjs
node tools/check-repository-hygiene.mjs
```

This checks planning artifacts and source snapshots. Backend build, runtime, database, and payment checks become available after application bootstrap. No `npm` application commands are defined yet.

The hygiene check requires a Git checkout and checks tracked paths plus a limited set of credential patterns; it does not guarantee complete secret detection. CI currently uses Node 24.15.0 for these dependency-free checks. The application runtime/package compatibility will be verified in the bootstrap issue.

`Course Slides/` remains local teaching material and is excluded from the repository; it includes a file exceeding GitHub's ordinary file-size limit. Teammates can consult their course copies. The project description, reviewed requirements, mock data and derived snapshots are included.

## Planned environment

One NestJS backend, one Next.js frontend, and one shared MongoDB Atlas application database. Native Node/npm is the required development path; exact compatible versions will be verified and pinned during bootstrap. Docker, extra agent tools, MCP servers, and skills are optional.

Application startup instructions will be added when the bootstrap task supplies working commands. See the project plan for setup order and ownership.
