import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import mongoose from 'mongoose';
import { startTestDatabase } from './helpers.mjs';
import { runDatabaseTransaction } from '../dist/database/transaction.js';
import { buildCollectionValidator } from '../dist/setup/collection-validator.js';
import { paymentDefinitions } from '../dist/modules/payments/persistence/payments.schemas.js';
import { ModificationFundingService } from '../dist/modules/payments/modification-funding.service.js';

test('FLT-27 financial preparation uses validated capture evidence, preserves original payment, and binds one durable adjustment generation', async () => {
  const database = await startTestDatabase();
  const connection = await mongoose.createConnection(database.uri, { dbName: database.databaseName, autoCreate: false, autoIndex: false }).asPromise();
  try {
    for (const definition of paymentDefinitions) {
      const model = connection.model(definition.name, definition.schema);
      await connection.createCollection(definition.schema.options.collection, { validator: buildCollectionValidator(definition), validationLevel: 'strict', validationAction: 'error' });
      await model.createIndexes();
    }
    const m = name => connection.model(name);
    const oid = () => new mongoose.Types.ObjectId();
    const bookingId = oid(), payerId = oid(), originalId = oid(), originalAttempt = oid(), modificationId = oid();
    const now = new Date('2030-01-01T12:00:00Z');
    const deadline = new Date(now.getTime() + 600000);
    const facts = { bookingKind: 'Flight', bookingId: bookingId.toHexString(), ownerId: payerId.toHexString(), status: 'Confirmed',
      totalUsdMinor: 20000, invalidated: false, policyAcceptedAt: now.toISOString(), bookingReference: 'FLT-FIXTURE' };
    // Synthetic provider-success fixture, strict MongoDB and actual payment-domain service.
    await m('Payment').create({ _id: originalId, bookingKind: 'Flight', bookingId, payerId, amountUsdMinor: 20000, currency: 'USD', state: 'Succeeded',
      activeAttemptId: originalAttempt, successfulAttemptId: originalAttempt, revision: 0 });
    await m('PaymentIntentAttempt').create({ _id: originalAttempt, paymentId: originalId, sequence: 1, stripePaymentIntentId: 'pi_fixture_original',
      stripeStatus: 'succeeded', providerCreateKey: 'fixture-original', lastAttemptOutcome: 'Succeeded', lastErrorCode: null, succeededAt: now, cancelledAt: null, revision: 0 });
    const source = { async readPaymentBookingFacts(kind, id, scope) { assert.ok(scope); return kind === 'Flight' && id === facts.bookingId ? { ...facts } : null; } };
    const service = new ModificationFundingService(connection, m('Payment'), m('PaymentIntentAttempt'), m('Refund'), m('PendingPaymentAction'), source, { now: () => now });
    const request = { modificationId: modificationId.toHexString(), bookingId: facts.bookingId, ownerId: facts.ownerId,
      originalTotalUsdMinor: 20000, replacementTotalUsdMinor: 25000, quoteFingerprint: 'a'.repeat(64), deadline };
    const tx = fn => runDatabaseTransaction(connection, fn);
    const plan = await tx(scope => service.plan({ ...request, replacementTotalUsdMinor: 17000 }, scope));
    assert.deepEqual(plan, { differenceUsdMinor: -3000, capturedAvailableUsdMinor: 20000, refundAllocations: [{ paymentId: originalId.toHexString(), amountUsdMinor: 3000 }] });
    assert.equal(await m('Refund').countDocuments({}), 0, 'planning never creates refunds');
    await assert.rejects(tx(scope => service.prepareAdditionalPayment({ ...request, ownerId: oid().toHexString() }, scope)), /funding facts changed/);
    const prepared = await tx(scope => service.prepareAdditionalPayment(request, scope));
    assert.deepEqual(await tx(scope => service.prepareAdditionalPayment(request, scope)), prepared);
    assert.equal(prepared.amountUsdMinor, 5000);
    assert.equal(await m('Payment').countDocuments({ bookingId }), 2);
    assert.equal(await m('PaymentIntentAttempt').countDocuments({ paymentId: new mongoose.Types.ObjectId(prepared.paymentId) }), 1);
    const action = await m('PendingPaymentAction').findOne({ paymentId: new mongoose.Types.ObjectId(prepared.paymentId) }).lean();
    assert.equal(action.kind, 'CreateIntent');
    assert.equal(action.firstSubmittedAt, null);
    assert.equal(action.state, 'Pending');
    assert.equal((await m('Payment').findById(originalId).lean()).amountUsdMinor, 20000);
    assert.equal((await m('Payment').findById(originalId).lean()).state, 'Succeeded');
    const pending = await m('Payment').findById(prepared.paymentId).lean();
    assert.equal(pending.modificationId.toHexString(), request.modificationId);
    assert.equal(pending.modificationTerms.deadline.getTime(), deadline.getTime());
    assert.equal(pending.state, 'Pending');
    await assert.rejects(tx(scope => service.prepareAdditionalPayment({ ...request, replacementTotalUsdMinor: 26000 }, scope)), /identity conflicts/);
    await assert.rejects(tx(scope => service.prepareAdditionalPayment({ ...request, modificationId: oid().toHexString() }, scope)), /unresolved/);
    await assert.rejects(connection.collection('payments').updateOne({ _id: pending._id }, { $set: { amountUsdMinor: 1 } }), error => error.code === 121);
    await assert.rejects(connection.collection('payments').insertOne({ ...pending, _id: oid() }), error => error.code === 11000);

    // Represent a later independently verified capture and prior refund obligations
    // using strict synthetic fixtures. No payment-success operation is exercised here.
    await m('PaymentIntentAttempt').updateOne({ _id: pending.activeAttemptId }, { $set: { stripePaymentIntentId: 'pi_fixture_topup', stripeStatus: 'succeeded',
      lastAttemptOutcome: 'Succeeded', succeededAt: new Date(now.getTime() + 1000) } });
    await m('Payment').updateOne({ _id: pending._id }, { $set: { state: 'Succeeded', successfulAttemptId: pending.activeAttemptId } });
    const refundBase = { paymentId: pending._id, paymentIntentAttemptId: pending.activeAttemptId, bookingKind: 'Flight', bookingId, recipientId: payerId, currency: 'USD',
      reason: 'FlightFareDifference', invalidationCause: null, policyBasis: { policyVersion: null, remainingDays: null, refundPercentage: 100, quotedAt: now },
      stripeRefundId: null, providerStatusVerifiedAt: null, lastErrorCode: null, completedAt: null, status: 'Pending', revision: 0, createdAt: now, updatedAt: now, __v: 0 };
    // Raw fixture inserts deliberately exercise the strict database validator, not a relaxed test schema.
    await connection.collection('refunds').insertOne({ ...refundBase, _id: oid(), modificationId: oid(), operationKey: 'fixture-partial-1', amountUsdMinor: 1000 });
    await connection.collection('refunds').insertOne({ ...refundBase, _id: oid(), modificationId: oid(), operationKey: 'fixture-partial-2', amountUsdMinor: 500 });
    facts.totalUsdMinor = 23500;
    const later = { ...request, modificationId: oid().toHexString(), originalTotalUsdMinor: 23500, replacementTotalUsdMinor: 19000 };
    assert.deepEqual(await tx(scope => service.plan(later, scope)), {
      differenceUsdMinor: -4500, capturedAvailableUsdMinor: 23500,
      refundAllocations: [{ paymentId: prepared.paymentId, amountUsdMinor: 3500 }, { paymentId: originalId.toHexString(), amountUsdMinor: 1000 }],
    });
    assert.equal(await m('Refund').countDocuments({}), 2, 'refund allocation does not issue a third refund');
    assert.equal(await m('Payment').countDocuments({}), 2);
  } finally { await connection.close(); await database.server.stop(); }
});
