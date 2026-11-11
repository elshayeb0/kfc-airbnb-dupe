# kfc-airbnb-dupe

GIU Software Project I, Winter 2026. A travel platform for flights, hotel reservations, itinerary planning and community posts.

Built as one **NestJS API**, one **Next.js web app** and a shared **MongoDB Atlas** development database, managed through npm workspaces.

## Project status

The foundation includes private domain persistence, reference-data APIs, registration/login/session handling and a starter web interface. Complete booking, payment, itinerary and community workflows remain sprint work. See the [implementation status and verification evidence](docs/DEVELOPER_GUIDE.md#evidence-boundary-and-remaining-work).

## Quick start

Use Node **24.22.2** and npm **11.21.2**. From the repository root:

```sh
node tools/check-environment.mjs
npm ci
npm run setup:env
npm run check:config
npm run dev
```

Open the [web app](http://localhost:3000) and [API Swagger](http://localhost:4000/api/docs).

The generated environment starts with the database disabled. To use account/reference features, follow [Atlas configuration](docs/DEVELOPER_GUIDE.md#first-clone-and-daily-development) with your personal database login and the privately supplied shared development secret.

## Documentation

| Document | Use it for |
| --- | --- |
| [Developer guide](docs/DEVELOPER_GUIDE.md) | Setup, Atlas, commands, contribution rules, CRAFT, verification and sprint work |
| [Backend guide](docs/BACKEND.md) | Architecture, ownership, persistence conventions, decisions and domain business rules |
| [Repository map](docs/REPOSITORY_STRUCTURE.md) | Detailed explanation of files and folders |

## Contributing

Start from your assigned issue and follow the [development workflow](docs/DEVELOPER_GUIDE.md#github-and-contribution-rules). Detailed [sprint briefs](docs/sprint-tasks.json) and the [first implementation slices](docs/DEVELOPER_GUIDE.md#parallel-first-slices) define the work. GitHub Issues/Projects track live assignments and progress.
