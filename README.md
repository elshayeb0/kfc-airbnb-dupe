# GIU Airbnb

**A travel booking, itinerary-planning, and community platform**  
*German International University (GIU) · Software Project I · Winter 2026*

**Milestone 1: Backend Implementation & Swagger Demonstration** · **Status: Verified**

GIU Airbnb brings flight and hotel reservations, trip planning, budget tracking, and travel stories into one platform. Milestone 1 delivers a modular **NestJS REST API**, a shared **MongoDB Atlas** data layer, and **OpenAPI/Swagger** documentation. A **Next.js** web application is maintained in the same repository; the full frontend experience is outside the Milestone 1 backend acceptance scope.

> **Evaluation reference:** Milestone 1 was verified on [`develop` at `f1276d4`](https://github.com/elshayeb0/kfc-airbnb-dupe/commit/f1276d467bdcc1989e010e791224a7089a9763b9). See [acceptance evidence](#verification-and-acceptance-evidence) for the exact scope and limitations.

## Contents

- [Milestone 1 deliverables](#milestone-1-deliverables)
- [System architecture](#system-architecture)
- [Technology stack](#technology-stack)
- [Getting started](#getting-started)
- [API documentation and demonstration](#api-documentation-and-demonstration)
- [Verification and acceptance evidence](#verification-and-acceptance-evidence)
- [Repository structure](#repository-structure)
- [Project team](#project-team)
- [Additional documentation](#additional-documentation)

## Milestone 1 deliverables

| Domain | Backend capabilities |
| --- | --- |
| **Accounts & Administration** | Registration, secure sessions, login protection, role-scoped access, account lifecycle, and administrative operations. |
| **Flights** | Airline and flight management, cabin inventory, flight search, seat holds, booking lifecycle, cancellation, and refund coordination. |
| **Hotels** | Hotel and room management, stay availability, multi-room reservation holds, booking lifecycle, cancellation, and reviews. |
| **Payments** | Stripe **test-mode** PaymentIntents, verified webhook processing, payment confirmation, refunds, idempotency, and recovery behavior. |
| **Itineraries** | Private itinerary editing, days and activities, budget calculations, exchange-rate integration, public discovery, and cloning. |
| **Travel Community** | Posts, tags, comments, likes, visibility controls, reporting, and administrative moderation. |
| **Shared Services** | Reference data, media handling, in-app notifications, audit records, and common API behavior. |

**Acceptance boundary:** The Milestone 1 evidence covers **99 verified mandatory backend requirements**. The requirements matrix separately identifies **5 frontend-only mandatory requirements**; those are not counted as backend-complete. Optional and deferred requirements are not presented as accepted deliverables.

See the [requirements coverage matrix](docs/requirements/foundation-coverage.json) for per-requirement verification and evidence.

## System architecture

The backend is a **modular monolith**: one deployable NestJS API with domain-owned operations and persistence boundaries, rather than separate microservices. Cross-domain booking and payment flows are composed through explicit interfaces; modules do not directly modify each other's private data models.

```mermaid
flowchart TB
    User[Traveler / Moderator / Administrator]
    Web[Next.js Web App]
    Docs[Swagger UI / API Client]
    Api[NestJS REST API]
    Domains["Domain modules: Accounts, Flights, Hotels, Payments, Itineraries, Community, Shared Services"]
    Db[(MongoDB Atlas)]
    Stripe[Stripe Test Mode]
    FX[FXRatesAPI]

    User --> Web
    User --> Docs
    Web -->|Server-side /api proxy| Api
    Docs -->|HTTP requests| Api
    Api --> Domains
    Domains -->|Mongoose · validated operations| Db
    Domains -->|Payment and refund requests| Stripe
    Stripe -->|Signed payment webhooks| Api
    Domains -->|Exchange-rate refresh| FX
```

**Key engineering decisions:**

- Domain-owned services enforce permissions and business rules beyond HTTP guards and DTO validation.
- MongoDB transactions, guarded writes, unique indexes, and idempotency keys protect critical booking and settlement operations.
- External provider operations are coordinated with durable application state; a Stripe call is not treated as part of a database transaction.
- Database migrations and reference-data seeding are explicit, owner-controlled operations—not automatic startup mutations.
- The application uses secure, HTTP-only authentication cookies and role-aware access controls.

For deeper implementation details, see the [backend architecture and business rules](docs/BACKEND.md).

## Technology stack

| Layer | Technologies |
| --- | --- |
| Backend | Node.js **24.22.2**, TypeScript, NestJS **12** |
| Frontend workspace | Next.js **16**, React **19** |
| Database | MongoDB Atlas, Mongoose **9** |
| API contracts | REST, OpenAPI / Swagger, class-validator |
| Authentication | Signed authentication/session tokens, secure HTTP-only cookies, role-based authorization |
| External integrations | Stripe **test mode**, FXRatesAPI |
| Verification | Node.js test runner, isolated MongoDB **8.0.38**, Playwright / Chromium |
| Engineering workflow | npm workspaces, GitHub Issues and Pull Requests, GitHub Actions |

The committed manifests and `package-lock.json` are the authoritative source for exact dependency versions.

## Getting started

### 1. Prerequisites

- Git and access to this repository.
- **Node.js 24.22.2** and **npm 11.21.2** (the versions pinned by the project).
- A prepared MongoDB Atlas development database and personal credentials for database-backed features.
- Stripe **test-mode** and FXRatesAPI credentials only when exercising those integrations.

### 2. Clone and install

```bash
git clone https://github.com/elshayeb0/kfc-airbnb-dupe.git
cd kfc-airbnb-dupe
git switch develop
node tools/check-environment.mjs
npm ci
npm run setup:env
```

`setup:env` creates ignored local environment files without overwriting existing configuration. It starts the API with database access disabled, which is sufficient for liveness and Swagger discovery **but not** for testing real business workflows.

### 3. Configure the API

Edit the ignored `apps/api/.env` file. For a prepared shared-development database, configure:

```dotenv
DATABASE_ENABLED=true
DATABASE_NAME=giu_airbnb_dev
MONGODB_URI=<your-personal-Atlas-connection-URI>
AUTH_SECRET=<privately-provided-shared-authentication-secret>
```

Set `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, and `FX_RATES_API_KEY` in the **same ignored file** when required for integration demonstrations. Use only Stripe **test-mode** credentials. Never commit secrets, real connection strings, or access tokens.

Database initialization and reference seeding are **owner-only** operations on the shared Atlas environment. Contributors and evaluators should use the prepared database rather than running migration or seed commands against it. See the [developer guide](docs/DEVELOPER_GUIDE.md#first-clone-and-daily-development) for setup and permissions.

### 4. Run the backend

```bash
npm run check:config
npm run dev:api
```

| Service | Local URL |
| --- | --- |
| Swagger UI | [http://localhost:4000/api/docs](http://localhost:4000/api/docs) |
| API readiness | [http://localhost:4000/api/health/ready](http://localhost:4000/api/health/ready) |
| API reference data | [http://localhost:4000/api/reference/countries](http://localhost:4000/api/reference/countries) |
| Next.js application (when started) | [http://localhost:3000](http://localhost:3000) |

For the web and API workspaces together, run `npm run dev` instead. On a correctly initialized database, readiness should succeed; a `503` indicates that configuration or database readiness still needs attention.

## API documentation and demonstration

**Swagger UI is the primary Milestone 1 demonstration interface:** [`http://localhost:4000/api/docs`](http://localhost:4000/api/docs).

The recommended walkthrough uses controlled test data, appropriate accounts/roles, and configured test providers:

1. **Reference data and accounts:** Inspect public reference endpoints, sign in with `POST /api/auth/login`, and verify the authenticated session using `GET /api/auth/me`.
2. **Flight lifecycle:** Search an eligible flight, preview a booking, create a seat hold, accept the applicable policies, and follow the test-payment confirmation flow.
3. **Hotel lifecycle:** Search availability, preview a multi-room stay, place a hold, confirm payment, and inspect the resulting reservation.
4. **Cancellation and settlement:** Cancel an eligible booking and inspect its recorded refund and associated notification. Stripe confirmations require **signed test webhook events**, not a client-asserted payment result.
5. **Trip planning:** Create or edit an itinerary, manage days and activities, inspect budget/currency calculations, and demonstrate public discovery or cloning.
6. **Community and administration:** Demonstrate posts and interactions, submit a report, perform authorized moderation, and inspect the audit history.

**Integration note:** Full settlement and live FX-refresh demonstrations require configured test credentials and appropriate reference data. Swagger availability alone does not prove that an external integration is configured on a new machine.

The source-of-truth course operation inventory is available in [`docs/requirements/api-inventory.json`](docs/requirements/api-inventory.json).

## Verification and acceptance evidence

The following results were recorded for the **verified Milestone 1 `develop` commit `f1276d4`**, not asserted as fresh results for later commits or an arbitrary developer machine.

| Verification | Recorded result |
| --- | --- |
| Isolated API tests | **562 passing API tests** against disposable MongoDB instances |
| Mandatory backend requirements | **99 verified**; 5 additional mandatory requirements identified as frontend-only |
| Running Swagger inventory | **110 mandatory course routes + 25 supporting routes** |
| Stripe integration | Real **test-mode** Flight and Hotel payments confirmed through signed provider events; cancellation refunds and notices verified |
| Database readiness | Atlas startup, collection validators, indexes, and reference reads checked |
| Authentication/browser smoke | Swagger login, authenticated session, secure cookie handling, and browser smoke verified |
| Code quality | Build, typecheck, lint, repository, and architecture-boundary checks included in the verification workflow |

**Evidence:** [Milestone 1 integration and acceptance issue #22](https://github.com/elshayeb0/kfc-airbnb-dupe/issues/22) · [Verification documentation](docs/DEVELOPER_GUIDE.md#evidence-boundary-and-remaining-work) · [Requirement-level coverage](docs/requirements/foundation-coverage.json).

To run the repository's automated checks locally from the root:

```bash
npm run check
npm run test:browser
```

These checks require the pinned toolchain and, for browser execution, local Chromium dependencies. Isolated tests use disposable test databases and must **never** target the shared Atlas application database. Passing tests substantiate their measured scenarios; they are not a claim of production deployment or production security certification.

## Repository structure

```text
kfc-airbnb-dupe/
├── apps/
│   ├── api/                  # NestJS API, domains, setup scripts, integration tests
│   └── web/                  # Next.js frontend workspace
├── docs/
│   ├── requirements/         # Source-traceable requirements and acceptance coverage
│   ├── api/                  # API contracts
│   ├── BACKEND.md            # Architecture, business rules, domain boundaries
│   ├── DEVELOPER_GUIDE.md    # Setup, workflows, checks, and evidence
│   └── REPOSITORY_STRUCTURE.md
├── tools/                    # Environment, quality, boundary, and browser tools
├── .github/workflows/        # Automated repository checks
├── AI_PROMPTS.txt            # Course-required AI-assistance record
└── package.json              # Workspace scripts and pinned toolchain
```

See the [full repository map](docs/REPOSITORY_STRUCTURE.md) for file-level details.

## Project team

| Contributor | Primary responsibility |
| --- | --- |
| **Ziad Elshayeb** — Project / Technical Lead | Accounts, authentication, administration, system architecture, integration, review, and final acceptance |
| **Ahmed Saadallah** | Payments, refunds, and critical settlement review |
| **Ahmed Dakroury** | Flights, airline management, inventory, holds, and booking operations |
| **Renad Osama** | Itineraries, budgets, exchange rates, discovery, and cloning |
| **Youssef Koury** | Hotels, availability, reservations, and reviews |
| **Hana Ahmed** | Community posts, engagement, reporting, and moderation |
| **Yaseen Zaki** | Reference data, media, notifications, and audit services |

Responsibilities reflect the project's agreed domain ownership; implementation can involve cross-domain contributions. Git history and pull requests preserve individual contribution attribution.

## Additional documentation

- [Developer guide](docs/DEVELOPER_GUIDE.md) — local setup, Atlas permissions, commands, and team workflow.
- [Backend design](docs/BACKEND.md) — architecture, contracts, persistence, and business invariants.
- [Repository structure](docs/REPOSITORY_STRUCTURE.md) — detailed file and folder descriptions.
- [Requirements and coverage](docs/requirements/foundation-coverage.json) — mandatory and deferred requirement traceability.
- [Course API inventory](docs/requirements/api-inventory.json) — required endpoints, grouped by course section.
- [AI-assistance record](AI_PROMPTS.txt) — course-required development assistance documentation.

---

*GIU Software Project I · Milestone 1 submission · Winter 2026*
