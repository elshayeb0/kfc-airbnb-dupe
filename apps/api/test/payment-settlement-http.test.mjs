import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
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
          intents.set(intentId, { id: intentId, object: 'payment_intent', status: 'requires_payment_method', amount: Number(form.get('amount')), currency: 'usd', client_secret: `${intentId}_secret_fake`, last_payment_error: null, metadata: { paymentIntentAttemptId: form.get('metadata[paymentIntentAttemptId]') } });
        }
        return send(200, intents.get(intentId));
      }
      if (req.method === 'POST' && req.url === '/v1/refunds') {
        let refundId = refundByKey.get(req.headers['idempotency-key']);
        if (!refundId) {
          refundId = `re_fake_${refunds.size + 1}`;
          refundByKey.set(req.headers['idempotency-key'], refundId);
          refunds.set(refundId, { id: refundId, object: 'refund', status: 'succeeded', amount: Number(form.get('amount')), currency: 'usd', payment_intent: form.get('payment_intent'), metadata: { refundId: form.get('metadata[refundId]') }, failure_reason: null });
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

    const late = await pay({ bookingKind: 'Hotel', totalUsdMinor: 61_000 });
    stripe.intents.get(late.payment.stripePaymentId).status = 'succeeded';
    await deliver('evt_late', 'payment_intent.succeeded', late.payment.stripePaymentId, late.hold.holdExpiresAtEpochSeconds + 1);
    await deliver('evt_late_again', 'payment_intent.succeeded', late.payment.stripePaymentId, late.hold.holdExpiresAtEpochSeconds + 2);
    assert.equal(bookings.facts.get(`Hotel:${late.hold.bookingId}`).status, 'PendingPayment', 'a late charge never confirms');
    assert.equal(stripe.refunds.size, 1, 'one Stripe refund for the late charge');
    const refundDoc = await connection.collection('refunds').findOne({ paymentId: new mongoose.Types.ObjectId(late.payment.id) });
    assert.equal(refundDoc.amountUsdMinor, 61_000);
    const refundResponse = await call('GET', `/api/refunds/${refundDoc._id}`, { cookie: owner.cookie, origin: null });
    assert.equal(refundResponse.status, 200);
    const refund = await refundResponse.json();
    assert.deepEqual({ ...refund, updatedAt: undefined }, { id: String(refundDoc._id), bookingKind: 'Hotel', bookingId: late.hold.bookingId, amountUsdMinor: 61_000, currency: 'USD', status: 'Refunded', updatedAt: undefined });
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
