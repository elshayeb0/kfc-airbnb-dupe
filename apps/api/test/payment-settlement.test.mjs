import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Logger } from '@nestjs/common';
import mongoose from 'mongoose';
import { runDatabaseTransaction } from '../dist/database/transaction.js';
import { ApiException } from '../dist/platform/http.js';
import { paymentDefinitions, paymentCollectionRules } from '../dist/modules/payments/persistence/payments.schemas.js';
import { PaymentsService } from '../dist/modules/payments/payments.service.js';
import { PaymentSettlementService } from '../dist/modules/payments/settlement.service.js';
import { UnavailableNotificationWriter } from '../dist/modules/payments/payment-notifications.js';
import { UnavailablePaymentBookingSource } from '../dist/modules/payments/unavailable-booking-source.js';
import { PROVIDER_OUTCOME_UNCERTAIN, StripeGatewayError } from '../dist/modules/payments/stripe-gateway.js';
import { buildCollectionValidator } from '../dist/setup/collection-validator.js';
import { startTestDatabase } from './helpers.mjs';
import { createStandInBookings } from './payment-stand-ins.mjs';

/*
 * PAY-SETTLE (#9) service scenarios on isolated MongoDB 8.0.38. STAND-INS: Flights/Hotels booking operations
 * (test/payment-stand-ins.mjs), Shared's NotificationWriter (an in-memory log) and an in-process Stripe double
 * with idempotency keys and fault injection. Real booking/notification integration and live Stripe are NOT tested.
 */
const id = () => new mongoose.Types.ObjectId().toHexString();
const ownerId = id();
const strangerId = id();
const start = 1_900_000_000;
const retryPolicy = { maxAttempts: 3, delayMilliseconds: 1, maxDelayMilliseconds: 2_000 };

/** TEST DOUBLE of Stripe PaymentIntents and Refunds. Faults: 'recoverable' throws a retryable error. Not live Stripe. */
function createFakeStripe() {
  const intents = new Map(); const intentByKey = new Map(); const refunds = new Map(); const refundByKey = new Map();
  const calls = { createIntent: 0, retrieveIntent: 0, cancelIntent: [], createRefund: [], retrieveRefund: 0 };
  const faults = { createIntent: [], retrieveIntent: [], createRefund: [], retrieveRefund: [], cancelIntent: [] };
  const fault = list => { if (list.shift() === 'recoverable') throw new StripeGatewayError('api_connection_error', true, 'Simulated Stripe outage', null); };
  const copy = value => ({ ...value });
  return {
    intents, refunds, calls, faults, refundCreateStatus: 'succeeded', loseNextRefundResponse: false, onCreateIntent: null,
    setIntent(intentId, changes) { intents.set(intentId, { ...intents.get(intentId), ...changes }); },
    setRefund(refundId, changes) { refunds.set(refundId, { ...refunds.get(refundId), ...changes }); },
    async createPaymentIntent(command) {
      calls.createIntent += 1;
      const createFault = faults.createIntent.shift();
      let intentId = intentByKey.get(command.idempotencyKey);
      if (!intentId) {
        intentId = `pi_test_${intents.size + 1}`;
        intentByKey.set(command.idempotencyKey, intentId);
        intents.set(intentId, { id: intentId, status: 'requires_payment_method', amountUsdMinor: command.amountUsdMinor, currency: 'USD', clientSecret: `${intentId}_secret_x`, lastPaymentErrorCode: null, attemptIdFromMetadata: command.metadata.paymentIntentAttemptId });
      }
      if (createFault === 'wrong-amount') intents.set(intentId, { ...intents.get(intentId), amountUsdMinor: command.amountUsdMinor + 1 });
      if (typeof this.onCreateIntent === 'function') this.onCreateIntent();
      if (createFault === 'cached-500-after-create') throw new StripeGatewayError(PROVIDER_OUTCOME_UNCERTAIN, false, 'Simulated cached Stripe 500 after the intent was created', null);
      return copy(intents.get(intentId));
    },
    async retrievePaymentIntent(intentId) {
      calls.retrieveIntent += 1; fault(faults.retrieveIntent);
      if (!intents.has(intentId)) throw new StripeGatewayError('resource_missing', false, 'No such intent', null);
      return copy(intents.get(intentId));
    },
    async cancelPaymentIntent(intentId, idempotencyKey) {
      calls.cancelIntent.push(idempotencyKey); fault(faults.cancelIntent);
      const intent = intents.get(intentId);
      if (intent.status === 'succeeded') throw new StripeGatewayError('payment_intent_unexpected_state', false, 'Cannot cancel a succeeded intent', null);
      intents.set(intentId, { ...intent, status: 'canceled' });
      return copy(intents.get(intentId));
    },
    async createRefund(command) {
      calls.createRefund.push(command.idempotencyKey);
      const refundFault = faults.createRefund.shift();
      fault([refundFault]);
      let refundId = refundByKey.get(command.idempotencyKey);
      if (!refundId) {
        refundId = `re_test_${refunds.size + 1}`;
        refundByKey.set(command.idempotencyKey, refundId);
        refunds.set(refundId, { id: refundId, status: this.refundCreateStatus, amountUsdMinor: command.amountUsdMinor, currency: refundFault === 'wrong-currency' ? 'EUR' : 'USD', paymentIntentId: command.paymentIntentId, refundIdFromMetadata: command.metadata.refundId, failureReason: null });
      }
      if (refundFault === 'uncertain-after-create') throw new StripeGatewayError(PROVIDER_OUTCOME_UNCERTAIN, false, 'Simulated cached Stripe 500 after the refund was created', null);
      if (this.loseNextRefundResponse) { this.loseNextRefundResponse = false; throw new StripeGatewayError('api_timeout', true, 'Simulated timeout after Stripe created the refund', null); }
      return copy(refunds.get(refundId));
    },
    async retrieveRefund(refundId) {
      calls.retrieveRefund += 1; fault(faults.retrieveRefund);
      return copy(refunds.get(refundId));
    },
  };
}

/** STAND-IN for Shared's NotificationWriter: enforces the (recipient, sourceEventId) uniqueness and the shared transaction. */
function createNotificationLog() {
  const entries = [];
  return {
    entries,
    async append(request, scope) {
      assert.ok(scope, 'required notifications join the outcome transaction');
      if (entries.some(entry => entry.recipientId === request.recipientId && entry.sourceEventId === request.sourceEventId)) throw Object.assign(new Error('duplicate notification'), { code: 11000 });
      entries.push(request);
      return String(entries.length);
    },
  };
}

async function withSettlement(run) {
  const database = await startTestDatabase();
  const connection = await mongoose.createConnection(database.uri, { dbName: database.databaseName, autoCreate: false, autoIndex: false }).asPromise();
  const logged = [];
  const capture = level => (...entries) => { logged.push({ level, entries }); };
  Logger.overrideLogger({ log: capture('log'), warn: capture('warn'), error: capture('error'), debug: capture('debug'), verbose: capture('verbose'), fatal: capture('fatal') });
  try {
    for (const definition of paymentDefinitions) {
      const model = connection.model(definition.name, definition.schema);
      const generated = buildCollectionValidator(definition);
      const supplement = paymentCollectionRules[definition.name];
      await connection.createCollection(definition.schema.options.collection, { validator: supplement ? { $and: [generated, supplement] } : generated, validationLevel: 'strict', validationAction: 'error' });
      await model.createIndexes();
    }
    const clock = { current: new Date(start * 1000), now() { return new Date(this.current.getTime()); } };
    const bookings = createStandInBookings(clock, ownerId);
    const stripe = createFakeStripe();
    const notifications = createNotificationLog();
    const m = name => connection.model(name);
    const settlementWith = (source, writer) => new PaymentSettlementService(connection, m('Payment'), m('PaymentIntentAttempt'), m('Refund'), m('StripeEventReceipt'), m('PendingPaymentAction'), source, stripe, writer, clock, retryPolicy);
    const payments = new PaymentsService(connection, m('Payment'), m('PaymentIntentAttempt'), m('PendingPaymentAction'), m('PaymentRequestKey'), bookings, stripe, clock, retryPolicy);
    const settlement = settlementWith(bookings, notifications);
    /** Hold a booking and create its payment intent; returns booking, payment id and intent id. */
    const paidBooking = async overrides => {
      const booking = bookings.hold(overrides);
      const setup = await payments.createBookingPayment({ actorId: booking.ownerId, bookingKind: booking.bookingKind, bookingId: booking.bookingId, requestKey: randomUUID(), correlationId: randomUUID() });
      return { booking, paymentId: setup.payment.id, intentId: setup.payment.stripePaymentId };
    };
    const deliver = (type, objectId, createdAtSeconds, eventId) => settlement.acceptStripeEvent(
      { id: eventId ?? `evt_${randomUUID().replaceAll('-', '')}`, type, createdAt: new Date(createdAtSeconds * 1000), objectType: objectId.startsWith('pi_') ? 'payment_intent' : 'refund', objectId, livemode: false }, randomUUID());
    const doc = (collection, filter) => connection.collection(collection).findOne(filter);
    const count = (collection, filter) => connection.collection(collection).countDocuments(filter ?? {});
    const bookingOf = booking => bookings.facts.get(`${booking.bookingKind}:${booking.bookingId}`);
    await run({ connection, clock, bookings, stripe, notifications, payments, settlement, settlementWith, paidBooking, deliver, doc, count, bookingOf, logged });
  } finally {
    Logger.overrideLogger(['error', 'warn']);
    await connection.close();
    await database.server.stop();
  }
}
const oid = value => new mongoose.Types.ObjectId(value);

test('PAY-01/GEN-11 a verified timely success confirms the still-held booking exactly once despite duplicate events', async () => {
  await withSettlement(async ({ stripe, payments, paidBooking, deliver, doc, count, bookings, bookingOf }) => {
    const { booking, paymentId, intentId } = await paidBooking({});
    stripe.setIntent(intentId, { status: 'succeeded' });
    assert.deepEqual(await deliver('payment_intent.succeeded', intentId, start + 100, 'evt_success_1'), { received: true, outcome: 'Processed' });
    assert.equal((await doc('payments', { _id: oid(paymentId) })).state, 'Succeeded');
    const attempt = await doc('paymentIntentAttempts', { stripePaymentIntentId: intentId });
    assert.equal(attempt.stripeStatus, 'succeeded');
    assert.deepEqual(attempt.succeededAt, new Date((start + 100) * 1000), 'the signed event time is the provider success instant');
    assert.equal(bookingOf(booking).status, 'Confirmed');
    assert.equal(bookings.calls.confirm.length, 1);

    assert.equal((await deliver('payment_intent.succeeded', intentId, start + 100, 'evt_success_1')).outcome, 'Skipped', 'the same event id is processed once');
    assert.equal((await deliver('payment_intent.succeeded', intentId, start + 101, 'evt_success_2')).outcome, 'Processed', 'a distinct delivery is accepted');
    assert.equal(bookings.calls.confirm.length, 1, 'an equivalent outcome has one effect');
    assert.equal(await count('stripeEventReceipts'), 2);
    assert.equal(await count('refunds'), 0);
    assert.equal((await payments.readPayment({ actorId: ownerId, paymentId })).status, 'Succeeded');
  });
});

test('PAY-01 verify-before-confirm: only a Stripe-verified succeeded intent with a signed succeeded event confirms', async () => {
  await withSettlement(async ({ stripe, payments, paidBooking, deliver, doc, bookings, bookingOf }) => {
    const { booking, paymentId, intentId } = await paidBooking({});
    assert.equal((await deliver('payment_intent.succeeded', intentId, start + 50)).outcome, 'Processed');
    assert.equal(bookings.calls.confirm.length, 0, 'an event claiming success is ignored while Stripe reports the intent unpaid');
    assert.equal((await doc('payments', { _id: oid(paymentId) })).state, 'Pending');
    stripe.setIntent(intentId, { status: 'succeeded' });
    await deliver('payment_intent.processing', intentId, start + 60);
    assert.equal(bookings.calls.confirm.length, 0, 'a non-success event never supplies the success instant');
    assert.equal(bookingOf(booking).status, 'PendingPayment');
    assert.equal((await payments.readPayment({ actorId: ownerId, paymentId })).status, 'Pending');
  });
});

