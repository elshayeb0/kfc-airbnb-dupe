# Identity, sessions and administration

## Responsibility and owner

Accounts owns identity and sessions; administration orchestrates owning-domain operations, never foreign model writes. Accountability: **Ziad**; the canonical full [owner table](../ARCHITECTURE.md#final-responsibility-map) defines coordinated contributions and merge authority.

## Requirement references

Mandatory owning-family records: ACC-01, ACC-04, ACC-05, ACC-06, ACC-07a, ACC-08, ACC-09, ACC-10, ACC-11, ACC-12, ACC-13, ACC-14, ACC-15, ACC-16, ACC-17, ACC-18, ACC-19. Read exact source wording and dependency IDs in [requirements.json](../requirements/requirements.json); the original workbook is authoritative. Related cross-domain references: GEN-07, GEN-10, GEN-13.

Bonus owning-family records are separate from mandatory scope: ACC-02, ACC-07.

## Implementation status

- **Implemented:** Starter registration/login/me/refresh/logout, administrator seed, role guards and provider-scope predicates exist; full account administration and lifecycle effects do not.
- **Approved:** Only conventions explicitly recorded in [DECISIONS.md](../DECISIONS.md) and the approved foundation scope. This does not approve every proposed business operation below.
- **Proposed:** Remaining operation contracts, workflow guards and unimplemented persistence detail below; task-specific approval is still required.
- **Blocked or unresolved:** C-04; see the [contract-review register](../DECISIONS.md#contract-review-register). A gate blocks affected behavior, not unrelated work in this domain.

## Business rules and persistence design

The retained design notes preserve business invariants and unimplemented schema proposals. For implemented field types, validation and indexes, the linked source code is authoritative; update it when behavior changes. DTOs/Swagger own the implemented HTTP field contract. These notes are not evidence that a workflow has been implemented. Shared representations/transaction rules live in [architecture](../ARCHITECTURE.md#persistence-conventions).

### User

- `_id`: Stable identity; retained after deactivation.
- `name`: Profile and author display.
- `email`, `emailNormalized`: Display/original value and trimmed case-normalized unique identity; no provider-specific address rewriting.
- `passwordHash`: Salted password hash only; never return or log.
- `phone`: Validated optional profile value.
- `preferredCurrency`: Creation explicitly supplies USD until changed; affects budget display, not booking charges.
- `role`: Server-controlled; “traveler” is the user-facing description and guest is unauthenticated access, not a stored role. Allowed values: RegisteredUser / Administrator / AirlineModerator / HotelModerator.
- `status`: Explicitly distinct consequences under ACC-12/15/16. Allowed values: Active / Suspended / Deactivated.
- `moderatorAssignment`: Required for moderators, absent for other roles; exactly one provider matching moderator kind.
- `mustChangePassword`: True for admin-created temporary credentials and admin resets.
- `failedLoginCount`: Consecutive failures; successful login resets it.
- `lockedUntil`: After five failures, 15-minute lockout.
- `revision`: Guard for identity/status changes needing transactional coordination.

`registrationConsent` is an explicit required embedded field for a registered-user account: `acceptedAt: Instant`, `termsVersion: string`, `privacyVersion: string`. Admin/moderator seed/create operations are distinct and do not fabricate a traveler consent action. Profile DTOs select allowed fields explicitly; a stored User object is never a public response type.

The assignment contains either an airline ID for AirlineModerator or a hotel ID for HotelModerator. Validate provider existence through its public operation. The source does not require provider assignment uniqueness across different moderators.

Registration accepts only the allowed traveler fields and mandatory terms/privacy consent. The source mandates acceptance; version identifiers are a proposed evidence field, not a new consent requirement. Stored consent is required for RegisteredUser and absent for other roles, according to their distinct creation operations.

Store no user credentials in browser-accessible storage. Admin creation is a seed operation; moderator creation and password resets are admin-only operations. A temporary-password session can perform only the actions needed to change that password and obtain its own identity/logout; it cannot use normal privileged features first.

### AuthSession

- `_id`, `userId`: Session and account reference.
- `refreshTokenHash`: Hash of high-entropy refresh credential; never the raw credential.
- `lastAuthenticatedAt`: Server-observed authenticated activity; concurrent updates cannot move backward.
- `expiresAt`: Thirty-minute inactivity deadline.
- `revokedAt`: Explicit revocation, including logout.
- `revision`: Refresh rotation/revocation coordination.

Access tokens identify the current session; authenticated requests check current account/session status and expiry. Token expiry alone cannot enforce immediate suspension or the sliding inactivity rule. Password changes/resets revoke existing sessions as a proposed security convention. Access/refresh credentials use Secure, httpOnly, SameSite cookies, with a separately designed CSRF/origin policy for browser mutations. Signed Stripe webhooks use provider verification instead of browser-session CSRF checks.

Login failure/lockout updates are atomic; two simultaneous failures cannot lose an increment. Credential changes coordinate with refresh issuance and revoke sessions in the same local transaction, so an old credential cannot race into a new session. Use monotonic activity updates; refreshing an already idle-expired session does not revive it. Current account checks remain required even if a signed access token has not expired.

The implemented transport, token lifetimes/rotation and browser requirements are specified under Public operations and dependencies below. Secure cookies remain enabled. Broader account administration and lifecycle effects remain subsequent domain work.

### Administration boundary

Administration owns role-gated orchestration and read responses, not copies of provider or content models. It calls owner operations for account changes, provider activation, report resolution and content moderation. Booking inspection is read-only and does not imply access to every user's private itinerary.

Account self-deactivation must check required upcoming Confirmed bookings through the booking domains. Preserve users for “Deleted user” comment/review display. Deactivated authors' posts/public itineraries are hidden; suspended users' content remains visible unless separately moderated. Current author-status filtering must be consistent across list, search, author and detail reads.

### Index proposal and checks

- Unique User `emailNormalized`.
- Account role/status/registration-date and name/email lookup indexes only for the required admin queries.
- AuthSession user/revoked/expiry indexes; optional unique credential hash if consumed for lookup.
- TTL AuthSession `expiresAt` for cleanup only; runtime authorization compares the deadline independently.

Verify lockout boundary/reset, idle expiry, refresh replay/logout revocation, suspended/deactivated account behavior, temporary-password restrictions, role/provider ownership, no privilege fields in registration, and self-deactivation versus booking eligibility.

## Public operations and dependencies

### Implemented starter contract

The implementation lives in `apps/api/src/modules/accounts`. Swagger at `/api/docs` publishes actual request/response DTOs; the DTO source owns field validation. This contract covers the implemented starter, not all account requirements.

| Operation | Authentication and result |
| --- | --- |
| `POST /api/auth/register` | Public; explicit traveller consent; server-owned role/status/currency; 201 safe Actor; no automatic login |
| `POST /api/auth/login` | Email/password; 200 safe Actor and credential cookies |
| `GET /api/auth/me` | Live account/session check; 200 safe Actor |
| `POST /api/auth/refresh` | Valid opaque refresh cookie; conditional single-use rotation; 200 Actor and replacement cookies |
| `POST /api/auth/logout` | Revoke matching server session and clear cookies; 204 |
| `GET /api/admin/foundation` | Active Administrator only; proof route, not an administration API |

Unknown DTO properties are rejected. Registration cannot set roles, provider assignments or account status. Normalized email is uniquely indexed. Passwords use salted scrypt; refresh credentials are stored as hashes. Returned Actors exclude email, password hashes, sessions and credentials. Error bodies expose a stable code/message/requestId and safe validation details. Log context must stay sanitized.

### Sessions and browser security

Access JWTs last five minutes, use HS256 with explicit issuer/audience and identify the session and user. Every authenticated request checks the current user/session in MongoDB. Successful authenticated activity extends the server's 30-minute inactivity deadline. Logout, expiry or inactive users cannot be revived through refresh. Five failed login attempts lock the account for 15 minutes; increments are atomic under concurrent failures.

Both `__Host-travel_access` and `__Host-travel_refresh` cookies are Secure, HttpOnly, SameSite=Strict, Path=/ with no Domain. Browser retention is one hour, longer than the sliding inactivity deadline plus the access-token interval. Retention does not extend authorization: the server enforces the 30-minute idle deadline even when cookies remain. Refresh rotates both credentials and renews retention.

An identical refresh credential has one winner; stale replay is rejected without revoking the winning credential. Browser sign-in, refresh and sign-out share a Web Lock across tabs, preventing stale credential responses from replacing a later login or racing logout. Expired access causes one coordinated refresh/retry; other API failures remain visible. There are no credentials in localStorage/sessionStorage and no JavaScript-readable authentication cookies.

Mutation requests require an exact configured web/API Origin; missing or hostile origins are rejected. Signed provider webhooks are not implemented and will need provider-specific verification. Responses use `Cache-Control: no-store`. See [native transport setup](../SETUP.md) for localhost/HTTPS and browser limits.

### Reuse and remaining scope

`AuthGuard`, `RequireRoles`/`RolesGuard` and `ActorParam` expose safe current actors. Temporary-password actors may read `/auth/me`, refresh and logout; protected feature operations reject them. Password-change/reset flows remain subsequent work, so the starter does not provision temporary-password moderators. `assertAirlineScope` and `assertHotelScope` reject inactive, temporary-password, wrong-role or foreign-provider actors. Administration needs its own explicit owning-domain operations rather than bypassing these predicates implicitly.

Public typed operations may cross module boundaries; Mongoose models/documents may not. Every new feature operation must enforce its own trusted actor/resource invariants, including when invoked by a job rather than a controller. The administrator seed is explicit and idempotent; there is no administrator self-registration.

Full account editing, moderator provisioning, password changes/resets, status administration, self-deactivation and their cross-domain effects are not implemented. C-04 hold/status treatment remains unresolved. The existing schema proposal documents those later behaviors without declaring them complete.

### Remaining operation proposals

- `readActorIdentity`: session claims + server time -> current typed actor with role/provider scope; no credentials.
- `assertActiveAccount`: account ID + transactional scope -> active identity/guard outcome for critical operations.
- `createModeratorAccount`: admin actor + profile + one validated provider assignment + temporary password -> account DTO, audited.
- `changeAccountStatus`: authorized actor + target + explicit action + scope -> required account transition and durable effects; use distinct public functions for suspension/reactivation/deactivation rather than boolean mode switches.
- `deactivateOwnAccount`: trusted eligibility/workflow context + account + time/scope -> permitted deactivation, session revocation, and required visibility effects.

Separate transaction-critical eligibility from client-supplied assertions. The mid-hold deactivation rule remains visible in the main design's open items.

## Implementation and verification references

`apps/api/src/modules/accounts` owns User/AuthSession schemas, registration, login, refresh, logout, current-actor reads, administrator bootstrap and an admin-only proof route. Real isolated MongoDB tests cover these operations, unique email, lockout, refresh replay, provider-scope predicates and session expiry. Private models remain inside Accounts. Suspension/deactivation administration, password changes/resets and booking-status coordination are not implemented by this starter.

- [Owning source](../../apps/api/src/modules/accounts/)
- [Existing accounts.test.mjs](../../apps/api/test/accounts.test.mjs)

Future acceptance scenarios above remain requirements for their implementation issues. The existence of an index/model or a proposed API name does not prove transaction safety or endpoint coverage.
