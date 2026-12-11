import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { getConnectionToken, MongooseModule } from '@nestjs/mongoose';
import mongoose from 'mongoose';
import { configureApplication, createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { AccountsModule } from '../dist/modules/accounts/accounts.module.js';
import { PaymentsController } from '../dist/modules/payments/payments.controller.js';
import { PAYMENT_CLOCK, PaymentsService } from '../dist/modules/payments/payments.service.js';
import { PaymentSettlementService } from '../dist/modules/payments/settlement.service.js';
import { PAYMENT_WEBHOOK_SECRET, PaymentWebhookController, RefundsController } from '../dist/modules/payments/settlement.controller.js';
import { PAYMENT_BOOKING_SOURCE } from '../dist/modules/payments/payment-booking-source.js';
import { PAYMENT_NOTIFICATION_WRITER } from '../dist/modules/payments/payment-notifications.js';
import { PAYMENT_PROVIDER_RETRY_POLICY } from '../dist/modules/payments/provider-retry.js';
import { STRIPE_PAYMENT_GATEWAY } from '../dist/modules/payments/stripe-gateway.js';
import { StripeRestGateway } from '../dist/modules/payments/stripe-rest.gateway.js';
import { paymentDefinitions } from '../dist/modules/payments/persistence/payments.schemas.js';
import { startTestDatabase, testEnvironment } from './helpers.mjs';
import { createStandInBookings } from './payment-stand-ins.mjs';

/*
 * PAY-SETTLE HTTP scenarios on isolated MongoDB 8.0.38 with a LOCAL fake Stripe HTTP server, fake keys and
 * the TEST-ONLY Flights/Hotels and notification stand-ins. No shared database, real key or real network.
 */
const origin = 'http://localhost:3000';
const webhookSecret = 'whsec_fakeSecret01';
const fakeSecretKey = 'sk_test_fakeKey01';
const json = { 'Content-Type': 'application/json' };
const randomId = () => new mongoose.Types.ObjectId().toHexString();
const sign = (body, timestamp) => `t=${timestamp},v1=${createHmac('sha256', webhookSecret).update(`${timestamp}.`).update(body).digest('hex')}`;
const stripeEvent = (id, type, objectId, createdEpochSeconds) => JSON.stringify({
  id, object: 'event', type, created: createdEpochSeconds, livemode: false,
  data: { object: { id: objectId, object: objectId.startsWith('pi_') ? 'payment_intent' : 'refund', status: 'succeeded', amount: 1 } },
});

/** Local fake of Stripe PaymentIntents and Refunds with idempotency keys; `intents`/`refunds` are inspectable. */
async function startFakeStripe() {
  const intents = new Map(); const intentByKey = new Map(); const refunds = new Map(); const refundByKey = new Map(); const requests = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      requests.push({ method: req.method, url: req.url, headers: req.headers, body });
      const send = (status, payload) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(payload)); };
      if (req.headers.authorization !== `Bearer ${fakeSecretKey}`) return send(401, { error: { type: 'invalid_request_error', code: 'api_key_invalid' } });
      const form = new URLSearchParams(body);
      if (req.method === 'POST' && req.url === '/v1/payment_intents') {
        let intentId = intentByKey.get(req.headers['idempotency-key']);
        if (!intentId) {
          intentId = `pi_fake_${intents.size + 1}`;
          intentByKey.set(req.headers['idempotency-key'], intentId);
          intents.set(intentId, { id: intentId, object: 'payment_intent', status: 'requires_payment_method', amount: Number(form.get('amount')), currency: 'egp', client_secret: `${intentId}_secret_fake`, last_payment_error: null, metadata: { paymentIntentAttemptId: form.get('metadata[paymentIntentAttemptId]') } });
        }
        return send(200, intents.get(intentId));
      }
      if (req.method === 'POST' && req.url === '/v1/refunds') {
        let refundId = refundByKey.get(req.headers['idempotency-key']);
        if (!refundId) {
          refundId = `re_fake_${refunds.size + 1}`;
          refundByKey.set(req.headers['idempotency-key'], refundId);
          refunds.set(refundId, { id: refundId, object: 'refund', status: 'succeeded', amount: Number(form.get('amount')), currency: 'egp', payment_intent: form.get('payment_intent'), metadata: { refundId: form.get('metadata[refundId]') }, failure_reason: null });
        }
        return send(200, refunds.get(refundId));
      }
      const intent = req.method === 'GET' ? /^\/v1\/payment_intents\/(pi_[A-Za-z0-9_]+)$/.exec(req.url) : null;
      if (intent) return intents.has(intent[1]) ? send(200, intents.get(intent[1])) : send(404, { error: { type: 'invalid_request_error', code: 'resource_missing' } });
      const refund = req.method === 'GET' ? /^\/v1\/refunds\/(re_[A-Za-z0-9_]+)$/.exec(req.url) : null;
      if (refund) return refunds.has(refund[1]) ? send(200, refunds.get(refund[1])) : send(404, { error: { type: 'invalid_request_error', code: 'resource_missing' } });
      return send(404, { error: { type: 'invalid_request_error', code: 'unknown_route' } });
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, intents, refunds, requests, close: () => new Promise(resolve => server.close(resolve)) };
}

