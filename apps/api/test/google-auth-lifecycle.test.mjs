import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { JwtService } from '@nestjs/jwt';

import { startTestDatabase } from './helpers.mjs';

import {
  setupCollections,
  assertSetupReady,
} from '../dist/setup/model-registry.js';

import {
  AccountsService,
} from '../dist/modules/accounts/accounts.service.js';

import {
  OAuthTransactionService,
} from '../dist/modules/accounts/external-auth/oauth-transaction.service.js';

import {
  OAuthCompletionService,
} from '../dist/modules/accounts/external-auth/oauth-completion.service.js';

const digest = value =>
  createHash('sha256').update(value).digest('hex');

const status = expected =>
  error => error.getStatus?.() === expected;

test(
  'Google authentication lifecycle preserves atomic registration, session issuance and authoritative invalidation',
  async () => {
    const database = await startTestDatabase();

    let connection;

    try {
      assert.ok(
        database.databaseName.startsWith('giu_airbnb_test_'),
        'Integration tests require an isolated test database',
      );

      connection = await mongoose.createConnection(
        database.uri,
        {
          dbName: database.databaseName,
          autoCreate: false,
          autoIndex: false,
        },
      ).asPromise();

      assert.equal(
        connection.db.databaseName,
        database.databaseName,
      );

      await setupCollections(connection);
      await assertSetupReady(connection);

      const users = connection.models.User;
      const sessions = connection.models.AuthSession;
      const externalIdentities = connection.models.ExternalIdentity;

      assert.ok(users);
      assert.ok(sessions);
      assert.ok(externalIdentities);

      const identity = {
        provider: 'google',
        providerSubject: 'synthetic-' + randomUUID(),
        email: randomUUID() + '@gmail.com',
        emailVerified: true,
        authoritativeEmail: true,
        name: 'Synthetic Traveller',
      };

      let verifiedIdentity = identity;

      const provider = {
        authorizationUrl(input) {
          const url = new URL(
            'https://accounts.google.com/o/oauth2/v2/auth',
          );

          url.searchParams.set('state', input.state);

          return url.toString();
        },

        async exchange() {
          return { ...verifiedIdentity };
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

      const jwt = new JwtService({
        secret: 'isolated-test-only-secret-not-for-production',
        signOptions: {
          algorithm: 'HS256',
          expiresIn: 300,
          issuer: 'giu-airbnb',
          audience: 'giu-airbnb-web',
        },
        verifyOptions: {
          algorithms: ['HS256'],
          issuer: 'giu-airbnb',
          audience: 'giu-airbnb-web',
        },
      });

      const accounts = Object.assign(
        Object.create(AccountsService.prototype),
        {
          connection,
          users,
          sessions,
          externalIdentities,
          oauthCompletions: completions,
          jwt,
        },
      );

      const transactionRecords = connection.db.collection(
        'oauthTransactions',
      );

      const completionRecords = connection.db.collection(
        'oauthCompletions',
      );

      async function stage(intent = 'sign-in') {
        const started = await transactions.start(
          intent,
          intent === 'register',
          '/flights',
        );

        const staged = await completions.stage({
          state: new URL(started.authorizationUrl)
            .searchParams.get('state'),
          browserBinding: started.browserBinding,
          code: 'synthetic-code',
        });

        return {
          ticket: staged.ticket,
          browserBinding: started.browserBinding,
        };
      }

      async function correlatedSession(input) {
        return sessions.findOne({
          oauthBindingDigest: digest(input.browserBinding),
        }).lean().exec();
      }

      // 1. Deliberate failure after session insertion.
      // Every database write must roll back.

      const registration = await stage('register');

      accounts.sessions = {
        async create(...args) {
          await sessions.create(...args);

          throw new Error(
            'Synthetic session persistence failure',
          );
        },
      };

      try {
        await assert.rejects(
          accounts.finalizeGoogleSignIn(registration),
          /Synthetic session persistence failure/,
        );
      } finally {
        accounts.sessions = sessions;
      }

      assert.equal(await users.countDocuments(), 0);
      assert.equal(await externalIdentities.countDocuments(), 0);
      assert.equal(await sessions.countDocuments(), 0);

      assert.equal(
        await transactionRecords.countDocuments(), 1,
      );

      assert.equal(
        await completionRecords.countDocuments(), 1,
      );

      console.log(
        'PASS: Registration, identity, session and OAuth consumption roll back together',
      );

      // 2. Retry the restored authorization successfully.

      const registered = await accounts.finalizeGoogleSignIn(
        registration,
      );

      assert.equal(registered.returnTo, '/flights');

      assert.equal(await users.countDocuments(), 1);
      assert.equal(await externalIdentities.countDocuments(), 1);
      assert.equal(await sessions.countDocuments(), 1);

      assert.equal(
        await transactionRecords.countDocuments(), 0,
      );

      assert.equal(
        await completionRecords.countDocuments(), 0,
      );

      const account = await users.findById(
        registered.actor.id,
      ).select('+passwordHash').lean().exec();

      assert.ok(account);
      assert.equal(account.passwordHash, null);
      assert.equal(account.role, 'RegisteredUser');

      const external = await externalIdentities.findOne({
        provider: 'google',
        providerSubject: identity.providerSubject,
      }).lean().exec();

      assert.ok(external);
      assert.equal(
        external.userId.toString(),
        registered.actor.id,
      );

      const initialSession = await correlatedSession(
        registration,
      );

      assert.ok(initialSession);
      assert.equal(initialSession.revokedAt, null);

      assert.equal(
        initialSession.userId.toString(),
        registered.actor.id,
      );

      const actor = await accounts.authenticate(
        registered.credentials.access,
      );

      assert.equal(actor.id, registered.actor.id);

      console.log(
        'PASS: Google registration commits a valid authenticated session',
      );

      // 3. Committed authorizations remain single-use.

      await assert.rejects(
        accounts.finalizeGoogleSignIn(registration),
        status(400),
      );

      assert.equal(await sessions.countDocuments(), 1);

      console.log(
        'PASS: Committed authentication cannot be finalized twice',
      );

      // 4. Returning identity creates an independent session.

      const returning = await stage();

      const signedIn = await accounts.finalizeGoogleSignIn(
        returning,
      );

      assert.equal(signedIn.actor.id, registered.actor.id);
      assert.equal(await users.countDocuments(), 1);
      assert.equal(await externalIdentities.countDocuments(), 1);
      assert.equal(await sessions.countDocuments(), 2);

      console.log(
        'PASS: Returning Google identity resolves the existing account',
      );

      // 5. Authoritative invalidation revokes only
      // the matching correlated session.

      const beforeInvalidation = await correlatedSession(
        registration,
      );

      accounts.sessions = {
        updateOne(...args) {
          return {
            async exec() {
              const result = await sessions.updateOne(
                ...args,
              ).exec();

              assert.equal(result.modifiedCount, 1);

              throw new Error(
                'Synthetic invalidation persistence failure',
              );
            },
          };
        },
      };

      try {
        await assert.rejects(
          accounts.invalidateGoogleAuthentication(
            registration.browserBinding,
          ),
          /Synthetic invalidation persistence failure/,
        );
      } finally {
        accounts.sessions = sessions;
      }

      const restoredSession = await correlatedSession(
        registration,
      );

      assert.equal(restoredSession.revokedAt, null);

      assert.equal(
        restoredSession.revision,
        beforeInvalidation.revision,
      );

      assert.equal(
        (await accounts.authenticate(
          registered.credentials.access,
        )).id,
        registered.actor.id,
      );

      console.log(
        'PASS: Failed invalidation restores session status and revision',
      );

      await accounts.invalidateGoogleAuthentication(
        registration.browserBinding,
      );

      const revoked = await correlatedSession(registration);

      assert.ok(revoked.revokedAt instanceof Date);

      const revision = revoked.revision;

      await accounts.invalidateGoogleAuthentication(
        registration.browserBinding,
      );

      assert.equal(
        (await correlatedSession(registration)).revision,
        revision,
      );

      await assert.rejects(
        accounts.authenticate(registered.credentials.access),
        status(401),
      );

      await assert.rejects(
        accounts.refresh(registered.credentials.refresh),
        status(401),
      );

      assert.equal(
        (await correlatedSession(returning)).revokedAt,
        null,
      );

      assert.equal(
        (await accounts.authenticate(
          signedIn.credentials.access,
        )).id,
        registered.actor.id,
      );

      console.log(
        'PASS: Correlated revocation is isolated, effective and idempotent',
      );

      // 6. Invalidate a pending authentication.

      const pending = await stage();

      const pendingDigest = digest(
        pending.browserBinding,
      );

      const pendingFilter = {
        browserBindingDigest: pendingDigest,
      };

      assert.equal(
        await transactionRecords.countDocuments(
          pendingFilter,
        ),
        1,
      );

      assert.equal(
        await completionRecords.countDocuments(
          pendingFilter,
        ),
        1,
      );

      accounts.sessions = {
        updateOne(filter, update, options) {
          return {
            async exec() {
              assert.ok(options.session);

              // Confirm that both deletions occurred inside
              // the owning transaction before forcing failure.

              assert.equal(
                await transactionRecords.countDocuments(
                  pendingFilter,
                  { session: options.session },
                ),
                0,
              );

              assert.equal(
                await completionRecords.countDocuments(
                  pendingFilter,
                  { session: options.session },
                ),
                0,
              );

              throw new Error(
                'Synthetic pending invalidation failure',
              );
            },
          };
        },
      };

      try {
        await assert.rejects(
          accounts.invalidateGoogleAuthentication(
            pending.browserBinding,
          ),
          /Synthetic pending invalidation failure/,
        );
      } finally {
        accounts.sessions = sessions;
      }

      assert.equal(
        await transactionRecords.countDocuments(
          pendingFilter,
        ),
        1,
      );

      assert.equal(
        await completionRecords.countDocuments(
          pendingFilter,
        ),
        1,
      );

      assert.equal(
        await correlatedSession(pending),
        null,
      );

      console.log(
        'PASS: Failed pending invalidation restores both OAuth records',
      );

      await accounts.invalidateGoogleAuthentication(
        pending.browserBinding,
      );

      await assert.rejects(
        accounts.finalizeGoogleSignIn(pending),
        status(400),
      );

      assert.equal(await correlatedSession(pending), null);

      assert.equal(
        await completionRecords.countDocuments({
          browserBindingDigest: digest(pending.browserBinding),
        }),
        0,
      );

      assert.equal(
        await transactionRecords.countDocuments({
          browserBindingDigest: digest(pending.browserBinding),
        }),
        0,
      );

      console.log(
        'PASS: Pending authentication invalidation prevents session issuance',
      );

      // 7. Concurrent lifecycle operations must leave
      // no active session associated with the invalidated flow.

      const overlapping = await stage();

      const [finalization, invalidation] =
        await Promise.allSettled([
          accounts.finalizeGoogleSignIn(overlapping),

          accounts.invalidateGoogleAuthentication(
            overlapping.browserBinding,
          ),
        ]);

      assert.equal(invalidation.status, 'fulfilled');

      const remaining = await correlatedSession(overlapping);

      if (remaining) {
        assert.ok(remaining.revokedAt instanceof Date);
      }

      if (finalization.status === 'fulfilled') {
        await assert.rejects(
          accounts.authenticate(
            finalization.value.credentials.access,
          ),
          status(401),
        );
      } else {
        assert.equal(
          finalization.reason.getStatus?.(),
          400,
        );
      }

      assert.equal(
        (await correlatedSession(returning)).revokedAt,
        null,
      );

      console.log(
        'PASS: Concurrent finalization and invalidation leave no active correlated session',
      );

      // 8. Independent provider identities must not
      // create duplicate accounts for the same email.

      const conflictEmail = randomUUID() + '@gmail.com';

      verifiedIdentity = {
        ...identity,
        email: conflictEmail,
        providerSubject: 'synthetic-' + randomUUID(),
      };

      const first = await stage('register');

      verifiedIdentity = {
        ...verifiedIdentity,
        providerSubject: 'synthetic-' + randomUUID(),
      };

      const second = await stage('register');

      const registrations = await Promise.allSettled([
        accounts.finalizeGoogleSignIn(first),
        accounts.finalizeGoogleSignIn(second),
      ]);

      assert.equal(
        registrations.filter(
          result => result.status === 'fulfilled',
        ).length,
        1,
      );

      const rejected = registrations.find(
        result => result.status === 'rejected',
      );

      assert.equal(
        rejected.reason.getStatus?.(),
        409,
      );

      assert.equal(
        rejected.reason.getResponse?.().code,
        'GOOGLE_ACCOUNT_LINK_REQUIRED',
      );

      const conflictingAccounts = await users.find({
        emailNormalized: conflictEmail.toLowerCase(),
      }).lean().exec();

      assert.equal(conflictingAccounts.length, 1);

      assert.equal(
        await externalIdentities.countDocuments({
          userId: conflictingAccounts[0]._id,
        }),
        1,
      );

      assert.equal(
        await sessions.countDocuments({
          userId: conflictingAccounts[0]._id,
          revokedAt: null,
        }),
        1,
      );

      console.log(
        'PASS: Concurrent registration preserves unique account and identity ownership',
      );

      // Independent authentication flows for the same
      // provider subject must resolve to one account.

      const sharedIdentity = {
        ...identity,
        email: randomUUID() + '@gmail.com',
        providerSubject: 'synthetic-' + randomUUID(),
      };

      verifiedIdentity = sharedIdentity;

      const sameSubjectFirst = await stage('register');
      const sameSubjectSecond = await stage('register');

      const sameSubjectResults = await Promise.allSettled([
        accounts.finalizeGoogleSignIn(sameSubjectFirst),
        accounts.finalizeGoogleSignIn(sameSubjectSecond),
      ]);

      const successful = sameSubjectResults.filter(
        result => result.status === 'fulfilled',
      );

      assert.ok(successful.length >= 1);

      const sharedAccount = await users.findOne({
        emailNormalized: sharedIdentity.email.toLowerCase(),
      }).lean().exec();

      assert.ok(sharedAccount);

      assert.equal(
        await users.countDocuments({
          emailNormalized: sharedIdentity.email.toLowerCase(),
        }),
        1,
      );

      assert.equal(
        await externalIdentities.countDocuments({
          provider: 'google',
          providerSubject: sharedIdentity.providerSubject,
        }),
        1,
      );

      assert.equal(
        await externalIdentities.countDocuments({
          userId: sharedAccount._id,
        }),
        1,
      );

      for (const result of sameSubjectResults) {
        if (result.status === 'fulfilled') {
          assert.equal(
            result.value.actor.id,
            sharedAccount._id.toString(),
          );
        } else {
          assert.equal(
            result.reason.getStatus?.(),
            409,
          );

          assert.ok([
            'ACCOUNT_CHANGED',
            'GOOGLE_ACCOUNT_LINK_REQUIRED',
          ].includes(result.reason.getResponse?.().code));
        }
      }

      assert.equal(
        await sessions.countDocuments({
          userId: sharedAccount._id,
          revokedAt: null,
        }),
        successful.length,
      );

      // A fresh authentication must resolve the same account.

      const freshFlow = await stage('sign-in');

      const freshResult =
        await accounts.finalizeGoogleSignIn(freshFlow);

      assert.equal(
        freshResult.actor.id,
        sharedAccount._id.toString(),
      );

      assert.equal(
        await users.countDocuments({
          emailNormalized: sharedIdentity.email.toLowerCase(),
        }),
        1,
      );

      console.log(
        'PASS: Concurrent same-subject registration preserves one account and identity',
      );


    } finally {
      try {
        if (connection) {
          await connection.close();
        }
      } finally {
        await database.server.stop();
      }
    }
  },
);
