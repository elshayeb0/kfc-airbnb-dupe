import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import mongoose from 'mongoose';
import { startTestDatabase } from './helpers.mjs';
import { assertFlightModificationIndexesReady, assertSetupReady, setupCollections } from '../dist/setup/model-registry.js';
import { inspectFoundationMigration } from '../dist/setup/migration.js';

// Test-only DDL rehearsal. No environment-selected URI, CLI or production entry point.
const legacy = [
  { collection: 'payments', name: 'bookingKind_1_bookingId_1', key: { bookingKind: 1, bookingId: 1 } },
  { collection: 'refunds', name: 'paymentId_1', key: { paymentId: 1 } },
];
const replacements = [
  { collection: 'payments', name: 'bookingKind_1_bookingId_1_modificationId_1', key: { bookingKind: 1, bookingId: 1, modificationId: 1 } },
  { collection: 'payments', name: 'modificationId_1', key: { modificationId: 1 }, partial: { modificationId: { $type: 'objectId' } } },
  { collection: 'refunds', name: 'paymentId_1_modificationId_1', key: { paymentId: 1, modificationId: 1 } },
];
function guard(connection, database) {
  assert.match(database.uri, /^mongodb:\/\/127\.0\.0\.1:/);
  assert.match(database.databaseName, /^giu_airbnb_test_[a-f0-9]{32}$/);
  assert.equal(connection.name, database.databaseName);
  assert.equal(connection.host, '127.0.0.1');
}
async function exactIndex(connection, spec) {
  const found = (await connection.collection(spec.collection).indexes()).find(index => index.name === spec.name);
  if (!found) return false;
  assert.deepEqual(found.key, spec.key, 'unexpected index key: ' + spec.name);
  assert.equal(found.unique, true);
  assert.deepEqual(found.partialFilterExpression, spec.partial);
  assert.ok(!found.sparse && !found.hidden && !found.collation && found.expireAfterSeconds === undefined, 'unexpected index options: ' + spec.name);
  return true;
}
async function snapshot(connection) {
  const result = {};
  for (const name of ['payments','refunds','paymentIntentAttempts','pendingPaymentActions','stripeEventReceipts','paymentRequestKeys','flightModifications']) {
    result[name] = await connection.collection(name).find({}).sort({ _id: 1 }).toArray();
  }
  return result;
}
async function validatorSnapshot(connection) {
  const result = {};
  for (const name of ['payments','refunds']) {
    const row = await connection.db.listCollections({ name }).next();
    assert.equal(row.options.validationLevel, 'strict');
    assert.equal(row.options.validationAction, 'error');
    result[name] = row.options.validator;
  }
  return result;
}
async function rejectAdjustmentHistory(connection) {
  for (const name of ['payments','refunds']) {
    assert.equal(await connection.collection(name).countDocuments({ modificationId: { $ne: null } }), 0, 'adjustment history blocks legacy-only rollback or initial cutover');
  }
  assert.equal(await connection.collection('flightModifications').countDocuments({}), 0, 'modification journals block legacy-only rollback or initial cutover');
}
async function cutover(connection, database) {
  guard(connection, database);
  // Preflight and all replacement constraints must be qualified before any drop.
  await rejectAdjustmentHistory(connection);
  const report = await inspectFoundationMigration(connection, new Date());
  assert.deepEqual(report.issues, []);
  assert.equal(report.plannedRecords, 0);
  await assertSetupReady(connection);
  for (const spec of replacements) assert.equal(await exactIndex(connection, spec), true, 'missing replacement index');
  const present = [];
  for (const spec of legacy) {
    const indexes = await connection.collection(spec.collection).indexes();
    const matching = indexes.filter(index => index.unique === true && JSON.stringify(index.key) === JSON.stringify(spec.key));
    assert.ok(matching.length <= 1);
    if (matching.length) {
      assert.equal(matching[0].name, spec.name, 'unexpected legacy index name; stop for review');
      assert.equal(await exactIndex(connection, spec), true);
      present.push(spec);
    }
  }
  for (const spec of present) await connection.collection(spec.collection).dropIndex(spec.name);
  await assertSetupReady(connection);
  await assertFlightModificationIndexesReady(connection);
  return present.length;
}
async function rollbackBeforeActivation(connection, database) {
  guard(connection, database);
  await rejectAdjustmentHistory(connection);
  // Recreate restrictive indexes first. Keep additive indexes and validators;
  // this is an index rollback, not a previous-binary or database restore.
  for (const spec of legacy) {
    if (!await exactIndex(connection, spec)) await connection.collection(spec.collection).createIndex(spec.key, { name: spec.name, unique: true });
  }
  for (const spec of legacy) assert.equal(await exactIndex(connection, spec), true);
}
const id = () => new mongoose.Types.ObjectId();

