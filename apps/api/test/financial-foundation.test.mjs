import assert from 'node:assert/strict';
import test from 'node:test';
import mongoose from 'mongoose';
import { sharedDefinitions, sharedCollectionRules } from '../dist/modules/shared/persistence/shared.schemas.js';
import { paymentDefinitions, paymentCollectionRules } from '../dist/modules/payments/persistence/payments.schemas.js';
import { buildCollectionValidator } from '../dist/setup/collection-validator.js';
import { startTestDatabase } from './helpers.mjs';

const id = () => new mongoose.Types.ObjectId();
const invalidDocument = error => error.code === 121;
const duplicateKey = error => error.code === 11000;
const now = new Date('2030-01-01T00:00:00Z');

async function withFinancialDatabase(run) {
  const database = await startTestDatabase();
  const connection = await mongoose.createConnection(database.uri, { dbName: database.databaseName, autoCreate: false, autoIndex: false }).asPromise();
  try {
    for (const definition of [...sharedDefinitions, ...paymentDefinitions]) {
      const model = connection.model(definition.name, definition.schema);
      const supplement = { ...sharedCollectionRules, ...paymentCollectionRules }[definition.name];
      const generated = buildCollectionValidator(definition);
      const validator = supplement ? { $and: [generated, supplement] } : generated;
      await connection.createCollection(definition.schema.options.collection, { validator, validationLevel: 'strict', validationAction: 'error' });
      await model.createIndexes();
    }
    await run(connection);
  } finally { await connection.close(); await database.server.stop(); }
}

test('media attachments and immutable binary metadata reject oversized or mismatched bytes in MongoDB', async () => {
  await withFinancialDatabase(async connection => {
    const asset = { uploadedBy: id(), uploadTargetKind: 'Post', uploadTargetId: id(), fileId: null, storageKey: 'photo.png', mimeType: 'image/png', byteSize: 5_000_001, contentHash: 'a'.repeat(64) };
    await assert.rejects(connection.collection('mediaAssets').insertOne(asset), invalidDocument);
    const fileId = id();
    const file = { _id: fileId, uploadedBy: asset.uploadedBy, bytes: Buffer.alloc(5_000_000), mimeType: 'image/png', byteSize: 5_000_000, contentHash: 'a'.repeat(64) };
    await connection.collection('mediaFiles').insertOne(file);
    await assert.rejects(connection.collection('mediaFiles').updateOne({ _id: fileId }, { $set: { byteSize: 4_999_999 } }), invalidDocument);
    await assert.rejects(connection.collection('mediaFiles').insertOne({ ...file, _id: id(), bytes: Buffer.alloc(5_000_001), byteSize: 5_000_001 }), invalidDocument);
    await connection.collection('mediaAssets').insertOne({ ...asset, _id: id(), fileId, byteSize: 5_000_000 });
    await connection.collection('mediaAssets').insertOne({ ...asset, _id: id(), fileId, uploadTargetId: id(), storageKey: 'clone.png', byteSize: 5_000_000 });
    assert.equal(await connection.collection('mediaFiles').countDocuments(), 1);
    assert.equal(await connection.collection('mediaAssets').countDocuments({ fileId }), 2);
  });
});

test('logical payment and refund identities remain unique under concurrent inserts and reject unsafe financial metadata', async () => {
  await withFinancialDatabase(async connection => {
    const payments = connection.collection('payments');
    const paymentId = id();
    const payment = { _id: paymentId, bookingKind: 'Flight', bookingId: id(), payerId: id(), amountMinor: 1500, currency: 'EGP', state: 'Pending', activeAttemptId: null, successfulAttemptId: null, revision: 0 };
    const outcomes = await Promise.allSettled([payments.insertOne(payment), payments.insertOne({ ...payment, _id: id() })]);
    assert.equal(outcomes.filter(outcome => outcome.status === 'fulfilled').length, 1);
    assert.equal(outcomes.find(outcome => outcome.status === 'rejected').reason.code, 11000);
    for (const update of [{ amountMinor: 1.5 }, { currency: 'EUR' }, { currency: 'USD' }, { amountUsdMinor: 1500 }, { clientSecret: 'forbidden' }, { cardNumber: 'forbidden' }, { rawProviderPayload: {} }, { state: 'Succeeded' }]) {
      await assert.rejects(payments.updateOne({ bookingKind: payment.bookingKind, bookingId: payment.bookingId }, { $set: update }), invalidDocument);
    }
    const refunds = connection.collection('refunds');
    const refund = { paymentId, paymentIntentAttemptId: id(), bookingKind: 'Flight', bookingId: payment.bookingId, recipientId: payment.payerId, operationKey: `refund:${paymentId}`, amountMinor: 1500, currency: 'EGP', reason: 'InvalidatedBookingPayment', invalidationCause: 'FlightCancelled', policyBasis: { policyVersion: null, remainingDays: null, refundPercentage: 100, quotedAt: now }, status: 'Pending', stripeRefundId: null, providerStatusVerifiedAt: null, lastErrorCode: null, completedAt: null, revision: 0 };
    await refunds.insertOne(refund);
    await assert.rejects(refunds.insertOne({ ...refund, _id: id(), operationKey: 'another-webhook-same-payment' }), duplicateKey);
    await assert.rejects(refunds.updateOne({ paymentId }, { $set: { status: 'Refunded' } }), invalidDocument);
    await assert.rejects(refunds.updateOne({ paymentId }, { $set: { invalidationCause: null } }), invalidDocument);
    await assert.rejects(refunds.updateOne({ paymentId }, { $set: { 'policyBasis.refundPercentage': 50 } }), invalidDocument);
    await refunds.updateOne({ paymentId }, { $set: { status: 'Refunded', stripeRefundId: 're_verified', providerStatusVerifiedAt: now, completedAt: now } });
    assert.equal((await refunds.findOne({ paymentId })).status, 'Refunded');
  });
});

