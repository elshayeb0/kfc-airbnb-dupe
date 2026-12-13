import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import mongoose from 'mongoose';

import {
  AccountsService,
} from '../dist/modules/accounts/accounts.service.js';

import {
  registrationConsentAt,
} from '../dist/modules/accounts/registration-consent.js';

const callback = {
  ticket: 'b'.repeat(43),
  browserBinding: 'a'.repeat(43),
};

function fixture(overrides = {}) {
  const account = {
    _id: new mongoose.Types.ObjectId(),
    role: 'RegisteredUser',
    status: 'Active',
    mustChangePassword: false,
    revision: 0,
  };

  const identity = {
    provider: 'google',
    providerSubject: 'stable-synthetic-subject',
    email: 'traveller@gmail.com',
    emailVerified: true,
    authoritativeEmail: true,
    name: 'Test Traveller',
  };

  const state = {
    linked: null,
    account,
    identity,
    consent: registrationConsentAt(new Date()),
    existingEmail: false,
    linkFailure: false,
    callbackFailure: false,
    ...overrides,
  };

  const calls = {
    lookups: [],
    users: [],
    identities: [],
    sessions: [],
    transactions: 0,
  };

  const session = {
    inTransaction: () => true,
  };

  const service = Object.assign(
    Object.create(AccountsService.prototype),
    {
      oauthCompletions: {
        async consume(input, scope) {
          assert.deepEqual(input, callback);
          assert.equal(scope.connectionId, 1);
          assert.equal(calls.transactions, 1);

          if (state.callbackFailure) {
            throw new Error('OAuth verification failed');
          }

          return {
            identity: state.identity,
            registrationConsent: state.consent,
            returnTo: '/flights',
          };
        },
      },

      externalIdentities: {
        findOne(filter) {
          calls.lookups.push(filter);
          return {
            session(value) {
              assert.equal(value, session);
              return this;
            },
            async exec() { return state.linked; },
          };
        },

        async create(records, options) {
          assert.equal(options.session, session);

          if (state.linkFailure) {
            throw new Error('Identity persistence failed');
          }

          calls.identities.push(...records);
          return records;
        },
      },

      users: {
        findById() {
          return {
            session(value) {
              assert.equal(value, session);
              return this;
            },
            async exec() { return state.account; },
          };
        },

        exists() {
          return {
            session(value) {
              assert.equal(value, session);
              return this;
            },
            async exec() {
              return state.existingEmail ? { _id: account._id } : null;
            },
          };
        },

        async create(records, options) {
          assert.equal(options.session, session);

          const created = {
            ...records[0],
            _id: account._id,
          };

          calls.users.push(created);
          return [created];
        },
      },

      connection: {
        id: 1,
        async transaction(operation) {
          calls.transactions++;
          return operation(session);
        },
      },

      async issueSession(user, now, google) {
        assert.ok(now instanceof Date);
        assert.equal(google.scope.connectionId, 1);
        assert.equal(calls.transactions, 1);

        assert.equal(
          google.bindingDigest,
          createHash('sha256')
            .update(callback.browserBinding)
            .digest('hex'),
        );

        calls.sessions.push(user);
        return { actor: { id: user._id.toString() } };
      },
    },
  );

  return { service, state, calls, account };
}

function hasCode(code) {
  return error => error.getResponse?.().code === code;
}

test('Returning Google identity resolves by provider subject', async () => {
  const f = fixture({
    linked: { userId: new mongoose.Types.ObjectId() },
    consent: null,
  });

  await f.service.finalizeGoogleSignIn(callback);

  assert.deepEqual(f.calls.lookups[0], {
    provider: 'google',
    providerSubject: f.state.identity.providerSubject,
  });

  assert.equal(f.calls.sessions.length, 1);
  assert.equal(f.calls.users.length, 0);
});

test('Orphaned external identity cannot create a session', async () => {
  const f = fixture({
    linked: { userId: new mongoose.Types.ObjectId() },
    account: null,
  });

  await assert.rejects(
    f.service.finalizeGoogleSignIn(callback),
    hasCode('GOOGLE_ACCOUNT_NOT_ELIGIBLE'),
  );

  assert.equal(f.calls.sessions.length, 0);
});

test('Privileged accounts cannot authenticate through Google', async () => {
  for (const role of [
    'Administrator',
    'AirlineModerator',
    'HotelModerator',
  ]) {
    const f = fixture({ linked: {} });
    f.state.account.role = role;

    await assert.rejects(
      f.service.finalizeGoogleSignIn(callback),
      hasCode('GOOGLE_ACCOUNT_NOT_ELIGIBLE'),
    );

    assert.equal(f.calls.sessions.length, 0);
  }
});

test('Google cannot bypass mandatory password replacement', async () => {
  const f = fixture({ linked: {} });

  f.state.account.mustChangePassword = true;

  await assert.rejects(
    f.service.finalizeGoogleSignIn(callback),
    hasCode('GOOGLE_ACCOUNT_NOT_ELIGIBLE'),
  );

  assert.equal(f.calls.sessions.length, 0);
});