test('PAY-01 out-of-order failure and cancellation events never downgrade a verified success; declines stay retryable', async () => {
  await withSettlement(async ({ stripe, payments, paidBooking, deliver, doc, bookings, bookingOf }) => {
    const { booking, paymentId, intentId } = await paidBooking({});
    stripe.setIntent(intentId, { status: 'requires_payment_method', lastPaymentErrorCode: 'card_declined' });
    await deliver('payment_intent.payment_failed', intentId, start + 30);
    assert.equal((await payments.readPayment({ actorId: ownerId, paymentId })).status, 'Failed');
    assert.equal(bookingOf(booking).status, 'PendingPayment', 'a failed payment leaves the booking unconfirmed');

    stripe.setIntent(intentId, { status: 'succeeded', lastPaymentErrorCode: null });
    await deliver('payment_intent.payment_failed', intentId, start + 31);
    assert.equal((await doc('paymentIntentAttempts', { stripePaymentIntentId: intentId })).lastAttemptOutcome, 'Failed', 'a stale failure event verified as succeeded records nothing');
    await deliver('payment_intent.succeeded', intentId, start + 40);
    assert.equal(bookings.calls.confirm.length, 1);
    await deliver('payment_intent.payment_failed', intentId, start + 41);
    await deliver('payment_intent.canceled', intentId, start + 42);
    const attempt = await doc('paymentIntentAttempts', { stripePaymentIntentId: intentId });
    assert.equal(attempt.stripeStatus, 'succeeded');
    assert.equal((await doc('payments', { _id: oid(paymentId) })).state, 'Succeeded');
    assert.equal((await payments.readPayment({ actorId: ownerId, paymentId })).status, 'Succeeded');
  });
});

test('PAY-01/03 a success at the original deadline is never confirmed and is refunded in full exactly once with a notification', async () => {
  await withSettlement(async ({ connection, stripe, settlement, paidBooking, deliver, doc, count, bookings, bookingOf, notifications, logged }) => {
    const { booking, paymentId, intentId } = await paidBooking({ totalUsdMinor: 77_777 });
    stripe.setIntent(intentId, { status: 'succeeded' });
    await deliver('payment_intent.succeeded', intentId, booking.holdExpiresAtEpochSeconds);
    assert.equal(bookings.calls.confirm.length, 0, 'a late success never reaches booking confirmation');
    assert.equal(bookingOf(booking).status, 'PendingPayment');
    const refund = await doc('refunds', { paymentId: oid(paymentId) });
    assert.equal(refund.reason, 'ExpiredBookingPayment');
    assert.equal(refund.amountUsdMinor, 77_777);
    assert.equal(refund.policyBasis.refundPercentage, 100);
    assert.equal(refund.status, 'Refunded');
    const request = { actorId: ownerId, bookingKind: booking.bookingKind, bookingId: booking.bookingId };
    assert.equal(await runDatabaseTransaction(connection, scope => settlement.readRefundedBookingAmount(request, scope)), 77_777);
    assert.equal(await runDatabaseTransaction(connection, scope => settlement.readRefundedBookingAmount({ ...request, actorId: new mongoose.Types.ObjectId().toHexString() }, scope)), 0);
    for (const status of ['Pending', 'Failed']) {
      await connection.collection('refunds').updateOne({ _id: refund._id }, { $set: { status, completedAt: null } });
      assert.equal(await runDatabaseTransaction(connection, scope => settlement.readRefundedBookingAmount(request, scope)), 0);
    }
    await connection.collection('refunds').updateOne({ _id: refund._id }, { $set: { status: 'Refunded', completedAt: refund.completedAt } });
    assert.ok(refund.completedAt instanceof Date && refund.providerStatusVerifiedAt instanceof Date);
    assert.deepEqual(stripe.calls.createRefund, [`refund:${paymentId}`], 'the refund uses the stored logical idempotency key');
    assert.equal(notifications.entries.length, 1);
    assert.equal(notifications.entries[0].message.status, 'Refunded');
    assert.equal(notifications.entries[0].message.reason, 'ExpiredBookingPayment');
    assert.equal(notifications.entries[0].recipientId, ownerId);

    await deliver('payment_intent.succeeded', intentId, booking.holdExpiresAtEpochSeconds + 5);
    assert.equal(await count('refunds'), 1, 'replays never create a second refund');
    assert.equal(stripe.calls.createRefund.length, 1);
    assert.equal(notifications.entries.length, 1);
    for (const collection of ['payments', 'paymentIntentAttempts', 'pendingPaymentActions', 'refunds', 'stripeEventReceipts']) {
      assert.ok(!JSON.stringify(await connection.collection(collection).find({}).toArray()).includes('_secret_'), `${collection} stores no client secret`);
    }
    assert.ok(!JSON.stringify(logged).includes('_secret_'), 'logs carry no client secret');
  });
});

test('PAY-01/GEN-11 invalidated or owner-expired holds are never revived; their captured charge is compensated with the cause', async () => {
  await withSettlement(async ({ stripe, bookings, paidBooking, deliver, doc, bookingOf }) => {
    const invalidated = await paidBooking({ bookingKind: 'Flight' });
    stripe.setIntent(invalidated.intentId, { status: 'succeeded' });
    bookings.update(invalidated.booking, { invalidated: true, invalidationCause: 'FlightCancelled', released: true });
    await deliver('payment_intent.succeeded', invalidated.intentId, start + 100);
    const refund = await doc('refunds', { paymentId: oid(invalidated.paymentId) });
    assert.equal(refund.reason, 'InvalidatedBookingPayment');
    assert.equal(refund.invalidationCause, 'FlightCancelled');
    assert.equal(bookingOf(invalidated.booking).status, 'PendingPayment', 'an invalidated hold stays unconfirmed until its own expiry');

    const expired = await paidBooking({ bookingKind: 'Hotel' });
    stripe.setIntent(expired.intentId, { status: 'succeeded' });
    bookings.update(expired.booking, { status: 'Expired', released: true });
    await deliver('payment_intent.succeeded', expired.intentId, start + 100);
    assert.equal((await doc('refunds', { paymentId: oid(expired.paymentId) })).reason, 'ExpiredBookingPayment');
    assert.equal(bookingOf(expired.booking).status, 'Expired', 'an expired booking is never revived');
  });
});

test('PAY-01 crash replay: failed processing stays durable, then redelivery or the recovery worker applies it once', async () => {
  await withSettlement(async ({ connection, clock, stripe, settlement, paidBooking, deliver, doc, bookings }) => {
    const first = await paidBooking({});
    stripe.setIntent(first.intentId, { status: 'succeeded' });
    stripe.faults.retrieveIntent.push('recoverable', 'recoverable', 'recoverable');
    assert.deepEqual(await deliver('payment_intent.succeeded', first.intentId, start + 100, 'evt_crash_1'), { received: true, outcome: 'Failed' }, 'acknowledged after the durable receipt');
    const failed = await doc('stripeEventReceipts', { stripeEventId: 'evt_crash_1' });
    assert.equal(failed.state, 'Failed');
    assert.equal(failed.lastErrorCode, 'api_connection_error');
    assert.ok(failed.nextAttemptAt instanceof Date);
    assert.equal(bookings.calls.confirm.length, 0);
    assert.equal((await deliver('payment_intent.succeeded', first.intentId, start + 100, 'evt_crash_1')).outcome, 'Processed', 'Stripe redelivery recovers the incomplete receipt');
    assert.equal(bookings.calls.confirm.length, 1);

    const second = await paidBooking({});
    stripe.setIntent(second.intentId, { status: 'succeeded' });
    await deliver('payment_intent.succeeded', second.intentId, start + 110, 'evt_crash_2');
    // Simulate a process that died while holding the lease.
    await connection.collection('stripeEventReceipts').updateOne({ stripeEventId: 'evt_crash_2' }, { $set: { state: 'Processing', processedAt: null, leaseToken: 'dead-worker', leaseUntil: new Date((start + 120) * 1000) } });
    assert.equal(await settlement.processReceipt('evt_crash_2', 'corr'), 'Skipped', 'a live lease is never stolen');
    clock.current = new Date((start + 200) * 1000);
    const counts = await settlement.runRecovery(10);
    assert.ok(counts.receipts >= 1);
    assert.equal((await doc('stripeEventReceipts', { stripeEventId: 'evt_crash_2' })).state, 'Processed', 'an expired lease is recovered');
    assert.equal(bookings.calls.confirm.length, 2, 'the replay still confirms each booking once');
  });
});

test('PAY-03 a Pending refund stays visible until a verified provider result; corrections notify distinctly', async () => {
  await withSettlement(async ({ stripe, settlement, paidBooking, deliver, doc, notifications }) => {
    stripe.refundCreateStatus = 'pending';
    const { booking, paymentId, intentId } = await paidBooking({});
    stripe.setIntent(intentId, { status: 'succeeded' });
    await deliver('payment_intent.succeeded', intentId, booking.holdExpiresAtEpochSeconds + 1);
    const pending = await doc('refunds', { paymentId: oid(paymentId) });
    assert.equal(pending.status, 'Pending');
    assert.equal(pending.stripeRefundId, 're_test_1');
    assert.equal(notifications.entries.length, 0, 'Pending is not a final outcome');
    assert.equal((await settlement.readRefundForOwner({ actorId: ownerId, refundId: String(pending._id) })).status, 'Pending');
    const action = await doc('pendingPaymentActions', { kind: 'IssueRefund' });
    assert.equal(action.state, 'Pending');
    assert.ok(action.nextAttemptAt instanceof Date, 'a pending refund is polled again later');

    stripe.setRefund('re_test_1', { status: 'succeeded' });
    await deliver('refund.updated', 're_test_1', start + 2_000, 'evt_refund_ok');
    assert.equal((await doc('refunds', { paymentId: oid(paymentId) })).status, 'Refunded');
    assert.equal((await doc('pendingPaymentActions', { kind: 'IssueRefund' })).state, 'Succeeded');
    assert.equal(notifications.entries.length, 1);
    stripe.setRefund('re_test_1', { status: 'failed', failureReason: 'expired_or_canceled_card' });
    await deliver('charge.refund.updated', 're_test_1', start + 3_000, 'evt_refund_correction');
    const corrected = await doc('refunds', { paymentId: oid(paymentId) });
    assert.equal(corrected.status, 'Failed');
    assert.equal(corrected.completedAt, null);
    assert.equal(corrected.lastErrorCode, 'expired_or_canceled_card');
    assert.equal(notifications.entries.length, 2, 'a distinct verified correction produces a distinct notification');
    assert.notEqual(notifications.entries[0].sourceEventId, notifications.entries[1].sourceEventId);
    await deliver('refund.updated', 're_test_1', start + 1_000, 'evt_refund_stale');
    assert.equal(notifications.entries.length, 2, 'a reordered older event re-verifies the same state and adds nothing');
  });
});

test('PAY-03 refund provider retries are bounded; exhaustion leaves Pending visible and flagged for reconciliation', async () => {
  await withSettlement(async ({ clock, stripe, settlement, paidBooking, deliver, doc }) => {
    const { booking, paymentId, intentId } = await paidBooking({});
    stripe.setIntent(intentId, { status: 'succeeded' });
    stripe.faults.createRefund.push(...Array.from({ length: 100 }, () => 'recoverable'));
    await deliver('payment_intent.succeeded', intentId, booking.holdExpiresAtEpochSeconds);
    for (let run = 0; run < 8; run += 1) {
      clock.current = new Date(clock.current.getTime() + 3_600_000);
      await settlement.runRecovery(10);
    }
    const action = await doc('pendingPaymentActions', { kind: 'IssueRefund' });
    assert.equal(action.state, 'Failed');
    assert.equal(action.reconciliationRequired, true);
    assert.equal(action.attemptCount, 6, 'at most MAX_RECOVERY_ATTEMPTS action runs');
    assert.equal(stripe.calls.createRefund.length, 18, 'each run makes at most three bounded provider attempts');
    assert.equal((await doc('refunds', { paymentId: oid(paymentId) })).status, 'Pending', 'an unknown outcome stays visibly Pending, never assumed');
  });
});

