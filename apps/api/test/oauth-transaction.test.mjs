import test from 'node:test';
import assert from 'node:assert/strict';

import {
  runDatabaseTransaction,
} from '../dist/database/transaction.js';
import { createHash, randomBytes } from 'node:crypto';

import {
  OAuthTransactionService,
  OAUTH_TRANSACTION_TTL_MS,
} from '../dist/modules/accounts/external-auth/oauth-transaction.service.js';

import {
  GoogleIdentityError,
} from '../dist/modules/accounts/external-auth/google-auth.provider.js';

const digest = value =>
  createHash('sha256').update(value).digest('hex');

const random = () =>
  randomBytes(32).toString('base64url');

function fixture() {
  const records = [];
  const requests = [];
  const exchanges = [];

  const identity = {
    provider: 'google',
    providerSubject: 'synthetic-subject',
    email: 'traveller@example.com',
    emailVerified: true,
    authoritativeEmail: false,
    name: 'Test Traveller',
  };

  function matches(record, filter) {
    if (
      filter.provider !== undefined &&
      record.provider !== filter.provider
    ) return false;

    if (
      filter.stateDigest !== undefined &&
      record.stateDigest !== filter.stateDigest
    ) return false;

    if (
      filter.browserBindingDigest !== undefined &&
      record.browserBindingDigest !== filter.browserBindingDigest
    ) return false;

    if (
      filter.expiresAt &&
      !(record.expiresAt > filter.expiresAt.$gt)
    ) return false;

    if (
      filter.claimedAt === null &&
      record.claimedAt !== null
    ) return false;

    if (
      filter.claimedAt?.$type === 'date' &&
      !(record.claimedAt instanceof Date)
    ) return false;

    if (
      filter.stagedAt === null &&
      record.stagedAt != null
    ) return false;

    if (
      filter.stagedAt?.$type === 'date' &&
      !(record.stagedAt instanceof Date)
    ) return false;

    return true;
  }

  const session = {
    inTransaction: () => true,
  };

  const model = {
    db: {
      id: 1,
      async transaction(operation) {
        return operation(session);
      },
    },

    updateOne(filter, update, options) {
      assert.equal(options.session, session);

      return {
        async exec() {
          const record = records.find(
            item => matches(item, filter),
          );

          if (!record) return { modifiedCount: 0 };

          Object.assign(record, update.$set);

          return { modifiedCount: 1 };
        },
      };
    },

    async create(record) {
      records.push(record);
      return record;
    },

    findOne(filter) {
      return {
        select() { return this; },
        lean() { return this; },

        async exec() {
          return records.find(
            record => matches(record, filter),
          ) ?? null;
        },
      };
    },

    findOneAndUpdate(filter, update) {
      return {
        select() { return this; },
        lean() { return this; },

        async exec() {
          const record = records.find(item =>
            matches(item, filter)
          );

          if (!record) return null;

          const previous = { ...record };
          Object.assign(record, update.$set);
          return previous;
        },
      };
    },

    findOneAndDelete(filter) {
      return {
        select() { return this; },
        lean() { return this; },

        async exec() {
          const index = records.findIndex(item =>
            matches(item, filter)
          );

          return index === -1
            ? null
            : records.splice(index, 1)[0];
        },
      };
    },

    deleteOne(filter) {
      return {
        async exec() {
          const index = records.findIndex(item =>
            matches(item, filter)
          );

          if (index === -1) return { deletedCount: 0 };

          records.splice(index, 1);
          return { deletedCount: 1 };
        },
      };
    },
  };

  const provider = {
    authorizationUrl(input) {
      requests.push(input);

      return 'https://accounts.google.com/o/oauth2/v2/auth?state=' +
        input.state;
    },

    async exchange(input) {
      exchanges.push(input);
      return identity;
    },
  };

  const service = new OAuthTransactionService(model, provider);

  async function start(...args) {
    const result = await service.start(...args);
    const state = new URL(result.authorizationUrl)
      .searchParams.get('state');

    return {
      state,
      browserBinding: result.browserBinding,
      code: 'synthetic-code',
    };
  }

  return {
    records,
    requests,
    exchanges,
    model,
    provider,
    service,
    identity,
    start,

    consumeLease(binding) {
      return runDatabaseTransaction(
        model.db,
        scope => service.consumeLease(binding, scope),
      );
    },

    reserveStaging(binding) {
      return runDatabaseTransaction(
        model.db,
        scope => service.reserveStaging(binding, scope),
      );
    },
  };
}

