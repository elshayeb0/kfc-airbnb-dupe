# Google Authentication — Release and Recovery Policy

## Scope

Google authentication supports registered travellers.
Privileged accounts continue to use the existing
password authentication system.

A connected provider identity does not establish that
the provider is enabled or externally operational.

## Account ownership

Google identities are resolved by their verified provider
subject, never by matching email alone.

Existing accounts are not automatically linked to Google.
Self-service identity linking, unlinking and local
credential enrollment are outside this release.

## Passwordless recovery

Google-only accounts use Google account recovery as
their primary recovery mechanism.

Ordinary password reset must not silently create a
local password for a Google-only account.

If Google recovery is unsuccessful, an authorized
administrator may use the existing audited temporary
password mechanism only after independently verifying
account ownership.

Email knowledge or an unverified identity claim alone
is not sufficient authorization for administrative
account recovery.

The existing account status and mandatory password
replacement requirements remain enforced.

An operational identity-verification procedure and
responsible administrator must be designated before
unrestricted production enrollment.

## Provider disablement

Disabling Google prevents new Google authentication.
Existing Google-only accounts may consequently lose
their ability to sign in after their sessions expire.

Planned provider disablement requires a documented
account continuity and recovery process.

Emergency disablement remains available when needed
to contain a security incident.

The frontend must warn Google-only users when Google
authentication is disabled or availability is unknown.

The capability endpoint describes application
configuration, not external provider health.

## Concurrency guarantees

Cooperating browser tabs on the same origin serialize
session-related authentication operations using Web Locks.

The backend independently enforces browser binding,
single-use completion, account and identity uniqueness,
transactional session issuance, and matching-flow
invalidation.

Independent browser authentication flows may coexist.

Global initiation ordering across non-cooperating clients
is not guaranteed. Browser locks are not a server-side
authorization boundary.

## Retention

OAuth transaction and completion records use bounded
expiration and database TTL cleanup.

Authorization explicitly verifies expiration and does
not depend on immediate TTL deletion.

Completed or invalidated OAuth records are removed by
their authoritative lifecycle operations.

Application session correlation digests are private
hashed metadata, not raw browser-binding credentials.

A dedicated application-session retention and cleanup
policy remains outstanding. No destructive session
cleanup is introduced by this release.

## Release gates

- Full backend regression after authentication changes.
- Frontend static and production build verification.
- Isolated database migration and index verification.
- Live Google provider verification.
- Browser-level registration, sign-in, recovery,
  cancellation, refresh, logout and concurrency checks.
- Review of deployment configuration, rate limiting,
  recovery ownership and known dependency findings.

This document records the proposed operational policy
and current limitations. It does not establish that
production acceptance or operational sign-off has
already occurred.

## Development acceptance evidence

Verified on 2026-12-10 in the isolated authentication
worktree based on commit `3fbb2c5`.

Environment:
- Next.js production build on localhost:3002.
- NestJS authentication backend on localhost:4002.
- Dedicated MongoDB Atlas authentication database.
- Google OAuth development client in testing mode.
- Brave Incognito browser session.

### Automated verification

| Verification | Result |
|---|---|
| Full backend regression | 775 passed, 0 failed, 0 skipped |
| Targeted authentication regression | 80 passed |
| Real MongoDB lifecycle checkpoints | 11/11 |
| Accounts embedded schema consistency | 6/6 |
| Backend and frontend static checks | 4/4 |
| Frontend production build | Passed |
| Static page generation | 24/24 |
| Production dependency audit | 0 reported vulnerabilities |
| Independent Atlas metadata verification | 12/12 |

### Live authentication acceptance

| Verification | Checkpoints |
|---|---:|
| Google registration | 10/10 |
| Registration persistence | 12/12 |
| Returning Google authentication | 10/10 |
| Returning identity persistence | 12/12 |
| Browser cookie attributes | 7/7 |
| Session refresh and cross-tab coordination | 8/8 |
| Cancellation and retry | 10/10 |
| Total reported checkpoints | 69/69 |

These checkpoints combine browser observations, manual
acceptance and read-only database assertions. They are
not 69 independent automated test cases.

### Verified behavior

- Real Google authorization and callback completion.
- Explicit traveller registration consent.
- Provider-subject identity resolution.
- No automatic linking by matching email.
- Passwordless account creation.
- Verified email and versioned consent persistence.
- Atomic account, identity and session issuance.
- Returning authentication without duplicate accounts.
- Server-side session revocation after logout.
- HttpOnly, Secure and SameSite Strict application cookies.
- Removal of the temporary OAuth binding cookie.
- Natural access-token expiration and successful refresh.
- Representative cross-tab session coordination.
- Cancellation followed by successful authentication retry.

Browser network evidence showed expired authentication
requests returning HTTP 401, one visible successful
refresh returning HTTP 200, and subsequent successful
authenticated requests.

### Remaining limitations

- Unrestricted production enrollment is not approved.
- Administrative identity-verification procedures
  require operational approval.
- Distributed rate limiting is not implemented.
- Application session retention remains outstanding.
- Development dependency findings require verification
  against the integrated frontend dependency baseline.
- Other domains' embedded schema review remains separate.
- Repeated or incomplete frontend network requests warrant
  a separate performance review.
- Genuine email-based password recovery was not exercised
  in this isolated Google authentication acceptance run.
- Integration against the latest frontend revision and
  integrated CI acceptance remain outstanding.

No credentials, provider subjects, session tokens,
browser-binding values or personal test account
identifiers are included in this release evidence.
