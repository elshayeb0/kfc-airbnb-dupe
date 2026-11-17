import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import mongoose from 'mongoose';
import { paymentDefinitions, paymentCollectionRules } from '../dist/modules/payments/persistence/payments.schemas.js';
import { PaymentsService } from '../dist/modules/payments/payments.service.js';
import { UnavailablePaymentBookingSource } from '../dist/modules/payments/unavailable-booking-source.js';
import { PROVIDER_OUTCOME_UNCERTAIN, StripeGatewayError } from '../dist/modules/payments/stripe-gateway.js';
import { buildCollectionValidator } from '../dist/setup/collection-validator.js';
import { startTestDatabase } from './helpers.mjs';
import { createStandInBookings } from './payment-stand-ins.mjs';

/*
 * PAY-INTENT (#8) integration scenarios on an isolated real MongoDB 8.0.38 replica set.
 *
 * STAND-INS: `createStandInBookings` replaces the Flights/Hotels public booking operations, which
 * are not implemented or approved yet, and `createFakeStripe` is an in-process test double of the
 * Stripe PaymentIntent API with idempotency-key semantics. Real booking integration and live Stripe
 * test-mode behaviour are NOT tested here.
 */

const id = () => new mongoose.Types.ObjectId().toHexString();
const ownerId = id();
const strangerId = id();
const startEpochSeconds = 1_900_000_000;
const retryPolicy = { maxAttempts: 3, delayMilliseconds: 1, maxDelayMilliseconds: 2_000 };

/** TEST DOUBLE of Stripe PaymentIntents: same idempotency key + parameters returns the same intent. Not live Stripe. */
function createFakeStripe() {
  const byKey = new Map();
  const intents = new Map();
  const calls = { create: 0, retrieve: 0 };
  const faults = { create: [], retrieve: [] };
  const raise = fault => {
    if (fault === 'recoverable') throw new StripeGatewayError('api_connection_error', true, 'Simulated Stripe network failure', null);
    if (fault === 'rejected') throw new StripeGatewayError('invalid_request_error', false, 'Simulated Stripe request rejection', null);
    if (fault === 'cached-500-before-create') throw new StripeGatewayError(PROVIDER_OUTCOME_UNCERTAIN, false, 'Simulated cached Stripe 500 (no intent created)', null);
  };
  return {
    intents, calls, faults,
    setStatus(intentId, status, lastPaymentErrorCode) { intents.set(intentId, { ...intents.get(intentId), status, lastPaymentErrorCode }); },
    async createPaymentIntent(command) {
      calls.create += 1;
      const fault = faults.create.shift();
      raise(fault);
      let intentId = byKey.get(command.idempotencyKey);
      if (intentId === undefined) {
        intentId = `pi_test_${intents.size + 1}`;
        byKey.set(command.idempotencyKey, intentId);
        intents.set(intentId, { id: intentId, status: 'requires_payment_method', amountUsdMinor: command.amountUsdMinor, currency: command.currency, clientSecret: `${intentId}_secret_${randomUUID()}`, lastPaymentErrorCode: null, metadata: command.metadata });
      } else if (intents.get(intentId).amountUsdMinor !== command.amountUsdMinor) {
        throw new StripeGatewayError('idempotency_error', false, 'Idempotency key reused with different parameters', null);
      }
      if (fault === 'interrupt-after-create') throw new Error('Simulated process interruption after the provider created the intent');
      if (fault === 'cached-500-after-create') throw new StripeGatewayError(PROVIDER_OUTCOME_UNCERTAIN, false, 'Simulated cached Stripe 500 after execution began', null);
      if (fault === 'response-lost-after-create') throw new StripeGatewayError('api_connection_error', true, 'Simulated timeout after the provider created the intent', null);
      return { ...intents.get(intentId) };
    },
    async retrievePaymentIntent(intentId) {
      calls.retrieve += 1;
      raise(faults.retrieve.shift());
      const intent = intents.get(intentId);
      if (!intent) throw new StripeGatewayError('resource_missing', false, 'No such payment intent', null);
      return { ...intent };
    },
  };
}

async function withPayments(run) {
  const database = await startTestDatabase();
  const connection = await mongoose.createConnection(database.uri, { dbName: database.databaseName, autoCreate: false, autoIndex: false }).asPromise();
  try {
    for (const definition of paymentDefinitions) {
      const model = connection.model(definition.name, definition.schema);
      const generated = buildCollectionValidator(definition);
      const supplement = paymentCollectionRules[definition.name];
      await connection.createCollection(definition.schema.options.collection, { validator: supplement ? { $and: [generated, supplement] } : generated, validationLevel: 'strict', validationAction: 'error' });
      await model.createIndexes();
    }
    const clock = { current: new Date(startEpochSeconds * 1000), now() { return new Date(this.current.getTime()); } };
    const bookings = createStandInBookings(clock, ownerId);
    const stripe = createFakeStripe();
    const buildWith = source => new PaymentsService(connection, connection.model('Payment'), connection.model('PaymentIntentAttempt'), connection.model('PendingPaymentAction'), connection.model('PaymentRequestKey'), source, stripe, clock, retryPolicy);
    const build = () => buildWith(bookings);
    const buildOnce = () => new PaymentsService(connection, connection.model('Payment'), connection.model('PaymentIntentAttempt'), connection.model('PendingPaymentAction'), connection.model('PaymentRequestKey'), bookings, stripe, clock, { ...retryPolicy, maxAttempts: 1 });
    await run({ connection, bookings, stripe, clock, service: build(), build, buildWith, buildOnce });
  } finally {
    await connection.close();
    await database.server.stop();
  }
}

const request = (booking, overrides) => ({ actorId: ownerId, bookingKind: booking.bookingKind, bookingId: booking.bookingId, requestKey: randomUUID(), correlationId: randomUUID(), ...overrides });
const apiError = (status, pattern) => error => error.getStatus?.() === status && pattern.test(JSON.stringify(error.getResponse()));
const count = (connection, collection) => connection.collection(collection).countDocuments();