test('FLT-27 isolated legacy financial index rehearsal: preflight, preservation, replay, rollback and post-adjustment uniqueness', async () => {
  const database = await startTestDatabase();
  let connection;
  try {
    connection = await mongoose.createConnection(database.uri, { dbName: database.databaseName, autoIndex: false, autoCreate: false }).asPromise();
    guard(connection, database);
    await setupCollections(connection);
    const payments = connection.collection('payments');
    const refunds = connection.collection('refunds');
    const attempts = connection.collection('paymentIntentAttempts');
    const now = new Date();
    const payerId = id(), bookingId = id(), paymentId = id(), attemptId = id();
    const payment = { _id: paymentId, bookingKind: 'Flight', bookingId, payerId, amountUsdMinor: 20000, currency: 'USD',
      state: 'Succeeded', activeAttemptId: attemptId, successfulAttemptId: attemptId, revision: 1, createdAt: now, updatedAt: now, __v: 0 };
    const attempt = { _id: attemptId, paymentId, sequence: 1, stripePaymentIntentId: 'pi_migration_fixture', stripeStatus: 'succeeded',
      providerCreateKey: 'migration-fixture-intent', lastAttemptOutcome: 'Succeeded', lastErrorCode: null, succeededAt: now, cancelledAt: null,
      revision: 1, createdAt: now, updatedAt: now, __v: 0 };
    const refund = { _id: id(), paymentId, paymentIntentAttemptId: attemptId, bookingKind: 'Flight', bookingId, recipientId: payerId,
      operationKey: 'refund:migration-fixture', amountUsdMinor: 1000, currency: 'USD', reason: 'UserCancellation', invalidationCause: null,
      policyBasis: { policyVersion: 1, remainingDays: 8, refundPercentage: 5, quotedAt: now }, status: 'Refunded',
      stripeRefundId: 're_migration_fixture', providerStatusVerifiedAt: now, lastErrorCode: null, completedAt: now,
      revision: 1, createdAt: now, updatedAt: now, __v: 0 };
    await payments.insertOne(payment); await attempts.insertOne(attempt); await refunds.insertOne(refund);
    // Reconstruct the exact original uniqueness metadata on strict current validators.
    // Existing historical rows intentionally omit adjustment-only fields.
    for (const spec of legacy) await connection.collection(spec.collection).createIndex(spec.key, { name: spec.name, unique: true });
    for (const spec of replacements) await connection.collection(spec.collection).dropIndex(spec.name);
    const before = await snapshot(connection), validators = await validatorSnapshot(connection);
    const preflight = await inspectFoundationMigration(connection, now);
    assert.deepEqual(preflight.issues, []); assert.equal(preflight.plannedRecords, 0);
    await assert.rejects(() => cutover(connection, database), /Database setup required|missing replacement index/);
    for (const spec of legacy) assert.equal(await exactIndex(connection, spec), true);
    await setupCollections(connection);
    await assertSetupReady(connection);
    await assert.rejects(() => assertFlightModificationIndexesReady(connection), /financial index migration required/);
    for (const spec of legacy) assert.equal(await exactIndex(connection, spec), true, 'additive setup preserves legacy restrictions');
    const modificationId = id();
    const additional = { ...payment, _id: id(), modificationId, modificationTerms: { originalTotalUsdMinor: 20000,
      replacementTotalUsdMinor: 25000, quoteFingerprint: 'a'.repeat(64), deadline: new Date(now.getTime()+600000) },
      amountUsdMinor: 5000, state: 'Pending', activeAttemptId: null, successfulAttemptId: null, revision: 0 };
    const differenceRefund = { ...refund, _id: id(), modificationId: id(), modificationTerms: { originalTotalUsdMinor: 20000,
      replacementTotalUsdMinor: 19500, quoteFingerprint: 'b'.repeat(64), deadline: new Date(now.getTime()+600000) },
      operationKey: 'refund:migration-difference', amountUsdMinor: 500, reason: 'FlightFareDifference',
      policyBasis: { policyVersion: null, remainingDays: null, refundPercentage: 100, quotedAt: now },
      status: 'Pending', stripeRefundId: null, providerStatusVerifiedAt: null, completedAt: null, revision: 0 };
    const duplicate = error => error?.code === 11000;
    await assert.rejects(() => payments.insertOne(additional), duplicate);
    await assert.rejects(() => refunds.insertOne(differenceRefund), duplicate);
    assert.deepEqual(await snapshot(connection), before);
    // Simulate interrupted DDL after the first legacy drop; rerun resumes safely.
    await payments.dropIndex(legacy[0].name);
    assert.equal(await cutover(connection, database), 1);
    assert.equal(await cutover(connection, database), 0);
    assert.deepEqual(await snapshot(connection), before);
    assert.deepEqual(await validatorSnapshot(connection), validators);
    await rollbackBeforeActivation(connection, database);
    await assert.rejects(() => assertFlightModificationIndexesReady(connection), /financial index migration required/);
    assert.deepEqual(await snapshot(connection), before);
    assert.equal(await cutover(connection, database), 2);
    await payments.insertOne(additional); await refunds.insertOne(differenceRefund);
    await assert.rejects(() => payments.insertOne({ ...payment, _id: id() }), duplicate);
    await assert.rejects(() => payments.insertOne({ ...additional, _id: id(), bookingId: id() }), duplicate);
    await assert.rejects(() => refunds.insertOne({ ...refund, _id: id(), operationKey: 'refund:duplicate-original', stripeRefundId: 're_duplicate_original' }), duplicate);
    await assert.rejects(() => refunds.insertOne({ ...differenceRefund, _id: id(), operationKey: 'refund:duplicate-modification' }), duplicate);
    await assert.rejects(() => payments.insertOne({ ...additional, _id: id(), modificationId: id(), amountUsdMinor: 4999 }), error => error?.code === 121);
    await assert.rejects(() => rollbackBeforeActivation(connection, database), /adjustment history blocks/);
    await assert.rejects(() => cutover(connection, database), /adjustment history blocks/);
    for (const spec of legacy) assert.equal(await exactIndex(connection, spec), false);
    assert.deepEqual(await payments.findOne({ _id: paymentId }), payment);
    assert.deepEqual(await refunds.findOne({ _id: refund._id }), refund);
    assert.deepEqual(await attempts.findOne({ _id: attemptId }), attempt);
    assert.deepEqual(await validatorSnapshot(connection), validators);
    await assertSetupReady(connection);
    await assertFlightModificationIndexesReady(connection);
  } finally {
    if (connection) await connection.close();
    await database.server.stop();
  }
});