/** The webhook acknowledges after the durable insert; wait (bounded) until background processing finished. */
async function processed(connection, stripeEventId) {
  for (let waited = 0; waited < 10_000; waited += 50) {
    const receipt = await connection.collection('stripeEventReceipts').findOne({ stripeEventId });
    if (receipt && !['Received', 'Processing'].includes(receipt.state)) return receipt;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error(`receipt ${stripeEventId} was not processed within 10 s`);
}

function client(base) {
  const cookieOf = response => response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  /** `options.origin`: Origin header to send, or null to omit it. */
  const call = (method, path, options) => fetch(`${base}${path}`, {
    method, headers: { ...json, ...(options.origin !== null ? { Origin: options.origin } : {}), ...(options.cookie ? { Cookie: options.cookie } : {}), ...(options.key ? { 'Idempotency-Key': options.key } : {}) },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  const webhook = (body, signature) => fetch(`${base}/api/payments/webhook`, { method: 'POST', headers: { ...json, ...(signature === null ? {} : { 'Stripe-Signature': signature }) }, body });
  const signIn = async email => {
    assert.equal((await call('POST', '/api/auth/register', { body: { name: email.split('@')[0], email, password: 'travel12345', consent: true }, origin })).status, 201);
    const login = await call('POST', '/api/auth/login', { body: { email, password: 'travel12345' }, origin });
    return { id: (await login.json()).id, cookie: cookieOf(login) };
  };
  return { call, webhook, signIn };
}

test('PAY-01/03 real application: signed webhook, durable receipt, refund route auth and Swagger, with fail-closed integrations', async () => {
  const database = await startTestDatabase();
  const app = await createApplication(readConfig({ ...testEnvironment(database), STRIPE_WEBHOOK_SECRET: webhookSecret }));
  try {
    await app.listen(0, '127.0.0.1');
    const connection = app.get(getConnectionToken());
    for (const model of Object.values(connection.models)) await model.createIndexes();
    const { call, webhook, signIn } = client(await app.getUrl());
    const now = Math.floor(Date.now() / 1000);
    const body = stripeEvent('evt_real_1', 'payment_intent.succeeded', 'pi_unknown_1', now);

    assert.equal((await webhook(body, null)).status, 400, 'a missing signature is rejected');
    assert.equal((await webhook(body, `t=${now},v1=${'a'.repeat(64)}`)).status, 400, 'a wrong signature is rejected');
    assert.equal((await webhook(body, sign(body, now - 301))).status, 400, 'a stale signature is rejected');
    assert.equal(await connection.collection('stripeEventReceipts').countDocuments(), 0, 'nothing unauthenticated is stored');
    const malformed = await webhook('{"id":"not-an-event"}', sign('{"id":"not-an-event"}', now));
    assert.equal(malformed.status, 400);
    assert.equal((await malformed.json()).code, 'STRIPE_EVENT_INVALID');

    const accepted = await webhook(body, sign(body, now));
    await processed(connection, 'evt_real_1');
    assert.equal(accepted.status, 200);
    const acceptedBody = await accepted.json();
    assert.deepEqual(acceptedBody, { received: true }, 'the acknowledgement echoes no event or internal data');
    const receipt = await connection.collection('stripeEventReceipts').findOne({ stripeEventId: 'evt_real_1' });
    assert.equal(receipt.state, 'Failed', 'without a Stripe key the outcome cannot be verified, so nothing is applied');
    assert.equal(receipt.lastErrorCode, 'PAYMENT_PROVIDER_NOT_CONFIGURED');
    assert.ok(receipt.nextAttemptAt instanceof Date, 'the durable receipt stays retryable');
    assert.equal((await webhook(body, sign(body, now))).status, 200, 'a duplicate delivery is acknowledged');
    await processed(connection, 'evt_real_1');
    assert.equal(await connection.collection('stripeEventReceipts').countDocuments(), 1);

    const traveller = await signIn('refund-reader@example.com');
    const disabled = await call('POST', '/api/flight-bookings/' + randomId() + '/modifications', { cookie: traveller.cookie, origin, key: randomUUID(),
      body: { segmentIndex: 0, replacementFlightId: randomId(), quoteFingerprint: 'a'.repeat(64) } });
    const disabledRead = await call('GET', '/api/flight-bookings/' + randomId() + '/modifications', { cookie: traveller.cookie, origin });
    assert.equal(disabledRead.status, 404, 'disabled availability must not disclose an unknown booking');
    assert.equal(disabled.status, 503);
    assert.equal((await disabled.json()).code, 'MODIFICATION_SETTLEMENT_UNAVAILABLE');
    assert.equal(await connection.collection('flightModifications').countDocuments(), 0);

    const anonymous = await call('GET', `/api/refunds/${randomId()}`, { origin: null });
    assert.equal(anonymous.status, 401);
    assert.equal((await call('GET', '/api/refunds/not-an-id', { cookie: traveller.cookie, origin: null })).status, 400);
    assert.equal((await call('GET', `/api/refunds/${randomId()}`, { cookie: traveller.cookie, origin: null })).status, 404);

    const openapi = await (await call('GET', '/api/openapi.json', { origin: null })).json();
    const webhookDoc = openapi.paths['/api/payments/webhook'].post;
    assert.ok(webhookDoc.parameters.some(parameter => parameter.name === 'Stripe-Signature' && parameter.required && parameter.description));
    assert.ok(webhookDoc.responses['200'] && webhookDoc.responses['400'] && webhookDoc.responses['503']);
    assert.ok(openapi.paths['/api/refunds/{id}'].get.responses['200']);
    assert.ok(openapi.components.schemas.RefundDto.properties.status.enum.includes('Refunded'));
    assert.ok(!JSON.stringify(openapi).includes(webhookSecret));
    // The owning API catalog, the DTOs and Swagger agree on the PAY-SETTLE response shapes.
    const catalog = JSON.parse(readFileSync(fileURLToPath(new URL('../../../docs/api/foundation-contracts.json', import.meta.url)), 'utf8'));
    for (const [catalogShape, swaggerShape] of [['Refund', 'RefundDto'], ['WebhookAccepted', 'WebhookAcceptedDto']]) {
      const contract = catalog.$defs[catalogShape];
      const generated = openapi.components.schemas[swaggerShape];
      assert.deepEqual(Object.keys(generated.properties).sort(), Object.keys(contract.properties).sort(), `${swaggerShape} fields match catalog ${catalogShape}`);
      assert.deepEqual([...(generated.required ?? [])].sort(), [...contract.required].sort(), `${swaggerShape} required fields match catalog ${catalogShape}`);
    }
    const webhookContract = catalog.operations.find(operation => operation.id === 'POST /api/payments/webhook');
    for (const code of ['STRIPE_SIGNATURE_INVALID', 'STRIPE_EVENT_INVALID', 'STRIPE_WEBHOOK_UNAVAILABLE']) assert.ok(webhookContract.errors.some(error => error.code === code), `catalog lists ${code}`);
  } finally {
    await app.close();
    await database.server.stop();
  }
});

test('PAY-01/03/GEN-11 HTTP settlement: signed success confirms once, late success refunds once, refunds are recipient-only', async () => {
  const database = await startTestDatabase();
  const stripe = await startFakeStripe();
  const config = readConfig({ ...testEnvironment(database), STRIPE_WEBHOOK_SECRET: webhookSecret });
  const clock = { now: () => new Date() };
  const bookings = createStandInBookings(clock, null);
  const notifications = [];
  const notificationWriter = { async append(request, scope) { assert.ok(scope); notifications.push(request); return String(notifications.length); } };
  const accounts = AccountsModule.register(config);
  class TestSettlementModule {}
  Module({
    imports: [MongooseModule.forFeature(paymentDefinitions), accounts],
    controllers: [PaymentsController, PaymentWebhookController, RefundsController],
    providers: [
      PaymentsService, PaymentSettlementService,
      { provide: PAYMENT_BOOKING_SOURCE, useValue: bookings },
      { provide: PAYMENT_NOTIFICATION_WRITER, useValue: notificationWriter },
      { provide: STRIPE_PAYMENT_GATEWAY, useValue: new StripeRestGateway({ secretKey: fakeSecretKey, baseUrl: stripe.url, timeoutMilliseconds: 2_000 }) },
      { provide: PAYMENT_WEBHOOK_SECRET, useValue: webhookSecret },
      { provide: PAYMENT_CLOCK, useValue: clock },
      { provide: PAYMENT_PROVIDER_RETRY_POLICY, useValue: { maxAttempts: 3, delayMilliseconds: 1, maxDelayMilliseconds: 2_000 } },
    ],
  })(TestSettlementModule);
  class TestRootModule {}
  Module({ imports: [MongooseModule.forRoot(database.uri, { dbName: database.databaseName, autoIndex: false, autoCreate: false }), accounts, TestSettlementModule] })(TestRootModule);
  const app = await NestFactory.create(TestRootModule, { logger: ['error'], abortOnError: false, rawBody: true, bodyParser: false });
  configureApplication(app, config);
  try {
    await app.listen(0, '127.0.0.1');
    const connection = app.get(getConnectionToken());
    for (const model of Object.values(connection.models)) await model.createIndexes();
    const { call, webhook, signIn } = client(await app.getUrl());
    const owner = await signIn('payer@example.com');
    const stranger = await signIn('other@example.com');
    const pay = async overrides => {
      const hold = bookings.hold({ ownerId: owner.id, ...overrides });
      const created = await call('POST', '/api/payments', { cookie: owner.cookie, key: `pay-${hold.bookingId}`, body: { bookingKind: hold.bookingKind, bookingId: hold.bookingId }, origin });
      assert.equal(created.status, 201);
      return { hold, payment: (await created.json()).payment };
    };
    const deliver = async (eventId, type, objectId, createdEpochSeconds) => {
      const body = stripeEvent(eventId, type, objectId, createdEpochSeconds);
      const response = await webhook(body, sign(body, Math.floor(Date.now() / 1000)));
      if (response.status === 200) await processed(connection, eventId);
      return response;
    };

    const timely = await pay({ bookingKind: 'Flight' });
    stripe.intents.get(timely.payment.stripePaymentId).status = 'succeeded';
    const forged = stripeEvent('evt_forged', 'payment_intent.succeeded', timely.payment.stripePaymentId, Math.floor(Date.now() / 1000));
    assert.equal((await webhook(forged, sign(forged.replace('evt_forged', 'evt_other'), Math.floor(Date.now() / 1000)))).status, 400, 'a signature over different bytes is rejected');
    assert.equal(bookings.calls.confirm.length, 0);
    const settled = await deliver('evt_timely', 'payment_intent.succeeded', timely.payment.stripePaymentId, Math.floor(Date.now() / 1000));
    assert.equal(settled.status, 200);
    assert.equal(bookings.facts.get(`Flight:${timely.hold.bookingId}`).status, 'Confirmed');
    assert.equal((await deliver('evt_timely', 'payment_intent.succeeded', timely.payment.stripePaymentId, Math.floor(Date.now() / 1000))).status, 200);
    assert.equal(bookings.calls.confirm.length, 1, 'a duplicate webhook confirms nothing twice');
    const paymentRead = await (await call('GET', `/api/payments/${timely.payment.id}`, { cookie: owner.cookie, origin: null })).json();
    assert.equal(paymentRead.status, 'Succeeded');

    const late = await pay({ bookingKind: 'Hotel', totalMinor: 61_000 });
    stripe.intents.get(late.payment.stripePaymentId).status = 'succeeded';
    await deliver('evt_late', 'payment_intent.succeeded', late.payment.stripePaymentId, late.hold.holdExpiresAtEpochSeconds + 1);
    await deliver('evt_late_again', 'payment_intent.succeeded', late.payment.stripePaymentId, late.hold.holdExpiresAtEpochSeconds + 2);
    assert.equal(bookings.facts.get(`Hotel:${late.hold.bookingId}`).status, 'PendingPayment', 'a late charge never confirms');
    assert.equal(stripe.refunds.size, 1, 'one Stripe refund for the late charge');
    const refundDoc = await connection.collection('refunds').findOne({ paymentId: new mongoose.Types.ObjectId(late.payment.id) });
    assert.equal(refundDoc.amountMinor, 61_000);
    const refundResponse = await call('GET', `/api/refunds/${refundDoc._id}`, { cookie: owner.cookie, origin: null });
    assert.equal(refundResponse.status, 200);
    const refund = await refundResponse.json();
    assert.deepEqual({ ...refund, updatedAt: undefined }, { id: String(refundDoc._id), bookingKind: 'Hotel', bookingId: late.hold.bookingId, amountMinor: 61_000, currency: 'EGP', status: 'Refunded', updatedAt: undefined });
    assert.match(refund.updatedAt, /Z$/);
    assert.equal((await call('GET', `/api/refunds/${refundDoc._id}`, { cookie: stranger.cookie, origin: null })).status, 404, 'another user cannot read the refund');
    assert.equal(notifications.length, 1);
    assert.equal(notifications[0].recipientId, owner.id);
    assert.equal(notifications[0].message.status, 'Refunded');

    const refundEvent = await deliver('evt_refund_update', 'refund.updated', 're_fake_1', Math.floor(Date.now() / 1000));
    assert.equal(refundEvent.status, 200);
    assert.equal(notifications.length, 1, 'a refund event re-verifying the same state adds no notification');
    for (const collection of ['payments', 'paymentIntentAttempts', 'refunds', 'stripeEventReceipts', 'pendingPaymentActions']) {
      assert.ok(!JSON.stringify(await connection.collection(collection).find({}).toArray()).includes('_secret_'), `${collection} stores no client secret`);
    }
  } finally {
    await app.close();
    await stripe.close();
    await database.server.stop();
  }
});


for (const activation of ['isolated acceptance', 'deployment activation']) {
test(`FLT-27 ${activation}: signed original and additional captures, cheaper replacement refund, equal fare, ownership and replay`, async () => {
  const database = await startTestDatabase();
  const stripe = await startFakeStripe();
  const activationEnvironment = activation === 'isolated acceptance'
    ? { FLT27_ISOLATED_ACCEPTANCE_ENABLED: 'true' }
    : { NODE_ENV: 'development', API_PORT: '4000', DATABASE_NAME: database.databaseName.replace('giu_airbnb_test_', 'aero_eval_egp_'), FLT27_ENABLED: 'true', STRIPE_SECRET_KEY: fakeSecretKey };
  const config = readConfig({ ...testEnvironment(database), ...activationEnvironment, STRIPE_WEBHOOK_SECRET: webhookSecret });
  const evaluationEnv = { AERO_EVALUATION_DATE: '2026-12-11', AERO_EVALUATION_GENERATION: '1' };
  if (activation === 'deployment activation') {
    const { readEvaluationIdentity, initializeEvaluationIdentity } = await import('../dist/setup/evaluation/identity.js');
    const connection = await mongoose.createConnection(database.uri, { dbName: config.database.name, autoIndex: false, autoCreate: false }).asPromise();
    try { await initializeEvaluationIdentity(connection, readEvaluationIdentity(config.database.name, evaluationEnv)); }
    finally { await connection.close(); }
  }
  const app = await createApplication(config, evaluationEnv);
  try {
    const { setupCollections } = await import('../dist/setup/model-registry.js');
    const { AccountsService } = await import('../dist/modules/accounts/accounts.service.js');
    const connection = app.get(getConnectionToken());
    await setupCollections(connection);
    // Real application services, with the unconfigured provider object replaced
    // ONLY in this test by the existing loopback Stripe REST simulator.
    const gateway = app.get(STRIPE_PAYMENT_GATEWAY);
    const fake = new StripeRestGateway({ secretKey: fakeSecretKey, baseUrl: stripe.url, timeoutMilliseconds: 2000 });
    for (const method of ['createPaymentIntent', 'retrievePaymentIntent', 'cancelPaymentIntent', 'createRefund', 'retrieveRefund']) gateway[method] = fake[method].bind(fake);
    await app.listen(0, '127.0.0.1');
    const { call, webhook, signIn } = client(await app.getUrl());
    const owner = await signIn('flt27-owner@example.com');
    const stranger = await signIn('flt27-other@example.com');
    const password = 'AdminPassword123';
    await app.get(AccountsService).seedAdministrator('flt27-admin@example.com', password);
    const login = async (email, password) => {
      const response = await call('POST', '/api/auth/login', { origin, body: { email, password } });
      assert.equal(response.status, 200, await response.clone().text());
      return response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
    };
    const admin = await login('flt27-admin@example.com', password);
    async function request(method, path, cookie, body, expected = 200, key = undefined) {
      const response = await call(method, '/api' + path, { origin, cookie, body, key });
      const text = await response.text();
      assert.equal(response.status, expected, method + ' ' + path + ' ' + text);
      return text ? JSON.parse(text) : null;
    }
    await connection.collection('airports').insertMany([
      { _id: 'CAI', name: 'Cairo International', cityId: 'CAIRO', countryCode: 'EG', timeZone: 'Africa/Cairo' },
      { _id: 'LHR', name: 'London Heathrow', cityId: 'LONDON', countryCode: 'GB', timeZone: 'Europe/London' },
    ]);
    const airline = await request('POST', '/airlines', admin, { name: 'Modification Air', code: 'MA' }, 201, randomUUID());
    const staff = await signIn('flt27-moderator@example.com');
    await connection.collection('users').updateOne({ _id: new mongoose.Types.ObjectId(staff.id) }, { $set: {
      role: 'AirlineModerator', moderatorAssignment: { kind: 'Airline', providerId: new mongoose.Types.ObjectId(airline.id) }, registrationConsent: null,
    } });
    const mod = await login('flt27-moderator@example.com', 'travel12345');
    await request('PUT', '/airlines/' + airline.id + '/baggage-policy', mod, { extraBagUnitPriceMinor: 3000, maxExtraBagCount: 2 });
    await request('PUT', '/airlines/' + airline.id + '/cancellation-policy', mod, { tiers: [{ daysBefore: 7, refundPercentage: 100 }] });
    async function flight(number, days, fare, inbound = false) {
      const date = new Date(Date.now() + days * 86400000).toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });
      const row = await request('POST', '/flights', mod, { flightNumber: number, departureAirportCode: inbound ? 'LHR' : 'CAI', arrivalAirportCode: inbound ? 'CAI' : 'LHR',
        departureLocal: { date, time: '10:00' }, arrivalLocal: { date, time: inbound ? '18:30' : '14:30' } }, 201, randomUUID());
      await request('POST', '/flights/' + row.id + '/cabins', mod, { cabinClass: 'Economy', capacity: 4, fareMinor: fare, freeBagCount: 1, maxBagWeightKg: 23 }, 201, randomUUID());
      return row.id;
    }
    const original = await flight('MA101', 60, 20000), higher = await flight('MA102', 61, 25000), lower = await flight('MA103', 62, 19000), equal = await flight('MA104', 63, 19000);
    const selection = { segments: [{ flightId: original, cabinClass: 'Economy' }], passengers: [
      { fullName: 'Ada Adult', birthDate: '1990-05-01', documentNumber: 'P1234567', extraBags: 0, bagWeightKg: 0 },
    ] };
    const preview = await request('POST', '/flight-bookings', owner.cookie, selection);
    const held = await request('POST', '/flight-bookings/hold', owner.cookie, { selection, expectedPreviewFingerprint: preview.fingerprint }, 201, randomUUID());
    const bookingId = held.summary.id, path = '/flight-bookings/' + bookingId;
    const policy = await request('GET', '/bookings/Flight/' + bookingId + '/policies', owner.cookie);
    await request('POST', '/bookings/Flight/' + bookingId + '/accept-policies', owner.cookie, { accepted: true, policyFingerprint: policy.policyFingerprint }, 200, randomUUID());
    const initial = await request('POST', '/payments', owner.cookie, { bookingKind: 'Flight', bookingId }, 201, randomUUID());
    async function capture(setup, eventId) {
      stripe.intents.get(setup.payment.stripePaymentId).status = 'succeeded';
      const now = Math.floor(Date.now()/1000), body = stripeEvent(eventId, 'payment_intent.succeeded', setup.payment.stripePaymentId, now);
      assert.equal((await webhook(body, sign(body, now))).status, 200);
      const receipt = await processed(connection, eventId);
      assert.equal(receipt.state, 'Processed', JSON.stringify(receipt));
      return body;
    }
    const originalCaptureSecond = JSON.parse(await capture(initial, 'evt_flt27_original')).created;
    const confirmed = await request('GET', path, owner.cookie);
    assert.equal(confirmed.summary.status, 'Confirmed');
    assert.equal(confirmed.summary.totalMinor, 20000);
    // Verify the migration readiness contract on the same real composed database.
    const { assertFlightModificationIndexesReady } = await import('../dist/setup/model-registry.js');
    await assertFlightModificationIndexesReady(connection);
    const stored = () => connection.collection('flightBookings').findOne({ _id: new mongoose.Types.ObjectId(bookingId) });
    const cabin = async id => (await connection.collection('flights').findOne({ _id: new mongoose.Types.ObjectId(id) })).cabins[0];
    const quoteFor = target => request('POST', path + '/modification-quote', owner.cookie, { segmentIndex: 0, replacementFlightId: target });
    async function reserve(target, difference) {
      const quote = await quoteFor(target);
      assert.equal(quote.differenceMinor, difference);
      const input = { segmentIndex: 0, replacementFlightId: target, quoteFingerprint: quote.fingerprint }, key = randomUUID();
      const journal = await request('POST', path + '/modifications', owner.cookie, input, 201, key);
      assert.deepEqual(await request('POST', path + '/modifications', owner.cookie, input, 201, key), journal);
      assert.equal(journal.status, 'Held');
      assert.equal(journal.paymentId, null);
      assert.equal((await cabin(target)).heldSeats, 1);
      return journal;
    }
    assert.deepEqual(await request('GET', path + '/modifications', owner.cookie), { enabled: true, active: null });
    await request('GET', path + '/modifications', stranger.cookie, undefined, 404);
    await request('GET', '/flight-bookings/' + randomId() + '/modifications', owner.cookie, undefined, 404);
    const first = await reserve(higher, 5000);
    assert.deepEqual(await request('GET', path + '/modifications', owner.cookie), { enabled: true, active: first });
    assert.equal(first.original.flightId, original);
    assert.equal(first.original.flightNumber, 'MA101');
    assert.equal(first.replacement.flightId, higher);
    assert.equal(first.replacement.flightNumber, 'MA102');
    assert.equal(first.replacement.departureAirportCode, 'CAI');
    assert.equal(first.replacement.arrivalAirportCode, 'LHR');
    assert.equal(first.replacement.cabinClass, 'Economy');
    assert.equal(first.replacement.seatCount, 1);
    const frozen = await connection.collection('flightModifications').findOne({ _id: new mongoose.Types.ObjectId(first.id) });
    assert.equal(first.replacement.departureAt, frozen.replacement.selectedDepartureAt.toISOString());
    assert.equal(first.replacement.arrivalAt, frozen.replacement.selectedArrivalAt.toISOString());
    const statusPath = path + '/modifications/' + first.id;
    const change = journal => ({ modificationId: journal.id, quoteFingerprint: journal.quoteFingerprint, confirmed: true });
    await request('GET', statusPath, stranger.cookie, undefined, 404);
    await request('GET', '/flight-bookings/' + randomId() + '/modifications/' + first.id, owner.cookie, undefined, 404);
    await request('PATCH', path + '/change-flight', stranger.cookie, change(first), 404);
    await request('PATCH', path + '/change-flight', owner.cookie, { ...change(first), confirmed: false }, 400);
    await request('PATCH', path + '/change-flight', owner.cookie, { ...change(first), quoteFingerprint: 'f'.repeat(64) }, 409);
    await request('POST', statusPath + '/payment', owner.cookie, {}, 409);
    assert.equal((await stored()).segments[0].flightId.toHexString(), original);
    const prepared = await request('PATCH', path + '/change-flight', owner.cookie, change(first));
    assert.equal(prepared.summary.totalMinor, 20000);
    const pending = await request('GET', statusPath, owner.cookie);
    assert.deepEqual(await request('GET', path + '/modifications', owner.cookie), { enabled: true, active: pending });
    assert.ok(pending.paymentId);
    assert.equal(pending.status, 'Held');
    const paymentPath = '/payments/' + pending.paymentId;
    await request('GET', paymentPath, stranger.cookie, undefined, 404);
    const pendingRead = await request('GET', paymentPath, owner.cookie);
    assert.equal(pendingRead.status, 'Pending');
    assert.equal(pendingRead.bookingId, bookingId);
    assert.equal(pendingRead.amountMinor, 5000);
    assert.equal(pendingRead.holdExpiresAt, pending.deadline);
    assert.ok(!('clientSecret' in pendingRead));
    await request('POST', statusPath + '/payment', stranger.cookie, {}, 404);
    const session = await call('POST', '/api' + statusPath + '/payment', { origin, cookie: owner.cookie, body: {} });
    assert.equal(session.status, 200, await session.clone().text());
    assert.match(session.headers.get('cache-control'), /no-store/);
    const topup = await session.json();
    assert.equal(topup.payment.id, pending.paymentId);
    assert.equal(topup.payment.amountMinor, 5000);
    assert.equal((await request('POST', statusPath + '/payment', owner.cookie, {})).payment.stripePaymentId, topup.payment.stripePaymentId);
    assert.equal(stripe.intents.size, 2);
    assert.equal((await stored()).totalMinor, 20000);
    // Stripe event times have second granularity. The production allocator sorts
    // newest capture first, then by stable payment ID for equal timestamps.
    // This fixture deliberately requires two allocations, so establish distinct
    // capture seconds rather than depending on runner speed or ObjectId order.
    const nextCaptureSecond = (originalCaptureSecond + 1) * 1000;
    if (Date.now() < nextCaptureSecond) await new Promise(resolve => setTimeout(resolve, nextCaptureSecond - Date.now() + 10));
    const eventBody = await capture(topup, 'evt_flt27_topup');
    assert.ok(JSON.parse(eventBody).created > originalCaptureSecond, 'top-up capture is strictly newer than original capture');
    assert.equal((await webhook(eventBody, sign(eventBody, Math.floor(Date.now()/1000)))).status, 200);
    await processed(connection, 'evt_flt27_topup');
    const upgraded = await stored();
    assert.equal(upgraded.totalMinor, 25000);
    assert.equal(upgraded.segments[0].flightId.toHexString(), higher);
    assert.equal((await request('GET', statusPath, owner.cookie)).status, 'Applied');
    const settledRead = await request('GET', paymentPath, owner.cookie);
    assert.equal(settledRead.status, 'Succeeded');
    assert.equal(settledRead.holdExpiresAt, pending.deadline);
    assert.ok(!('clientSecret' in settledRead));
    assert.equal((await cabin(original)).bookedSeats, 0);
    assert.equal((await cabin(higher)).bookedSeats, 1);
    assert.deepEqual(await request('GET', path + '/modifications', owner.cookie), { enabled: true, active: null });
    const second = await reserve(lower, -6000);
    assert.equal((await request('PATCH', path + '/change-flight', owner.cookie, change(second))).summary.totalMinor, 19000);
    const settlement = app.get(PaymentSettlementService);
    const refunds = await connection.collection('refunds').find({ modificationId: new mongoose.Types.ObjectId(second.id) }).toArray();
    assert.equal(refunds.length, 2);
    assert.equal(refunds.reduce((sum, row) => sum + row.amountMinor, 0), 6000);
    const amountsByPayment = new Map(refunds.map(row => [row.paymentId.toHexString(), row.amountMinor]));
    assert.equal(amountsByPayment.get(topup.payment.id), 5000, 'newest capture is exhausted first');
    assert.equal(amountsByPayment.get(initial.payment.id), 1000, 'remaining difference is refunded from original capture');
    for (const refund of refunds) await settlement.processRefund(refund._id.toHexString(), randomUUID());
    const cheaper = await request('GET', path, owner.cookie);
    assert.equal(cheaper.summary.refundSummary.refundedMinor, 6000);
    assert.equal(cheaper.summary.refundSummary.pendingMinor, 0);
    assert.equal(stripe.refunds.size, 2);
    const third = await reserve(equal, 0);
    await request('PATCH', path + '/change-flight', owner.cookie, change(third));
    await request('PATCH', path + '/change-flight', owner.cookie, change(third));
    const final = await stored();
    assert.equal(final.totalMinor, 19000);
    assert.equal(final.reference, confirmed.summary.reference);
    assert.equal(final.segments[0].flightId.toHexString(), equal);
    assert.equal((await cabin(lower)).bookedSeats, 0);
    assert.equal((await cabin(equal)).bookedSeats, 1);
    assert.equal(stripe.intents.size, 2);
    assert.equal(stripe.refunds.size, 2);
    assert.equal(await connection.collection('notifications').countDocuments({ subjectId: new mongoose.Types.ObjectId(bookingId), kind: 'FlightModification' }), 3);
    // Independently confirm a round trip under the current outbound policy,
    // then change the provider's policy before selecting a new return flight.
    // The accepted whole-booking policy must remain the original outbound one.
    const inbound = await flight('MA201', 70, 10000, true);
    const laterInbound = await flight('MA202', 71, 10000, true);
    const roundSelection = { ...selection, segments: [{ flightId: original, cabinClass: 'Economy' }, { flightId: inbound, cabinClass: 'Economy' }] };
    const roundPreview = await request('POST', '/flight-bookings', owner.cookie, roundSelection);
    const roundHeld = await request('POST', '/flight-bookings/hold', owner.cookie, { selection: roundSelection, expectedPreviewFingerprint: roundPreview.fingerprint }, 201, randomUUID());
    const roundId = roundHeld.summary.id, roundPath = '/flight-bookings/' + roundId;
    const roundPolicy = await request('GET', '/bookings/Flight/' + roundId + '/policies', owner.cookie);
    await request('POST', '/bookings/Flight/' + roundId + '/accept-policies', owner.cookie, { accepted: true, policyFingerprint: roundPolicy.policyFingerprint }, 200, randomUUID());
    const roundPayment = await request('POST', '/payments', owner.cookie, { bookingKind: 'Flight', bookingId: roundId }, 201, randomUUID());
    await capture(roundPayment, 'evt_flt27_round_original');
    const roundStored = () => connection.collection('flightBookings').findOne({ _id: new mongoose.Types.ObjectId(roundId) });
    const beforeRound = await roundStored();
    assert.equal(beforeRound.status, 'Confirmed');
    await request('PUT', '/airlines/' + airline.id + '/cancellation-policy', mod, { tiers: [{ daysBefore: 7, refundPercentage: 50 }] });
    const returnQuote = await request('POST', roundPath + '/modification-quote', owner.cookie, { segmentIndex: 1, replacementFlightId: laterInbound });
    assert.equal(returnQuote.differenceMinor, 0);
    assert.deepEqual(returnQuote.replacementCancellationPolicy, roundPreview.cancellationPolicy);
    const returnJournal = await request('POST', roundPath + '/modifications', owner.cookie, { segmentIndex: 1, replacementFlightId: laterInbound, quoteFingerprint: returnQuote.fingerprint }, 201, randomUUID());
    assert.equal(returnJournal.segmentIndex, 1);
    assert.equal(returnJournal.original.flightNumber, 'MA201');
    assert.equal(returnJournal.replacement.flightNumber, 'MA202');
    assert.equal(returnJournal.replacement.departureAirportCode, 'LHR');
    assert.equal(returnJournal.replacement.arrivalAirportCode, 'CAI');
    assert.deepEqual((await request('GET', roundPath + '/modifications', owner.cookie)).active, returnJournal);
    const roundUpdated = await request('PATCH', roundPath + '/change-flight', owner.cookie, change(returnJournal));
    const afterRound = await roundStored();
    assert.equal(roundUpdated.summary.totalMinor, beforeRound.totalMinor);
    assert.deepEqual(afterRound.segments[0], beforeRound.segments[0], 'outbound snapshot remains unchanged');
    assert.deepEqual(afterRound.policySnapshot, beforeRound.policySnapshot, 'return modification preserves accepted outbound policy');
    assert.equal(afterRound.segments[1].flightId.toHexString(), laterInbound);
    assert.equal((await cabin(inbound)).bookedSeats, 0);
    assert.equal((await cabin(laterInbound)).bookedSeats, 1);
    assert.equal(stripe.intents.size, 3);
    assert.equal(stripe.refunds.size, 2);

    for (const collection of ['flightModifications','payments','paymentIntentAttempts','refunds','pendingPaymentActions','stripeEventReceipts']) {
      assert.ok(!JSON.stringify(await connection.collection(collection).find({}).toArray()).includes('_secret_'), collection + ' must not persist a client secret');
    }
  } finally { await app.close(); await stripe.close(); await database.server.stop(); }
});
}