test('PAY-01/04 creates one USD payment from trusted booking facts and returns the client secret without persisting it', async () => {
  await withPayments(async ({ connection, bookings, stripe, service }) => {
    const booking = bookings.hold({ bookingKind: 'Hotel', totalUsdMinor: 91_500 });
    const setup = await service.createBookingPayment(request(booking));
    assert.deepEqual({ ...setup.payment, id: undefined }, {
      id: undefined, bookingKind: 'Hotel', bookingId: booking.bookingId, stripePaymentId: 'pi_test_1', amountUsdMinor: 91_500,
      currency: 'USD', status: 'Pending', holdExpiresAt: new Date((startEpochSeconds + 600) * 1000),
    });
    assert.match(setup.clientSecret, /^pi_test_1_secret_/);
    const stored = await connection.collection('payments').findOne({});
    assert.equal(String(stored.payerId), ownerId);
    assert.equal(stored.amountUsdMinor, 91_500);
    assert.equal(stripe.intents.get('pi_test_1').metadata.paymentId, setup.payment.id);
    for (const collection of ['payments', 'paymentIntentAttempts', 'pendingPaymentActions']) {
      const documents = JSON.stringify(await connection.collection(collection).find({}).toArray());
      assert.ok(!documents.includes(setup.clientSecret) && !documents.includes('_secret_'), `${collection} must not store the client secret`);
    }
    const action = await connection.collection('pendingPaymentActions').findOne({});
    assert.equal(action.kind, 'CreateIntent');
    assert.equal(action.state, 'Succeeded');
  });
});

test('PAY-01/02 rejects foreign, unaccepted, invalidated, non-pending and expired holds before any payment or provider effect', async () => {
  await withPayments(async ({ connection, bookings, stripe, clock, service }) => {
    const booking = bookings.hold({});
    await assert.rejects(service.createBookingPayment(request(booking, { actorId: strangerId })), apiError(404, /NOT_FOUND/));
    await assert.rejects(service.createBookingPayment(request(booking, { bookingId: id() })), apiError(404, /NOT_FOUND/));
    await assert.rejects(service.createBookingPayment(request(bookings.hold({ policyAcceptedAt: null }))), apiError(409, /accept/i));
    await assert.rejects(service.createBookingPayment(request(bookings.hold({ invalidated: true }))), apiError(409, /no longer valid/i));
    await assert.rejects(service.createBookingPayment(request(bookings.hold({ status: 'Expired' }))), apiError(409, /Pending Payment/));
    clock.current = new Date((startEpochSeconds + 600) * 1000);
    await assert.rejects(service.createBookingPayment(request(booking)), apiError(409, /expired/i));
    assert.equal(await count(connection, 'payments'), 0);
    assert.equal(await count(connection, 'paymentIntentAttempts'), 0);
    assert.equal(stripe.calls.create, 0);
  });
});

test('PAY-02 acceptance requires the held fingerprint and keeps the first server timestamp; payment then proceeds', async () => {
  await withPayments(async ({ bookings, clock, service }) => {
    const booking = bookings.hold({ policyAcceptedAt: null });
    const accept = overrides => service.acceptBookingPolicies({ actorId: ownerId, bookingKind: booking.bookingKind, bookingId: booking.bookingId, accepted: true, policyFingerprint: 'policy-fp-1', requestKey: randomUUID(), ...overrides });
    await assert.rejects(accept({ policyFingerprint: 'stale-fp' }), apiError(409, /changed/i));
    await assert.rejects(accept({ actorId: strangerId }), apiError(404, /NOT_FOUND/));
    await assert.rejects(accept({ accepted: false }), apiError(400, /explicit/i));
    assert.equal(await service.readBookingPolicies({ actorId: strangerId, bookingKind: booking.bookingKind, bookingId: booking.bookingId }), null);
    const before = await service.readBookingPolicies({ actorId: ownerId, bookingKind: booking.bookingKind, bookingId: booking.bookingId });
    assert.equal(before.acceptedAt, null);
    assert.equal(before.policyFingerprint, 'policy-fp-1');
    assert.equal(before.flightPolicy.version, 3);
    assert.equal(before.baggagePolicies.length, 1);
    assert.equal(before.hotelPolicy, undefined);
    const first = await accept({});
    assert.equal(first.acceptedAt, new Date(startEpochSeconds * 1000).toISOString());
    assert.deepEqual({ ...first, acceptedAt: null }, before, 'acceptance returns the same held snapshot with its server timestamp');
    clock.current = new Date((startEpochSeconds + 30) * 1000);
    assert.equal((await accept({})).acceptedAt, first.acceptedAt);
    const setup = await service.createBookingPayment(request(booking));
    assert.equal(setup.payment.status, 'Pending');

    const late = bookings.hold({ policyAcceptedAt: null });
    clock.current = new Date(late.holdExpiresAtEpochSeconds * 1000);
    await assert.rejects(service.acceptBookingPolicies({ actorId: ownerId, bookingKind: late.bookingKind, bookingId: late.bookingId, accepted: true, policyFingerprint: 'policy-fp-1', requestKey: randomUUID() }),
      apiError(409, /no longer accept/i), 'acceptance exactly at the original deadline is rejected');
    assert.equal(bookings.facts.get(`${late.bookingKind}:${late.bookingId}`).policyAcceptedAt, null);
  });
});

test('PAY-01 repeated and concurrent creation for one booking yields one payment and one provider intent', async () => {
  await withPayments(async ({ connection, bookings, stripe, service }) => {
    const booking = bookings.hold({});
    const results = await Promise.all([service.createBookingPayment(request(booking)), service.createBookingPayment(request(booking))]);
    const again = await service.createBookingPayment(request(booking));
    assert.equal(new Set([...results, again].map(result => result.payment.id)).size, 1);
    assert.equal(new Set([...results, again].map(result => result.payment.stripePaymentId)).size, 1);
    assert.equal(stripe.intents.size, 1);
    assert.equal(await count(connection, 'payments'), 1);
    assert.equal(await count(connection, 'paymentIntentAttempts'), 1);
    bookings.update(booking, { totalUsdMinor: 1 });
    await assert.rejects(service.createBookingPayment(request(booking)), apiError(409, /amount/i));
  });
});

