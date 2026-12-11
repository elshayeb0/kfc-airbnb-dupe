> Evaluation release: EGP transaction contracts are incompatible with existing USD data. Only a fresh isolated `aero_eval_egp_` database may be selected for this source. No existing production/development database is migrated or relabeled. Render Free only; this document does not authorize deployment or database operations. Historical production checkpoints below retain their original USD-release scope.

# Cloud deployment plan (PDF §7.3, optional bonus)

**Current status (11 December 2026): production Atlas initialized and migrated; public hosting is not deployed.** The latest owner deployment checkpoint reports 40 production records, zero detected migration issues, and passing runtime readiness checks using setup credentials. This production readiness is separate from shared-development database readiness. Render billing restrictions block service launch; issue #31 tracks resolution or alternate hosting. `release/aero-demo` is at `bb2d0d20a058ba2bdbf7130c0ad18cf80bee1dc2`. This is deployment preparation and release evidence, not a public deployment or PDF §7.3 acceptance. No secrets or credentials are recorded here.

Read [current project status](CURRENT_STATUS.md) for release acceptance and [issue #31](https://github.com/elshayeb0/kfc-airbnb-dupe/issues/31) for the owner follow-up. This runbook covers deployment configuration; it does not authorize deployment actions or shared-development database mutations.

## 1. Production shape

```text
Browser ──HTTPS──▶ platform TLS ──▶ one container
                                     ├─ Next.js  (public, 0.0.0.0:$PORT) ── /api/* rewrite ─┐
                                     └─ NestJS API (private, localhost:4000) ◀───────────────┘
                                                └──TLS──▶ MongoDB Atlas (production database)
                                                └──HTTPS─▶ Stripe test mode, FXRatesAPI, optional SMTP
```

- The browser only ever talks to the web origin. Next.js proxies `/api/*` to the API through the server-only `API_INTERNAL_URL`, as in development ([authentication transport](DEVELOPER_GUIDE.md#authentication-transport-and-limits)).
- This keeps the `__Host-` cookie, `SameSite=Strict` and exact-`Origin` design unchanged: there are no cross-site requests, no CORS and no second public hostname.
- The API keeps its private localhost bind. The start script selects IPv4-first DNS for that process, so it listens on 127.0.0.1 and matches the explicit internal rewrite target. It is never exposed directly.
- [`deploy/start-production.mjs`](../deploy/start-production.mjs) starts both built processes and stops the container if either exits, so the platform restarts it.
- The API must run as an **always-on process**. The hotel maintenance worker, the Stripe recovery worker and (with #24) the email outbox worker are in-process timers. Serverless functions or sleeping free instances would stop them.

## 2. Recommended hosting: Render (one Docker web service)

| Need | Why Render fits |
| --- | --- |
| HTTPS | Managed TLS certificates for `*.onrender.com` and custom domains |
| One long-running container | Docker web service, Render Free only; sleeping pauses workers and makes the first request slow. No paid instance or upgrade is authorized |
| Health-gated deploys and rollback | `healthCheckPath` gates traffic on `/api/health/ready`; any earlier successful deploy can be redeployed in one click |
| Secrets | Dashboard environment variables (`sync: false` in [`render.yaml`](../render.yaml)), never in git |
| Atlas network rules | Allowlist the service’s outbound CIDR ranges from the Render dashboard; dedicated static outbound IPs are a separate option |
| GitHub | Deploys from the repository; `autoDeployTrigger: off` keeps deploys deliberate |

Render Free is the sole authorized deployment target. No alternative host or paid upgrade is authorized. Sleeping-instance worker timing must be qualified separately; no deployment bonus acceptance is claimed.

Prepared files:
- [`Dockerfile`](../Dockerfile): pinned Node 24.22.2 and npm 11.21.2, `npm ci`, builds both apps, prod-only runtime dependencies, runs as the `node` user.
- [`.dockerignore`](../.dockerignore): keeps `.env*`, dependencies, builds, tests and course material out of the build context.
- [`render.yaml`](../render.yaml): the Render blueprint, using the [current Blueprint fields](https://render.com/docs/blueprint-spec).
- [`deploy/start-production.mjs`](../deploy/start-production.mjs): starts and supervises both processes.

## 3. Production environment variables (names only)

API (validated by `apps/api/src/platform/config.ts`; production refuses HTTP origins and a disabled database):

| Name | Production value / note |
| --- | --- |
| `NODE_ENV` | `production` |
| `API_PORT` | `4000` (private, inside the container) |
| `API_ORIGIN`, `WEB_ORIGIN` | Both the public HTTPS origin, e.g. `https://giu-airbnb.onrender.com` (single origin; exact match, no path) |
| `DATABASE_ENABLED` | `true` |
| `DATABASE_NAME` | A fresh isolated EGP evaluation database named `aero_eval_egp_<name>`; never any existing USD database |
| `MONGODB_URI` | Secret: the production runtime user's SRV URI |
| `AUTH_SECRET` | Secret: ≥ 32 random characters, new for production |
| `STRIPE_SECRET_KEY` | Secret: `sk_test_…` (the code accepts test-mode keys only) |
| `STRIPE_WEBHOOK_SECRET` | Secret: the `whsec_…` of the production webhook endpoint (§5) |
| `FX_RATES_API_KEY` | Secret, optional: the daily FX refresh |
| `FLT27_ENABLED`, `FLT27_ISOLATED_ACCEPTANCE_ENABLED` | Both default false. Keep both disabled until separately qualified and owner-approved; see [FLT-27 configuration and migration gates](FLT-27_IMPLEMENTATION.md#completion-candidate-and-deployment-configuration). Never use isolated acceptance in production. |
| `BONUS_IDENTITY_ENABLED`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `EMAIL_PAYLOAD_KEY` | Only once the #24 identity bonus is merged and enabled; otherwise leave unset |

Web:

| Name | Note |
| --- | --- |
| `API_INTERNAL_URL` | `http://127.0.0.1:4000`. Needed **at build time** (Next.js bakes the rewrite target into the build) and at runtime; set in the Dockerfile. |
| `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` | Public Stripe test key (`pk_test_…`) from the same Stripe environment as the API keys. Render passes it to the Docker build; set it before building or rebuild after changing it. |
| `PORT` | Assigned by the platform; the public listener |

Never set `ADMIN_EMAIL` / `ADMIN_PASSWORD` on the running service. They are only for the one-time owner seed in §7.

## 4. Origins and cookies

- Set `WEB_ORIGIN` and `API_ORIGIN` to the same public HTTPS origin. Origin verification and CORS accept exactly these values (`bootstrap.ts`).
- Cookies stay `__Host-travel_access` / `__Host-travel_refresh`: `Secure`, `HttpOnly`, `SameSite=Strict`, `Path=/`, no `Domain`. Platform TLS satisfies `Secure`.
- **Never disable `Secure` or relax `SameSite`** to work around a configuration problem; fix the origin instead.
- After choosing a custom domain, update both origins together and redeploy, then register the new webhook URL (§5).

## 5. Stripe webhook (test mode)

1. In the Stripe Dashboard **test mode**, open Developers → Webhooks and add the endpoint `https://<public-origin>/api/payments/webhook`.
2. Select these events, which the settlement handler classifies:
   - `payment_intent.succeeded`, `payment_intent.payment_failed`, `payment_intent.canceled`, `payment_intent.processing`;
   - `refund.created`, `refund.updated`, `refund.failed`, `charge.refund.updated`.
3. Copy the endpoint's signing secret into `STRIPE_WEBHOOK_SECRET` and redeploy.
4. Verify signatures end to end: send a test event from the Dashboard (or `stripe trigger payment_intent.succeeded`) and expect a 2xx with a stored receipt.
   - The request passes through the Next.js rewrite, so this checks that the raw body reaches the API byte for byte.
   - If verification fails, stop and investigate. Do not weaken signature checking.

## 6. MongoDB Atlas: network and users

- Use a **dedicated production database** (`giu_airbnb_prod`), preferably on its own cluster or project, so a deployment can never touch shared development data.
- Network access:
  - Add every outbound CIDR range shown for the service in Render’s Connect → Outbound panel to the Atlas access list ([Render outbound IPs](https://render.com/docs/outbound-ip-addresses)). The ranges are shared across services in the region; dedicated static IPs are a separate option.
  - Avoid `0.0.0.0/0` for production. If the plan has no static IPs, document the risk and rely on strong, unique credentials.
- Create a **separate production runtime database user**, distinct from every development login:
  - Use the same least-privilege role as development runtime logins (`find`, `insert`, `update`, `remove`, `listCollections`, `listIndexes` on the production database only; see [Atlas privileges](DEVELOPER_GUIDE.md#atlas-privileges-and-ownership)).
  - Its URI goes only into `MONGODB_URI` on the platform.
- Keep a separate **owner** login (`readWrite` + `dbAdmin` on the production database) for preflight and migration. It is never configured on the running service.

## 7. Build, start, health check and migration runbook

- **Build (platform):** `docker build` with the [`Dockerfile`](../Dockerfile). It runs `npm ci`, `npm run build --workspace @giu/api` and `npm run build --workspace @giu/web`.
- **Start:** `node deploy/start-production.mjs`. It runs the API (`apps/api/dist/main.js`) and `next start --hostname 0.0.0.0 --port $PORT`.
- **Health:**
  - Readiness `GET /api/health/ready` returns 200 only when the API is up and connected to MongoDB, and it is proxied through Next.js, so it checks both processes.
  - Liveness is `GET /api/health/live`.
  - At startup the API runs `assertSetupReady`; it **refuses to start** if the production validators or indexes are missing.

**Migration runbook (owner only, from a trusted machine, before the first start and before deploying any schema change):**
1. Pause the service's writers (suspend the service, or deploy during an agreed window).
2. Point a local, never-committed environment at the production database with the **owner** login: `MONGODB_URI` and `DATABASE_NAME=giu_airbnb_prod`.
3. `npm run db:preflight`. It is read-only; review every reported issue and stop if any needs deliberate repair.
4. `npm run db:migrate`. This adopts existing records safely, then applies the reviewed validators and indexes. It is repeatable.
5. First deployment only:
   - Run `npm run seed:reference`.
   - Set `ADMIN_EMAIL` / `ADMIN_PASSWORD` privately, run `npm run seed:admin`, then remove both values.
6. Resume or deploy the service, then run the smoke tests (§8).

Bonus PRs add collections (#71 favourites; #73 identity tokens and the email outbox) and the `users.emailVerifiedAt` validator field. Run the runbook after merging them, before deploying the image that contains them.

## 8. Smoke-test checklist (after every deploy)

- [ ] `GET https://<origin>/api/health/ready` → 200; `/api/docs` (Swagger) loads.
- [ ] Register, sign in, `GET /api/auth/me`, refresh, sign out. Cookies show `__Host-`, `Secure`, `HttpOnly` and `SameSite=Strict` in the browser.
- [ ] A cross-origin `POST` without the exact `Origin` is rejected (`ORIGIN_REJECTED`).
- [ ] Reference data lists (countries, cities, airports) show the seeded records.
- [ ] Administrator login: create an airline and a hotel, assign moderators, and configure policies, flights, rooms and availability.
- [ ] Traveller: search, preview, hold, accept the policy, pay with a Stripe test card. The webhook confirms the booking within the hold, and a notification appears.
- [ ] Cancel a confirmed booking and see the verified refund status; FX rates (`GET /api/fx/rates`) answer, from the provider or the cache.
- [ ] Frontend (Milestone 2): every page loads over HTTPS without mixed-content or console errors, and the main flows work end to end.
- [ ] Readiness remains healthy and logs contain no `startup_failed` errors.

## 9. Rollback

- **Application:** redeploy the previous successful deploy from the Render dashboard. Health checks keep traffic on the old version until the new one is ready.
- **Schema:** migrations are additive and preserve data. Before rolling back across a schema change, check that the older image can still write under the newer validators.
  - Example: once `users.emailVerifiedAt` is required as a nullable field, an older image that omits it would fail user inserts.
  - If not, the owner restores the previous release's validators by running that release's `db:setup` from a trusted machine. Never drop collections or indexes.
- **Data:** never delete booking, payment or refund history. Restore from an Atlas backup only as an explicit owner decision.
- **Secrets:** rotating `AUTH_SECRET` signs every user out. Rotating `STRIPE_WEBHOOK_SECRET` must happen together with the Stripe endpoint.

## 10. Verification boundary

Locally verified against the production Docker image: both application builds, runtime-only dependencies, bundled Unicode PDF generation, non-root execution, migration and reference seeding on a disposable MongoDB replica set, the public web page, proxied readiness/reference/authentication, secure-cookie flags and shutdown. The API uses IPv4 localhost consistently with the image's rewrite target.

No public service or public application URL is available. Production Atlas initialization and runtime readiness are recorded above, but do not establish a deployed service. Public HTTPS, webhook configuration, production SMTP/Google settings where enabled, populated browser workflows and PDF §7.3 acceptance remain outstanding.
