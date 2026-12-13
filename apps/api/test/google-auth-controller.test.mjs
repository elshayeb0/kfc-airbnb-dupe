import test from 'node:test';
import assert from 'node:assert/strict';
import { validate } from 'class-validator';

import {
  GoogleAuthController,
  GoogleAuthFinalizeDto,
  GOOGLE_BINDING_COOKIE,
} from '../dist/modules/accounts/external-auth/google-auth.controller.js';

import {
  GoogleAuthRateLimiter,
} from '../dist/modules/accounts/external-auth/google-auth-rate-limiter.js';

import {
  ApiException,
} from '../dist/platform/http.js';

const origin = 'http://localhost:3002';
const ticket = 'a'.repeat(43);
const browserBinding = 'b'.repeat(43);

function fixture() {
  const calls = {
    started: [],
    invalidated: [],
    events: [],
    staged: [],
    finalized: [],
    cookies: [],
    cleared: [],
    redirects: [],
    headers: {},
  };

  const accounts = {
    async finalizeGoogleSignIn(input) {
      calls.finalized.push(input);

      return {
        credentials: {
          access: 'synthetic-access',
          refresh: 'synthetic-refresh',
        },
        returnTo: '/checkout?booking=123#payment',
      };
    },
  };

  const transactions = {
    async cancel() {
      return null;
    },

    async retryDestination() {
      return null;
    },
    async invalidate(binding) {
      calls.invalidated.push(binding);
      calls.events.push('invalidate');
    },

    async start(intent, consent, returnTo) {
      calls.events.push('start');
      calls.started.push({ intent, consent, returnTo });

      return {
        authorizationUrl: 'https://accounts.google.com/example',
        browserBinding,
      };
    },
  };

  const completions = {
    async stage(input) {
      calls.staged.push(input);
      return {
        ticket,
        returnTo: '/checkout?booking=123#payment',
      };
    },
  };

  const request = {
    method: 'GET',
    query: {
      state: 'synthetic-state',
      code: 'synthetic-code',
    },
    cookies: {
      [GOOGLE_BINDING_COOKIE]: browserBinding,
    },
  };

  const response = {
    setHeader(name, value) {
      calls.headers[name] = value;
      return this;
    },
    cookie(name, value, options) {
      calls.cookies.push({ name, value, options });
      return this;
    },
    clearCookie(name, options) {
      calls.cleared.push({ name, options });
      return this;
    },
    redirect(status, url) {
      calls.redirects.push({ status, url });
    },
  };

  const controller = new GoogleAuthController(
    accounts,
    transactions,
    completions,
    new GoogleAuthRateLimiter(),
    origin,
  );

  return {
    controller,
    accounts,
    transactions,
    completions,
    request,
    response,
    calls,
    finalize: () => controller.finalize(
      { ticket },
      request,
      response,
    ),
  };
}

test('Google initiation exposes only the authorization URL', async () => {
  const f = fixture();

  const result = await f.controller.start({
    intent: 'register',
    consentAccepted: true,
    returnTo: '/flights',
  }, f.response, { cookies: {} });

  assert.deepEqual(Object.keys(result), ['authorizationUrl']);

  assert.deepEqual(f.calls.started[0], {
    intent: 'register',
    consent: true,
    returnTo: '/flights',
  });

  const cookie = f.calls.cookies[0];

  assert.equal(cookie.name, GOOGLE_BINDING_COOKIE);
  assert.equal(cookie.options.httpOnly, true);
  assert.equal(cookie.options.secure, true);
  assert.equal(cookie.options.sameSite, 'lax');
  assert.equal(cookie.options.path, '/');
  assert.equal(cookie.options.maxAge, 600000);
  assert.equal(cookie.options.domain, undefined);
  assert.equal(f.calls.headers['Cache-Control'], 'no-store');
});

test('Google callback stages identity without mutating session cookies', async () => {
  const f = fixture();

  await f.controller.callback(f.request, f.response);

  assert.equal(f.calls.staged.length, 1);
  assert.equal(f.calls.staged[0].browserBinding, browserBinding);
  assert.equal(f.calls.finalized.length, 0);
  assert.equal(f.calls.cookies.length, 0);
  assert.equal(f.calls.cleared.length, 0);

  const url = new URL(f.calls.redirects[0].url);

  assert.equal(f.calls.redirects[0].status, 303);
  assert.equal(url.origin, origin);
  assert.equal(url.pathname, '/account');
  assert.equal(url.searchParams.get('google'), 'pending');
  assert.equal(url.searchParams.has('ticket'), false);

  assert.equal(
    url.searchParams.get('returnTo'),
    '/checkout?booking=123#payment',
  );
  assert.equal(url.searchParams.has('code'), false);
  assert.equal(
    new URLSearchParams(url.hash.slice(1)).get('ticket'),
    ticket,
  );

  assert.equal(f.calls.headers['Referrer-Policy'], 'no-referrer');
});