test('PAY-01 an interruption after provider creation recovers the same intent with the stored idempotency key', async () => {
  await withPayments(async ({ connection, bookings, stripe, build }) => {
    const booking = bookings.hold({});
    stripe.faults.create.push('interrupt-after-create');
    await assert.rejects(build().createBookingPayment(request(booking)), /interruption/);
    const attempt = await connection.collection('paymentIntentAttempts').findOne({});
    assert.equal(attempt.stripePaymentIntentId, null, 'the interrupted process never recorded the provider intent');
    assert.equal(stripe.intents.size, 1);
    const restarted = build();
    const payment = await connection.collection('payments').findOne({});
    const recovered = await restarted.retryBookingPayment({ actorId: ownerId, paymentId: String(payment._id), requestKey: randomUUID(), correlationId: randomUUID() });
    assert.equal(recovered.payment.stripePaymentId, 'pi_test_1');
    assert.equal(stripe.intents.size, 1, 'no second provider intent or charge');
    assert.equal((await connection.collection('paymentIntentAttempts').findOne({})).stripePaymentIntentId, 'pi_test_1');
  });
});

test('PAY-01 recoverable provider failures retry within bounds; exhaustion fails visibly and a later call reuses the key', async () => {
  await withPayments(async ({ connection, bookings, stripe, service }) => {
    const booking = bookings.hold({});
    stripe.faults.create.push('response-lost-after-create', 'recoverable');
    const setup = await service.createBookingPayment(request(booking));
    assert.equal(stripe.calls.create, 3);
    assert.equal(setup.payment.stripePaymentId, 'pi_test_1');
    assert.equal(stripe.intents.size, 1, 'retrying after a lost response must not create a second intent');

    const second = bookings.hold({});
    stripe.faults.create.push('recoverable', 'recoverable', 'recoverable');
    await assert.rejects(service.createBookingPayment(request(second)), apiError(503, /PAYMENT_PROVIDER_UNAVAILABLE/));
    assert.equal(stripe.calls.create, 6);
    const payment = await connection.collection('payments').findOne({ bookingId: new mongoose.Types.ObjectId(second.bookingId) });
    const action = await connection.collection('pendingPaymentActions').findOne({ paymentId: payment._id });
    assert.equal(action.state, 'Pending');
    assert.equal(action.lastErrorCode, 'api_connection_error');
    assert.equal(action.reconciliationRequired, false, 'a transient outage stays resendable with the same key inside the safe window');
    const recovered = await service.createBookingPayment(request(second));
    assert.equal(recovered.payment.stripePaymentId, 'pi_test_2');
    assert.equal(stripe.intents.size, 2);

    const third = bookings.hold({});
    stripe.faults.create.push('rejected');
    await assert.rejects(service.createBookingPayment(request(third)), apiError(502, /PAYMENT_PROVIDER_REJECTED/));
    assert.equal(stripe.calls.create, 8, 'a non-recoverable rejection is not retried');
  });
});

test('PAY-01 retry reuses a declined intent, replaces only a verified cancellation and never outlives the original hold', async () => {
  await withPayments(async ({ connection, bookings, stripe, clock, service }) => {
    const booking = bookings.hold({});
    const created = await service.createBookingPayment(request(booking));
    const retry = overrides => service.retryBookingPayment({ actorId: ownerId, paymentId: created.payment.id, requestKey: randomUUID(), correlationId: randomUUID(), ...overrides });

    stripe.setStatus('pi_test_1', 'requires_payment_method', 'card_declined');
    const declined = await retry({});
    assert.equal(declined.payment.stripePaymentId, 'pi_test_1');
    assert.equal(declined.payment.status, 'Failed');
    assert.equal((await connection.collection('paymentIntentAttempts').findOne({ sequence: 1 })).lastErrorCode, 'card_declined');

    await assert.rejects(retry({ actorId: strangerId }), apiError(404, /NOT_FOUND/));

    stripe.setStatus('pi_test_1', 'canceled', null);
    await assert.rejects(retry({}), apiError(409, /no longer usable/), 'the key that observed cancellation remains bound to that generation');
    const replaced = await retry({});
    assert.equal(replaced.payment.stripePaymentId, 'pi_test_2');
    const attempts = await connection.collection('paymentIntentAttempts').find({}).sort({ sequence: 1 }).toArray();
    assert.deepEqual(attempts.map(attempt => [attempt.sequence, attempt.stripeStatus]), [[1, 'canceled'], [2, 'requires_payment_method']]);
    assert.ok(attempts[0].cancelledAt instanceof Date);
    assert.equal(String((await connection.collection('payments').findOne({})).activeAttemptId), String(attempts[1]._id));
    assert.equal((await retry({})).payment.stripePaymentId, 'pi_test_2');
    assert.equal(stripe.intents.size, 2);

    stripe.setStatus('pi_test_2', 'succeeded', null);
    await assert.rejects(retry({}), apiError(409, /already succeeded/i));
    stripe.setStatus('pi_test_2', 'requires_payment_method', null);
    clock.current = new Date((startEpochSeconds + 600) * 1000);
    await assert.rejects(retry({}), apiError(409, /expired/i));
    assert.equal(stripe.intents.size, 2);
  });
});

test('PAY-01 owner-only payment reads expose normalized status without a client secret', async () => {
  await withPayments(async ({ bookings, service }) => {
    const booking = bookings.hold({});
    const created = await service.createBookingPayment(request(booking));
    const read = await service.readPayment({ actorId: ownerId, paymentId: created.payment.id });
    assert.deepEqual(read, created.payment);
    assert.ok(!JSON.stringify(read).includes('secret'));
    assert.equal(await service.readPayment({ actorId: strangerId, paymentId: created.payment.id }), null);
    assert.equal(await service.readPayment({ actorId: ownerId, paymentId: 'not-an-object-id' }), null);
  });
});