test('PAY-03 cancellation refunds follow the accepted tier, are idempotent, and refund reads are recipient-only', async () => {
  await withSettlement(async ({ connection, clock, stripe, settlement, paidBooking, deliver, doc, notifications }) => {
    const { booking, paymentId, intentId } = await paidBooking({ bookingKind: 'Hotel', totalUsdMinor: 48_251 });
    stripe.setIntent(intentId, { status: 'succeeded' });
    await deliver('payment_intent.succeeded', intentId, start + 100);
    const attemptId = String((await doc('paymentIntentAttempts', { stripePaymentIntentId: intentId }))._id);
    const instruction = {
      paymentId, paymentIntentAttemptId: attemptId, bookingKind: 'Hotel', bookingId: booking.bookingId, recipientId: ownerId, amountUsdMinor: 24_126, currency: 'USD',
      reason: 'UserCancellation', invalidationCause: null, policyBasis: { policyVersion: 5, remainingDays: 4, refundPercentage: 50, quotedAt: new Date((start + 500) * 1000) },
    };
    const request = changes => runDatabaseTransaction(connection, scope => settlement.requestRefund({ ...instruction, ...changes }, scope));
    await assert.rejects(request({ amountUsdMinor: 24_125 }), error => error.getStatus() === 409 && /tier/.test(error.getResponse().message));
    await assert.rejects(request({ recipientId: strangerId }), error => error.getStatus() === 409);
    await assert.rejects(request({ policyBasis: { ...instruction.policyBasis, policyVersion: 1.5 } }), error => error.name === 'ValidationError' && Object.keys(error.errors).join() === 'policyBasis.policyVersion', 'app-level validation still rejects a non-null invalid policy integer');
    const created = await request({});
    assert.equal(created.status, 'Pending');
    assert.equal(created.amountUsdMinor, 24_126, '50% of 48,251 cents rounds half-up');
    assert.equal((await request({})).refundId, created.refundId, 'the same instruction returns the same refund');
    await assert.rejects(request({ reason: 'ProviderCancellation', amountUsdMinor: 48_251, policyBasis: { ...instruction.policyBasis, refundPercentage: 100 } }), error => error.getStatus() === 409, 'a different instruction conflicts');

    const unpaid = await paidBooking({});
    await assert.rejects(runDatabaseTransaction(connection, scope => settlement.requestRefund({ ...instruction, paymentId: unpaid.paymentId, bookingId: unpaid.booking.bookingId, bookingKind: 'Flight' }, scope)), error => error.getStatus() === 409, 'an unpaid payment cannot be refunded');

    clock.current = new Date((start + 700) * 1000);
    await settlement.runRecovery(10);
    assert.equal((await doc('refunds', { _id: oid(created.refundId) })).status, 'Refunded');
    assert.equal(notifications.entries.at(-1).message.reason, 'UserCancellation');
    assert.match(notifications.entries.at(-1).message.bookingReference, /^HTL-/);
    const owned = await settlement.readRefundForOwner({ actorId: ownerId, refundId: created.refundId });
    assert.deepEqual(Object.keys(owned).sort(), ['amountUsdMinor', 'bookingId', 'bookingKind', 'currency', 'id', 'status', 'updatedAt']);
    assert.equal(owned.status, 'Refunded');
    assert.equal(await settlement.readRefundForOwner({ actorId: strangerId, refundId: created.refundId }), null);
    assert.equal(await settlement.readRefundForOwner({ actorId: ownerId, refundId: 'nope' }), null);
    assert.equal((await settlement.readRefund({ actorId: ownerId, bookingKind: 'Hotel', bookingId: booking.bookingId })).status, 'Refunded');
    assert.equal(await settlement.readRefund({ actorId: strangerId, bookingKind: 'Hotel', bookingId: booking.bookingId }), null);
  });
});

test('PAY-01/GEN-11 expiry asks the owner to release the hold once and cancels the open intent with an idempotency key', async () => {
  await withSettlement(async ({ clock, stripe, settlement, paidBooking, deliver, doc, count, bookings, bookingOf }) => {
    const { booking, intentId } = await paidBooking({});
    clock.current = new Date((booking.holdExpiresAtEpochSeconds - 1) * 1000);
    assert.equal((await settlement.runRecovery(10)).expiredIntents, 0);
    assert.equal(bookings.calls.expire.length, 0, 'nothing happens before the original deadline');
    clock.current = new Date(booking.holdExpiresAtEpochSeconds * 1000);
    assert.equal((await settlement.runRecovery(10)).expiredIntents, 1);
    const attempt = await doc('paymentIntentAttempts', { stripePaymentIntentId: intentId });
    assert.equal(attempt.stripeStatus, 'canceled');
    assert.ok(attempt.cancelledAt instanceof Date);
    assert.deepEqual(stripe.calls.cancelIntent, [`cancel-intent:${attempt._id}`]);
    assert.equal(bookingOf(booking).status, 'Expired');
    assert.equal(bookingOf(booking).released, true);
    await settlement.runRecovery(10);
    assert.equal(bookings.calls.expire.length, 1, 'expiry and release happen once');
    assert.equal(stripe.calls.cancelIntent.length, 1);
    assert.equal((await doc('pendingPaymentActions', { kind: 'CancelIntent' })).state, 'Succeeded');

    // Race: the customer paid 3 s before the deadline but the webhook arrives after the sweep. Stripe refuses the
    // cancellation, so Payments never expires the hold, flags the action, and the timely signed success confirms.
    const raced = await paidBooking({});
    stripe.setIntent(raced.intentId, { status: 'succeeded' });
    clock.current = new Date((raced.booking.holdExpiresAtEpochSeconds + 5) * 1000);
    const expiresBefore = bookings.calls.expire.length;
    assert.equal((await settlement.runRecovery(10)).expiredIntents, 0);
    assert.equal(bookings.calls.expire.length, expiresBefore, 'a hold whose charge Stripe will not cancel is not expired by Payments');
    assert.equal(bookingOf(raced.booking).status, 'PendingPayment');
    const flagged = await doc('pendingPaymentActions', { kind: 'CancelIntent', paymentIntentAttemptId: oid(String((await doc('paymentIntentAttempts', { stripePaymentIntentId: raced.intentId }))._id)) });
    assert.equal(flagged.state, 'Failed');
    assert.equal(flagged.reconciliationRequired, true, 'a captured charge awaiting settlement is flagged');
    const cancelsBefore = stripe.calls.cancelIntent.length;
    await settlement.runRecovery(10);
    assert.equal(stripe.calls.cancelIntent.length, cancelsBefore, 'the flagged attempt is not rescanned every pass');
    await deliver('payment_intent.succeeded', raced.intentId, raced.booking.holdExpiresAtEpochSeconds - 3);
    assert.equal(bookingOf(raced.booking).status, 'Confirmed', 'a timely payer keeps the booking even when the webhook arrives after the sweep');
    assert.equal(await count('refunds'), 0);
    const resolved = await doc('pendingPaymentActions', { _id: flagged._id });
    assert.equal(resolved.reconciliationRequired, false);
    assert.equal(resolved.lastErrorCode, 'settled_by_signed_event');
  });
});

test('PAY-03/GEN-01 without a notification writer or booking operations, outcomes stay retryable instead of being lost or invented', async () => {
  await withSettlement(async ({ clock, stripe, settlementWith, paidBooking, deliver, doc, bookings, count }) => {
    const { booking, paymentId, intentId } = await paidBooking({});
    stripe.setIntent(intentId, { status: 'succeeded' });
    const noNotifications = settlementWith(bookings, new UnavailableNotificationWriter());
    await noNotifications.acceptStripeEvent({ id: 'evt_no_writer', type: 'payment_intent.succeeded', createdAt: new Date(booking.holdExpiresAtEpochSeconds * 1000), objectType: 'payment_intent', objectId: intentId, livemode: false }, 'corr');
    const refund = await doc('refunds', { paymentId: oid(paymentId) });
    assert.equal(refund.status, 'Pending', 'the final status is not recorded without its required notification');
    const action = await doc('pendingPaymentActions', { kind: 'IssueRefund' });
    assert.equal(action.state, 'Pending');
    assert.equal(action.lastErrorCode, 'NOTIFICATION_INTEGRATION_UNAVAILABLE');
    assert.equal(refund.stripeRefundId, 're_test_1', 'the provider refund id is kept even though the outcome could not commit');
    clock.current = new Date(clock.current.getTime() + 3_600_000);
    await noNotifications.processRefund(String(refund._id), 'corr');
    assert.equal(stripe.calls.createRefund.length, 1, 'a retry reconciles the stored refund instead of creating it again');
    assert.ok(stripe.calls.retrieveRefund >= 1);

    const other = await paidBooking({});
    stripe.setIntent(other.intentId, { status: 'succeeded' });
    const noBookings = settlementWith(new UnavailablePaymentBookingSource(), createNotificationLog());
    const outcome = await noBookings.acceptStripeEvent({ id: 'evt_no_booking', type: 'payment_intent.succeeded', createdAt: new Date((start + 10) * 1000), objectType: 'payment_intent', objectId: other.intentId, livemode: false }, 'corr');
    assert.equal(outcome.outcome, 'Failed');
    assert.equal((await doc('stripeEventReceipts', { stripeEventId: 'evt_no_booking' })).lastErrorCode, 'BOOKING_INTEGRATION_UNAVAILABLE');
    assert.equal((await doc('payments', { _id: oid(other.paymentId) })).state, 'Pending', 'the settlement transaction rolled back completely');
    assert.equal(await count('refunds', { paymentId: oid(other.paymentId) }), 0);
  });
});

test('PAY-01/03 the recovery worker never overlaps passes and logs, rather than throws, a failed pass', async () => {
  const { PaymentRecoveryWorker } = await import('../dist/modules/payments/recovery.worker.js');
  let calls = 0;
  let release;
  // Only the first pass is held open (then fails); later passes complete immediately.
  const settlement = { runRecovery: () => { calls += 1; return calls === 1 ? new Promise((_resolve, reject) => { release = () => reject(new Error('database unavailable')); }) : Promise.resolve({ receipts: 0, refunds: 0, expiredIntents: 0 }); } };
  const worker = new PaymentRecoveryWorker(settlement, 0);
  worker.onApplicationBootstrap();
  const first = worker.runOnce();
  await worker.runOnce();
  assert.equal(calls, 1, 'a second pass is skipped while one is running');
  release();
  await assert.doesNotReject(first);
  await worker.runOnce();
  assert.equal(calls, 2);
  worker.onApplicationShutdown();
});