test('Rejected OAuth callbacks never issue application credentials', async () => {
  const f = fixture();

  f.completions.stage = async () => {
    throw new ApiException(
      400,
      'GOOGLE_TRANSACTION_INVALID',
      'Invalid transaction',
    );
  };

  await f.controller.callback(f.request, f.response);

  assert.equal(f.calls.cookies.length, 0);
  assert.equal(f.calls.finalized.length, 0);
  assert.equal(
    f.calls.redirects[0].url,
    origin + '/account?google=failed',
  );
});

test('Provider cancellation never reflects private provider details', async () => {
  const f = fixture();

  f.request.query.error = 'access_denied';
  f.request.query.error_description = 'Synthetic private information';

  await f.controller.callback(f.request, f.response);

  assert.equal(f.calls.staged.length, 0);
  assert.equal(f.calls.cookies.length, 0);
  assert.equal(
    f.calls.redirects[0].url,
    origin + '/account?google=failed',
  );
});

test('HEAD callbacks cannot stage authentication', async () => {
  const f = fixture();
  f.request.method = 'HEAD';

  await assert.rejects(
    f.controller.callback(f.request, f.response),
    error => error.getStatus() === 405,
  );

  assert.equal(f.calls.staged.length, 0);
});

test('Unexpected callback failure does not mutate cookies', async () => {
  const f = fixture();

  f.completions.stage = async () => {
    throw new Error('Synthetic internal failure');
  };

  await assert.rejects(
    f.controller.callback(f.request, f.response),
    /Synthetic internal failure/,
  );

  assert.equal(f.calls.cookies.length, 0);
  assert.equal(f.calls.redirects.length, 0);
});

test('Only successful finalization writes strict application cookies', async () => {
  const f = fixture();

  const result = await f.finalize();

  assert.deepEqual(f.calls.finalized[0], {
    ticket,
    browserBinding,
  });

  assert.equal(f.calls.cookies.length, 2);
  assert.equal(f.calls.cleared.length, 1);
  assert.equal(f.calls.cleared[0].name, GOOGLE_BINDING_COOKIE);

  for (const cookie of f.calls.cookies) {
    assert.equal(cookie.options.sameSite, 'strict');
    assert.equal(cookie.options.secure, true);
    assert.equal(cookie.options.httpOnly, true);
  }

  assert.deepEqual(result, {
    returnTo: '/checkout?booking=123#payment',
  });
});

test('Rejected finalization neither writes nor clears cookies', async () => {
  const f = fixture();

  f.accounts.finalizeGoogleSignIn = async () => {
    throw new ApiException(
      400,
      'GOOGLE_COMPLETION_INVALID',
      'Invalid completion',
    );
  };

  await assert.rejects(
    f.finalize(),
    error => error.getStatus() === 400,
  );

  assert.equal(f.calls.cookies.length, 0);
  assert.equal(f.calls.cleared.length, 0);
});

test('Account resolution errors remain structured API errors', async () => {
  for (const code of [
    'GOOGLE_REGISTRATION_REQUIRED',
    'GOOGLE_ACCOUNT_LINK_REQUIRED',
    'GOOGLE_EMAIL_NOT_ELIGIBLE',
  ]) {
    const f = fixture();

    f.accounts.finalizeGoogleSignIn = async () => {
      throw new ApiException(409, code, 'Synthetic error');
    };

    await assert.rejects(
      f.finalize(),
      error => error.getResponse().code === code,
    );

    assert.equal(f.calls.cookies.length, 0);
  }
});

test('Finalization returns only an approved internal destination', async () => {
  const f = fixture();

  f.accounts.finalizeGoogleSignIn = async () => ({
    credentials: {
      access: 'synthetic-access',
      refresh: 'synthetic-refresh',
    },
    returnTo: '//example.invalid',
  });

  assert.deepEqual(await f.finalize(), {
    returnTo: null,
  });
});

test('Finalization DTO rejects malformed tickets', async () => {
  const valid = Object.assign(
    new GoogleAuthFinalizeDto(),
    { ticket },
  );

  assert.equal((await validate(valid)).length, 0);

  for (const value of ['', null, 123, [], 'a'.repeat(44)]) {
    const invalid = Object.assign(
      new GoogleAuthFinalizeDto(),
      { ticket: value },
    );

    assert.ok((await validate(invalid)).length > 0);
  }
});