test('PAY-01/02 the application placeholder booking source fails closed before any payment record or provider call', async () => {
  await withPayments(async ({ connection, stripe, buildWith }) => {
    const service = buildWith(new UnavailablePaymentBookingSource());
    const booking = { bookingKind: 'Hotel', bookingId: id() };
    const unavailable = apiError(503, /BOOKING_INTEGRATION_UNAVAILABLE/);
    await assert.rejects(service.readBookingPolicies({ actorId: ownerId, ...booking }), unavailable);
    await assert.rejects(service.acceptBookingPolicies({ actorId: ownerId, ...booking, accepted: true, policyFingerprint: 'any', requestKey: randomUUID() }), unavailable);
    await assert.rejects(service.createBookingPayment(request(booking)), unavailable);
    assert.equal(await count(connection, 'payments'), 0);
    assert.equal(await count(connection, 'paymentIntentAttempts'), 0);
    assert.equal(stripe.calls.create, 0);
  });
});

test('PAY-01 Idempotency-Key: the same actor, operation, key and input replays the same generation without a new provider create', async () => {
  await withPayments(async ({ connection, bookings, stripe, service }) => {
    const booking = bookings.hold({});
    const keyed = request(booking, { requestKey: 'create-key-1' });
    const first = await service.createBookingPayment(keyed);
    const createsAfterFirst = stripe.calls.create;
    const replay = await service.createBookingPayment({ ...keyed, correlationId: randomUUID() });
    assert.equal(replay.payment.id, first.payment.id);
    assert.equal(replay.payment.stripePaymentId, first.payment.stripePaymentId);
    assert.equal(stripe.calls.create, createsAfterFirst, 'the replay retrieves the recorded intent instead of creating');
    const record = await connection.collection('paymentRequestKeys').findOne({ requestKey: 'create-key-1' });
    assert.equal(String(record.actorId), ownerId);
    assert.equal(record.operation, 'CreatePayment');
    assert.match(record.requestFingerprint, /^[a-f0-9]{64}$/);
    assert.ok(record.completedAt instanceof Date);
    assert.equal(String(record.paymentId), first.payment.id);
    assert.ok(!JSON.stringify(await connection.collection('paymentRequestKeys').find({}).toArray()).includes('_secret_'), 'replay never stores the client secret');
  });
});

test('PAY-01 Idempotency-Key: reusing a key for different input is 409 and causes no effect', async () => {
  await withPayments(async ({ connection, bookings, stripe, service }) => {
    const first = bookings.hold({});
    const second = bookings.hold({});
    await service.createBookingPayment(request(first, { requestKey: 'shared-key' }));
    const createsBefore = stripe.calls.create;
    await assert.rejects(service.createBookingPayment(request(second, { requestKey: 'shared-key' })), apiError(409, /different request/));
    assert.equal(await count(connection, 'payments'), 1, 'no payment is opened for the conflicting request');
    assert.equal(stripe.calls.create, createsBefore);
    await assert.rejects(service.createBookingPayment(request(first, { requestKey: 'bad key with spaces' })), apiError(400, /Idempotency-Key/));
  });
});

test('PAY-01/02 Idempotency-Key scope: another actor or another operation may use the same key independently', async () => {
  await withPayments(async ({ connection, bookings, service }) => {
    const mine = bookings.hold({});
    const theirs = bookings.hold({ ownerId: strangerId });
    const created = await service.createBookingPayment(request(mine, { requestKey: 'same-key' }));
    const other = await service.createBookingPayment(request(theirs, { actorId: strangerId, requestKey: 'same-key' }));
    assert.notEqual(other.payment.id, created.payment.id, 'one user\'s key never resolves to another user\'s payment');
    await service.retryBookingPayment({ actorId: ownerId, paymentId: created.payment.id, requestKey: 'same-key', correlationId: randomUUID() });
    const records = await connection.collection('paymentRequestKeys').find({ requestKey: 'same-key' }).toArray();
    assert.deepEqual(records.map(record => `${record.operation}:${String(record.actorId) === ownerId ? 'owner' : 'stranger'}`).sort(), ['CreatePayment:owner', 'CreatePayment:stranger', 'RetryPayment:owner']);
  });
});

test('PAY-01 Idempotency-Key: concurrent identical requests create one record, one payment and one intent', async () => {
  await withPayments(async ({ connection, bookings, stripe, service }) => {
    const booking = bookings.hold({});
    const keyed = request(booking, { requestKey: 'concurrent-key' });
    const results = await Promise.all([service.createBookingPayment(keyed), service.createBookingPayment({ ...keyed }), service.createBookingPayment({ ...keyed })]);
    assert.equal(new Set(results.map(result => result.payment.id)).size, 1);
    assert.equal(new Set(results.map(result => result.payment.stripePaymentId)).size, 1);
    assert.equal(stripe.intents.size, 1);
    assert.equal(await count(connection, 'paymentRequestKeys'), 1);
  });
});

test('PAY-01 Idempotency-Key: an interrupted first execution is replayed under the same key without a second charge', async () => {
  await withPayments(async ({ connection, bookings, stripe, build }) => {
    const booking = bookings.hold({});
    const keyed = request(booking, { requestKey: 'interrupted-key' });
    stripe.faults.create.push('interrupt-after-create');
    await assert.rejects(build().createBookingPayment(keyed), /interruption/);
    assert.equal((await connection.collection('paymentRequestKeys').findOne({ requestKey: 'interrupted-key' })).completedAt, null);
    const recovered = await build().createBookingPayment({ ...keyed, correlationId: randomUUID() });
    assert.equal(recovered.payment.stripePaymentId, 'pi_test_1');
    assert.equal(stripe.intents.size, 1, 'no second provider intent');
    assert.ok((await connection.collection('paymentRequestKeys').findOne({ requestKey: 'interrupted-key' })).completedAt instanceof Date);
  });
});

test('PAY-01 interrupted retry stays bound to its generation before provider work', async () => {
  await withPayments(async ({ connection, bookings, stripe, build }) => {
    const booking = bookings.hold({});
    const created = await build().createBookingPayment(request(booking));
    const keyed = { actorId: ownerId, paymentId: created.payment.id, requestKey: 'interrupted-retry', correlationId: randomUUID() };
    const interrupted = build();
    interrupted.completeRequestKey = async () => { throw new Error('Interrupted retry before completion'); };
    await assert.rejects(interrupted.retryBookingPayment(keyed), /Interrupted retry before completion/);
    const bound = await connection.collection('paymentRequestKeys').findOne({ operation: 'RetryPayment', requestKey: keyed.requestKey });
    const attempt = await connection.collection('paymentIntentAttempts').findOne({ sequence: 1 });
    assert.equal(bound.completedAt, null);
    assert.equal(String(bound.paymentId), created.payment.id);
    assert.equal(String(bound.paymentIntentAttemptId), String(attempt._id));
    const replay = await build().retryBookingPayment(keyed);
    assert.equal(replay.payment.stripePaymentId, created.payment.stripePaymentId);
    assert.equal(stripe.calls.create, 1);
  });
});

