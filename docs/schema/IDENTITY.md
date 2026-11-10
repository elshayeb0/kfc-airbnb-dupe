# Identity, sessions, and administration fields

**Status:** Proposed. Read [conventions](CONVENTIONS.md). Requirements: ACC-01/04..19, GEN-07/10/13. The [project plan](../PROJECT_PLAN.md) defines human ownership.

## User

| Field | Type | Meaning / invariant |
| --- | --- | --- |
| `_id` | ObjectId | Stable identity; retained after deactivation |
| `name` | non-empty string | Profile and author display |
| `email`, `emailNormalized` | strings | Display/original value and trimmed case-normalized unique identity; no provider-specific address rewriting |
| `passwordHash` | string | Salted password hash only; never return or log |
| `phone` | string or null | Validated optional profile value |
| `preferredCurrency` | supported currency code | Creation explicitly supplies USD until changed; affects budget display, not booking charges |
| `role` | RegisteredUser / Administrator / AirlineModerator / HotelModerator | Server-controlled; “traveler” is the user-facing description and guest is unauthenticated access, not a stored role |
| `status` | Active / Suspended / Deactivated | Explicitly distinct consequences under ACC-12/15/16 |
| `moderatorAssignment` | typed provider assignment or null | Required for moderators, absent for other roles; exactly one provider matching moderator kind |
| `mustChangePassword` | boolean | True for admin-created temporary credentials and admin resets |
| `failedLoginCount` | non-negative integer | Consecutive failures; successful login resets it |
| `lockedUntil` | Instant or null | After five failures, 15-minute lockout |
| `revision` | non-negative integer | Guard for identity/status changes needing transactional coordination |

`registrationConsent` is an explicit required embedded field for a registered-user account: `acceptedAt: Instant`, `termsVersion: string`, `privacyVersion: string`. Admin/moderator seed/create operations are distinct and do not fabricate a traveler consent action. Profile DTOs select allowed fields explicitly; a stored User object is never a public response type.

The assignment contains either an airline ID for AirlineModerator or a hotel ID for HotelModerator. Validate provider existence through its public operation. The source does not require provider assignment uniqueness across different moderators.

Registration accepts only the allowed traveler fields and mandatory terms/privacy consent. The source mandates acceptance; version identifiers are a proposed evidence field, not a new consent requirement. Stored consent is required for RegisteredUser and absent for other roles, according to their distinct creation operations.

Store no user credentials in browser-accessible storage. Admin creation is a seed operation; moderator creation and password resets are admin-only operations. A temporary-password session can perform only the actions needed to change that password and obtain its own identity/logout; it cannot use normal privileged features first.

## AuthSession

| Field | Type | Meaning / invariant |
| --- | --- | --- |
| `_id`, `userId` | ObjectId | Session and account reference |
| `refreshTokenHash` | string | Hash of high-entropy refresh credential; never the raw credential |
| `lastAuthenticatedAt` | Instant | Server-observed authenticated activity; concurrent updates cannot move backward |
| `expiresAt` | Instant | Thirty-minute inactivity deadline |
| `revokedAt` | Instant or null | Explicit revocation, including logout |
| `revision` | non-negative integer | Refresh rotation/revocation coordination |

Access tokens identify the current session; authenticated requests check current account/session status and expiry. Token expiry alone cannot enforce immediate suspension or the sliding inactivity rule. Password changes/resets revoke existing sessions as a proposed security convention. Access/refresh credentials use Secure, httpOnly, SameSite cookies, with a separately designed CSRF/origin policy for browser mutations. Signed Stripe webhooks use provider verification instead of browser-session CSRF checks.

Login failure/lockout updates are atomic; two simultaneous failures cannot lose an increment. Credential changes coordinate with refresh issuance and revoke sessions in the same local transaction, so an old credential cannot race into a new session. Use monotonic activity updates; refreshing an already idle-expired session does not revive it. Current account checks remain required even if a signed access token has not expired.

The implemented starter transport, token lifetimes/rotation and local browser requirements are specified in the [authentication contract](../api/ACCOUNTS.md). Secure cookies remain enabled. Broader account administration and lifecycle effects remain subsequent domain work.

## Administration boundary

Administration owns role-gated orchestration and read responses, not copies of provider or content models. It calls owner operations for account changes, provider activation, report resolution and content moderation. Booking inspection is read-only and does not imply access to every user's private itinerary.

Account self-deactivation must check required upcoming Confirmed bookings through the booking domains. Preserve users for “Deleted user” comment/review display. Deactivated authors' posts/public itineraries are hidden; suspended users' content remains visible unless separately moderated. Current author-status filtering must be consistent across list, search, author and detail reads.

## Public operation proposal

- `readActorIdentity`: session claims + server time -> current typed actor with role/provider scope; no credentials.
- `assertActiveAccount`: account ID + transactional scope -> active identity/guard outcome for critical operations.
- `createModeratorAccount`: admin actor + profile + one validated provider assignment + temporary password -> account DTO, audited.
- `changeAccountStatus`: authorized actor + target + explicit action + scope -> required account transition and durable effects; use distinct public functions for suspension/reactivation/deactivation rather than boolean mode switches.
- `deactivateOwnAccount`: trusted eligibility/workflow context + account + time/scope -> permitted deactivation, session revocation, and required visibility effects.

Separate transaction-critical eligibility from client-supplied assertions. The mid-hold deactivation rule remains visible in the main design's open items.

## Index proposal and checks

- Unique User `emailNormalized`.
- Account role/status/registration-date and name/email lookup indexes only for the required admin queries.
- AuthSession user/revoked/expiry indexes; optional unique credential hash if consumed for lookup.
- TTL AuthSession `expiresAt` for cleanup only; runtime authorization compares the deadline independently.

Verify lockout boundary/reset, idle expiry, refresh replay/logout revocation, suspended/deactivated account behavior, temporary-password restrictions, role/provider ownership, no privilege fields in registration, and self-deactivation versus booking eligibility.

## Implemented persistence and starter operations

`apps/api/src/modules/accounts` owns User/AuthSession schemas, registration, login, refresh, logout, current-actor reads, administrator bootstrap and an admin-only proof route. Real isolated MongoDB tests cover these operations, unique email, lockout, refresh replay, provider-scope predicates and session expiry. Private models remain inside Accounts. Suspension/deactivation administration, password changes/resets and booking-status coordination are not implemented by this starter.
