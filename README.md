# kfc-airbnb-dupe

Software Project I, Winter 2026. A feature-based NestJS backend and Next.js frontend in one npm workspace. The starter includes private domain persistence, reference-data APIs, registration/login/session enforcement and a small working browser interface. The remaining travel workflows are implementation work, not completed features.

## Run locally

Use Node **24.22.2** and npm **11.21.2**. If Node bundles another npm version, invoke commands with `npx --yes npm@11.21.2` in place of `npm`; no global npm installation is required. From the repository root:

```sh
npm ci
npm run setup:env
npm run check:config
npm run dev
```

Open [the web app](http://localhost:3000) and [Swagger](http://localhost:4000/api/docs). Initial configuration deliberately starts the API without a database: liveness and Swagger work; readiness returns 503 and account/reference features require the database setup below. There is no substitute data or fake login.

Ziad verified the pinned toolchain with a clean dependency installation, the complete check command (including 12 integration scenarios), and the Chromium browser smoke. Atlas verification remains separate.

Follow [SETUP.md](docs/SETUP.md) to enable MongoDB Atlas, apply collection validators/indexes, seed references/admin and run verification. Credentials stay in ignored local files. Atlas has not yet been provisioned or verified for this project.

## Team reading path

README → [SETUP](docs/SETUP.md) → assigned GitHub issue → owning domain reference → code/tests. AI tools also read [AGENTS.md](AGENTS.md).

- [Architecture and ownership](docs/ARCHITECTURE.md)
- [Scope, decisions and unresolved questions](docs/DECISIONS.md)
- [Contribution, issues, PRs and CRAFT](docs/CONTRIBUTING.md)
- Domains: [Accounts](docs/domains/accounts.md), [Flights](docs/domains/flights.md), [Hotels](docs/domains/hotels.md), [Payments](docs/domains/payments.md), [Itineraries](docs/domains/itineraries.md), [Community](docs/domains/community.md), [Shared/reference](docs/domains/shared.md)
- [Requirement provenance](docs/requirements/README.md) and [AI contribution log](AI_PROMPTS.txt)

GitHub Issues/Projects own assignments and progress. [Historical foundation documents](docs/archive/README.md) are optional background. Old document paths contain compatibility pointers so existing issue links continue to lead to current references.

The authoritative functional source is `Final_ SP1_Reviewed_Requirements.xlsx`, read with `Project Description.pdf`. `Mock Data.xlsx` supplies evaluation reference identifiers. Derived source snapshots live in `docs/requirements/`. `Course Slides/` stays local; teammates use their course copies.

## Layout and checks

`apps/api` owns HTTP, domain operations and private Mongoose persistence. `apps/web` owns the Next.js view and calls Nest through a same-origin `/api` proxy. `tools` contains reproducible setup and verification scripts. One committed lockfile controls both apps; Docker and AI tooling are optional.

```sh
npm run check
npx playwright install chromium
npm run test:browser
```

Integration and browser checks use isolated real MongoDB replica sets, never the shared application database. They verify the starter, not all course business requirements. See setup guidance for native MongoDB binary selection and browser requirements.

## Milestones

- Backend and Swagger evaluation: **20 November 2026**.
- Frontend and integration: **11 December 2026**.

Exact submission times remain unconfirmed. Booking holds, inventory transactions, payments/refunds, itinerary/FX operations, moderation and full product screens remain subsequent work. C-02/C-03 course clarification gates remain explicit in the [design register](docs/DECISIONS.md#contract-review-register).
