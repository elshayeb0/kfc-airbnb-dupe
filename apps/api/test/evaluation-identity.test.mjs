import assert from 'node:assert/strict';
import test from 'node:test';
import mongoose from 'mongoose';
import { startTestDatabase, testEnvironment } from './helpers.mjs';
import { readConfig } from '../dist/platform/config.js';
import { createApplication } from '../dist/bootstrap.js';
import { readEvaluationIdentity, initializeEvaluationIdentity, assertEvaluationIdentityReady, EVALUATION_IDENTITY_COLLECTION } from '../dist/setup/evaluation/identity.js';
const env = { AERO_EVALUATION_DATE: '2026-12-11', AERO_EVALUATION_GENERATION: '1' };
test('PAY-04 identity is derived from the official manifest and rejects invalid configuration', () => {
  const name = 'aero_eval_egp_identity';
  assert.throws(() => readEvaluationIdentity('giu_airbnb_dev', env));
  assert.throws(() => readEvaluationIdentity(name, {}));
  assert.throws(() => readEvaluationIdentity(name, { ...env, AERO_EVALUATION_DATE: '2026-02-30' }));
  assert.throws(() => readEvaluationIdentity(name, { ...env, AERO_EVALUATION_GENERATION: '9007199254740992' }));
  assert.equal(readEvaluationIdentity(name, env).currency, 'EGP');
  assert.match(readEvaluationIdentity(name, env).manifestHash, /^[a-f0-9]{64}$/);
});
test('PAY-04 real local database identity refuses unmarked targets and drift; initialization is idempotent and runtime fails closed', async () => {
  const fixture = await startTestDatabase();
  const name = fixture.databaseName.replace('giu_airbnb_test_', 'aero_eval_egp_');
  const expected = readEvaluationIdentity(name, env);
  const connection = await mongoose.createConnection(fixture.uri, { dbName: name, autoIndex: false, autoCreate: false }).asPromise();
  const other = await mongoose.createConnection(fixture.uri, { dbName: 'aero_eval_egp_unmarked', autoIndex: false, autoCreate: false }).asPromise();
  try {
    const config = readConfig({ ...testEnvironment(fixture), NODE_ENV: 'development', API_PORT: '4000', DATABASE_NAME: name });
    await assert.rejects(createApplication(config, env), /identity missing/);
    assert.equal((await connection.db.listCollections().toArray()).length, 0);
    await assert.rejects(initializeEvaluationIdentity(other, expected), /does not match/);
    await other.db.createCollection('unknownExistingCollection');
    await assert.rejects(initializeEvaluationIdentity(other, readEvaluationIdentity(other.name, env)), /refusing adoption/);
    assert.equal(await other.db.listCollections({ name: EVALUATION_IDENTITY_COLLECTION }).hasNext(), false);
    await initializeEvaluationIdentity(connection, expected);
    await initializeEvaluationIdentity(connection, expected);
    assert.equal(await connection.db.collection(EVALUATION_IDENTITY_COLLECTION).countDocuments({}), 1);
    await assertEvaluationIdentityReady(connection, expected);
    await assert.rejects(createApplication(config, { ...env, AERO_EVALUATION_GENERATION: '2' }), /identity mismatch/);
    await assert.rejects(assertEvaluationIdentityReady(connection, { ...expected, date: '2026-12-12' }), /identity mismatch/);
    await assert.rejects(assertEvaluationIdentityReady(connection, { ...expected, manifestHash: 'a'.repeat(64) }), /identity mismatch/);
    await assert.rejects(connection.db.collection(EVALUATION_IDENTITY_COLLECTION).updateOne({ _id: 'evaluation' }, { $set: { currency: 'USD' } }), /validation/i);
    await assertEvaluationIdentityReady(connection, expected);
  } finally { await connection.close(); await other.close(); await fixture.server.stop(); }
});