test('PAY-01/04 a signed live-mode event is stored as processed with no effect and never retried', async () => {
  await withSettlement(async ({ clock, stripe, settlement, paidBooking, doc, count, bookings }) => {
    const { paymentId, intentId } = await paidBooking({});
    stripe.setIntent(intentId, { status: 'succeeded' });
    const retrievesBefore = stripe.calls.retrieveIntent;
    const live = { id: 'evt_live_1', type: 'payment_intent.succeeded', createdAt: new Date((start + 10) * 1000), objectType: 'payment_intent', objectId: intentId, livemode: true };
    assert.deepEqual(await settlement.acceptStripeEvent(live, 'corr'), { received: true, outcome: 'Ignored' });
    const receipt = await doc('stripeEventReceipts', { stripeEventId: 'evt_live_1' });
    assert.equal(receipt.state, 'Processed');
    assert.ok(receipt.processedAt instanceof Date);
    assert.equal(receipt.lastErrorCode, 'livemode_event_ignored');
    assert.equal(stripe.calls.retrieveIntent, retrievesBefore, 'a live-mode event is not even verified against Stripe');
    assert.equal(bookings.calls.confirm.length, 0);
    assert.equal((await doc('payments', { _id: oid(paymentId) })).state, 'Pending');
    assert.deepEqual(await settlement.acceptStripeEvent(live, 'corr'), { received: true, outcome: 'Ignored' }, 'a duplicate live-mode delivery is also ignored');
    clock.current = new Date((start + 3_600) * 1000);
    assert.equal((await settlement.runRecovery(10)).receipts, 0, 'the recovery worker never picks it up');
    assert.equal(bookings.calls.confirm.length, 0);
    assert.equal(await count('stripeEventReceipts'), 1);
  });
});

test('PAY-01 expiry pages through more open intents than one batch, so expired holds never starve behind later deadlines', async () => {
  await withSettlement(async ({ clock, stripe, settlement, paidBooking, doc, bookings, bookingOf }) => {
    const notDue = [];
    for (let index = 0; index < 5; index += 1) notDue.push(await paidBooking({ holdExpiresAtEpochSeconds: start + 3_600 }));
    const expired = await paidBooking({ holdExpiresAtEpochSeconds: start + 600 });
    clock.current = new Date((start + 601) * 1000);
    const counts = await settlement.runRecovery(2);
    assert.equal(counts.expiredIntents, 1, 'the expired hold behind five not-yet-due intents (batch size 2) is cancelled in one pass');
    assert.equal((await doc('paymentIntentAttempts', { stripePaymentIntentId: expired.intentId })).stripeStatus, 'canceled');
    assert.equal(bookingOf(expired.booking).status, 'Expired');
    for (const open of notDue) assert.equal(bookingOf(open.booking).status, 'PendingPayment');
    assert.equal(stripe.calls.cancelIntent.length, 1);
    assert.deepEqual(bookings.calls.expire.map(call => call.bookingId), [expired.booking.bookingId], 'only the due hold is expired');
  });
});

test('PAY-03 a refund whose Stripe response was lost is retried with the same idempotency key and never duplicated', async () => {
  await withSettlement(async ({ stripe, paidBooking, deliver, doc, notifications }) => {
    const { booking, paymentId, intentId } = await paidBooking({});
    stripe.setIntent(intentId, { status: 'succeeded' });
    stripe.loseNextRefundResponse = true;
    await deliver('payment_intent.succeeded', intentId, booking.holdExpiresAtEpochSeconds);
    assert.deepEqual(stripe.calls.createRefund, [`refund:${paymentId}`, `refund:${paymentId}`], 'the bounded retry reuses the stored key');
    assert.equal(stripe.refunds.size, 1, 'Stripe holds exactly one refund');
    assert.equal((await doc('refunds', { paymentId: oid(paymentId) })).status, 'Refunded');
    assert.equal(notifications.entries.length, 1);
  });
});

test('PAY-01/GEN-11 expiry honours the booking owner: NotYetDue keeps the hold while the cancelled intent is recorded', async () => {
  await withSettlement(async ({ clock, stripe, settlement, bookings, paidBooking, doc, bookingOf }) => {
    const { booking, intentId } = await paidBooking({});
    bookings.expireUnpaidHold = async (command, scope) => { assert.ok(scope); bookings.calls.expire.push(command); return { outcome: 'NotYetDue' }; };
    clock.current = new Date((booking.holdExpiresAtEpochSeconds + 1) * 1000);
    assert.equal((await settlement.runRecovery(10)).expiredIntents, 1);
    assert.equal((await doc('paymentIntentAttempts', { stripePaymentIntentId: intentId })).stripeStatus, 'canceled');
    assert.equal(bookingOf(booking).status, 'PendingPayment', 'Payments never forces expiry against the owner');
    const action = await doc('pendingPaymentActions', { kind: 'CancelIntent' });
    assert.equal(action.state, 'Succeeded');
    assert.equal(action.lastErrorCode, 'hold_not_yet_due_for_owner');
    assert.equal(stripe.calls.cancelIntent.length, 1);
  });
});

test('PAY-01 a signed redelivery recovers a receipt that exhausted its retries; integrity failures stay for reconciliation', async () => {
  await withSettlement(async ({ connection, clock, stripe, settlement, paidBooking, doc, bookings }) => {
    const { intentId } = await paidBooking({});
    stripe.setIntent(intentId, { status: 'succeeded' });
    const event = { id: 'evt_exhausted', type: 'payment_intent.succeeded', createdAt: new Date((start + 10) * 1000), objectType: 'payment_intent', objectId: intentId, livemode: false };
    assert.equal(await settlement.storeStripeEvent(event, 'corr'), 'Stored');
    // Simulate a receipt that used up its bounded retries during a long integration outage.
    await connection.collection('stripeEventReceipts').updateOne({ stripeEventId: 'evt_exhausted' }, { $set: { state: 'Failed', attemptCount: 6, nextAttemptAt: null, lastErrorCode: 'BOOKING_INTEGRATION_UNAVAILABLE' } });
    clock.current = new Date((start + 3_600) * 1000);
    assert.equal((await settlement.runRecovery(10)).receipts, 0, 'the worker does not retry an exhausted receipt');
    assert.equal(await settlement.storeStripeEvent(event, 'corr'), 'Duplicate');
    assert.equal(await settlement.processDelivery('evt_exhausted', 'corr'), 'Processed', 'Stripe redelivery reclaims it once integrations recover');
    assert.equal(bookings.calls.confirm.length, 1);

    const other = await paidBooking({});
    stripe.setIntent(other.intentId, { status: 'succeeded' });
    await settlement.storeStripeEvent({ ...event, id: 'evt_integrity', objectId: other.intentId }, 'corr');
    await connection.collection('stripeEventReceipts').updateOne({ stripeEventId: 'evt_integrity' }, { $set: { state: 'Failed', attemptCount: 1, nextAttemptAt: null, lastErrorCode: 'integrity:provider_amount_mismatch' } });
    assert.equal(await settlement.processDelivery('evt_integrity', 'corr'), 'Skipped', 'an integrity failure is never retried automatically');
    assert.equal((await doc('stripeEventReceipts', { stripeEventId: 'evt_integrity' })).lastErrorCode, 'integrity:provider_amount_mismatch');
    assert.equal(bookings.calls.confirm.length, 1);
  });
});

test('PAY-01 a provider amount mismatch is recorded as an integrity failure and confirms nothing', async () => {
  await withSettlement(async ({ stripe, settlement, paidBooking, doc, bookings }) => {
    const { intentId } = await paidBooking({});
    stripe.setIntent(intentId, { status: 'succeeded', amountUsdMinor: 1 });
    const outcome = await settlement.acceptStripeEvent({ id: 'evt_mismatch', type: 'payment_intent.succeeded', createdAt: new Date((start + 10) * 1000), objectType: 'payment_intent', objectId: intentId, livemode: false }, 'corr');
    assert.equal(outcome.outcome, 'Failed');
    const receipt = await doc('stripeEventReceipts', { stripeEventId: 'evt_mismatch' });
    assert.equal(receipt.lastErrorCode, 'integrity:provider_amount_mismatch');
    assert.equal(receipt.nextAttemptAt, null, 'integrity failures are not retried');
    assert.equal(bookings.calls.confirm.length, 0);
  });
});

test('PAY-03 a verified final refund webhook closes an exhausted refund action and clears its reconciliation flag', async () => {
  await withSettlement(async ({ clock, stripe, settlement, paidBooking, deliver, doc, notifications }) => {
    stripe.refundCreateStatus = 'pending';
    const { booking, paymentId, intentId } = await paidBooking({});
    stripe.setIntent(intentId, { status: 'succeeded' });
    await deliver('payment_intent.succeeded', intentId, booking.holdExpiresAtEpochSeconds);
    for (let run = 0; run < 8; run += 1) {
      clock.current = new Date(clock.current.getTime() + 3_600_000);
      await settlement.runRecovery(10);
    }
    const exhausted = await doc('pendingPaymentActions', { kind: 'IssueRefund' });
    assert.equal(exhausted.state, 'Failed');
    assert.equal(exhausted.reconciliationRequired, true, 'a refund still Pending after bounded polling is flagged');
    stripe.setRefund('re_test_1', { status: 'succeeded' });
    await deliver('refund.updated', 're_test_1', start + 90_000, 'evt_refund_late');
    assert.equal((await doc('refunds', { paymentId: oid(paymentId) })).status, 'Refunded');
    const closed = await doc('pendingPaymentActions', { kind: 'IssueRefund' });
    assert.equal(closed.state, 'Succeeded');
    assert.equal(closed.reconciliationRequired, false);
    assert.equal(notifications.entries.length, 1);
  });
});

test('PAY-01 crash recovery links an unrecorded intent only after its verified amount matches the payment', async () => {
  await withSettlement(async ({ connection, stripe, paidBooking, deliver, doc, bookings }) => {
    const unlink = intentId => connection.collection('paymentIntentAttempts').updateOne({ stripePaymentIntentId: intentId }, { $set: { stripePaymentIntentId: null, stripeStatus: null } });
    const wrong = await paidBooking({});
    await unlink(wrong.intentId);
    stripe.setIntent(wrong.intentId, { status: 'succeeded', amountUsdMinor: 1 });
    const failed = await deliver('payment_intent.succeeded', wrong.intentId, start + 10);
    assert.equal(failed.outcome, 'Failed');
    assert.equal(await connection.collection('paymentIntentAttempts').countDocuments({ stripePaymentIntentId: wrong.intentId }), 0, 'a mismatched intent is never linked');

    const right = await paidBooking({});
    await unlink(right.intentId);
    stripe.setIntent(right.intentId, { status: 'succeeded' });
    assert.equal((await deliver('payment_intent.succeeded', right.intentId, start + 20)).outcome, 'Processed');
    assert.equal((await doc('paymentIntentAttempts', { stripePaymentIntentId: right.intentId })).stripeStatus, 'succeeded', 'the matching intent is linked by metadata and settled');
    assert.equal(bookings.calls.confirm.length, 1);
  });
});

test('PAY-03 handoff rule 1: a refund action records firstSubmittedAt before its first Stripe create and never replaces it', async () => {
  await withSettlement(async ({ clock, stripe, settlement, paidBooking, deliver, doc }) => {
    const { booking, intentId } = await paidBooking({});
    stripe.setIntent(intentId, { status: 'succeeded' });
    stripe.faults.createRefund.push('recoverable', 'recoverable', 'recoverable');
    const submittedAt = new Date(clock.current.getTime());
    await deliver('payment_intent.succeeded', intentId, booking.holdExpiresAtEpochSeconds);
    const pending = await doc('pendingPaymentActions', { kind: 'IssueRefund' });
    assert.deepEqual(pending.firstSubmittedAt, submittedAt, 'recorded before the first create, even though no response arrived');
    clock.current = new Date(clock.current.getTime() + 3_600_000);
    await settlement.runRecovery(10);
    const done = await doc('pendingPaymentActions', { kind: 'IssueRefund' });
    assert.equal(done.state, 'Succeeded');
    assert.deepEqual(done.firstSubmittedAt, submittedAt, 'later attempts never replace it');
  });
});

