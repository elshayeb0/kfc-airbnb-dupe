import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

import { startTestDatabase } from './helpers.mjs';

import {
  setupCollections,
} from '../dist/setup/model-registry.js';

import {
  runDatabaseTransaction,
  transactionSession,
} from '../dist/database/transaction.js';

import {
  OAuthTransactionService,
} from '../dist/modules/accounts/external-auth/oauth-transaction.service.js';

import {
  OAuthCompletionService,
} from '../dist/modules/accounts/external-auth/oauth-completion.service.js';

test(
  'OAuth completion and lease consumption participate in the same real database transaction',
  async () => {
    const database = await startTestDatabase();

    const connection = await mongoose.createConnection(
      database.uri,
      {
        dbName: database.databaseName,
        autoCreate: false,
        autoIndex: false,
      },
    ).asPromise();

    try {
      assert.equal(
        connection.db.databaseName,
        database.databaseName,
      );

      await setupCollections(connection);

      const identity = {
        provider: 'google',
        providerSubject: 'synthetic-transaction-subject',
        email: 'synthetic@example.invalid',
        emailVerified: true,
        authoritativeEmail: false,
        name: 'Synthetic Traveller',
      };

      const provider = {
        authorizationUrl(input) {
          const url = new URL(
            'https://accounts.google.com/o/oauth2/v2/auth',
          );

          url.searchParams.set('state', input.state);

          return url.toString();
        },

        async exchange() {
          return identity;
        },
      };

      const transactions = new OAuthTransactionService(
        connection.models.OAuthTransaction,
        provider,
      );

      const completions = new OAuthCompletionService(
        connection.models.OAuthCompletion,
        transactions,
      );

      const started = await transactions.start(
        'sign-in',
        false,
        '/flights',
      );

      const staged = await completions.stage({
        state: new URL(started.authorizationUrl)
          .searchParams.get('state'),
        browserBinding: started.browserBinding,
        code: 'synthetic-code',
      });

      const input = {
        ticket: staged.ticket,
        browserBinding: started.browserBinding,
      };

      const transactionRecords = connection.db.collection(
        'oauthTransactions',
      );

      const completionRecords = connection.db.collection(
        'oauthCompletions',
      );

      assert.equal(
        await transactionRecords.countDocuments(), 1,
      );

      assert.equal(
        await completionRecords.countDocuments(), 1,
      );

      // A failed owning operation must restore both records.
      await assert.rejects(
        runDatabaseTransaction(connection, async scope => {
          const completed = await completions.consume(
            input,
            scope,
          );

          assert.deepEqual(completed.identity, identity);
          assert.equal(completed.returnTo, '/flights');

          const session = transactionSession(
            connection,
            scope,
          );

          assert.equal(
            await transactionRecords.countDocuments(
              {}, { session },
            ),
            0,
          );

          assert.equal(
            await completionRecords.countDocuments(
              {}, { session },
            ),
            0,
          );

          throw new Error('Synthetic transaction rollback');
        }),
        /Synthetic transaction rollback/,
      );

      // Neither consumption operation may survive rollback.
      assert.equal(
        await transactionRecords.countDocuments(), 1,
      );

      assert.equal(
        await completionRecords.countDocuments(), 1,
      );

      let expiredScope;

      // A successful owning operation consumes both records.
      const committed = await runDatabaseTransaction(
        connection,
        async scope => {
          expiredScope = scope;

          return completions.consume(input, scope);
        },
      );

      assert.deepEqual(committed.identity, identity);
      assert.equal(committed.returnTo, '/flights');

      assert.equal(
        await transactionRecords.countDocuments(), 0,
      );

      assert.equal(
        await completionRecords.countDocuments(), 0,
      );

      // Completed transaction scopes cannot be reused.
      await assert.rejects(
        completions.consume(input, expiredScope),
        /active transaction scope/,
      );

      // A committed completion cannot be replayed.
      await assert.rejects(
        runDatabaseTransaction(
          connection,
          scope => completions.consume(input, scope),
        ),
        error => error.getStatus?.() === 400,
      );


      // A staging persistence failure must restore the
      // lease reservation and preserve the original error.

      const rollbackFlow = await transactions.start(
        'register',
        true,
        '/flights',
      );

      const failingCompletions = new OAuthCompletionService(
        {
          db: connection,

          async create(...args) {
            await connection.models.OAuthCompletion.create(
              ...args,
            );

            throw new Error(
              'Synthetic staging persistence failure',
            );
          },
        },
        transactions,
      );

      await assert.rejects(
        failingCompletions.stage({
          state: new URL(rollbackFlow.authorizationUrl)
            .searchParams.get('state'),
          browserBinding: rollbackFlow.browserBinding,
          code: 'synthetic-code',
        }),
        /Synthetic staging persistence failure/,
      );

      assert.equal(
        await completionRecords.countDocuments(),
        0,
      );

      assert.equal(
        await transactionRecords.countDocuments(),
        1,
      );

      const restoredLease =
        await transactionRecords.findOne({});

      assert.ok(restoredLease.claimedAt instanceof Date);

      assert.equal(
        Object.hasOwn(restoredLease, 'stagedAt'),
        false,
      );

      await runDatabaseTransaction(
        connection,
        scope => completions.invalidate(
          rollbackFlow.browserBinding,
          scope,
        ),
      );

      assert.equal(
        await transactionRecords.countDocuments(),
        0,
      );

      console.log(
        'PASS: Failed identity staging preserves the original error and rolls back persistence',
      );

      // Invalidation during provider verification must
      // prevent subsequent identity persistence.

      const interrupted = await transactions.start();

      provider.exchange = async () => {
        await runDatabaseTransaction(
          connection,
          scope => completions.invalidate(
            interrupted.browserBinding,
            scope,
          ),
        );

        return identity;
      };

      await assert.rejects(
        completions.stage({
          state: new URL(interrupted.authorizationUrl)
            .searchParams.get('state'),
          browserBinding: interrupted.browserBinding,
          code: 'synthetic-code',
        }),
        error => error.getStatus?.() === 400,
      );

      assert.equal(
        await transactionRecords.countDocuments(), 0,
      );

      assert.equal(
        await completionRecords.countDocuments(), 0,
      );

      // Invalidation after successful staging must
      // remove both the lease and its identity data.

      provider.exchange = async () => identity;

      const pending = await transactions.start();

      await completions.stage({
        state: new URL(pending.authorizationUrl)
          .searchParams.get('state'),
        browserBinding: pending.browserBinding,
        code: 'synthetic-code',
      });

      const lease = await transactionRecords.findOne({});

      assert.ok(lease.stagedAt instanceof Date);

      assert.equal(
        await completionRecords.countDocuments(), 1,
      );

      await runDatabaseTransaction(
        connection,
        scope => completions.invalidate(
          pending.browserBinding,
          scope,
        ),
      );

      assert.equal(
        await transactionRecords.countDocuments(), 0,
      );

      assert.equal(
        await completionRecords.countDocuments(), 0,
      );

    } finally {
      try {
        await connection.close();
      } finally {
        await database.server.stop();
      }
    }
  },
);
