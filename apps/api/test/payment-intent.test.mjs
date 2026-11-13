import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import mongoose from 'mongoose';
import { paymentDefinitions, paymentCollectionRules } from '../dist/modules/payments/persistence/payments.schemas.js';
import { PaymentsService } from '../dist/modules/payments/payments.service.js';
import { UnavailablePaymentBookingSource } from '../dist/modules/payments/unavailable-booking-source.js';
import { StripeGatewayError } from '../dist/modules/payments/stripe-gateway.js';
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
    const buildWith = source => new PaymentsService(connection, connection.model('Payment'), connection.model('PaymentIntentAttempt'), connection.model('PendingPaymentAction'), source, stripe, clock, retryPolicy);
    const build = () => buildWith(bookings);
    await run({ connection, bookings, stripe, clock, service: build(), build, buildWith });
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
    const accept = overrides => service.acceptBookingPolicies({ actorId: ownerId, bookingKind: booking.bookingKind, bookingId: booking.bookingId, accepted: true, policyFingerprint: 'policy-fp-1', ...overrides });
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
    await assert.rejects(service.acceptBookingPolicies({ actorId: ownerId, bookingKind: late.bookingKind, bookingId: late.bookingId, accepted: true, policyFingerprint: 'policy-fp-1' }),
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
    assert.equal(action.reconciliationRequired, true);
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
    await assert.rejects(service.acceptBookingPolicies({ actorId: ownerId, ...booking, accepted: true, policyFingerprint: 'any' }), unavailable);
    await assert.rejects(service.createBookingPayment(request(booking)), unavailable);
    assert.equal(await count(connection, 'payments'), 0);
    assert.equal(await count(connection, 'paymentIntentAttempts'), 0);
    assert.equal(stripe.calls.create, 0);
  });
});