test('PAY-03 handoff rule 2: a refund key past the safe resend window is never resent; the refund is left for reconciliation', async () => {
  await withSettlement(async ({ clock, stripe, settlement, paidBooking, deliver, doc }) => {
    const { booking, paymentId, intentId } = await paidBooking({});
    stripe.setIntent(intentId, { status: 'succeeded' });
    stripe.faults.createRefund.push('recoverable', 'recoverable', 'recoverable');
    await deliver('payment_intent.succeeded', intentId, booking.holdExpiresAtEpochSeconds);
    const callsBefore = stripe.calls.createRefund.length;
    clock.current = new Date(clock.current.getTime() + 24 * 3_600_000);
    await settlement.runRecovery(10);
    assert.equal(stripe.calls.createRefund.length, callsBefore, 'no resend with the old key and no new key');
    const action = await doc('pendingPaymentActions', { kind: 'IssueRefund' });
    assert.equal(action.state, 'Failed');
    assert.equal(action.reconciliationRequired, true);
    assert.equal(action.lastErrorCode, 'provider_key_retention_elapsed');
    assert.equal((await doc('refunds', { paymentId: oid(paymentId) })).status, 'Pending', 'the outcome stays visibly Pending');
  });
});

test('PAY-03 handoff rule 2/3: a cached 500 on refund create is not retried; its verified webhook reconciles it later', async () => {
  await withSettlement(async ({ clock, stripe, settlement, paidBooking, deliver, doc, notifications }) => {
    const { booking, paymentId, intentId } = await paidBooking({});
    stripe.setIntent(intentId, { status: 'succeeded' });
    stripe.faults.createRefund.push('uncertain-after-create');
    await deliver('payment_intent.succeeded', intentId, booking.holdExpiresAtEpochSeconds);
    const flagged = await doc('pendingPaymentActions', { kind: 'IssueRefund' });
    assert.equal(flagged.state, 'Failed');
    assert.equal(flagged.reconciliationRequired, true);
    assert.equal(flagged.lastErrorCode, 'provider_outcome_uncertain');
    clock.current = new Date(clock.current.getTime() + 3_600_000);
    await settlement.runRecovery(10);
    assert.equal(stripe.calls.createRefund.length, 1, 'a cached 500 is never resent and no new key is used');
    assert.equal(stripe.refunds.size, 1);
    await deliver('refund.updated', 're_test_1', start + 5_000, 'evt_refund_reconciled');
    const refund = await doc('refunds', { paymentId: oid(paymentId) });
    assert.equal(refund.stripeRefundId, 're_test_1', 'linked by its metadata');
    assert.equal(refund.status, 'Refunded');
    const closed = await doc('pendingPaymentActions', { kind: 'IssueRefund' });
    assert.equal(closed.state, 'Succeeded');
    assert.equal(closed.reconciliationRequired, false);
    assert.equal(notifications.entries.length, 1);
  });
});

test('PAY-01 handoff rules 1/2: a cancel key past the safe window is never resent; only the verified intent state is read', async () => {
  await withSettlement(async ({ connection, clock, stripe, settlement, paidBooking, doc, bookings }) => {
    const { booking, paymentId, intentId } = await paidBooking({});
    const attempt = await doc('paymentIntentAttempts', { stripePaymentIntentId: intentId });
    // An earlier, unresolved cancel submission from 24 hours ago (for example a lost response during an outage).
    await connection.collection('pendingPaymentActions').insertOne({
      paymentId: oid(paymentId), paymentIntentAttemptId: attempt._id, refundId: null, kind: 'CancelIntent', operationKey: `cancel-intent:${attempt._id}`, state: 'Pending',
      attemptCount: 1, nextAttemptAt: null, leaseToken: null, leaseUntil: null, leaseGeneration: 0, lastErrorCode: 'api_connection_error', correlationId: 'earlier',
      firstSubmittedAt: new Date((booking.holdExpiresAtEpochSeconds - 24 * 3_600) * 1000), lastAttemptAt: null, reconciliationRequired: false, createdAt: new Date(), updatedAt: new Date(),
    });
    clock.current = new Date((booking.holdExpiresAtEpochSeconds + 1) * 1000);
    await settlement.runRecovery(10);
    assert.equal(stripe.calls.cancelIntent.length, 0, 'the stale cancel key is not resent');
    const action = await doc('pendingPaymentActions', { kind: 'CancelIntent' });
    assert.equal(action.state, 'Failed');
    assert.equal(action.reconciliationRequired, true);
    assert.deepEqual(action.firstSubmittedAt, new Date((booking.holdExpiresAtEpochSeconds - 24 * 3_600) * 1000), 'the original first submission is preserved');
    assert.equal(bookings.calls.expire.length, 0, 'no hold expiry without a verified cancellation');
  });
});

test('PAY-01 handoff rule 3: a CreateIntent left uncertain by a cached 500 is reconciled by its verified webhook, then payment continues', async () => {
  await withSettlement(async ({ stripe, payments, bookings, deliver, doc }) => {
    const booking = bookings.hold({});
    const create = () => payments.createBookingPayment({ actorId: ownerId, bookingKind: booking.bookingKind, bookingId: booking.bookingId, requestKey: randomUUID(), correlationId: randomUUID() });
    stripe.faults.createIntent.push('cached-500-after-create');
    await assert.rejects(create(), error => error.getStatus() === 409 && error.getResponse().code === 'PAYMENT_RECONCILIATION_REQUIRED');
    assert.equal((await doc('pendingPaymentActions', { kind: 'CreateIntent' })).reconciliationRequired, true);
    await deliver('payment_intent.created', 'pi_test_1', start + 5);
    const resolved = await doc('pendingPaymentActions', { kind: 'CreateIntent' });
    assert.equal(resolved.reconciliationRequired, false);
    assert.equal(resolved.state, 'Succeeded');
    assert.equal(resolved.lastErrorCode, 'reconciled_by_verified_event');
    assert.equal((await doc('paymentIntentAttempts', {})).stripePaymentIntentId, 'pi_test_1', 'linked by metadata after the amount check');
    const continued = await create();
    assert.equal(continued.payment.stripePaymentId, 'pi_test_1', 'the payer continues with the same intent');
    assert.equal(stripe.calls.createIntent, 1, 'no second create and no new key');
  });
});

test('PAY-01 integration: a Stripe response arriving after the hold deadline is linked without a client secret, then the expiry sweep cancels it', async () => {
  await withSettlement(async ({ clock, stripe, payments, settlement, bookings, doc, bookingOf }) => {
    const booking = bookings.hold({});
    // The provider answers only after the original hold deadline (a slow network or retry).
    stripe.onCreateIntent = () => { clock.current = new Date((booking.holdExpiresAtEpochSeconds + 2) * 1000); };
    await assert.rejects(payments.createBookingPayment({ actorId: ownerId, bookingKind: booking.bookingKind, bookingId: booking.bookingId, requestKey: randomUUID(), correlationId: randomUUID() }),
      error => error.getStatus() === 409 && /expired/.test(error.getResponse().message), 'no client secret is returned after the deadline');
    stripe.onCreateIntent = null;
    const attempt = await doc('paymentIntentAttempts', {});
    assert.equal(attempt.stripePaymentIntentId, 'pi_test_1', 'the late intent is linked so it can be cancelled');
    await settlement.runRecovery(10);
    assert.equal(stripe.intents.get('pi_test_1').status, 'canceled', 'the sweep cancels the late intent with Stripe');
    assert.deepEqual(stripe.calls.cancelIntent, [`cancel-intent:${attempt._id}`]);
    assert.equal(bookingOf(booking).status, 'Expired', 'and only then asks the owner to expire the hold');
  });
});

test('PAY-01 integration: a provider amount mismatch flagged by PAY-INTENT is never cleared by a later webhook', async () => {
  await withSettlement(async ({ stripe, payments, bookings, deliver, doc }) => {
    const booking = bookings.hold({});
    stripe.faults.createIntent.push('wrong-amount');
    await assert.rejects(payments.createBookingPayment({ actorId: ownerId, bookingKind: booking.bookingKind, bookingId: booking.bookingId, requestKey: randomUUID(), correlationId: randomUUID() }),
      error => error.getStatus() === 502 && error.getResponse().code === 'PAYMENT_PROVIDER_MISMATCH');
    const flagged = await doc('pendingPaymentActions', { kind: 'CreateIntent' });
    assert.equal(flagged.reconciliationRequired, true);
    assert.equal(flagged.lastErrorCode, 'provider_amount_mismatch');
    const outcome = await deliver('payment_intent.created', 'pi_test_1', start + 5);
    assert.equal(outcome.outcome, 'Failed');
    assert.equal((await doc('stripeEventReceipts', {})).lastErrorCode, 'integrity:provider_amount_mismatch');
    const still = await doc('pendingPaymentActions', { kind: 'CreateIntent' });
    assert.equal(still.reconciliationRequired, true, 'the mismatch stays flagged for manual reconciliation');
    assert.equal(still.state, 'Pending');
  });
});

test('PAY-01 integration: after webhook reconciliation the original request key replays its bound generation', async () => {
  await withSettlement(async ({ connection, stripe, payments, bookings, deliver }) => {
    const booking = bookings.hold({});
    const keyed = { actorId: ownerId, bookingKind: booking.bookingKind, bookingId: booking.bookingId, requestKey: 'bound-key', correlationId: randomUUID() };
    stripe.faults.createIntent.push('cached-500-after-create');
    await assert.rejects(payments.createBookingPayment(keyed), error => error.getResponse().code === 'PAYMENT_RECONCILIATION_REQUIRED');
    const record = await connection.collection('paymentRequestKeys').findOne({ requestKey: 'bound-key' });
    assert.ok(record.paymentIntentAttemptId, 'the key was bound to its generation before provider work');
    await assert.rejects(payments.createBookingPayment({ ...keyed }), error => error.getResponse().code === 'PAYMENT_RECONCILIATION_REQUIRED', 'still refused before reconciliation');
    await deliver('payment_intent.created', 'pi_test_1', start + 5);
    const replay = await payments.createBookingPayment({ ...keyed, correlationId: randomUUID() });
    assert.equal(replay.payment.stripePaymentId, 'pi_test_1');
    assert.equal(stripe.calls.createIntent, 1, 'one provider create in total');
    assert.ok((await connection.collection('paymentRequestKeys').findOne({ requestKey: 'bound-key' })).completedAt instanceof Date);
  });
});

test('PAY-03 a provider refund in another currency is flagged for reconciliation and never marked Refunded', async () => {
  await withSettlement(async ({ clock, stripe, settlement, paidBooking, deliver, doc, notifications }) => {
    const { booking, paymentId, intentId } = await paidBooking({});
    stripe.setIntent(intentId, { status: 'succeeded' });
    stripe.faults.createRefund.push('wrong-currency');
    await deliver('payment_intent.succeeded', intentId, booking.holdExpiresAtEpochSeconds);
    const refund = await doc('refunds', { paymentId: oid(paymentId) });
    assert.equal(refund.status, 'Pending', 'a currency mismatch is never applied');
    assert.equal(refund.completedAt, null);
    const flagged = await doc('pendingPaymentActions', { kind: 'IssueRefund' });
    assert.equal(flagged.state, 'Failed');
    assert.equal(flagged.reconciliationRequired, true);
    assert.equal(flagged.lastErrorCode, 'integrity:provider_refund_mismatch');
    assert.equal(notifications.entries.length, 0, 'no refund notification for an unverified outcome');
    clock.current = new Date(clock.current.getTime() + 3_600_000);
    await settlement.runRecovery(10);
    assert.equal(stripe.calls.createRefund.length, 1, 'a flagged refund is not resubmitted');
    await deliver('refund.updated', 're_test_1', start + 5_000);
    assert.equal((await doc('refunds', { paymentId: oid(paymentId) })).status, 'Pending', 'nor applied by a later webhook');
    assert.equal((await doc('pendingPaymentActions', { kind: 'IssueRefund' })).reconciliationRequired, true);
  });
});