test('Disabled OAuth rejects requests without database writes', async () => {
  const f = fixture();
  const service = new OAuthTransactionService(f.model, null);

  await assert.rejects(
    service.start(),
    error => error.getStatus() === 404,
  );

  await assert.rejects(
    service.complete({}),
    error => error.getStatus() === 404,
  );

  assert.equal(f.records.length, 0);
});

test('OAuth start stores digests and transaction-specific credentials', async () => {
  const f = fixture();
  const input = await f.start();
  const record = f.records[0];
  const request = f.requests[0];

  assert.equal(record.stateDigest, digest(input.state));
  assert.equal(record.nonceDigest, digest(request.nonce));
  assert.equal(record.browserBindingDigest, digest(input.browserBinding));
  assert.equal(record.codeVerifier, request.codeVerifier);

  assert.equal(
    record.expiresAt - record.createdAt,
    OAUTH_TRANSACTION_TTL_MS,
  );

  const second = await f.start();

  assert.notEqual(second.state, input.state);
  assert.notEqual(second.browserBinding, input.browserBinding);
  assert.notEqual(f.requests[1].nonce, request.nonce);
  assert.notEqual(f.requests[1].codeVerifier, request.codeVerifier);
});

test('Malformed callback inputs never reach the provider', async () => {
  const f = fixture();
  const input = await f.start();

  for (const field of ['state', 'browserBinding', 'code']) {
    await assert.rejects(
      f.service.complete({ ...input, [field]: '' }),
      error => error.getStatus() === 400,
    );
  }

  assert.equal(f.exchanges.length, 0);
  assert.equal(f.records.length, 1);
});

test('Invalid state or browser binding cannot consume a transaction', async () => {
  const f = fixture();
  const input = await f.start();

  for (const field of ['state', 'browserBinding']) {
    await assert.rejects(
      f.service.complete({ ...input, [field]: random() }),
      error => error.getStatus() === 400,
    );
  }

  assert.equal(f.records.length, 1);
  assert.equal(f.exchanges.length, 0);
});

test('Expired transactions cannot reach token exchange', async () => {
  const f = fixture();
  const input = await f.start();

  f.records[0].expiresAt = new Date(Date.now() - 1);

  await assert.rejects(
    f.service.complete(input),
    error => error.getStatus() === 400,
  );

  assert.equal(f.exchanges.length, 0);
});

test('Valid callback claims the transaction and verifies identity', async () => {
  const f = fixture();
  const input = await f.start();
  const record = f.records[0];

  const identity = await f.service.complete(input);

  assert.deepEqual(identity.identity, f.identity);
  assert.equal(identity.registrationConsent, null);
  assert.equal(f.records.length, 1);
  assert.ok(f.records[0].claimedAt instanceof Date);

  assert.deepEqual(f.exchanges[0], {
    code: input.code,
    codeVerifier: record.codeVerifier,
    nonceDigest: record.nonceDigest,
  });
});

test('Concurrent callback attempts allow only one exchange', async () => {
  const f = fixture();
  const input = await f.start();

  const results = await Promise.allSettled([
    f.service.complete(input),
    f.service.complete(input),
  ]);

  assert.equal(
    results.filter(result => result.status === 'fulfilled').length,
    1,
  );

  assert.equal(f.exchanges.length, 1);
  assert.equal(f.records.length, 1);
  assert.ok(f.records[0].claimedAt instanceof Date);
});