test('PAY-01 Idempotency-Key: a replay never opens a new generation and still enforces the hold deadline', async () => {
  await withPayments(async ({ bookings, stripe, clock, service }) => {
    const booking = bookings.hold({});
    const keyed = request(booking, { requestKey: 'replay-key' });
    const created = await service.createBookingPayment(keyed);
    stripe.setStatus(created.payment.stripePaymentId, 'canceled', null);
    await assert.rejects(service.retryBookingPayment({ actorId: ownerId, paymentId: created.payment.id, requestKey: 'observe-cancellation', correlationId: randomUUID() }), apiError(409, /no longer usable/));
    const replaced = await service.retryBookingPayment({ actorId: ownerId, paymentId: created.payment.id, requestKey: 'retry-new-key', correlationId: randomUUID() });
    assert.equal(replaced.payment.stripePaymentId, 'pi_test_2');
    const intentsBefore = stripe.intents.size;
    await assert.rejects(service.createBookingPayment({ ...keyed }), apiError(409, /no longer usable/), 'the old key cannot be replayed into a new intent');
    assert.equal(stripe.intents.size, intentsBefore);
    clock.current = new Date((booking.holdExpiresAtEpochSeconds) * 1000);
    await assert.rejects(service.retryBookingPayment({ actorId: ownerId, paymentId: created.payment.id, requestKey: 'retry-new-key', correlationId: randomUUID() }), apiError(409, /expired/), 'a replay rechecks eligibility');
  });
});

test('PAY-02 Idempotency-Key on policy acceptance: replay returns the original acceptance; a different body under the key is 409', async () => {
  await withPayments(async ({ bookings, clock, service }) => {
    const booking = bookings.hold({ policyAcceptedAt: null });
    const accept = fingerprint => service.acceptBookingPolicies({ actorId: ownerId, bookingKind: booking.bookingKind, bookingId: booking.bookingId, accepted: true, policyFingerprint: fingerprint, requestKey: 'accept-key' });
    const first = await accept('policy-fp-1');
    clock.current = new Date((startEpochSeconds + 60) * 1000);
    assert.equal((await accept('policy-fp-1')).acceptedAt, first.acceptedAt);
    await assert.rejects(accept('another-fp'), apiError(409, /different request/));
  });
});

test('PAY-01/02 the paymentRequestKeys collection enforces actor/operation/key uniqueness and resolved-generation coherence in MongoDB', async () => {
  await withPayments(async ({ connection }) => {
    const keys = connection.collection('paymentRequestKeys');
    const record = { actorId: new mongoose.Types.ObjectId(), operation: 'CreatePayment', requestKey: 'raw-key', requestFingerprint: 'a'.repeat(64), paymentId: null, paymentIntentAttemptId: null, completedAt: null };
    await keys.insertOne({ ...record });
    await assert.rejects(keys.insertOne({ ...record, _id: new mongoose.Types.ObjectId() }), error => error.code === 11000, 'one record per actor, operation and key');
    await keys.insertOne({ ...record, _id: new mongoose.Types.ObjectId(), operation: 'RetryPayment' });
    await keys.insertOne({ ...record, _id: new mongoose.Types.ObjectId(), actorId: new mongoose.Types.ObjectId() });
    await keys.insertOne({ ...record, _id: new mongoose.Types.ObjectId(), requestKey: 'bound-incomplete', paymentId: new mongoose.Types.ObjectId(), paymentIntentAttemptId: new mongoose.Types.ObjectId() });
    for (const invalid of [{ operation: 'Refund' }, { requestFingerprint: 'short' }, { paymentIntentAttemptId: new mongoose.Types.ObjectId(), completedAt: new Date() }, { paymentId: new mongoose.Types.ObjectId() }, { clientSecret: 'pi_secret' }]) {
      await assert.rejects(keys.insertOne({ ...record, _id: new mongoose.Types.ObjectId(), requestKey: `k-${Math.random()}`, ...invalid }), error => error.code === 121, `rejects ${Object.keys(invalid).join()}`);
    }
  });
});

test('PAY-01 firstSubmittedAt is recorded before the first Stripe create and survives an interruption and later retries', async () => {
  await withPayments(async ({ connection, bookings, stripe, clock, build }) => {
    const booking = bookings.hold({});
    const submittedAt = new Date(clock.current.getTime());
    stripe.faults.create.push('interrupt-after-create');
    await assert.rejects(build().createBookingPayment(request(booking)), /interruption/);
    const interrupted = await connection.collection('pendingPaymentActions').findOne({ kind: 'CreateIntent' });
    assert.deepEqual(interrupted.firstSubmittedAt, submittedAt, 'recorded before Stripe received the request, despite the lost response');
    assert.equal(interrupted.state, 'Pending');
    clock.current = new Date(clock.current.getTime() + 45_000);
    await build().createBookingPayment(request(booking));
    const settled = await connection.collection('pendingPaymentActions').findOne({ kind: 'CreateIntent' });
    assert.deepEqual(settled.firstSubmittedAt, submittedAt, 'never replaced by later attempts');
    assert.equal(settled.state, 'Succeeded');
    assert.equal(stripe.intents.size, 1);

    const failing = bookings.hold({});
    const failingAt = new Date(clock.current.getTime());
    stripe.faults.create.push('recoverable', 'recoverable', 'recoverable');
    await assert.rejects(build().createBookingPayment(request(failing)), apiError(503, /PAYMENT_PROVIDER_UNAVAILABLE/));
    const payment = await connection.collection('payments').findOne({ bookingId: new mongoose.Types.ObjectId(failing.bookingId) });
    assert.deepEqual((await connection.collection('pendingPaymentActions').findOne({ paymentId: payment._id })).firstSubmittedAt, failingAt, 'conservatively set even when no response ever arrived');
  });
});