test('PAY-03 a verified refund webhook with a different amount flags the refund action instead of completing it', async () => {
  await withSettlement(async ({ stripe, paidBooking, deliver, doc, notifications }) => {
    const { booking, paymentId, intentId } = await paidBooking({ totalUsdMinor: 50_000 });
    stripe.refundCreateStatus = 'pending';
    stripe.setIntent(intentId, { status: 'succeeded' });
    await deliver('payment_intent.succeeded', intentId, booking.holdExpiresAtEpochSeconds);
    assert.equal((await doc('pendingPaymentActions', { kind: 'IssueRefund' })).state, 'Pending', 'a pending provider refund keeps the action scheduled');
    stripe.setRefund('re_test_1', { status: 'succeeded', amountUsdMinor: 49_999 });
    const outcome = await deliver('refund.updated', 're_test_1', start + 5_000);
    assert.equal(outcome.outcome, 'Failed');
    const receipt = await doc('stripeEventReceipts', { providerObjectId: 're_test_1' });
    assert.equal(receipt.lastErrorCode, 'integrity:provider_refund_mismatch');
    const refund = await doc('refunds', { paymentId: oid(paymentId) });
    assert.equal(refund.status, 'Pending');
    assert.equal(refund.completedAt, null);
    const flagged = await doc('pendingPaymentActions', { kind: 'IssueRefund' });
    assert.equal(flagged.state, 'Failed');
    assert.equal(flagged.reconciliationRequired, true);
    assert.equal(flagged.lastErrorCode, 'integrity:provider_refund_mismatch');
    assert.equal(notifications.entries.length, 0);
  });
});

/** STAND-IN wrapper: the owner's expireUnpaidHold fails `failures` times (as if the booking domain were briefly unavailable). */
function failingExpiry(bookings, failures) {
  let remaining = failures;
  return {
    ...bookings,
    async expireUnpaidHold(command, scope) {
      if (remaining > 0) { remaining -= 1; throw new ApiException(503, 'BOOKING_INTEGRATION_UNAVAILABLE', 'Simulated owner outage'); }
      return bookings.expireUnpaidHold(command, scope);
    },
  };
}

test('PAY-01/GEN-11 restart: a failed owner expiry after a verified Stripe cancellation is resumed by a fresh service, once', async () => {
  await withSettlement(async ({ clock, stripe, settlementWith, paidBooking, doc, bookings, bookingOf, notifications }) => {
    const { booking, intentId } = await paidBooking({});
    clock.current = new Date(booking.holdExpiresAtEpochSeconds * 1000);
    const firstProcess = settlementWith(failingExpiry(bookings, 1), notifications);
    await firstProcess.runRecovery(10);
    const attempt = await doc('paymentIntentAttempts', { stripePaymentIntentId: intentId });
    assert.equal(attempt.stripeStatus, 'canceled', 'the verified cancellation is recorded');
    assert.equal(bookingOf(booking).status, 'PendingPayment', 'the owner expiry failed');
    const pending = await doc('pendingPaymentActions', { kind: 'CancelIntent' });
    assert.equal(pending.state, 'Pending', 'the unfinished expiry stays durable');
    assert.equal(pending.lastErrorCode, 'BOOKING_INTEGRATION_UNAVAILABLE');
    assert.equal(pending.reconciliationRequired, false);
    assert.ok(pending.nextAttemptAt instanceof Date);

    // The process stops; a fresh service instance (same database, healthy owner) runs recovery after the backoff.
    const restarted = settlementWith(bookings, notifications);
    clock.current = new Date(pending.nextAttemptAt.getTime());
    const counts = await restarted.runRecovery(10);
    assert.equal(counts.holdExpiries, 1);
    assert.equal(bookingOf(booking).status, 'Expired');
    assert.equal(bookingOf(booking).released, true);
    const done = await doc('pendingPaymentActions', { kind: 'CancelIntent' });
    assert.equal(done.state, 'Succeeded');
    assert.equal(done.lastErrorCode, null);
    assert.deepEqual(stripe.calls.cancelIntent, [`cancel-intent:${attempt._id}`], 'Stripe is cancelled exactly once');
    clock.current = new Date(clock.current.getTime() + 3_600_000);
    await restarted.runRecovery(10);
    assert.equal(bookings.calls.expire.length, 1, 'the owner expires the hold exactly once');
    assert.equal(stripe.calls.cancelIntent.length, 1);
  });
});

test('PAY-01/GEN-11 owner expiry retries are bounded; exhaustion flags the action and NotYetDue is honoured', async () => {
  await withSettlement(async ({ clock, stripe, settlementWith, paidBooking, doc, bookings, bookingOf, notifications }) => {
    const { booking } = await paidBooking({});
    clock.current = new Date(booking.holdExpiresAtEpochSeconds * 1000);
    const unavailable = settlementWith(failingExpiry(bookings, 100), notifications);
    for (let pass = 0; pass < 10; pass += 1) {
      await unavailable.runRecovery(10);
      clock.current = new Date(clock.current.getTime() + 900_000);
    }
    const flagged = await doc('pendingPaymentActions', { kind: 'CancelIntent' });
    assert.equal(flagged.state, 'Failed');
    assert.equal(flagged.reconciliationRequired, true);
    assert.equal(flagged.attemptCount, 6, 'bounded by MAX_RECOVERY_ATTEMPTS');
    assert.equal(stripe.calls.cancelIntent.length, 1, 'retries never call Stripe again');
    assert.equal(bookingOf(booking).status, 'PendingPayment', 'Payments never expires the hold itself');

    // The owner's clock disagrees: NotYetDue keeps the hold and completes the action with that answer.
    const early = await paidBooking({});
    clock.current = new Date(early.booking.holdExpiresAtEpochSeconds * 1000);
    const attemptId = (await doc('paymentIntentAttempts', { stripePaymentIntentId: early.intentId }))._id;
    const notDue = { ...bookings, expireUnpaidHold: async () => ({ outcome: 'NotYetDue' }) };
    await settlementWith(notDue, notifications).runRecovery(10);
    const answered = await doc('pendingPaymentActions', { kind: 'CancelIntent', paymentIntentAttemptId: attemptId });
    assert.equal(answered.state, 'Succeeded');
    assert.equal(answered.lastErrorCode, 'hold_not_yet_due_for_owner');
    assert.equal(bookingOf(early.booking).status, 'PendingPayment', 'a hold the owner says is not due is never expired');
    clock.current = new Date(clock.current.getTime() + 3_600_000);
    await settlementWith(bookings, notifications).runRecovery(10);
    assert.equal(bookingOf(early.booking).status, 'PendingPayment', 'a completed action is not retried by Payments');
  });
});

test('PAY-03 findSucceededBookingPayment gives an authorized cancellation only its succeeded payment, inside the caller transaction', async () => {
  await withSettlement(async ({ connection, stripe, settlement, paidBooking, deliver, notifications, bookingOf }) => {
    const { booking, paymentId, intentId } = await paidBooking({ bookingKind: 'Hotel', totalUsdMinor: 40_000 });
    const lookup = request => runDatabaseTransaction(connection, scope => settlement.findSucceededBookingPayment(request, scope));
    assert.equal(await lookup({ bookingKind: 'Hotel', bookingId: booking.bookingId }), null, 'a pending payment is not succeeded');

    stripe.setIntent(intentId, { status: 'succeeded' });
    await deliver('payment_intent.succeeded', intentId, start + 100);
    assert.equal(bookingOf(booking).status, 'Confirmed');
    assert.equal(notifications.entries.length, 0, 'Payments sends no booking confirmation notification; the owner does inside confirmPaidBooking');

    const attemptId = String((await connection.collection('paymentIntentAttempts').findOne({ stripePaymentIntentId: intentId }))._id);
    const found = await lookup({ bookingKind: 'Hotel', bookingId: booking.bookingId });
    assert.deepEqual(found, { paymentId, paymentIntentAttemptId: attemptId, payerId: ownerId, amountUsdMinor: 40_000, currency: 'USD' });
    assert.ok(!JSON.stringify(found).includes('pi_'), 'no Stripe identifiers leave Payments');

    assert.equal(await lookup({ bookingKind: 'Flight', bookingId: booking.bookingId }), null, 'the booking kind is part of the identity');
    assert.equal(await lookup({ bookingKind: 'Hotel', bookingId: new mongoose.Types.ObjectId().toHexString() }), null, 'an unknown booking has no payment');
    assert.equal(await lookup({ bookingKind: 'Hotel', bookingId: 'not-an-id' }), null);

    // The owner's cancellation transaction: look up, then request the refund in the same scope.
    const refund = await runDatabaseTransaction(connection, async scope => {
      const paid = await settlement.findSucceededBookingPayment({ bookingKind: 'Hotel', bookingId: booking.bookingId }, scope);
      return settlement.requestRefund({
        paymentId: paid.paymentId, paymentIntentAttemptId: paid.paymentIntentAttemptId, bookingKind: 'Hotel', bookingId: booking.bookingId, recipientId: paid.payerId,
        amountUsdMinor: 20_000, currency: paid.currency, reason: 'UserCancellation', invalidationCause: null,
        policyBasis: { policyVersion: 2, remainingDays: 5, refundPercentage: 50, quotedAt: new Date((start + 200) * 1000) },
      }, scope);
    });
    assert.equal(refund.status, 'Pending');
    assert.equal(refund.amountUsdMinor, 20_000);

    // A rolled-back cancellation leaves nothing behind: the lookup only reads within the caller scope.
    await assert.rejects(runDatabaseTransaction(connection, async scope => {
      assert.ok(await settlement.findSucceededBookingPayment({ bookingKind: 'Hotel', bookingId: booking.bookingId }, scope));
      throw new Error('owner cancellation failed');
    }), /owner cancellation failed/);
    assert.equal(await connection.collection('refunds').countDocuments({}), 1);
  });
});

/** Asserts the single full compensation of an unconfirmable captured charge, and that a replay keeps it single. */
async function assertUnconfirmableCompensation({ stripe, paidBooking, deliver, doc, count, bookings, bookingOf, notifications }, unconfirmable) {
  const { booking, paymentId, intentId } = await paidBooking({ bookingKind: 'Hotel', totalUsdMinor: 61_234 });
  bookings.update(booking, unconfirmable);
  stripe.setIntent(intentId, { status: 'succeeded' });
  assert.equal((await deliver('payment_intent.succeeded', intentId, start + 100)).outcome, 'Processed');
  assert.equal(bookingOf(booking).status, 'PendingPayment', 'the booking is never confirmed');
  assert.equal((await doc('payments', { _id: oid(paymentId) })).state, 'Succeeded', 'the verified capture is recorded');
  const refund = await doc('refunds', { paymentId: oid(paymentId) });
  assert.equal(refund.reason, 'UnconfirmableBookingPayment');
  assert.equal(refund.invalidationCause, null, 'no cause is invented');
  assert.equal(refund.policyBasis.refundPercentage, 100);
  assert.equal(refund.amountUsdMinor, 61_234, 'the full captured amount');
  assert.equal(refund.status, 'Refunded');
  assert.equal(notifications.entries.at(-1).message.reason, 'UnconfirmableBookingPayment');
  assert.equal((await deliver('payment_intent.succeeded', intentId, start + 101)).outcome, 'Processed');
  assert.equal(await count('refunds', { paymentId: oid(paymentId) }), 1, 'a replayed success never creates a second refund');
  assert.equal(stripe.calls.createRefund.length, 1);
}

test('PAY-01/GEN-11 ClaimsUnavailable compensates a timely captured charge once as UnconfirmableBookingPayment', async () => {
  await withSettlement(async context => {
    await assertUnconfirmableCompensation(context, { claimsUnavailable: true });
    assert.ok(!context.logged.some(entry => entry.level === 'warn' && JSON.stringify(entry.entries).includes('captured_without_policy_acceptance')));
  });
});

test('PAY-01/02 PolicyNotAccepted compensates once as UnconfirmableBookingPayment and warns about the integrity gap', async () => {
  await withSettlement(async context => {
    await assertUnconfirmableCompensation(context, { policyAcceptedAt: null });
    const warnings = context.logged.filter(entry => entry.level === 'warn' && JSON.stringify(entry.entries).includes('captured_without_policy_acceptance'));
    assert.equal(warnings.length, 1, 'one structured warning, not repeated on replay');
  });
});

