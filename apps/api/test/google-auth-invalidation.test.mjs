import test from 'node:test';
import assert from 'node:assert/strict';

import {
  AccountsController,
} from '../dist/modules/accounts/accounts.controller.js';

import {
  AccountDeactivationController,
} from '../dist/modules/accounts/account-lifecycle.controller.js';

import {
  GOOGLE_BINDING_COOKIE,
} from '../dist/modules/accounts/external-auth/google-binding-cookie.js';

import {
  ACCESS_COOKIE,
  REFRESH_COOKIE,
} from '../dist/modules/accounts/cookies.js';

const binding = 'a'.repeat(43);

function fixture(hasBinding = true) {
  const events = [];

  const actor = {
    id: 'synthetic-account',
  };

  const credentials = {
    access: 'synthetic-access',
    refresh: 'synthetic-refresh',
  };

  const accounts = {
    async invalidateGoogleAuthentication(value) {
      assert.equal(value, binding);
      events.push('invalidate');
    },

    async login() {
      events.push('login');
      return { actor, credentials };
    },

    async logout() {
      events.push('logout');
    },

    async changePassword() {
      events.push('change-password');
    },

    async refresh() {
      events.push('refresh');
      return { actor, credentials };
    },
  };

  const workflow = {
    async deactivateSelf() {
      events.push('deactivate');
    },
  };

  const request = {
    requestId: 'synthetic-request',
    cookies: {
      [REFRESH_COOKIE]: 'synthetic-refresh',
      ...(hasBinding
        ? { [GOOGLE_BINDING_COOKIE]: binding }
        : {}),
    },
  };

  const response = {
    cookie(name) {
      events.push('write:' + name);
      return this;
    },

    clearCookie(name, options) {
      events.push('clear:' + name);

      if (name === GOOGLE_BINDING_COOKIE) {
        assert.equal(options.secure, true);
        assert.equal(options.httpOnly, true);
        assert.equal(options.sameSite, 'lax');
        assert.equal(options.path, '/');
        assert.equal(options.domain, undefined);
      }

      return this;
    },
  };

  return {
    events,
    accounts,
    request,
    response,
    actor,
    controller: new AccountsController(accounts, {}),
    lifecycle: new AccountDeactivationController(
      workflow,
      accounts,
    ),
  };
}

test('Password sign-in invalidates pending Google authentication', async () => {
  const f = fixture();

  await f.controller.login({
    email: 'test@example.com',
    password: 'synthetic-password',
  }, f.response, f.request);

  assert.deepEqual(f.events, [
    'invalidate',
    'clear:' + GOOGLE_BINDING_COOKIE,
    'login',
    'write:' + ACCESS_COOKIE,
    'write:' + REFRESH_COOKIE,
  ]);
});

test('Password replacement invalidates pending Google authentication', async () => {
  const f = fixture();

  await f.controller.changePassword(
    f.actor,
    {},
    f.response,
    f.request,
  );

  assert.deepEqual(f.events, [
    'invalidate',
    'clear:' + GOOGLE_BINDING_COOKIE,
    'change-password',
    'clear:' + ACCESS_COOKIE,
    'clear:' + REFRESH_COOKIE,
  ]);
});

test('Logout invalidates pending Google authentication', async () => {
  const f = fixture();

  await f.controller.logout(
    {},
    f.request,
    f.response,
  );

  assert.deepEqual(f.events, [
    'invalidate',
    'clear:' + GOOGLE_BINDING_COOKIE,
    'logout',
    'clear:' + ACCESS_COOKIE,
    'clear:' + REFRESH_COOKIE,
  ]);
});

test('Account deactivation invalidates pending Google authentication', async () => {
  const f = fixture();

  await f.lifecycle.deactivate(
    f.actor,
    { confirmed: true },
    f.request,
    f.response,
  );

  assert.deepEqual(f.events, [
    'invalidate',
    'clear:' + GOOGLE_BINDING_COOKIE,
    'deactivate',
    'clear:' + ACCESS_COOKIE,
    'clear:' + REFRESH_COOKIE,
  ]);
});

test('Automatic session refresh preserves pending Google authentication', async () => {
  const f = fixture();

  await f.controller.refresh(
    {},
    f.request,
    f.response,
  );

  assert.deepEqual(f.events, [
    'refresh',
    'write:' + ACCESS_COOKIE,
    'write:' + REFRESH_COOKIE,
  ]);
});

test('Requests without Google binding avoid unnecessary invalidation', async () => {
  const f = fixture(false);

  await f.controller.logout(
    {},
    f.request,
    f.response,
  );

  assert.deepEqual(f.events, [
    'logout',
    'clear:' + ACCESS_COOKIE,
    'clear:' + REFRESH_COOKIE,
  ]);
});

test('Failed authoritative invalidation prevents session mutation', async () => {
  const f = fixture();

  f.accounts.invalidateGoogleAuthentication = async () => {
    throw new Error('Synthetic database failure');
  };

  await assert.rejects(
    f.controller.logout({}, f.request, f.response),
    /Synthetic database failure/,
  );

  assert.deepEqual(f.events, []);
});


test('Password reset submission invalidates pending Google authentication', async () => {
  const f = fixture();

  const controller = new AccountsController(
    f.accounts,
    {
      async resetPassword(token, password) {
        assert.equal(token, 'synthetic-reset-token');
        assert.equal(password, 'synthetic-new-password');
        f.events.push('reset-password');
      },
    },
  );

  await controller.resetPassword(
    {
      token: 'synthetic-reset-token',
      newPassword: 'synthetic-new-password',
    },
    f.request,
    f.response,
  );

  assert.deepEqual(f.events, [
    'invalidate',
    'clear:' + GOOGLE_BINDING_COOKIE,
    'reset-password',
  ]);
});

test('Failed authoritative invalidation prevents password reset', async () => {
  const f = fixture();

  f.accounts.invalidateGoogleAuthentication = async () => {
    f.events.push('invalidate');
    throw new Error('Synthetic invalidation failure');
  };

  const controller = new AccountsController(
    f.accounts,
    {
      async resetPassword() {
        assert.fail('Password reset must not proceed');
      },
    },
  );

  await assert.rejects(
    controller.resetPassword(
      {
        token: 'synthetic-reset-token',
        newPassword: 'synthetic-new-password',
      },
      f.request,
      f.response,
    ),
    /Synthetic invalidation failure/,
  );

  assert.deepEqual(f.events, ['invalidate']);
});

test('Password reset without Google binding preserves existing recovery behavior', async () => {
  const f = fixture(false);

  const controller = new AccountsController(
    f.accounts,
    {
      async resetPassword() {
        f.events.push('reset-password');
      },
    },
  );

  await controller.resetPassword(
    {
      token: 'synthetic-reset-token',
      newPassword: 'synthetic-new-password',
    },
    f.request,
    f.response,
  );

  assert.deepEqual(f.events, ['reset-password']);
});

test('Forgot-password requests do not invalidate Google authentication', async () => {
  const f = fixture();

  const controller = new AccountsController(
    f.accounts,
    {
      async forgotPassword(email) {
        assert.equal(email, 'synthetic@example.invalid');
        f.events.push('forgot-password');
      },
    },
  );

  const result = await controller.forgotPassword({
    email: 'synthetic@example.invalid',
  });

  assert.deepEqual(result, { accepted: true });

  assert.deepEqual(f.events, ['forgot-password']);
});