test('PAY-01 a stored provider key older than the safe retention window is never resent; the action is flagged for reconciliation', async () => {
  await withPayments(async ({ connection, bookings, stripe, clock, build }) => {
    const booking = bookings.hold({});
    stripe.faults.create.push('interrupt-after-create');
    await assert.rejects(build().createBookingPayment(request(booking)), /interruption/);
    // Simulate an unresolved create whose first submission is now 24 hours old (the hold itself is still valid here).
    await connection.collection('pendingPaymentActions').updateOne({ kind: 'CreateIntent' }, { $set: { firstSubmittedAt: new Date(clock.current.getTime() - 24 * 3_600_000) } });
    const createsBefore = stripe.calls.create;
    await assert.rejects(build().createBookingPayment(request(booking)), apiError(409, /PAYMENT_RECONCILIATION_REQUIRED/));
    assert.equal(stripe.calls.create, createsBefore, 'no resend with the old key and no new key');
    const action = await connection.collection('pendingPaymentActions').findOne({ kind: 'CreateIntent' });
    assert.equal(action.reconciliationRequired, true);
    assert.equal(action.lastErrorCode, 'provider_key_retention_elapsed');
    assert.equal(await connection.collection('paymentIntentAttempts').countDocuments(), 1, 'no new generation or key');
  });
});

test('PAY-01 a cached Stripe 500 leaves the payment for reconciliation: no retry loop, no new key or intent, a clear failure', async () => {
  await withPayments(async ({ connection, bookings, stripe, service }) => {
    const booking = bookings.hold({});
    stripe.faults.create.push('cached-500-after-create');
    await assert.rejects(service.createBookingPayment(request(booking)), apiError(409, /PAYMENT_RECONCILIATION_REQUIRED/));
    assert.equal(stripe.calls.create, 1, 'a cached 500 is not retried with the same key');
    const action = await connection.collection('pendingPaymentActions').findOne({ kind: 'CreateIntent' });
    assert.equal(action.state, 'Pending', 'the action stays visible');
    assert.equal(action.reconciliationRequired, true);
    assert.equal(action.lastErrorCode, 'provider_outcome_uncertain');
    assert.ok(action.firstSubmittedAt instanceof Date);

    await assert.rejects(service.createBookingPayment(request(booking)), apiError(409, /PAYMENT_RECONCILIATION_REQUIRED/), 'a new request is refused too');
    const payment = await connection.collection('payments').findOne({});
    await assert.rejects(service.retryBookingPayment({ actorId: ownerId, paymentId: String(payment._id), requestKey: randomUUID(), correlationId: randomUUID() }), apiError(409, /PAYMENT_RECONCILIATION_REQUIRED/));
    assert.equal(stripe.calls.create, 1, 'nothing is sent to Stripe while the outcome is uncertain');
    assert.equal(stripe.intents.size, 1, 'the intent Stripe may have created is not duplicated');
    assert.equal(await connection.collection('paymentIntentAttempts').countDocuments(), 1, 'no new generation or provider key');
  });
});

test('PAY-01 a cached 500 before any intent existed is handled the same way: Payments never guesses the outcome', async () => {
  await withPayments(async ({ connection, bookings, stripe, service }) => {
    const booking = bookings.hold({});
    stripe.faults.create.push('cached-500-before-create');
    await assert.rejects(service.createBookingPayment(request(booking)), apiError(409, /PAYMENT_RECONCILIATION_REQUIRED/));
    await assert.rejects(service.createBookingPayment(request(booking)), apiError(409, /PAYMENT_RECONCILIATION_REQUIRED/));
    assert.equal(stripe.calls.create, 1);
    assert.equal(stripe.intents.size, 0);
    assert.equal((await connection.collection('pendingPaymentActions').findOne({ kind: 'CreateIntent' })).reconciliationRequired, true);
  });
});

test('PAY-01 replaying an incomplete create key cannot replace its recorded generation', async () => {
  await withPayments(async ({ connection, bookings, stripe, build }) => {
    const booking = bookings.hold({});
    const keyed = request(booking, { requestKey: 'incomplete-after-link' });
    const interrupted = build();
    interrupted.completeRequestKey = async () => { throw new Error('Interrupted before request-key completion'); };
    await assert.rejects(interrupted.createBookingPayment(keyed), /Interrupted before request-key completion/);
    const original = await connection.collection('paymentIntentAttempts').findOne({ sequence: 1 });
    assert.equal(original.stripePaymentIntentId, 'pi_test_1');
    const incomplete = await connection.collection('paymentRequestKeys').findOne({ requestKey: keyed.requestKey });
    assert.equal(incomplete.completedAt, null);
    assert.equal(String(incomplete.paymentId), String(original.paymentId));
    assert.equal(String(incomplete.paymentIntentAttemptId), String(original._id));

    stripe.setStatus('pi_test_1', 'canceled', null);
    const cancellation = build();
    const recordIntent = cancellation.recordIntent.bind(cancellation);
    cancellation.recordIntent = async (plan, intent) => {
      await recordIntent(plan, intent);
      throw new Error('Interrupted after cancellation was recorded');
    };
    await assert.rejects(cancellation.retryBookingPayment({ actorId: ownerId, paymentId: String(original.paymentId), requestKey: 'record-cancellation', correlationId: randomUUID() }), /Interrupted after cancellation/);
    assert.equal((await connection.collection('paymentIntentAttempts').findOne({ sequence: 1 })).stripeStatus, 'canceled');

    await assert.rejects(build().createBookingPayment(keyed), apiError(409, /no longer usable/));
    assert.equal(await count(connection, 'paymentIntentAttempts'), 1);
    assert.equal(stripe.calls.create, 1);
  });
});

