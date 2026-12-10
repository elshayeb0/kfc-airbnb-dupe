import test from 'node:test';
import assert from 'node:assert/strict';

import {
  runDatabaseTransaction,
} from '../dist/database/transaction.js';
import { createHash, randomBytes } from 'node:crypto';

import {
  OAuthCompletionService,
  OAUTH_COMPLETION_TTL_MS,
} from '../dist/modules/accounts/external-auth/oauth-completion.service.js';

import {
  OAuthCompletionSchema,
} from '../dist/modules/accounts/persistence/oauth-completion.schema.js';

const random = () => randomBytes(32).toString('base64url');
const digest = value =>
  createHash('sha256').update(value).digest('hex');

function fixture() {
  const records = [];

  const verified = {
    identity: {
      provider: 'google',
      providerSubject: 'synthetic-subject',
      email: 'traveller@gmail.com',
      emailVerified: true,
      authoritativeEmail: true,
      name: 'Test Traveller',
    },
    registrationConsent: null,
    returnTo: '/checkout?booking=123',
  };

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

    async create(items, options) {
      assert.equal(options.session, session);
      assert.equal(items.length, 1);
      records.push(...items);
      return items;
    },

    findOneAndDelete(filter) {
      return {
        select() { return this; },
        lean() { return this; },

        async exec() {
          const index = records.findIndex(record =>
            record.ticketDigest === filter.ticketDigest &&
            record.browserBindingDigest === filter.browserBindingDigest &&
            record.expiresAt > filter.expiresAt.$gt
          );

          return index === -1
            ? null
            : records.splice(index, 1)[0];
        },
      };
    },
  };

  const transactions = {
    async complete() {
      return verified;
    },

    async reserveStaging(binding, scope) {
      assert.equal(typeof binding, 'string');
      assert.equal(scope.connectionId, 1);
      return true;
    },

    async consumeLease() {
      return true;
    },
  };

  const service = new OAuthCompletionService(
    model,
    transactions,
  );

  const browserBinding = random();

  async function stage() {
    const { ticket, returnTo } = await service.stage({
      state: random(),
      code: 'synthetic-code',
      browserBinding,
    });

    assert.equal(returnTo, verified.returnTo);

    return { ticket, browserBinding };
  }

  return {
    records,
    verified,
    transactions,
    service,
    stage,

    consume(input) {
      return runDatabaseTransaction(
        model.db,
        scope => service.consume(input, scope),
      );
    },
  };
}

test('Staging stores verified identity without raw ticket or provider tokens', async () => {
  const f = fixture();
  const input = await f.stage();
  const record = f.records[0];

  assert.equal(record.ticketDigest, digest(input.ticket));

  assert.equal(
    record.browserBindingDigest,
    digest(input.browserBinding),
  );

  assert.equal(
    record.expiresAt - record.createdAt,
    OAUTH_COMPLETION_TTL_MS,
  );

  assert.deepEqual(record.identity, f.verified.identity);

  for (const field of [
    'ticket',
    'browserBinding',
    'code',
    'accessToken',
    'refreshToken',
    'credentials',
  ]) {
    assert.equal(Object.hasOwn(record, field), false);
  }
});

test('Failed provider verification cannot create a pending completion', async () => {
  const f = fixture();

  f.transactions.complete = async () => {
    throw new Error('Synthetic verification failure');
  };

  await assert.rejects(f.stage(), /Synthetic verification failure/);
  assert.equal(f.records.length, 0);
});

test('Completion rejects invalid ticket or browser binding', async () => {
  const f = fixture();
  const input = await f.stage();

  for (const field of ['ticket', 'browserBinding']) {
    await assert.rejects(
      f.consume({
        ...input,
        [field]: random(),
      }),
      error => error.getStatus() === 400,
    );
  }

  assert.equal(f.records.length, 1);
});

test('Expired completion cannot be consumed', async () => {
  const f = fixture();
  const input = await f.stage();

  f.records[0].expiresAt = new Date(Date.now() - 1);

  await assert.rejects(
    f.consume(input),
    error => error.getStatus() === 400,
  );
});

test('Concurrent finalization consumes a verified identity only once', async () => {
  const f = fixture();
  const input = await f.stage();

  const results = await Promise.allSettled([
    f.consume(input),
    f.consume(input),
  ]);

  const successful = results.filter(
    result => result.status === 'fulfilled',
  );

  assert.equal(successful.length, 1);
  assert.deepEqual(successful[0].value, f.verified);
  assert.equal(f.records.length, 0);
});

test('Completion schema declares unique tickets and automatic expiry', () => {
  const indexes = OAuthCompletionSchema.indexes();

  assert.ok(indexes.some(([fields, options]) =>
    fields.ticketDigest === 1 && options.unique === true
  ));

  assert.ok(indexes.some(([fields, options]) =>
    fields.expiresAt === 1 && options.expireAfterSeconds === 0
  ));

  assert.equal(
    OAuthCompletionSchema.path('identity').options.select,
    false,
  );
});

test('A verified completion cannot finalize after lease invalidation', async () => {
  const f = fixture();
  const input = await f.stage();

  f.transactions.consumeLease = async () => false;

  await assert.rejects(
    f.consume(input),
    error => error.getStatus() === 400,
  );

  assert.equal(f.records.length, 0);
});

test('An invalid completion ticket cannot consume a valid lease', async () => {
  const f = fixture();
  const input = await f.stage();

  let leaseCalls = 0;

  f.transactions.consumeLease = async binding => {
    assert.equal(binding, input.browserBinding);
    leaseCalls++;
    return true;
  };

  await assert.rejects(
    f.consume({
      ...input,
      ticket: random(),
    }),
    error => error.getStatus() === 400,
  );

  assert.equal(leaseCalls, 0);

  await f.consume(input);

  assert.equal(leaseCalls, 1);
});


test('Invalidated authentication cannot persist a staged identity', async () => {
  const f = fixture();

  f.transactions.reserveStaging = async () => false;

  await assert.rejects(
    f.stage(),
    error => error.getStatus() === 400,
  );

  assert.equal(f.records.length, 0);
});


test('Completion consumption rejects missing and foreign transaction scopes', async () => {
  const f = fixture();
  const input = await f.stage();

  await assert.rejects(
    f.service.consume(input),
    /active transaction scope/,
  );

  const foreignConnection = {
    id: 2,

    async transaction(operation) {
      return operation({
        inTransaction: () => true,
      });
    },
  };

  await assert.rejects(
    runDatabaseTransaction(
      foreignConnection,
      scope => f.service.consume(input, scope),
    ),
    /active transaction scope/,
  );

  assert.equal(f.records.length, 1);

  await f.consume(input);

  assert.equal(f.records.length, 0);
});
