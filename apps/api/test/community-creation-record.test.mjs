import assert from 'node:assert/strict';
import test from 'node:test';
import mongoose from 'mongoose';
import { communityDefinitions } from '../dist/modules/community/persistence/community.schemas.js';
import { startTestDatabase } from './helpers.mjs';

const id = () => new mongoose.Types.ObjectId();
const duplicateKey = error => error.code === 11000;
const record = () => ({
  authorId: id(), idempotencyKey: 'key-1', fingerprint: 'a'.repeat(64), postId: id(), expiresAt: new Date('2030-01-01T00:00:00Z'),
});

test('BLG-01: post creation records are unique per author and key, keep no response body and expire by date', async () => {
  const database = await startTestDatabase();
  const connection = await mongoose.createConnection(database.uri, { dbName: database.databaseName, autoIndex: false, autoCreate: false }).asPromise();
  try {
    const definition = communityDefinitions.find(item => item.name === 'PostCreationRecord');
    assert.ok(definition, 'PostCreationRecord definition is registered');
    const CreationRecord = connection.model(definition.name, definition.schema);
    await CreationRecord.createCollection();
    await CreationRecord.createIndexes();

    const first = record();
    await CreationRecord.create(first);
    await assert.rejects(CreationRecord.create({ ...first, postId: id() }), duplicateKey);
    await CreationRecord.create({ ...first, authorId: id(), postId: id() });
    await CreationRecord.create({ ...first, idempotencyKey: 'key-2', postId: id() });

    await assert.rejects(CreationRecord.create({ ...record(), idempotencyKey: 'x'.repeat(129) }), /idempotencyKey/);
    await assert.rejects(CreationRecord.create({ ...record(), idempotencyKey: '   ' }), /idempotencyKey/);
    await assert.rejects(CreationRecord.create({ ...record(), fingerprint: 'not-a-hash' }), /fingerprint/);
    assert.throws(() => new CreationRecord({ ...record(), response: { title: 'copy of the post' } }), /not in schema/);

    const indexes = await CreationRecord.collection.indexes();
    assert.ok(indexes.some(index => index.unique === true && JSON.stringify(index.key) === JSON.stringify({ authorId: 1, idempotencyKey: 1 })));
    assert.ok(indexes.some(index => index.expireAfterSeconds === 0 && JSON.stringify(index.key) === JSON.stringify({ expiresAt: 1 })));
  } finally {
    await connection.close();
    await database.server.stop();
  }
});