test('PAY-01 concurrent recoverable failure preserves an uncertain outcome and blocks resubmission', async () => {
  await withPayments(async ({ connection, bookings, stripe, build, buildOnce }) => {
    const booking = bookings.hold({});
    const create = stripe.createPaymentIntent.bind(stripe);
    let entered = 0;
    let firstEntered;
    const firstReady = new Promise(resolve => { firstEntered = resolve; });
    let bothEntered;
    const bothReady = new Promise(resolve => { bothEntered = resolve; });
    let releaseUncertain;
    const uncertainGate = new Promise(resolve => { releaseUncertain = resolve; });
    let releaseRecoverable;
    const recoverableGate = new Promise(resolve => { releaseRecoverable = resolve; });
    let mode = 'race';
    const providerKeys = [];
    stripe.createPaymentIntent = async command => {
      providerKeys.push(command.idempotencyKey);
      if (mode === 'allow') return create(command);
      entered += 1;
      if (entered === 2) bothEntered();
      if (entered === 1) {
        firstEntered();
        await uncertainGate;
        throw new StripeGatewayError(PROVIDER_OUTCOME_UNCERTAIN, false, 'Simulated uncertain outcome', null);
      }
      await recoverableGate;
      throw new StripeGatewayError('api_connection_error', true, 'Simulated transient failure', null);
    };
    const first = build().createBookingPayment(request(booking, { requestKey: 'race-uncertain' }));
    await firstReady;
    const second = buildOnce().createBookingPayment(request(booking, { requestKey: 'race-recoverable' }));
    const firstResult = first.catch(error => error);
    const secondResult = second.catch(error => error);
    await bothReady;
    assert.equal(new Set(providerKeys).size, 1);
    releaseUncertain();
    assert.ok(apiError(409, /PAYMENT_RECONCILIATION_REQUIRED/)(await firstResult));
    assert.equal((await connection.collection('pendingPaymentActions').findOne({ kind: 'CreateIntent' })).reconciliationRequired, true);
    releaseRecoverable();
    assert.ok(apiError(503, /PAYMENT_PROVIDER_UNAVAILABLE/)(await secondResult));
    const action = await connection.collection('pendingPaymentActions').findOne({ kind: 'CreateIntent' });
    assert.equal(action.reconciliationRequired, true);
    mode = 'allow';
    const before = providerKeys.length;
    await assert.rejects(build().createBookingPayment(request(booking, { requestKey: 'after-race' })), apiError(409, /PAYMENT_RECONCILIATION_REQUIRED/));
    assert.equal(providerKeys.length, before);
  });
});

test('PAY-01 an in-flight provider success cannot clear a concurrent uncertain outcome', async () => {
  await withPayments(async ({ connection, bookings, stripe, build }) => {
    const booking = bookings.hold({});
    const create = stripe.createPaymentIntent.bind(stripe);
    let entered = 0;
    let firstEntered;
    const firstReady = new Promise(resolve => { firstEntered = resolve; });
    let secondEntered;
    const secondReady = new Promise(resolve => { secondEntered = resolve; });
    let releaseUncertain;
    const uncertainGate = new Promise(resolve => { releaseUncertain = resolve; });
    let releaseSuccess;
    const successGate = new Promise(resolve => { releaseSuccess = resolve; });
    stripe.createPaymentIntent = async command => {
      entered += 1;
      if (entered === 1) {
        firstEntered();
        await uncertainGate;
        throw new StripeGatewayError(PROVIDER_OUTCOME_UNCERTAIN, false, 'Simulated uncertain outcome', null);
      }
      secondEntered();
      await successGate;
      return create(command);
    };
    const first = build().createBookingPayment(request(booking, { requestKey: 'uncertain-before-success' })).catch(error => error);
    await firstReady;
    const second = build().createBookingPayment(request(booking, { requestKey: 'success-after-uncertain' })).catch(error => error);
    await secondReady;
    releaseUncertain();
    assert.ok(apiError(409, /PAYMENT_RECONCILIATION_REQUIRED/)(await first));
    releaseSuccess();
    assert.ok(apiError(409, /PAYMENT_RECONCILIATION_REQUIRED/)(await second));
    const action = await connection.collection('pendingPaymentActions').findOne({ kind: 'CreateIntent' });
    assert.equal(action.reconciliationRequired, true);
    assert.equal(action.state, 'Pending');
    assert.equal((await connection.collection('paymentIntentAttempts').findOne({ sequence: 1 })).stripePaymentIntentId, 'pi_test_1', 'preserve the matching in-flight provider identity for reconciliation');
  });
});

test('PAY-01 expiry between preparation and submission prevents provider creation', async () => {
  await withPayments(async ({ bookings, stripe, clock, build }) => {
    const booking = bookings.hold({});
    const service = build();
    const prepare = service.prepareProviderSubmission.bind(service);
    service.prepareProviderSubmission = async plan => { await prepare(plan); clock.current = new Date(booking.holdExpiresAtEpochSeconds * 1000); };
    await assert.rejects(service.createBookingPayment(request(booking)), apiError(409, /expired/i));
    assert.equal(stripe.calls.create, 0);
  });
});

test('PAY-01 expiry during a recoverable provider failure prevents a later retry', async () => {
  await withPayments(async ({ connection, bookings, stripe, clock, build }) => {
    const booking = bookings.hold({});
    stripe.createPaymentIntent = async () => {
      stripe.calls.create += 1;
      clock.current = new Date(booking.holdExpiresAtEpochSeconds * 1000);
      throw new StripeGatewayError('api_connection_error', true, 'Lost response', null);
    };
    await assert.rejects(build().createBookingPayment(request(booking)), apiError(409, /expired/i));
    assert.equal(stripe.calls.create, 1);
    const action = await connection.collection('pendingPaymentActions').findOne({});
    assert.ok(action.firstSubmittedAt instanceof Date);
    assert.equal(action.reconciliationRequired, true);
  });
});

test('PAY-01 late provider success retains intent identity without returning a client secret', async () => {
  await withPayments(async ({ connection, bookings, stripe, clock, build }) => {
    const booking = bookings.hold({});
    const create = stripe.createPaymentIntent.bind(stripe);
    let entered;
    const ready = new Promise(resolve => { entered = resolve; });
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    stripe.createPaymentIntent = async command => {
      const intent = await create(command);
      entered();
      await gate;
      return intent;
    };
    const pending = build().createBookingPayment(request(booking));
    await ready;
    clock.current = new Date(booking.holdExpiresAtEpochSeconds * 1000);
    release();
    await assert.rejects(pending, apiError(409, /expired/i));
    assert.equal((await connection.collection('paymentIntentAttempts').findOne({})).stripePaymentIntentId, 'pi_test_1');
    assert.equal(stripe.intents.size, 1);
  });
});