test('intent generations, Stripe receipts and financial actions reject duplicates and unfenced worker states', async () => {
  await withFinancialDatabase(async connection => {
    const attempts = connection.collection('paymentIntentAttempts');
    const paymentId = id();
    const attemptId = id();
    const attempt = { _id: attemptId, paymentId, sequence: 1, stripePaymentIntentId: null, stripeStatus: null, providerCreateKey: 'create:1', lastAttemptOutcome: null, lastErrorCode: null, succeededAt: null, cancelledAt: null, revision: 0 };
    await attempts.insertOne(attempt);
    await attempts.insertOne({ ...attempt, _id: id(), sequence: 2, providerCreateKey: 'create:2' });
    await assert.rejects(attempts.insertOne({ ...attempt, _id: id(), providerCreateKey: 'create:duplicate-sequence' }), duplicateKey);
    await assert.rejects(attempts.updateOne({ _id: attemptId }, { $set: { stripeStatus: 'succeeded', succeededAt: now } }), invalidDocument);
    await attempts.updateOne({ _id: attemptId }, { $set: { stripePaymentIntentId: 'pi_verified', stripeStatus: 'succeeded', succeededAt: now } });
    const receipts = connection.collection('stripeEventReceipts');
    const receipt = { stripeEventId: 'evt_verified', eventType: 'payment_intent.succeeded', providerObjectId: 'pi_verified', providerEventOccurredAt: now, receivedAt: now, processedAt: null, state: 'Received', attemptCount: 0, nextAttemptAt: null, leaseToken: null, leaseUntil: null, leaseGeneration: 0, lastErrorCode: null, correlationId: 'test:receipt' };
    await receipts.insertOne(receipt);
    await assert.rejects(receipts.insertOne({ ...receipt, _id: id() }), duplicateKey);
    await assert.rejects(receipts.updateOne({ stripeEventId: receipt.stripeEventId }, { $set: { state: 'Processing' } }), invalidDocument);
    await receipts.updateOne({ stripeEventId: receipt.stripeEventId }, { $set: { state: 'Processing', leaseToken: 'worker-1', leaseUntil: new Date('2030-01-01T00:01:00Z'), leaseGeneration: 1 } });
    const actions = connection.collection('pendingPaymentActions');
    const action = { paymentId, paymentIntentAttemptId: attemptId, refundId: null, kind: 'CreateIntent', operationKey: 'create:1', state: 'Pending', attemptCount: 0, nextAttemptAt: null, leaseToken: null, leaseUntil: null, leaseGeneration: 0, lastErrorCode: null, correlationId: 'test:action', firstSubmittedAt: null, lastAttemptAt: null, reconciliationRequired: false };
    await actions.insertOne(action);
    await assert.rejects(actions.insertOne({ ...action, _id: id() }), duplicateKey);
    await assert.rejects(actions.updateOne({ operationKey: action.operationKey }, { $set: { kind: 'IssueRefund' } }), invalidDocument);
    await assert.rejects(actions.updateOne({ operationKey: action.operationKey }, { $set: { leaseToken: 'unpaired' } }), invalidDocument);
  });
});

