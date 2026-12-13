import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

import {
  AccountsService,
} from '../dist/modules/accounts/accounts.service.js';

import {
  AccountsController,
} from '../dist/modules/accounts/accounts.controller.js';

function fixture({
  passwordHash = 'synthetic-password-hash',
  googleConnected = false,
  status = 'Active',
  mustChangePassword = false,
} = {}) {
  const id = new mongoose.Types.ObjectId();

  const user = {
    _id: id,
    passwordHash,
    status,
    mustChangePassword,
  };

  const calls = {
    user: [],
    provider: [],
  };

  const service = Object.assign(
    Object.create(AccountsService.prototype),
    {
      users: {
        findById(accountId) {
          calls.user.push(accountId);

          return {
            select(projection) {
              assert.equal(projection, '+passwordHash');
              return this;
            },
            async exec() {
              return user;
            },
          };
        },
      },

      externalIdentities: {
        exists(filter) {
          calls.provider.push(filter);

          return {
            async exec() {
              return googleConnected ? { _id: id } : null;
            },
          };
        },
      },
    },
  );

  return {
    id,
    user,
    service,
    calls,
    read: () => service.readAuthenticationMethods(id.toString()),
  };
}

test('Password accounts report a configured local password', async () => {
  const f = fixture();

  assert.deepEqual(await f.read(), {
    hasPassword: true,
    connectedProviders: [],
  });
});

test('Google-only accounts report no local password', async () => {
  const f = fixture({
    passwordHash: null,
    googleConnected: true,
  });

  assert.deepEqual(await f.read(), {
    hasPassword: false,
    connectedProviders: ['google'],
  });

  assert.deepEqual(f.calls.provider[0], {
    userId: f.id,
    provider: 'google',
  });
});

test('Accounts with both authentication methods report both', async () => {
  const f = fixture({ googleConnected: true });

  assert.deepEqual(await f.read(), {
    hasPassword: true,
    connectedProviders: ['google'],
  });
});

test('Authentication metadata never exposes password hashes or identifiers', async () => {
  const f = fixture({ googleConnected: true });
  const result = await f.read();

  assert.deepEqual(
    Object.keys(result).sort(),
    ['connectedProviders', 'hasPassword'],
  );

  assert.equal(
    JSON.stringify(result).includes('synthetic-password-hash'),
    false,
  );

  assert.equal(
    JSON.stringify(result).includes(f.id.toString()),
    false,
  );
});

test('Mandatory password replacement remains supported', async () => {
  const f = fixture({ mustChangePassword: true });

  assert.equal((await f.read()).hasPassword, true);
});

test('Invalid credential configuration fails closed', async () => {
  const missing = fixture();
  delete missing.user.passwordHash;

  await assert.rejects(
    missing.read(),
    /Invalid persisted authentication configuration/,
  );

  const mandatory = fixture({
    passwordHash: null,
    mustChangePassword: true,
  });

  await assert.rejects(
    mandatory.read(),
    /Mandatory password replacement requires a password/,
  );

  assert.equal(missing.calls.provider.length, 0);
  assert.equal(mandatory.calls.provider.length, 0);
});

test('Inactive accounts cannot read authentication settings', async () => {
  for (const status of ['Suspended', 'Deactivated']) {
    const f = fixture({ status });

    await assert.rejects(f.read());
    assert.equal(f.calls.provider.length, 0);
  }
});

test('Authentication methods controller uses the authenticated actor ID', async () => {
  const id = new mongoose.Types.ObjectId().toString();

  const controller = new AccountsController({
    async readAuthenticationMethods(accountId) {
      assert.equal(accountId, id);

      return {
        hasPassword: false,
        connectedProviders: ['google'],
      };
    },
  }, {});

  assert.deepEqual(await controller.methods({ id }), {
    hasPassword: false,
    connectedProviders: ['google'],
  });
});