test('PAY-01/GEN-11 an outcome that breaks the cause contract is flagged with no refund and no confirmation', async () => {
  await withSettlement(async ({ stripe, paidBooking, deliver, doc, count, bookings, bookingOf, notifications }) => {
    const invalidated = await paidBooking({});
    bookings.update(invalidated.booking, { invalidated: true, invalidationCause: null });
    stripe.setIntent(invalidated.intentId, { status: 'succeeded' });
    assert.equal((await deliver('payment_intent.succeeded', invalidated.intentId, start + 100)).outcome, 'Failed');
    const receipt = await doc('stripeEventReceipts', { providerObjectId: invalidated.intentId });
    assert.equal(receipt.lastErrorCode, 'integrity:invalidation_cause_missing');
    assert.equal(receipt.nextAttemptAt, null, 'an integrity failure is never retried automatically');
    assert.equal((await doc('payments', { _id: oid(invalidated.paymentId) })).state, 'Pending', 'the settlement rolled back');
    assert.equal(await count('refunds'), 0, 'no compensation without a real cause');
    assert.equal(bookingOf(invalidated.booking).status, 'PendingPayment');

    const invented = await paidBooking({});
    bookings.update(invented.booking, { claimsUnavailable: true, reportedCause: 'ProviderDeactivated' });
    stripe.setIntent(invented.intentId, { status: 'succeeded' });
    assert.equal((await deliver('payment_intent.succeeded', invented.intentId, start + 100)).outcome, 'Failed');
    assert.equal((await doc('stripeEventReceipts', { providerObjectId: invented.intentId })).lastErrorCode, 'integrity:unexpected_invalidation_cause');
    assert.equal(await count('refunds'), 0);
    assert.equal(notifications.entries.length, 0);
  });
});

test('PAY-01/GEN-11 a transient owner failure is retried within bounds, never treated as ClaimsUnavailable', async () => {
  await withSettlement(async ({ clock, stripe, settlementWith, paidBooking, doc, count, bookings, bookingOf, notifications }) => {
    const { booking, paymentId, intentId } = await paidBooking({});
    let failures = 1;
    const flaky = { ...bookings, async confirmPaidBooking(command, scope) {
      if (failures > 0) { failures -= 1; throw new ApiException(503, 'BOOKING_INTEGRATION_UNAVAILABLE', 'Simulated owner outage'); }
      return bookings.confirmPaidBooking(command, scope);
    } };
    const settlement = settlementWith(flaky, notifications);
    stripe.setIntent(intentId, { status: 'succeeded' });
    const outcome = await settlement.acceptStripeEvent({ id: 'evt_flaky_owner', type: 'payment_intent.succeeded', createdAt: new Date((start + 100) * 1000), objectType: 'payment_intent', objectId: intentId, livemode: false }, 'corr');
    assert.equal(outcome.outcome, 'Failed');
    const receipt = await doc('stripeEventReceipts', { stripeEventId: 'evt_flaky_owner' });
    assert.equal(receipt.lastErrorCode, 'BOOKING_INTEGRATION_UNAVAILABLE');
    assert.ok(receipt.nextAttemptAt instanceof Date, 'scheduled for bounded retry');
    assert.equal(await count('refunds'), 0, 'an outage is not a conclusive outcome');
    assert.equal((await doc('payments', { _id: oid(paymentId) })).state, 'Pending');
    clock.current = new Date(receipt.nextAttemptAt.getTime());
    await settlement.runRecovery(10);
    assert.equal(bookingOf(booking).status, 'Confirmed', 'the retry confirms once the owner answers');
    assert.equal(await count('refunds'), 0);
  });
});

test('PAY-01/GEN-11 starvation: unverified older cancellations never block resuming a later verified one (batch size 1)', async () => {
  await withSettlement(async ({ clock, stripe, settlementWith, paidBooking, doc, bookings, bookingOf, notifications }) => {
    const older = await paidBooking({});
    clock.current = new Date(clock.current.getTime() + 1_000);
    const later = await paidBooking({});
    // The older cancellation keeps receiving recoverable Stripe errors, so its CancelIntent action stays Pending and unverified.
    const cancel = stripe.cancelPaymentIntent.bind(stripe);
    stripe.cancelPaymentIntent = async (intentId, key) => {
      if (intentId === older.intentId) throw new StripeGatewayError('api_connection_error', true, 'Simulated Stripe outage for the older intent', null);
      return cancel(intentId, key);
    };
    clock.current = new Date((later.booking.holdExpiresAtEpochSeconds + 1) * 1000);
    // First pass: the later cancellation is verified, but its first owner expiry fails.
    await settlementWith(failingExpiry(bookings, 1), notifications).runRecovery(1);
    const laterAttempt = await doc('paymentIntentAttempts', { stripePaymentIntentId: later.intentId });
    assert.equal(laterAttempt.stripeStatus, 'canceled');
    const olderAttempt = await doc('paymentIntentAttempts', { stripePaymentIntentId: older.intentId });
    assert.notEqual(olderAttempt.stripeStatus, 'canceled');
    assert.equal((await doc('pendingPaymentActions', { kind: 'CancelIntent', paymentIntentAttemptId: olderAttempt._id })).state, 'Pending', 'the older action stays due and unverified');
    const waiting = await doc('pendingPaymentActions', { kind: 'CancelIntent', paymentIntentAttemptId: laterAttempt._id });
    assert.equal(waiting.state, 'Pending');
    assert.equal(bookingOf(later.booking).status, 'PendingPayment');

    // After the backoff, recovery with batch size 1 must page past the older unverified action.
    const recovery = settlementWith(bookings, notifications);
    clock.current = new Date(waiting.nextAttemptAt.getTime());
    assert.equal((await recovery.runRecovery(1)).holdExpiries, 1);
    assert.equal(bookingOf(later.booking).status, 'Expired');
    assert.equal((await doc('pendingPaymentActions', { kind: 'CancelIntent', paymentIntentAttemptId: laterAttempt._id })).state, 'Succeeded');
    clock.current = new Date(clock.current.getTime() + 3_600_000);
    assert.equal((await recovery.runRecovery(1)).holdExpiries, 0);
    assert.equal(bookings.calls.expire.filter(command => command.bookingId === later.booking.bookingId).length, 1, 'the later hold is expired exactly once');
    assert.equal(bookingOf(older.booking).status, 'PendingPayment', 'the older hold is never expired without a verified cancellation');
    assert.equal(stripe.calls.cancelIntent.filter(key => key === `cancel-intent:${laterAttempt._id}`).length, 1, 'the later intent is cancelled with Stripe once');
  });
});

test('PAY-01/GEN-11 backlog: 40 older unverified cancellations (beyond the page cap) never block a later verified one', async () => {
  await withSettlement(async ({ clock, stripe, settlementWith, paidBooking, doc, count, bookings, bookingOf, notifications }) => {
    const older = [];
    for (let index = 0; index < 40; index += 1) older.push(await paidBooking({}));
    clock.current = new Date(clock.current.getTime() + 1_000);
    const later = await paidBooking({});
    // Every older Stripe cancellation keeps failing recoverably, so their CancelIntent actions stay Pending and unverified.
    const olderIntents = new Set(older.map(entry => entry.intentId));
    const cancel = stripe.cancelPaymentIntent.bind(stripe);
    stripe.cancelPaymentIntent = async (intentId, key) => {
      if (olderIntents.has(intentId)) throw new StripeGatewayError('api_connection_error', true, 'Simulated persistent Stripe outage for older intents', null);
      return cancel(intentId, key);
    };
    clock.current = new Date((later.booking.holdExpiresAtEpochSeconds + 1) * 1000);
    // Setup pass (a batch large enough for the cancellation scan): the later cancellation is verified, its first owner expiry fails.
    await settlementWith(failingExpiry(bookings, 1), notifications).runRecovery(50);
    const laterAttempt = await doc('paymentIntentAttempts', { stripePaymentIntentId: later.intentId });
    assert.equal(laterAttempt.stripeStatus, 'canceled');
    assert.equal(await count('pendingPaymentActions', { kind: 'CancelIntent', state: 'Pending', nextAttemptAt: null }), 40, '40 older unverified actions stay due');
    const waiting = await doc('pendingPaymentActions', { kind: 'CancelIntent', paymentIntentAttemptId: laterAttempt._id });
    assert.equal(waiting.state, 'Pending');
    assert.ok(waiting.nextAttemptAt instanceof Date);
    assert.equal(bookingOf(later.booking).status, 'PendingPayment');

    // After the backoff, recovery with batch size 1 (40 pages x 1 would never reach the 41st action) must still progress.
    const recovery = settlementWith(bookings, notifications);
    clock.current = new Date(waiting.nextAttemptAt.getTime());
    assert.equal((await recovery.runRecovery(1)).holdExpiries, 1, 'the first pass after the backoff resumes the later expiry');
    assert.equal(bookingOf(later.booking).status, 'Expired');
    assert.equal((await doc('pendingPaymentActions', { _id: waiting._id })).state, 'Succeeded');
    for (let pass = 0; pass < 2; pass += 1) {
      clock.current = new Date(clock.current.getTime() + 900_000);
      assert.equal((await recovery.runRecovery(1)).holdExpiries, 0, 'later passes have nothing left to resume');
    }
    assert.equal(bookings.calls.expire.filter(command => command.bookingId === later.booking.bookingId).length, 1, 'the later hold is expired exactly once');
    assert.equal(stripe.calls.cancelIntent.filter(key => key === `cancel-intent:${laterAttempt._id}`).length, 1, 'Stripe cancel is called once for the later intent');
    assert.ok(older.every(entry => bookingOf(entry.booking).status === 'PendingPayment'), 'no older hold is expired without a verified cancellation');
    assert.equal(await count('pendingPaymentActions', { kind: 'CancelIntent', state: 'Pending', nextAttemptAt: null }), 40);
  });
});