test('durable invalidation tasks enforce named payloads, paired processing leases and retained source-time evidence', async () => {
  await withFinancialDatabase(async connection => {
    const tasks = connection.collection('integrationTasks');
    const taskId = id();
    const task = { _id: taskId, operationKey: 'buyer:epoch:3', kind: 'BuyerHoldInvalidation', subjectId: id(), sourceRevision: 8, payload: { kind: 'BuyerHoldInvalidation', eligibilityEpoch: 3, effectiveAt: now, reason: 'TravellerIneligible' }, occurredAt: now, state: 'Pending', processedThroughId: null, attemptCount: 0, nextAttemptAt: null, leaseToken: null, leaseUntil: null, leaseGeneration: 0, lastErrorCode: null, correlationId: 'test:invalidation' };
    await tasks.insertOne(task);
    await assert.rejects(tasks.insertOne({ ...task, _id: id() }), duplicateKey);
    await assert.rejects(tasks.updateOne({ _id: taskId }, { $set: { 'payload.kind': 'ProviderHoldInvalidation' } }), invalidDocument);
    await assert.rejects(tasks.updateOne({ _id: taskId }, { $set: { 'payload.eligibilityEpoch': 1.5 } }), invalidDocument);
    await assert.rejects(tasks.updateOne({ _id: taskId }, { $set: { 'payload.privateData': 'not allowed' } }), invalidDocument);
    await assert.rejects(tasks.updateOne({ _id: taskId }, { $set: { 'payload.effectiveAt': new Date('2030-01-02T00:00:00Z') } }), invalidDocument);
    await assert.rejects(tasks.updateOne({ _id: taskId }, { $set: { state: 'Processing' } }), invalidDocument);
    const leaseUntil = new Date('2030-01-01T00:01:00Z');
    await tasks.updateOne({ _id: taskId }, { $set: { state: 'Processing', leaseToken: 'worker-1', leaseUntil, leaseGeneration: 1 } });
    await assert.rejects(tasks.updateOne({ _id: taskId }, { $set: { leaseGeneration: 1.5 } }), invalidDocument);
    const checkpoint = id();
    await tasks.updateOne({ _id: taskId }, { $set: { processedThroughId: checkpoint, state: 'Completed', leaseToken: null, leaseUntil: null } });
    const retained = await tasks.findOne({ _id: taskId });
    assert.equal(retained.payload.eligibilityEpoch, 3);
    assert.equal(retained.processedThroughId.toString(), checkpoint.toString());
  });
});

test('refund outcome notifications identify never-confirmed bookings without claiming unverified or pending success', async () => {
  await withFinancialDatabase(async connection => {
    const notifications = connection.collection('notifications');
    const bookingId = id();
    const message = { kind: 'Refund', bookingKind: 'Hotel', bookingId, bookingReference: null, refundId: id(), amountMinor: 1200, status: 'Refunded', reason: 'ExpiredBookingPayment', invalidationCause: null, providerStatusVerifiedAt: now };
    const notification = { recipientId: id(), sourceEventId: 'refund:verified:1', kind: 'Refund', subjectKind: 'HotelBooking', subjectId: bookingId, messageData: message, readAt: null };
    await notifications.insertOne(notification);
    await assert.rejects(notifications.insertOne({ ...notification, _id: id() }), duplicateKey);
    await assert.rejects(notifications.insertOne({ ...notification, _id: id(), sourceEventId: 'refund:pending', messageData: { ...message, status: 'Pending' } }), invalidDocument);
    await assert.rejects(notifications.insertOne({ ...notification, _id: id(), sourceEventId: 'refund:wrong-booking', subjectId: id() }), invalidDocument);
    const { providerStatusVerifiedAt: _verified, ...unverified } = message;
    await assert.rejects(notifications.insertOne({ ...notification, _id: id(), sourceEventId: 'refund:unverified', messageData: unverified }), invalidDocument);
    await notifications.insertOne({ ...notification, _id: id(), sourceEventId: 'refund:verified-correction:2', messageData: { ...message, status: 'Failed', providerStatusVerifiedAt: new Date('2030-01-02T00:00:00Z') } });
    assert.equal(await notifications.countDocuments(), 2);
  });
});

test('PAY-01/03 GEN-01 every Payments refund reason, including UnconfirmableBookingPayment, can be stored as a refund notification', async () => {
  await withFinancialDatabase(async connection => {
    const notifications = connection.model('Notification');
    // Mirrors PaymentSettlementService's refund outcome notice: `reason: current.reason`, a cause only for invalidated holds.
    const refundNotice = (reason, invalidationCause) => {
      const bookingId = id();
      const refundId = id();
      return {
        recipientId: id(), sourceEventId: `refund:${refundId.toHexString()}:1:Refunded`, kind: 'Refund', subjectKind: 'FlightBooking', subjectId: bookingId,
        messageData: { kind: 'Refund', bookingKind: 'Flight', bookingId, bookingReference: 'KFC-REF-1', refundId, amountMinor: 1500, status: 'Refunded', reason, invalidationCause, providerStatusVerifiedAt: now },
      };
    };
    const reasons = [['UserCancellation', null], ['ProviderCancellation', null], ['ExpiredBookingPayment', null], ['InvalidatedBookingPayment', 'FlightCancelled'], ['UnconfirmableBookingPayment', null]];
    for (const [reason, invalidationCause] of reasons) {
      await connection.transaction(session => notifications.create([refundNotice(reason, invalidationCause)], { session }));
    }
    // The generated collection validator must accept the reason on its own, not only the Mongoose model.
    await connection.collection('notifications').insertOne(refundNotice('UnconfirmableBookingPayment', null));
    assert.deepEqual((await notifications.find().sort({ _id: 1 }).lean()).map(stored => stored.messageData.reason), [...reasons.map(([reason]) => reason), 'UnconfirmableBookingPayment']);
  });
});