test('Provider verification failure cannot make a claimed transaction reusable', async () => {
  const f = fixture();
  const input = await f.start();

  f.provider.exchange = async () => {
    throw new GoogleIdentityError();
  };

  await assert.rejects(
    f.service.complete(input),
    error => error.getStatus() === 400,
  );

  assert.equal(f.records.length, 1);
  assert.ok(f.records[0].claimedAt instanceof Date);

  await assert.rejects(
    f.service.complete(input),
    error => error.getStatus() === 400,
  );
});

test('Google registration requires explicit consent before database writes', async () => {
  const f = fixture();

  await assert.rejects(
    f.service.start('register', false),
    error => error.getStatus() === 400,
  );

  assert.equal(f.records.length, 0);
  assert.equal(f.requests.length, 0);
});

test('Ordinary sign-in cannot silently create registration consent', async () => {
  const f = fixture();

  await assert.rejects(
    f.service.start('sign-in', true),
    error => error.getStatus() === 400,
  );

  assert.equal(f.records.length, 0);
});

test('Registration consent is preserved through the verified callback', async () => {
  const f = fixture();
  const input = await f.start('register', true);
  const record = f.records[0];

  assert.equal(
    record.registrationConsent.termsVersion,
    '2026-11-10',
  );

  assert.equal(
    record.registrationConsent.privacyVersion,
    '2026-11-10',
  );

  assert.equal(
    record.registrationConsent.acceptedAt.getTime(),
    record.createdAt.getTime(),
  );

  const completed = await f.service.complete(input);

  assert.deepEqual(completed.identity, f.identity);
  assert.deepEqual(
    completed.registrationConsent,
    record.registrationConsent,
  );
});

test('Callback input cannot fabricate registration consent', async () => {
  const f = fixture();
  const input = await f.start();

  const completed = await f.service.complete({
    ...input,
    registrationConsent: {
      acceptedAt: new Date(),
      termsVersion: '2026-11-10',
      privacyVersion: '2026-11-10',
    },
  });

  assert.equal(completed.registrationConsent, null);
});

test('OAuth preserves the original validated destination', async () => {
  const f = fixture();
  const destination = '/checkout?booking=123#payment';
  const input = await f.start('sign-in', false, destination);

  assert.equal(f.records[0].returnTo, destination);

  const completed = await f.service.complete(input);

  assert.equal(completed.returnTo, destination);
});

test('OAuth invalid destinations fall back to the account page', async () => {
  const f = fixture();
  const input = await f.start(
    'sign-in',
    false,
    'https://example.invalid',
  );

  const completed = await f.service.complete(input);

  assert.equal(completed.returnTo, null);
});

test('OAuth callback cannot replace the stored destination', async () => {
  const f = fixture();
  const input = await f.start('sign-in', false, '/flights');

  const completed = await f.service.complete({
    ...input,
    returnTo: '/hotels',
  });

  assert.equal(completed.returnTo, '/flights');
});

test('Unclaimed authentication leases cannot be finalized', async () => {
  const f = fixture();
  const input = await f.start();

  assert.equal(
    await f.consumeLease(input.browserBinding),
    false,
  );

  assert.equal(f.records.length, 1);
});

test('Staged authentication leases are consumed exactly once', async () => {
  const f = fixture();
  const input = await f.start();

  await f.service.complete(input);

  assert.equal(
    await f.reserveStaging(input.browserBinding),
    true,
  );

  const results = await Promise.all([
    f.consumeLease(input.browserBinding),
    f.consumeLease(input.browserBinding),
  ]);

  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(f.records.length, 0);
});

test('Invalidation is scoped to the matching authentication lease', async () => {
  const f = fixture();
  const first = await f.start();
  const second = await f.start();

  await f.service.invalidate(first.browserBinding);
  await f.service.invalidate(first.browserBinding);

  assert.equal(f.records.length, 1);

  assert.equal(
    f.records[0].browserBindingDigest,
    digest(second.browserBinding),
  );

  await assert.rejects(
    f.service.complete(first),
    error => error.getStatus() === 400,
  );
});