test('Unknown Google identity requires registration consent', async () => {
  const f = fixture({ consent: null });

  await assert.rejects(
    f.service.finalizeGoogleSignIn(callback),
    hasCode('GOOGLE_REGISTRATION_REQUIRED'),
  );

  assert.equal(f.calls.transactions, 1);
});

test('Google registration rejects outdated policy consent', async () => {
  const f = fixture();

  f.state.consent.termsVersion = 'outdated-version';

  await assert.rejects(
    f.service.finalizeGoogleSignIn(callback),
    hasCode('REGISTRATION_CONSENT_INVALID'),
  );

  assert.equal(f.calls.transactions, 1);
});

test('New registration requires authoritative verified email', async () => {
  for (const field of ['emailVerified', 'authoritativeEmail']) {
    const f = fixture();

    f.state.identity[field] = false;

    await assert.rejects(
      f.service.finalizeGoogleSignIn(callback),
      hasCode('GOOGLE_EMAIL_NOT_ELIGIBLE'),
    );

    assert.equal(f.calls.users.length, 0);
  }
});

test('Existing email never causes automatic account linking', async () => {
  const f = fixture({ existingEmail: true });

  await assert.rejects(
    f.service.finalizeGoogleSignIn(callback),
    hasCode('GOOGLE_ACCOUNT_LINK_REQUIRED'),
  );

  assert.equal(f.calls.users.length, 0);
  assert.equal(f.calls.identities.length, 0);
  assert.equal(f.calls.sessions.length, 0);
});

test('Google registration creates a passwordless traveller and identity', async () => {
  const f = fixture();

  await f.service.finalizeGoogleSignIn(callback);

  assert.equal(f.calls.transactions, 1);
  assert.equal(f.calls.users.length, 1);
  assert.equal(f.calls.identities.length, 1);
  assert.equal(f.calls.sessions.length, 1);

  const user = f.calls.users[0];
  const identity = f.calls.identities[0];

  assert.equal(user.role, 'RegisteredUser');
  assert.equal(user.passwordHash, null);
  assert.equal(user.status, 'Active');
  assert.equal(user.mustChangePassword, false);
  assert.ok(user.emailVerifiedAt instanceof Date);
  assert.deepEqual(user.registrationConsent, f.state.consent);
  assert.equal(identity.userId, user._id);
  assert.equal(identity.providerSubject, f.state.identity.providerSubject);
});

test('Failed identity persistence prevents session issuance', async () => {
  const f = fixture({ linkFailure: true });

  await assert.rejects(
    f.service.finalizeGoogleSignIn(callback),
    /Identity persistence failed/,
  );

  assert.equal(f.calls.sessions.length, 0);
});

test('Failed OAuth verification prevents account resolution', async () => {
  const f = fixture({ callbackFailure: true });

  await assert.rejects(
    f.service.finalizeGoogleSignIn(callback),
    /OAuth verification failed/,
  );

  assert.equal(f.calls.lookups.length, 0);
  assert.equal(f.calls.users.length, 0);
  assert.equal(f.calls.sessions.length, 0);
});


test('Google finalization preserves the destination through one owning transaction', async () => {
  const f = fixture({
    linked: { userId: new mongoose.Types.ObjectId() },
    consent: null,
  });

  const result = await f.service.finalizeGoogleSignIn(
    callback,
  );

  assert.equal(result.returnTo, '/flights');
  assert.equal(f.calls.transactions, 1);
  assert.equal(f.calls.sessions.length, 1);
  assert.equal(f.calls.users.length, 0);
  assert.equal(f.calls.identities.length, 0);
});


test('Concurrent email conflicts are normalized after transaction failure', async () => {
  const f = fixture();

  f.service.connection.transaction = async () => {
    throw new mongoose.mongo.MongoServerError({
      message: 'Synthetic duplicate email',
      code: 11000,
      keyPattern: { emailNormalized: 1 },
    });
  };

  await assert.rejects(
    f.service.finalizeGoogleSignIn(callback),
    hasCode('GOOGLE_ACCOUNT_LINK_REQUIRED'),
  );
});

test('Concurrent provider identity conflicts produce a structured retry response', async () => {
  const f = fixture();

  f.service.connection.transaction = async () => {
    throw new mongoose.mongo.MongoServerError({
      message: 'Synthetic duplicate identity',
      code: 11000,
      keyPattern: {
        provider: 1,
        providerSubject: 1,
      },
    });
  };

  await assert.rejects(
    f.service.finalizeGoogleSignIn(callback),
    hasCode('ACCOUNT_CHANGED'),
  );
});

test('Unrelated duplicate-key failures are not misclassified as account conflicts', async () => {
  const f = fixture();

  const failure = new mongoose.mongo.MongoServerError({
    message: 'Synthetic unrelated duplicate key',
    code: 11000,
    keyPattern: { oauthBindingDigest: 1 },
  });

  f.service.connection.transaction = async () => {
    throw failure;
  };

  await assert.rejects(
    f.service.finalizeGoogleSignIn(callback),
    error => error === failure,
  );
});
