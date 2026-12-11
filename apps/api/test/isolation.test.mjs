import assert from 'node:assert/strict';
import { test } from 'node:test';
import mongoose from 'mongoose';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { startTestDatabase } from './helpers.mjs';
import { assertTestTarget } from '../dist/platform/test-target.js';
import { setupCollections, assertSetupReady } from '../dist/setup/model-registry.js';
test('explicit setup is repeatable and cleanup guard rejects mistaken targets before deletion', async () => {
  const database = await startTestDatabase();
  const connection = await mongoose.createConnection(database.uri, { dbName: database.databaseName, autoIndex: false, autoCreate: false }).asPromise();
  try {
    await setupCollections(connection);
    await assertSetupReady(connection);
    // A separate CLI process must see the same validators, before its models have compiled.
    await promisify(execFile)(process.execPath, ['--input-type=module', '-e', `
      import mongoose from 'mongoose';
      import { assertSetupReady } from ${JSON.stringify(new URL('../dist/setup/model-registry.js', import.meta.url).href)};
      import { seedReferenceData } from ${JSON.stringify(new URL('../dist/setup/reference-seed.js', import.meta.url).href)};
      import { fileURLToPath } from 'node:url';
      const connection = await mongoose.createConnection(process.env.ISOLATED_URI, { dbName: process.env.ISOLATED_NAME, autoIndex: false, autoCreate: false }).asPromise();
      try { await assertSetupReady(connection); await seedReferenceData(connection, fileURLToPath(${JSON.stringify(new URL('../../../docs/requirements/reference-data.json', import.meta.url).href)})); } finally { await connection.close(); }
    `], { env: { ...process.env, ISOLATED_URI: database.uri, ISOLATED_NAME: database.databaseName } });
    await setupCollections(connection);
    await assertSetupReady(connection);
    await connection.collection('countries').insertOne({ _id: 'ZZ', name: 'Isolated test record', currencyCode: 'EGP' });
    assert.throws(() => assertTestTarget(connection, database.databaseName, database.databaseName), /refused/);
    assert.throws(() => assertTestTarget(connection, 'giu_airbnb_dev', 'giu_airbnb_test_wrong'), /refused/);
    assert.equal(await connection.collection('countries').countDocuments({ _id: 'ZZ' }), 1);
    assertTestTarget(connection, 'giu_airbnb_dev', database.databaseName);
    await connection.collection('countries').deleteOne({ _id: 'ZZ' });
    assert.equal(await connection.collection('countries').countDocuments({ _id: 'ZZ' }), 0);
    await connection.db.command({ collMod: 'countries', validator: {} });
    await assert.rejects(assertSetupReady(connection), /setup required/);
    await setupCollections(connection);
    await connection.collection('users').dropIndex('emailNormalized_1');
    await assert.rejects(assertSetupReady(connection), /setup required/);
  } finally { await connection.close(); await database.server.stop(); }
});
