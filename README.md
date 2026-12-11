<div align="center">

# aero

**Beyond the horizon.**

*Discover your next destination. Book your journey. Make it yours.*

German International University · Software Project I · Winter 2026

![Milestone](https://img.shields.io/badge/Milestone-02%20Frontend-6556B8?style=flat-square)
![Backend](https://img.shields.io/badge/Backend-M1%20Verified-238B72?style=flat-square)
![Acceptance](https://img.shields.io/badge/M2%20Acceptance-In%20Progress-B77936?style=flat-square)

[Experience](#the-experience) · [Architecture](#system-architecture) · [Quick start](#getting-started) · [Verification](#verification-and-acceptance) · [Team](#project-team)

<br>

<img src=".impeccable/reference/aero/master-reference.png" alt="Approved Aero homepage art-direction board showing the atmospheric Earth, editorial typography and integrated travel search" width="100%">

<sub>Approved homepage concept board — art-direction reference, not a screenshot of the running application.</sub>

</div>

---

## Current status

AERO is live at [aero-giu.onrender.com](https://aero-giu.onrender.com) on Render Free. The deployed checkpoint is `b0491c6e4f55a5389aaefe14f292cafec305fa62`. The local Milestone 2 consolidation adds the remaining teammate QA reports and scoped fixes. Final functional acceptance on the exact deployed revision is pending. See [current status](docs/CURRENT_STATUS.md) and the [Milestone 2 acceptance ledger](docs/requirements/MILESTONE_2_ACCEPTANCE.md).

## Overview

**aero** is a full-stack travel platform that connects flight and hotel reservations, personal itinerary planning, budget management and travel storytelling in one coherent experience.

Developed for Software Project I at the German International University, the project combines a modular **NestJS** backend with a cinematic **Next.js** frontend. The experience is designed around the traveler's journey — from discovering a destination to managing a reservation, planning each day and sharing the story afterward.

Milestone 1 established the backend and API acceptance baseline. Milestone 2 integrated the Aero frontend and user-facing workflows. Automated checks passed on the integrated release; final populated-environment acceptance remains in progress.

## The experience

| | Product area | Experience |
| :---: | --- | --- |
| 01 | **Discover** | Atmospheric Earth, destination imagery, editorial storytelling and integrated travel search. |
| 02 | **Flights** | One-way and round-trip discovery, cabin and passenger selection, reservation holds, checkout, booking history and cancellation. |
| 03 | **Hotels** | Destination and stay search, property details, room availability, reservation holds, checkout, booking history and reviews. |
| 04 | **Journey Studio** | Private itinerary planning, chronological days and activities, geographic exploration, transport, budgets and currency conversion. |
| 05 | **Community** | Travel stories, public author profiles, tags, comments, likes, reporting and public itinerary discovery. |
| 06 | **Account & operations** | Authentication, profiles, notifications, favourites, provider workspaces, administrator tools and content moderation. |

These are implemented product areas, not a claim that every requirement or end-to-end scenario has passed final acceptance. Feature availability depends on role, data, configuration and applicable feature flags.

### Journey Studio

<img src=".impeccable/reference/aero/journey-studio/01-master-composition.png" alt="Approved Journey Studio concept board showing the itinerary workspace, geographical canvas, activity stream and budget" width="100%">

<sub>Atmospheric Cartography — approved Journey Studio composition reference, not a runtime screenshot.</sub>

The Journey Studio brings itinerary editing, chronological day navigation, activities, contextual travel searches and recorded spending into a single workspace. Its local geographical overview uses persisted city data; schematic connections are not turn-by-turn navigation. The separately opened interactive map can use external map tiles.

## Design & engineering

Aero's visual language is built around **Orbital Passage × Atmospheric Descent**: a continuous atmospheric journey that combines editorial typography, planetary imagery, light and purposeful motion.

| Design foundation | Direction |
| --- | --- |
| **Typography** | Manrope Variable for operational interfaces; Instrument Serif for editorial display. |
| **Color** | Horizon, Opal and Afterglow gradient families, supported by shared semantic color tokens. |
| **Materials** | Solid, Atmospheric and Optical surfaces; restrained acrylic and directional reflections. |
| **Motion** | GSAP scroll choreography, Three.js / React Three Fiber spatial rendering and native interface transitions. |
| **Accessibility** | Keyboard-operable controls, visible focus, reduced-motion alternatives and static scene fallbacks. WCAG 2.2 AA is a target, not a certification. |

The homepage uses demand-based rendering and adaptive drawing-buffer limits. Essential information and travel actions remain available without WebGL. Dense transactional and administrative screens prioritize readable content and clear state over decorative effects.

The canonical visual direction, reference boards, interaction principles and outstanding design-validation work are documented in [DESIGN.md](apps/web/DESIGN.md) and [PRODUCT.md](apps/web/PRODUCT.md).

## System architecture

Aero uses a **modular monolith** with two application workspaces: a Next.js frontend and a single NestJS API. Domain services own their business rules and persistence; cross-domain operations use explicit interfaces instead of direct writes to another domain's private models.

```mermaid
flowchart TB
    U["Travelers · Provider Moderators · Administrators"]
    W["Next.js · Aero Web"]
    S["OpenAPI / Swagger"]
    A["NestJS REST API"]

    U --> W
    U -.-> S
    W -->|"Same-origin /api proxy"| A
    S --> A

    subgraph D["Domain-owned application services"]
        AC["Accounts & Administration"]
        FL["Flights"]
        HT["Hotels"]
        PA["Payments"]
        IT["Itineraries"]
        CO["Community"]
        FA["Favourites"]
        SH["Shared Services"]
    end

    A --> D
    D -->|"Mongoose · validated persistence"| DB[("MongoDB Atlas")]
    PA -->|"Test-mode payments / refunds"| ST["Stripe"]
    ST -->|"Signed webhooks"| A
    IT -->|"Exchange-rate refresh"| FX["FXRatesAPI"]
    SH -->|"Optional email outbox"| EM["SMTP"]
```

**Engineering principles**

- **Domain ownership:** business invariants and authorization are enforced by owning operations, not solely by frontend controls or HTTP guards.
- **Transactional integrity:** MongoDB transactions, guarded writes, unique indexes and idempotency keys protect inventory and booking state.
- **Payment integrity:** durable application state coordinates external Stripe operations; confirmation depends on verified provider outcomes, not a client-reported success.
- **Session integrity:** secure HttpOnly cookies and role-aware access controls support traveler, provider and administrative workflows.
- **Explicit database operations:** reviewed migrations and reference-data seeding are owner-controlled, not automatic startup mutations.

Read the [backend architecture and business rules](docs/BACKEND.md) for detailed contracts, ownership and persistence decisions.

## Technology stack

| Layer | Technologies |
| --- | --- |
| **Frontend** | Next.js 16, React 19, TypeScript, native CSS and shared design tokens |
| **Immersive experience** | Three.js, React Three Fiber, GSAP |
| **Interaction & mapping** | dnd-kit, MapLibre GL |
| **Typography** | Fontsource, Manrope Variable, Instrument Serif |
| **Backend** | Node.js 24.22.2, NestJS 12, TypeScript |
| **Persistence** | MongoDB Atlas, Mongoose 9 |
| **API contracts** | REST, OpenAPI / Swagger, class-validator |
| **Payments & exchange rates** | Stripe test mode, FXRatesAPI |
| **Optional email** | SMTP delivery and durable outbox |
| **Testing** | Node.js test runner, disposable MongoDB 8.0.38, Playwright / Chromium |
| **Delivery** | npm workspaces, GitHub Issues, pull requests, GitHub Actions |

The committed package manifests and `package-lock.json` are authoritative for exact package versions. Development AI tools are optional.

## Getting started

### 1. Prerequisites

| Requirement | Configuration |
| --- | --- |
| Node.js | `24.22.2` |
| npm | `11.21.2` |
| Git | Repository access |
| MongoDB | Owner-prepared EGP evaluation database and scoped credentials |
| Stripe / FXRatesAPI | Test integration credentials when demonstrating the respective workflows |

### 2. Clone and install

```bash
git clone https://github.com/elshayeb0/kfc-airbnb-dupe.git
cd kfc-airbnb-dupe
node tools/check-environment.mjs
npm ci
npm run setup:env
```

Check out the reviewed Milestone 2 revision before installing. The current public service runs the checkpoint listed above.

The environment setup command creates ignored local configuration files without overwriting existing settings. The default database-disabled configuration is suitable for liveness and API discovery, not database-backed product workflows.

### 3. Configure local services

Edit the ignored `apps/api/.env` file using credentials provided privately for an owner-approved EGP environment:

```dotenv
DATABASE_ENABLED=true
DATABASE_NAME=aero_eval_egp_<name>
AERO_EVALUATION_DATE=<YYYY-MM-DD>
AERO_EVALUATION_GENERATION=<positive-integer>
MONGODB_URI=<your-scoped-Atlas-connection-URI>
AUTH_SECRET=<privately-provided-authentication-secret>
```

The date and generation must match the database’s prepared evaluation identity. Transactions use EGP and integer minor units with neutral field names such as `amountMinor`. Itineraries retain their selected currency and use USD-based FX snapshots. Legacy USD databases require their original compatible source.

Configure `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` and `FX_RATES_API_KEY` in the same ignored file when exercising these integrations. Use Stripe **test-mode** credentials only. The web workspace uses `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` from the same Stripe sandbox. Optional identity and email features require their own approved configuration. Keep both FLT-27 flags disabled for deployment.

For the web workspace, follow the generated environment example and the [developer guide](docs/DEVELOPER_GUIDE.md#first-clone-and-daily-development). Keep the internal API destination and provider credentials server-side.

> **Important:** Never commit real credentials. Shared Atlas migration, initialization and reference seeding are owner-controlled operations. Contributors and evaluators should use the prepared database rather than independently running schema or seed commands against it.

### 4. Start Aero

```bash
npm run check:config
npm run dev
```

| Service | Local address |
| --- | --- |
| **Aero web application** | [localhost:3000](http://localhost:3000) |
| **Swagger API documentation** | [localhost:4000/api/docs](http://localhost:4000/api/docs) |
| **API readiness** | [localhost:4000/api/health/ready](http://localhost:4000/api/health/ready) |
| **Reference data** | [localhost:4000/api/reference/countries](http://localhost:4000/api/reference/countries) |

To run only the API, use `npm run dev:api`. A readiness response of `503` means configuration or database readiness requires attention.

## Demonstration walkthrough

The Milestone 2 demonstration starts in the Aero web application. Swagger remains available for inspecting the underlying API contracts.

| Step | Role | Demonstration |
| --- | --- | --- |
| 01 | Guest / traveler | Explore the homepage, discover destinations and begin a travel search. |
| 02 | Traveler | Sign in, complete a flight selection, preview the total and place a reservation hold. |
| 03 | Traveler | Search hotel availability, select rooms and review the reservation and its policies. |
| 04 | Traveler | Accept applicable policies, complete a Stripe test-mode payment and inspect booking status. |
| 05 | Traveler | Cancel an eligible booking and inspect the resulting refund and notification. |
| 06 | Traveler | Create an itinerary, manage days and activities, inspect budget conversion and explore its geographic overview. |
| 07 | Traveler | Discover and publish stories, interact with the community and report eligible content. |
| 08 | Moderator / administrator | Manage assigned providers, review eligible reservations, administer accounts and moderate content. |

Run the walkthrough with suitable demo data, configured test providers and authorized accounts. Payment confirmation requires verified Stripe events; a successful client-side interaction alone does not establish settlement.

For endpoint-level traceability, see the [course API inventory](docs/requirements/api-inventory.json) and [requirements coverage matrix](docs/requirements/foundation-coverage.json).

## Verification and acceptance

### Milestone 1 — Backend baseline

| Evidence | Recorded result |
| --- | --- |
| Mandatory backend requirements | **99 verified** of 104 mandatory workbook requirements; five are frontend-only |
| Optional workbook requirements | **10 accepted backend implementations** of 11 at the recorded M1 checkpoint; FLT-27 implementation was integrated later |
| API catalog | **150 implemented operations** at the recorded M1 checkpoint; FLT-27 was integrated later |
| Integration acceptance | **653 passing API scenarios** at `a1a4b50` on 28 November 2026 |
| Quality checks | Both workspace typechecks and lint, Docker production builds, browser and isolated production-image smoke |
| Shared Atlas | 52 collection validators and 97 registered indexes verified on 28 November 2026 |
| External providers | Recorded Stripe test-mode Flight/Hotel payment and refund evidence, plus live FX refresh |

These results describe the recorded Milestone 1 baseline, not a new test run against the current frontend release candidate.

### Current integrated release — 11 December 2026

The deployed EGP/frontend checkpoint passed governance, boundaries, lint, typecheck and production builds. The deployment checkpoint recorded seven HTTP 200 route checks and backend readiness. Earlier isolated checkpoints recorded 805/805 backend tests on `7699573` and 296/296 targeted browser checks on the frontend refinement. See the [Milestone 2 acceptance ledger](docs/requirements/MILESTONE_2_ACCEPTANCE.md) for the six original reports, exact evidence scope and remaining work.

### Historical Aero integration checkpoint — 9 December 2026

The following evidence is retained for its original checkpoint only. It predates the current integrated release and must not be used as current branch or acceptance status.

Automated release verification was completed on 9 December 2026 against the reviewed source checkpoint `280be07`.

| Area | Recorded result |
| --- | --- |
| Aero homepage, navigation and shared design system | Implemented |
| Core traveler, provider and administrative screen families | Implemented |
| Environment, repository, documentation and architectural checks | Passed |
| TypeScript, ESLint and production builds | Both application workspaces passed |
| Backend regression suite | **653/653 tests passed**; zero failures, cancellations or skips |
| Browser regression suite | Passed on rerun, including authentication, Community, moderation, keyboard interaction and responsive regression checks |
| Dependency security | **0 reported vulnerabilities** in full and production-only npm audits |
| Production dependency integrity | Existing production dependency lockfile entries preserved during development dependency remediation |
| Flight payment and refund | Isolated production-build browser checkout, signed Stripe settlement, PDF e-ticket, partial refund and inventory restoration verified |
| Hotel payment and refund | Isolated production-build browser checkout, signed Stripe settlement, full refund and inventory restoration verified |
| FX integration | Live exchange-rate refresh and itinerary currency conversion observed in isolated UAT |
| Shared demonstration data | Representative accounts and catalog batch verified; broader population and acceptance ongoing |
| Public deployment | Not claimed |

#### Verification boundaries

- The security remediation reduced reported development dependency findings from 13 to zero without changing existing production dependency lockfile entries.
- An initial browser regression run encountered a reference-data visibility timeout. The original-dependency control run and updated-dependency rerun passed. The underlying intermittent failure has not been conclusively diagnosed.
- Genuine Stripe test-mode payment and refund workflows were verified on an isolated production-build snapshot. Final representative replay against the exact committed release remains outstanding.
- Automated test counts represent their respective suites; overlapping targeted tests are not added together as unique acceptance scenarios.
- Final populated provider analytics, remaining role-based browser workflows, Journey Studio cloning and export, and broader accessibility acceptance remain in progress.
- Real email delivery depends on approved configuration. The current demonstration configuration does not establish SMTP delivery acceptance.
- Cross-platform verification beyond the recorded local environment remains subject to CI and further testing.

These results establish the automated release baseline, not unconditional acceptance of every product requirement or a claim of production deployment.

### Run the checks

From the repository root, with the pinned toolchain:

```bash
npm run check
npm run test:browser
```

The first command checks the environment, repository and contracts, architectural boundaries, type safety, lint, builds and API tests. The browser suite uses Playwright and requires its local Chromium dependencies.

Automated integration and browser tests must use disposable test databases, **never the shared Atlas application database**.

Track acceptance through [Milestone 1 issue #22](https://github.com/elshayeb0/kfc-airbnb-dupe/issues/22), [Milestone 2 issue #23](https://github.com/elshayeb0/kfc-airbnb-dupe/issues/23), and the [developer guide's evidence boundary](docs/DEVELOPER_GUIDE.md#evidence-boundary-and-remaining-work).

## Repository structure

```text
kfc-airbnb-dupe/
├── apps/
│   ├── api/                     # NestJS API, domains, setup and integration tests
│   └── web/                     # Aero Next.js application
│       ├── src/app/             # App Router, layouts and route-level styles
│       ├── src/components/      # Shared UI, navigation and design primitives
│       ├── src/features/        # Product workflows and immersive experiences
│       ├── src/lib/             # Typed API integration and shared utilities
│       ├── public/art/          # Runtime visual assets and attribution
│       ├── DESIGN.md            # Canonical visual direction
│       └── PRODUCT.md           # Product scope and commitments
├── .impeccable/reference/aero/   # Approved design contracts and concept boards
├── docs/
│   ├── requirements/            # Requirement, API and acceptance traceability
│   ├── api/                     # API contracts
│   ├── BACKEND.md               # Architecture and business invariants
│   ├── DEVELOPER_GUIDE.md        # Setup, workflows and evidence
│   └── REPOSITORY_STRUCTURE.md   # Detailed repository map
├── tools/                       # Environment, quality and browser checks
├── .github/workflows/           # Automated repository checks
├── AI_PROMPTS.txt               # Academic AI-assistance record
└── package.json                 # Workspace scripts and pinned toolchain
```

## Project team

| Contributor | Primary responsibility |
| --- | --- |
| **Ziad Elshayeb — Project & Technical Lead** | Accounts, authentication, administration, system architecture, Aero frontend direction, integration, review and final acceptance |
| **Ahmed Saadallah** | Payments, refunds and critical settlement review |
| **Ahmed Dakroury** | Flights, airline management, inventory, holds and booking operations |
| **Renad Osama** | Itineraries, budgets, exchange rates, discovery and cloning |
| **Youssef Koury** | Hotels, availability, reservations and reviews |
| **Hana Ahmed** | Community posts, engagement, reporting and moderation |
| **Yaseen Zaki** | Reference data, media, notifications and audit services |

The table reflects agreed primary domain responsibilities, not exclusive authorship. Git history and pull requests preserve individual and cross-domain contributions.

## Documentation

| Resource | Purpose |
| --- | --- |
| [Developer guide](docs/DEVELOPER_GUIDE.md) | Local setup, Atlas permissions, workflows and verification |
| [Backend design](docs/BACKEND.md) | Architecture, contracts, persistence and business rules |
| [Aero design system](apps/web/DESIGN.md) | Visual foundations, interaction and design direction |
| [Aero product definition](apps/web/PRODUCT.md) | Product capabilities, constraints and brand commitments |
| [Homepage direction contract](.impeccable/reference/aero/direction-contract.md) | Approved atmospheric homepage reference |
| [Journey Studio direction contract](.impeccable/reference/aero/journey-studio/direction-contract.md) | Approved itinerary workspace reference |
| [Repository structure](docs/REPOSITORY_STRUCTURE.md) | Detailed file and folder map |
| [Requirements coverage](docs/requirements/foundation-coverage.json) | Mandatory and bonus requirement traceability |
| [Course API inventory](docs/requirements/api-inventory.json) | Source-traceable course endpoints |
| [AI-assistance record](AI_PROMPTS.txt) | Material AI assistance, human decisions, review and verification |

## Academic transparency & visual assets

The project was developed collaboratively with AI-assisted planning, implementation and review. The [AI-assistance record](AI_PROMPTS.txt) documents material assistance, contributor decisions, verification results and unresolved limitations.

Approved concept boards document design intent. Runtime artwork and geographic assets have separate attribution records in [the artwork directory](apps/web/public/art/), including [destination photography](apps/web/public/art/destination-photos-credit.md), [Earth imagery](apps/web/public/art/earth-surface-credit.md) and [Journey Studio imagery](apps/web/public/art/journey-assets-credit.md). Attribution records are not a blanket license for redistribution; individual asset terms apply.

---

<div align="center">

**aero** · Beyond the horizon.

German International University · Software Project I<br>
Milestone 2 — Frontend Implementation & Integration · Winter 2026

<sub>Academic project · Stripe test-mode integration · Final release acceptance in progress</sub>

</div>
