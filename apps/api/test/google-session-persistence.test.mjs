import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import mongoose from 'mongoose';

import { startTestDatabase } from './helpers.mjs';

import {
  setupCollections,
  assertSetupReady,
} from '../dist/setup/model-registry.js';

import {
  SessionSchema,
} from '../dist/modules/accounts/persistence/session.schema.js';

test(
  'Google session correlation preserves legacy sessions and enforces private unique digests',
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

    const digest = () => randomBytes(32).toString('hex');

    function sessionRecord(overrides = {}) {
      const now = new Date();

      return {
        _id: new mongoose.Types.ObjectId(),
        userId: new mongoose.Types.ObjectId(),
        refreshTokenHash: digest(),
        lastAuthenticatedAt: now,
        expiresAt: new Date(now.getTime() + 3600000),
        revokedAt: null,
        revision: 0,
        ...overrides,
      };
    }

    try {
      assert.equal(
        connection.db.databaseName,
        database.databaseName,
      );

      await setupCollections(connection);
      await assertSetupReady(connection);

      const collection = connection.db.collection(
        'authSessions',
      );

      const Session = connection.models.AuthSession ??
        connection.model(
          'AuthSession',
          SessionSchema,
          'authSessions',
        );

      // Existing sessions remain valid without OAuth metadata.
      const legacy = sessionRecord();

      await collection.insertOne(legacy);
      await collection.insertOne(sessionRecord());

      const storedLegacy = await collection.findOne({
        _id: legacy._id,
      });

      assert.equal(
        Object.hasOwn(storedLegacy, 'oauthBindingDigest'),
        false,
      );

      // Independent Google sessions remain valid.
      const bindingDigest = digest();

      const google = sessionRecord({
        oauthBindingDigest: bindingDigest,
      });

      await collection.insertOne(google);

      await collection.insertOne(sessionRecord({
        oauthBindingDigest: digest(),
      }));

      // MongoDB must independently reject duplicate bindings.
      await assert.rejects(
        collection.insertOne(sessionRecord({
          oauthBindingDigest: bindingDigest,
        })),
        error => error.code === 11000,
      );

      // MongoDB must reject malformed digest values.
      for (const invalid of [
        '',
        'invalid-digest',
        'g'.repeat(64),
        'a'.repeat(63),
        'a'.repeat(65),
        123,
        {},
      ]) {
        await assert.rejects(
          collection.insertOne(sessionRecord({
            oauthBindingDigest: invalid,
          })),
          error => error.code === 121,
          `Database accepted invalid OAuth digest: ${JSON.stringify(invalid)}`,
        );
      }

      // Correlation metadata must remain private by default.
      const ordinary = await Session.findById(
        google._id,
      ).lean().exec();

      assert.ok(ordinary);

      assert.equal(
        Object.hasOwn(ordinary, 'oauthBindingDigest'),
        false,
      );

      // Internal owning operations can explicitly select it.
      const internal = await Session.findById(
        google._id,
      ).select('+oauthBindingDigest').lean().exec();

      assert.equal(
        internal.oauthBindingDigest,
        bindingDigest,
      );

      // Existing refresh credentials remain private.
      assert.equal(
        Object.hasOwn(ordinary, 'refreshTokenHash'),
        false,
      );

      // Only the four legitimate session documents remain.
      assert.equal(
        await collection.countDocuments(),
        4,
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