test('PAY-01 provider amount mismatch is durably flagged and blocks later submissions', async () => {
  await withPayments(async ({ connection, bookings, stripe, build }) => {
    const booking = bookings.hold({});
    const create = stripe.createPaymentIntent.bind(stripe);
    stripe.createPaymentIntent = async command => ({ ...await create(command), amountUsdMinor: command.amountUsdMinor + 1 });
    await assert.rejects(build().createBookingPayment(request(booking)), apiError(502, /PAYMENT_PROVIDER_MISMATCH/));
    assert.equal((await connection.collection('pendingPaymentActions').findOne({})).reconciliationRequired, true);
    await assert.rejects(build().createBookingPayment(request(booking)), apiError(409, /PAYMENT_RECONCILIATION_REQUIRED/));
    assert.equal(stripe.calls.create, 1);
  });
});

test('PAY-01 a submission already past its reconciliation check cannot clear a later flag', async () => {
  await withPayments(async ({ connection, bookings, stripe, build }) => {
    const booking = bookings.hold({});
    const service = build();
    const prepare = service.prepareProviderSubmission.bind(service);
    let entered;
    const ready = new Promise(resolve => { entered = resolve; });
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    service.prepareProviderSubmission = async plan => { await prepare(plan); entered(); await gate; };
    const pending = service.createBookingPayment(request(booking)).catch(error => error);
    await ready;
    await connection.collection('pendingPaymentActions').updateOne({}, { $set: { reconciliationRequired: true, lastErrorCode: 'provider_outcome_uncertain' } });
    release();
    assert.ok(apiError(409, /PAYMENT_RECONCILIATION_REQUIRED/)(await pending));
    assert.equal(stripe.calls.create, 1, 'a check cannot cancel a call that passed it');
    assert.equal((await connection.collection('pendingPaymentActions').findOne({})).reconciliationRequired, true);
    assert.equal((await connection.collection('paymentIntentAttempts').findOne({})).stripePaymentIntentId, 'pi_test_1');
  });
});

test('PAY-01 mismatch remains flagged against concurrent provider success and failure', async () => {
  await withPayments(async ({ connection, bookings, stripe, build, buildOnce }) => {
    const create = stripe.createPaymentIntent.bind(stripe);
    for (const outcome of ['success', 'failure']) {
      const booking = bookings.hold({});
      let entered = 0;
      let firstEntered;
      const firstReady = new Promise(resolve => { firstEntered = resolve; });
      let secondEntered;
      const secondReady = new Promise(resolve => { secondEntered = resolve; });
      let releaseMismatch;
      const mismatchGate = new Promise(resolve => { releaseMismatch = resolve; });
      let releaseOther;
      const otherGate = new Promise(resolve => { releaseOther = resolve; });
      stripe.createPaymentIntent = async command => {
        entered += 1;
        if (entered === 1) {
          firstEntered();
          await mismatchGate;
          const intent = await create(command);
          return outcome === 'success' ? { ...intent, currency: 'EUR' } : { ...intent, amountUsdMinor: intent.amountUsdMinor + 1 };
        }
        secondEntered();
        await otherGate;
        if (outcome === 'failure') throw new StripeGatewayError('api_connection_error', true, 'Simulated lost response', null);
        return create(command);
      };
      const first = build().createBookingPayment(request(booking)).catch(error => error);
      await firstReady;
      const second = buildOnce().createBookingPayment(request(booking)).catch(error => error);
      await secondReady;
      releaseMismatch();
      assert.ok(apiError(502, /PAYMENT_PROVIDER_MISMATCH/)(await first));
      releaseOther();
      const result = await second;
      assert.ok(outcome === 'success' ? apiError(409, /PAYMENT_RECONCILIATION_REQUIRED/)(result) : apiError(503, /PAYMENT_PROVIDER_UNAVAILABLE/)(result));
      const payment = await connection.collection('payments').findOne({ bookingId: new mongoose.Types.ObjectId(booking.bookingId) });
      const action = await connection.collection('pendingPaymentActions').findOne({ paymentId: payment._id });
      assert.equal(action.reconciliationRequired, true);
      assert.equal(action.state, 'Pending');
      const before = entered;
      await assert.rejects(build().createBookingPayment(request(booking)), apiError(409, /PAYMENT_RECONCILIATION_REQUIRED/));
      assert.equal(entered, before);
    }
  });
});

test('PAY-01 a final timeout after expiry remains visible for reconciliation', async () => {
  await withPayments(async ({ connection, bookings, stripe, clock, buildOnce }) => {
    const booking = bookings.hold({});
    stripe.createPaymentIntent = async () => {
      stripe.calls.create += 1;
      clock.current = new Date(booking.holdExpiresAtEpochSeconds * 1000);
      throw new StripeGatewayError('api_timeout', true, 'Simulated lost response', null);
    };
    await assert.rejects(buildOnce().createBookingPayment(request(booking)), apiError(409, /expired/i));
    const action = await connection.collection('pendingPaymentActions').findOne({});
    assert.equal(action.reconciliationRequired, true);
    assert.equal(action.lastErrorCode, 'api_timeout');
    assert.equal(stripe.calls.create, 1);
  });
});

test('PAY-01 mismatch on a linked intent flags a previously successful create action', async () => {
  await withPayments(async ({ connection, bookings, stripe, build }) => {
    const booking = bookings.hold({});
    const created = await build().createBookingPayment(request(booking));
    const retrieve = stripe.retrievePaymentIntent.bind(stripe);
    stripe.retrievePaymentIntent = async intentId => ({ ...await retrieve(intentId), currency: 'EUR' });
    await assert.rejects(build().retryBookingPayment({ actorId: ownerId, paymentId: created.payment.id, requestKey: 'linked-mismatch', correlationId: randomUUID() }), apiError(502, /PAYMENT_PROVIDER_MISMATCH/));
    const action = await connection.collection('pendingPaymentActions').findOne({});
    assert.equal(action.state, 'Pending');
    assert.equal(action.reconciliationRequired, true);
    assert.equal(stripe.calls.create, 1);
  });
});
