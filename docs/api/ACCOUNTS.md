# Starter accounts contract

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

## Sessions and browser security

Access JWTs last five minutes, use HS256 with explicit issuer/audience and identify the session and user. Every authenticated request checks the current user/session in MongoDB. Successful authenticated activity extends the server's 30-minute inactivity deadline. Logout, expiry or inactive users cannot be revived through refresh. Five failed login attempts lock the account for 15 minutes; increments are atomic under concurrent failures.

Both `__Host-travel_access` and `__Host-travel_refresh` cookies are Secure, HttpOnly, SameSite=Strict, Path=/ with no Domain. Browser retention is one hour, longer than the sliding inactivity deadline plus the access-token interval. Retention does not extend authorization: the server enforces the 30-minute idle deadline even when cookies remain. Refresh rotates both credentials and renews retention.

An identical refresh credential has one winner; stale replay is rejected without revoking the winning credential. Browser sign-in, refresh and sign-out share a Web Lock across tabs, preventing stale credential responses from replacing a later login or racing logout. Expired access causes one coordinated refresh/retry; other API failures remain visible. There are no credentials in localStorage/sessionStorage and no JavaScript-readable authentication cookies.

Mutation requests require an exact configured web/API Origin; missing or hostile origins are rejected. Signed provider webhooks are not implemented and will need provider-specific verification. Responses use `Cache-Control: no-store`. See [native transport setup](../SETUP.md) for localhost/HTTPS and browser limits.

## Reuse and remaining scope

`AuthGuard`, `RequireRoles`/`RolesGuard` and `ActorParam` expose safe current actors. Temporary-password actors may read `/auth/me`, refresh and logout; protected feature operations reject them. Password-change/reset flows remain subsequent work, so the starter does not provision temporary-password moderators. `assertAirlineScope` and `assertHotelScope` reject inactive, temporary-password, wrong-role or foreign-provider actors. Administration needs its own explicit owning-domain operations rather than bypassing these predicates implicitly.

Public typed operations may cross module boundaries; Mongoose models/documents may not. Every new feature operation must enforce its own trusted actor/resource invariants, including when invoked by a job rather than a controller. The administrator seed is explicit and idempotent; there is no administrator self-registration.

Full account editing, moderator provisioning, password changes/resets, status administration, self-deactivation and their cross-domain effects are not implemented. C-04 hold/status treatment remains unresolved. The existing schema proposal documents those later behaviors without declaring them complete.