test('Expired staged leases cannot be finalized', async () => {
  const f = fixture();
  const input = await f.start();

  await f.service.complete(input);

  assert.equal(
    await f.reserveStaging(input.browserBinding),
    true,
  );
  f.records[0].expiresAt = new Date(Date.now() - 1);

  assert.equal(
    await f.consumeLease(input.browserBinding),
    false,
  );
});

test('Invalidation during provider verification prevents later lease consumption', async () => {
  const f = fixture();
  const input = await f.start();

  let resolveExchange;
  let markStarted;

  const started = new Promise(resolve => {
    markStarted = resolve;
  });

  f.provider.exchange = async () => {
    markStarted();

    return new Promise(resolve => {
      resolveExchange = resolve;
    });
  };

  const verification = f.service.complete(input);

  await started;

  await f.service.invalidate(input.browserBinding);

  resolveExchange(f.identity);

  const verified = await verification;

  assert.deepEqual(verified.identity, f.identity);

  assert.equal(
    await f.consumeLease(input.browserBinding),
    false,
  );

  assert.equal(f.records.length, 0);
});

test('Cancellation preserves the validated destination and revokes the lease', async () => {
  const f = fixture();
  const destination = '/checkout?booking=123#payment';
  const input = await f.start('sign-in', false, destination);

  assert.equal(
    await f.service.cancel(input.state, input.browserBinding),
    destination,
  );

  assert.equal(f.records.length, 0);

  await assert.rejects(
    f.service.complete(input),
    error => error.getStatus() === 400,
  );
});

test('Cancellation cannot affect a different browser-bound transaction', async () => {
  const f = fixture();
  const input = await f.start('sign-in', false, '/flights');

  assert.equal(
    await f.service.cancel(input.state, random()),
    null,
  );

  assert.equal(f.records.length, 1);
});

test('Cancellation cannot revoke an already claimed callback', async () => {
  const f = fixture();
  const input = await f.start('sign-in', false, '/flights');

  await f.service.complete(input);

  assert.equal(
    await f.reserveStaging(input.browserBinding),
    true,
  );

  assert.equal(
    await f.service.cancel(input.state, input.browserBinding),
    null,
  );

  assert.equal(f.records.length, 1);
  assert.equal(
    await f.consumeLease(input.browserBinding),
    true,
  );
});

test('Retry destination lookup requires valid state, binding and expiry', async () => {
  const f = fixture();
  const input = await f.start('sign-in', false, '/hotels');

  assert.equal(
    await f.service.retryDestination(
      input.state,
      input.browserBinding,
    ),
    '/hotels',
  );

  assert.equal(
    await f.service.retryDestination(
      random(),
      input.browserBinding,
    ),
    null,
  );

  assert.equal(
    await f.service.retryDestination(
      input.state,
      random(),
    ),
    null,
  );

  assert.equal(f.records.length, 1);

  f.records[0].expiresAt = new Date(Date.now() - 1);

  assert.equal(
    await f.service.retryDestination(
      input.state,
      input.browserBinding,
    ),
    null,
  );
});


test('Lease consumption requires staging and an active transaction scope', async () => {
  const f = fixture();
  const input = await f.start();

  await f.service.complete(input);

  assert.equal(
    await f.consumeLease(input.browserBinding),
    false,
  );

  assert.equal(f.records.length, 1);

  assert.equal(
    await f.reserveStaging(input.browserBinding),
    true,
  );

  assert.equal(
    await f.reserveStaging(input.browserBinding),
    false,
  );

  await assert.rejects(
    f.service.consumeLease(input.browserBinding),
    /active transaction scope/,
  );

  assert.equal(f.records.length, 1);

  assert.equal(
    await f.consumeLease(input.browserBinding),
    true,
  );

  assert.equal(f.records.length, 0);
});