test('FLT-27 prepared additional intent is owner-gated, reuses its generation and compensates a verified unapplied capture without confirming the original booking again', async () => {
  await withSettlement(async ({ connection, clock, bookings, stripe, payments, paidBooking, deliver, doc, count, bookingOf }) => {
    const { ModificationFundingService } = await import('../dist/modules/payments/modification-funding.service.js');
    const original = await paidBooking({ totalUsdMinor: 20000 });
    stripe.setIntent(original.intentId, { status: 'succeeded' });
    assert.equal((await deliver('payment_intent.succeeded', original.intentId, start + 1)).outcome, 'Processed');
    clock.current = new Date((start + 2) * 1000);
    const model = name => connection.model(name);
    const funding = new ModificationFundingService(connection, model('Payment'), model('PaymentIntentAttempt'), model('Refund'), model('PendingPaymentAction'), bookings, clock);
    const modificationId = id();
    const terms = { modificationId, bookingId: original.booking.bookingId, ownerId, originalTotalUsdMinor: 20000,
      replacementTotalUsdMinor: 25000, quoteFingerprint: 'b'.repeat(64), deadline: new Date((start + 100) * 1000) };
    const prepared = await runDatabaseTransaction(connection, scope => funding.prepareAdditionalPayment(terms, scope));
    await assert.rejects(payments.submitModificationPayment(prepared.paymentId, ownerId, randomUUID()), /integration is not available/);
    assert.equal(stripe.calls.createIntent, 1);
    let submissions = 0, settlements = 0;
    let eligible = true;
    // Deliberate owner-port stand-in: no real flight claim mutation in this test.
    bookings.modificationPayments = {
      async authorizeSubmission(identity, scope) {
        assert.ok(scope); assert.equal(identity.modificationId, modificationId);
        assert.equal(identity.paymentId, prepared.paymentId); assert.equal(identity.amountUsdMinor, 5000);
        submissions++; return eligible;
      },
      async settleVerifiedCapture(command, scope) {
        assert.ok(scope); assert.equal(command.paymentId, prepared.paymentId);
        assert.equal(command.providerSucceededAt.getTime(), (start + 20) * 1000);
        settlements++; return { outcome: 'Compensate' };
      },
      async shouldCancel() { return !eligible; },
      async expireCancelledIntent() { return { outcome: 'AlreadyFinal' }; },
    };
    await assert.rejects(payments.submitModificationPayment(prepared.paymentId, strangerId, randomUUID()), /not found/);
    const setup = await payments.submitModificationPayment(prepared.paymentId, ownerId, randomUUID());
    assert.equal(setup.payment.amountUsdMinor, 5000);
    assert.equal(setup.payment.id, prepared.paymentId);
    assert.equal(setup.payment.holdExpiresAt.getTime(), terms.deadline.getTime());
    const replay = await payments.submitModificationPayment(prepared.paymentId, ownerId, randomUUID());
    assert.equal(replay.payment.stripePaymentId, setup.payment.stripePaymentId);
    assert.equal(stripe.calls.createIntent, 2);
    assert.ok(submissions >= 2);
    eligible = false;
    await assert.rejects(payments.submitModificationPayment(prepared.paymentId, ownerId, randomUUID()), /no longer eligible/);
    stripe.setIntent(setup.payment.stripePaymentId, { status: 'succeeded' });
    clock.current = new Date((start + 21) * 1000);
    assert.equal((await deliver('payment_intent.succeeded', setup.payment.stripePaymentId, start + 20)).outcome, 'Processed');
    assert.equal((await deliver('payment_intent.succeeded', setup.payment.stripePaymentId, start + 20)).outcome, 'Processed');
    assert.equal(settlements, 1);
    assert.equal(bookings.calls.confirm.length, 1);
    assert.equal(bookingOf(original.booking).status, 'Confirmed');
    assert.equal(bookingOf(original.booking).totalUsdMinor, 20000);
    const refund = await doc('refunds', { modificationId: oid(modificationId) });
    assert.equal(refund.reason, 'UnappliedFlightModification');
    assert.equal(refund.amountUsdMinor, 5000);
    assert.equal(refund.status, 'Refunded');
    assert.equal(refund.paymentId.toHexString(), prepared.paymentId);
    assert.equal(await count('refunds'), 1);
    assert.equal(stripe.calls.createRefund.length, 1);
    assert.equal((await doc('payments', { _id: oid(original.paymentId) })).state, 'Succeeded');
    assert.equal((await doc('payments', { _id: oid(prepared.paymentId) })).state, 'Succeeded');
  });
});


test('FLT-27 recovery retires only provably unsubmitted expired adjustments and permits a new adjustment after terminal recovery', async () => {
  await withSettlement(async ({ connection, clock, bookings, stripe, payments, settlement, paidBooking, deliver, doc, count, bookingOf }) => {
    const { ModificationFundingService } = await import('../dist/modules/payments/modification-funding.service.js');
    const original = await paidBooking({ totalUsdMinor: 20000 });
    stripe.setIntent(original.intentId, { status: 'succeeded' });
    assert.equal((await deliver('payment_intent.succeeded', original.intentId, start + 1)).outcome, 'Processed');
    clock.current = new Date((start + 2) * 1000);
    const model = name => connection.model(name);
    const funding = new ModificationFundingService(connection, model('Payment'), model('PaymentIntentAttempt'), model('Refund'), model('PendingPaymentAction'), bookings, clock);
    const tx = fn => runDatabaseTransaction(connection, fn);
    const terms = (seconds = 10) => ({ modificationId: id(), bookingId: original.booking.bookingId, ownerId, originalTotalUsdMinor: 20000,
      replacementTotalUsdMinor: 25000, quoteFingerprint: 'c'.repeat(64), deadline: new Date(clock.now().getTime() + seconds * 1000) });
    const expired = terms();
    const prepared = await tx(scope => funding.prepareAdditionalPayment(expired, scope));
    const retired = [], cancelled = [];
    // Explicit owner stand-in: this suite exercises Payments recovery, not Flights inventory.
    bookings.modificationPayments = {
      async authorizeSubmission() { return true; },
      async shouldCancel() { return true; },
      async settleVerifiedCapture() { throw new Error('Unexpected capture'); },
      async expireCancelledIntent(identity, scope) { assert.ok(scope); cancelled.push(identity.paymentId); return { outcome: 'Expired' }; },
      async expireUnsubmittedIntent(identity, scope) { assert.ok(scope); retired.push(identity.paymentId); return { outcome: 'Expired' }; },
    };
    assert.equal((await settlement.runRecovery(10)).expiredIntents, 0);
    assert.deepEqual(retired, []);
    clock.current = new Date(expired.deadline);
    assert.equal((await settlement.runRecovery(10)).expiredIntents, 1);
    assert.equal((await settlement.runRecovery(10)).expiredIntents, 0);
    assert.deepEqual(retired, [prepared.paymentId]);
    const action = await doc('pendingPaymentActions', { paymentId: oid(prepared.paymentId), kind: 'CreateIntent' });
    assert.equal(action.state, 'Failed');
    assert.equal(action.lastErrorCode, 'modification_never_submitted');
    assert.equal(action.firstSubmittedAt, null);
    assert.equal(action.reconciliationRequired, false);
    assert.equal((await doc('paymentIntentAttempts', { _id: oid(prepared.attemptId) })).stripeStatus, null);
    await assert.rejects(payments.submitModificationPayment(prepared.paymentId, ownerId, randomUUID()), /no longer payable/);
    assert.equal(stripe.calls.createIntent, 1);
    assert.equal(stripe.calls.cancelIntent.length, 0);
    assert.equal(await count('refunds'), 0);
    assert.equal(bookingOf(original.booking).status, 'Confirmed');

    const secondTerms = terms();
    const second = await tx(scope => funding.prepareAdditionalPayment(secondTerms, scope));
    const setup = await payments.submitModificationPayment(second.paymentId, ownerId, randomUUID());
    stripe.setIntent(setup.payment.stripePaymentId, { status: 'canceled' });
    assert.equal((await deliver('payment_intent.canceled', setup.payment.stripePaymentId, Math.floor(clock.now().getTime()/1000))).outcome, 'Processed');
    assert.deepEqual(cancelled, [second.paymentId]);
    assert.equal((await doc('pendingPaymentActions', { paymentId: oid(second.paymentId), kind: 'CancelIntent' })).state, 'Succeeded');

    const uncertainTerms = terms();
    const uncertain = await tx(scope => funding.prepareAdditionalPayment(uncertainTerms, scope));
    // A recorded first submission with no linked intent represents an ambiguous
    // crash window. Never fabricate cancellation or make it available for reuse.
    await model('PendingPaymentAction').updateOne({ paymentId: oid(uncertain.paymentId), kind: 'CreateIntent' }, { $set: { firstSubmittedAt: clock.now() } });
    clock.current = new Date(uncertainTerms.deadline);
    await settlement.runRecovery(10);
    const unresolved = await doc('pendingPaymentActions', { paymentId: oid(uncertain.paymentId), kind: 'CreateIntent' });
    assert.equal(unresolved.state, 'Pending');
    assert.equal(unresolved.reconciliationRequired, true);
    assert.equal(unresolved.lastErrorCode, 'expired_modification_submission_uncertain');
    assert.deepEqual(retired, [prepared.paymentId]);
    assert.equal(stripe.calls.createIntent, 2);
    assert.equal(await count('refunds'), 0);
    await assert.rejects(tx(scope => funding.prepareAdditionalPayment(terms(), scope)), /unresolved/);
  });
});


test('FLT-27 refund summary preserves verified, pending and failed amounts without fabricating an individual refund ID', async () => {
  const { summarizeRefundRows } = await import('../dist/modules/payments/refund-summary.rules.js');
  const bookingId = id(), updatedAt = new Date(start * 1000);
  const row = (amountUsdMinor, status) => ({ id: id(), bookingKind: 'Flight', bookingId, amountUsdMinor, currency: 'USD', status, updatedAt });
  const a = row(5000, 'Refunded'), b = row(1000, 'Pending'), c = row(2000, 'Failed');
  assert.equal(summarizeRefundRows([]), null);
  assert.deepEqual(summarizeRefundRows([a,b,c]), { amountUsdMinor: 8000, refundedUsdMinor: 5000, pendingUsdMinor: 1000,
    failedUsdMinor: 2000, count: 3, currency: 'USD', status: 'Failed', updatedAt });
  assert.equal(summarizeRefundRows([a,b]).status, 'Pending');
  assert.equal(summarizeRefundRows([a]).status, 'Refunded');
  assert.throws(() => summarizeRefundRows([a,a]), /Inconsistent/);
  assert.throws(() => summarizeRefundRows([a,{ ...b, bookingId: id() }]), /Inconsistent/);
  assert.throws(() => summarizeRefundRows([a,{ ...b, amountUsdMinor: Number.MAX_SAFE_INTEGER }]), /safe integer/);
});

test('FLT-27 owner refund summary exposes all obligations but never treats a pending adjustment refund as a completed cancellation refund', async () => {
  await withSettlement(async ({ connection, clock, bookings, stripe, settlement, paidBooking, deliver, bookingOf }) => {
    const { ModificationFundingService } = await import('../dist/modules/payments/modification-funding.service.js');
    const original = await paidBooking({ totalUsdMinor: 20000 });
    stripe.setIntent(original.intentId, { status: 'succeeded' });
    assert.equal((await deliver('payment_intent.succeeded', original.intentId, start + 1)).outcome, 'Processed');
    clock.current = new Date((start + 2) * 1000);
    const model = name => connection.model(name);
    const funding = new ModificationFundingService(connection, model('Payment'), model('PaymentIntentAttempt'), model('Refund'), model('PendingPaymentAction'), bookings, clock);
    const read = { actorId: ownerId, bookingKind: 'Flight', bookingId: original.booking.bookingId };
    const tx = fn => runDatabaseTransaction(connection, fn);
    assert.equal(await settlement.readBookingRefundSummary(read), null);
    await tx(scope => funding.reserveFareDifference({ modificationId: id(), bookingId: read.bookingId, ownerId, originalTotalUsdMinor: 20000,
      replacementTotalUsdMinor: 19000, quoteFingerprint: 'd'.repeat(64), deadline: new Date(clock.now().getTime() + 60000) }, scope));
    // Explicit stand-in owner state, not a real Flights replacement transaction.
    Object.assign(bookingOf(original.booking), { totalUsdMinor: 19000, status: 'Cancelled' });
    const reserved = await tx(scope => funding.reserveAdjustedCancellation({ bookingId: read.bookingId, ownerId, bookingTotalUsdMinor: 19000,
      amountUsdMinor: 9500, reason: 'UserCancellation', policyBasis: { policyVersion: 1, remainingDays: 5, refundPercentage: 50, quotedAt: clock.now() } }, scope));
    const summary = await settlement.readBookingRefundSummary(read);
    assert.equal(summary.amountUsdMinor, 10500);
    assert.equal(summary.pendingUsdMinor, 10500);
    assert.equal(summary.refundedUsdMinor, 0);
    assert.equal(summary.count, 2);
    assert.equal(summary.status, 'Pending');
    assert.equal('id' in summary, false);
    assert.equal(await settlement.readBookingRefundSummary({ ...read, actorId: strangerId }), null);
    assert.equal((await settlement.readRefund(read)).id, reserved[0].refundId);
    assert.equal(await tx(scope => settlement.readRefundedBookingAmount(read, scope)), 0);
    await settlement.processRefund(reserved[0].refundId, randomUUID());
    const updated = await settlement.readBookingRefundSummary(read);
    assert.equal(updated.refundedUsdMinor, 9500);
    assert.equal(updated.pendingUsdMinor, 1000);
    assert.equal(updated.status, 'Pending');
    assert.equal(await tx(scope => settlement.readRefundedBookingAmount(read, scope)), 9500);
  });
});
