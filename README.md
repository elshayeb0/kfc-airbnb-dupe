# kfc-airbnb-dupe

GIU Software Project I, Winter 2026. A travel platform for flights, hotel reservations, itinerary planning and community posts.

Built as one **NestJS API**, one **Next.js web app** and a shared **MongoDB Atlas** development database, managed through npm workspaces.

## Project status

Milestone 1 is the NestJS backend and Swagger demonstration. The API covers accounts, Flights and Hotels, Stripe test-mode settlement, itineraries and currency conversion, community moderation, and Shared media, notifications and audit. See the [verification evidence](docs/DEVELOPER_GUIDE.md#evidence-boundary-and-remaining-work).

## Quick start

Use Node **24.22.2** and npm **11.21.2**. From the repository root:

```sh
node tools/check-environment.mjs
npm ci
npm run setup:env
npm run check:config
npm run dev:api
```

Open [Swagger UI](http://localhost:4000/api/docs). The generated environment starts with the database disabled. Configure your personal Atlas login and private application secret in the ignored API environment file, then restart the API. Follow the [Atlas setup and reference seed instructions](docs/DEVELOPER_GUIDE.md#first-clone-and-daily-development) for the evaluation database.

### Milestone 1 Swagger walkthrough

Use test data and the intended role for each flow. Sign in via `POST /api/auth/login` and confirm the session with `GET /api/auth/me`. Use the Flight and Hotel routes to search, preview, place a hold, accept policies, and inspect the booking after Stripe test-mode settlement. Cancel an eligible booking and check its refund and notifications. Demonstrate itinerary edit and public clone, currency conversion, and community reporting and moderation, then inspect the audit log as an administrator. Configure Stripe test mode and FXRatesAPI using the names in [the API environment example](apps/api/.env.example).

## Documentation

| Document | Use it for |
| --- | --- |
| [Developer guide](docs/DEVELOPER_GUIDE.md) | Setup, Atlas, commands, contribution rules, CRAFT, verification and sprint work |
| [Backend guide](docs/BACKEND.md) | Architecture, ownership, persistence conventions, decisions and domain business rules |
| [Repository map](docs/REPOSITORY_STRUCTURE.md) | Detailed explanation of files and folders |

## Contributing

Start from your assigned issue and follow the [development workflow](docs/DEVELOPER_GUIDE.md#github-and-contribution-rules). Detailed [sprint briefs](docs/sprint-tasks.json) and the [first implementation slices](docs/DEVELOPER_GUIDE.md#parallel-first-slices) define the work. GitHub Issues/Projects track live assignments and progress.