test('All three Google operations have independent bounded rate limits', () => {
  const limiter = new GoogleAuthRateLimiter();
  const now = 1000000;

  for (const [operation, limit] of [
    ['start', 60],
    ['callback', 120],
    ['finalize', 120],
  ]) {
    for (let i = 0; i < limit; i++) {
      limiter.check(operation, now);
    }

    assert.throws(
      () => limiter.check(operation, now),
      error => error.getStatus() === 429,
    );

    assert.doesNotThrow(
      () => limiter.check(operation, now + 60000),
    );
  }
});

test('New Google initiation authoritatively invalidates previous authentication before starting', async () => {
  const events = [];
  const previousBinding = 'a'.repeat(43);
  const nextBinding = 'b'.repeat(43);

  const authorizationUrl =
    'https://accounts.google.com/o/oauth2/v2/auth?state=synthetic';

  const controller = new GoogleAuthController(
    {
      async invalidateGoogleAuthentication(binding) {
        assert.equal(binding, previousBinding);
        events.push('invalidate');
      },
    },
    {
      async invalidate() {
        assert.fail('Lease-only invalidation must not be used');
      },
      async start(intent, consent, destination) {
        assert.equal(intent, 'sign-in');
        assert.equal(consent, false);
        assert.equal(destination, '/flights');

        events.push('start');

        return {
          authorizationUrl,
          browserBinding: nextBinding,
        };
      },
    },
    {},
    { check() {} },
    'http://localhost:3002',
  );

  const result = await controller.start(
    {
      intent: 'sign-in',
      consentAccepted: false,
      returnTo: '/flights',
    },
    {
      setHeader() {},
      cookie(name, value, options) {
        assert.equal(name, GOOGLE_BINDING_COOKIE);
        assert.equal(value, nextBinding);
        assert.equal(options.httpOnly, true);
        assert.equal(options.secure, true);
        assert.equal(options.sameSite, 'lax');
        events.push('write-cookie');
      },
    },
    {
      cookies: {
        [GOOGLE_BINDING_COOKIE]: previousBinding,
      },
    },
  );

  assert.deepEqual(events, [
    'invalidate',
    'start',
    'write-cookie',
  ]);

  assert.deepEqual(result, { authorizationUrl });
});

test('Failed authoritative invalidation prevents replacement Google initiation', async () => {
  const events = [];

  const controller = new GoogleAuthController(
    {
      async invalidateGoogleAuthentication() {
        events.push('invalidate');
        throw new Error('Synthetic invalidation failure');
      },
    },
    {
      async start() {
        assert.fail('Replacement authentication must not start');
      },
    },
    {},
    { check() {} },
    'http://localhost:3002',
  );

  await assert.rejects(
    controller.start(
      {
        intent: 'sign-in',
        consentAccepted: false,
      },
      {
        setHeader() {},
        cookie() {
          assert.fail('Replacement cookie must not be written');
        },
      },
      {
        cookies: {
          [GOOGLE_BINDING_COOKIE]: 'a'.repeat(43),
        },
      },
    ),
    /Synthetic invalidation failure/,
  );

  assert.deepEqual(events, ['invalidate']);
});

test('Google cancellation preserves the original safe destination', async () => {
  const f = fixture();

  f.request.query.error = 'access_denied';

  f.transactions.cancel = async (state, binding) => {
    assert.equal(state, f.request.query.state);
    assert.equal(binding, browserBinding);

    return '/checkout?booking=123#payment';
  };

  await f.controller.callback(f.request, f.response);

  const url = new URL(f.calls.redirects[0].url);

  assert.equal(url.origin, origin);
  assert.equal(url.pathname, '/account');
  assert.equal(url.searchParams.get('google'), 'failed');

  assert.equal(
    url.searchParams.get('returnTo'),
    '/checkout?booking=123#payment',
  );

  assert.equal(f.calls.cookies.length, 0);
  assert.equal(f.calls.finalized.length, 0);
});

test('Failed callback retains only a safe validated retry destination', async () => {
  const f = fixture();

  f.completions.stage = async () => {
    throw new ApiException(
      400,
      'GOOGLE_TRANSACTION_INVALID',
      'Invalid transaction',
    );
  };

  for (const [candidate, expected] of [
    ['/flights', '/flights'],
    ['//example.invalid', null],
  ]) {
    f.transactions.retryDestination = async () => candidate;

    await f.controller.callback(f.request, f.response);

    const url = new URL(f.calls.redirects.at(-1).url);

    assert.equal(url.origin, origin);
    assert.equal(url.pathname, '/account');
    assert.equal(url.searchParams.get('google'), 'failed');
    assert.equal(url.searchParams.get('returnTo'), expected);
  }

  assert.equal(f.calls.cookies.length, 0);
});
