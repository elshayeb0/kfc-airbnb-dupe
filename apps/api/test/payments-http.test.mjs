import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { getConnectionToken, MongooseModule } from '@nestjs/mongoose';
import mongoose from 'mongoose';
import { configureApplication, createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { AccountsModule } from '../dist/modules/accounts/accounts.module.js';
import { PaymentsController } from '../dist/modules/payments/payments.controller.js';
import { PAYMENT_CLOCK, PaymentsService } from '../dist/modules/payments/payments.service.js';
import { PAYMENT_BOOKING_SOURCE } from '../dist/modules/payments/payment-booking-source.js';
import { PAYMENT_PROVIDER_RETRY_POLICY } from '../dist/modules/payments/provider-retry.js';
import { STRIPE_PAYMENT_GATEWAY } from '../dist/modules/payments/stripe-gateway.js';
import { STRIPE_API_VERSION, StripeRestGateway } from '../dist/modules/payments/stripe-rest.gateway.js';
import { paymentDefinitions } from '../dist/modules/payments/persistence/payments.schemas.js';
import { startTestDatabase, testEnvironment } from './helpers.mjs';
import { createStandInBookings } from './payment-stand-ins.mjs';

/*
 * PAY-INTENT HTTP scenarios on isolated MongoDB 8.0.38. No shared Atlas database, no real Stripe key and
 * no real network: Stripe is a LOCAL fake HTTP server, and the happy path uses the TEST-ONLY booking
 * stand-in because Flights/Hotels operations do not exist yet. Real booking integration is NOT tested.
 */
const origin = 'http://localhost:3000';
const fakeSecretKey = 'sk_test_isolatedPlaceholderKey000';
const json = { 'Content-Type': 'application/json' };
const randomId = () => new mongoose.Types.ObjectId().toHexString();

/** Local fake of the Stripe PaymentIntents REST API with idempotency-key semantics and scripted 5xx failures. */
async function startFakeStripe() {
  const intents = new Map();
  const byKey = new Map();
  const requests = [];
  const failures = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      requests.push({ method: req.method, url: req.url, headers: req.headers, body });
      const send = (status, payload) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Request-Id': `req_fake_${requests.length}` }); res.end(JSON.stringify(payload)); };
      const failure = failures.shift();
      if (failure) return send(failure, { error: { type: 'api_error' } });
      if (req.headers.authorization !== `Bearer ${fakeSecretKey}`) return send(401, { error: { type: 'invalid_request_error', code: 'api_key_invalid' } });
      if (req.method === 'POST' && req.url === '/v1/payment_intents') {
        const key = req.headers['idempotency-key'];
        let intentId = byKey.get(key);
        if (!intentId) {
          const form = new URLSearchParams(body);
          intentId = `pi_fake_${intents.size + 1}`;
          intents.set(intentId, { id: intentId, object: 'payment_intent', status: 'requires_payment_method', amount: Number(form.get('amount')), currency: form.get('currency'), client_secret: `${intentId}_secret_fakeClientSecret`, last_payment_error: null });
          byKey.set(key, intentId);
        }
        return send(200, intents.get(intentId));
      }
      const match = req.method === 'GET' ? /^\/v1\/payment_intents\/(pi_[A-Za-z0-9_]+)$/.exec(req.url) : null;
      if (match) return intents.has(match[1]) ? send(200, intents.get(match[1])) : send(404, { error: { type: 'invalid_request_error', code: 'resource_missing' } });
      return send(404, { error: { type: 'invalid_request_error', code: 'unknown_route' } });
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, intents, requests, failures, close: () => new Promise(resolve => server.close(resolve)) };
}

function client(base) {
  const cookieOf = response => response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  const call = (method, path, { cookie, body, key, withOrigin = true } = {}) => fetch(`${base}${path}`, {
    method, headers: { ...json, ...(withOrigin && method !== 'GET' ? { Origin: origin } : {}), ...(cookie ? { Cookie: cookie } : {}), ...(key ? { 'Idempotency-Key': key } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const signIn = async (email) => {
    const registered = await call('POST', '/api/auth/register', { body: { name: email.split('@')[0], email, password: 'travel12345', consent: true } });
    assert.equal(registered.status, 201);
    const login = await call('POST', '/api/auth/login', { body: { email, password: 'travel12345' } });
    assert.equal(login.status, 200);
    return { id: (await login.json()).id, cookie: cookieOf(login) };
  };
  return { call, signIn };
}

async function noClientSecretStored(connection) {
  for (const collection of ['payments', 'paymentIntentAttempts', 'pendingPaymentActions']) {
    assert.ok(!JSON.stringify(await connection.collection(collection).find({}).toArray()).includes('_secret_'), `${collection} must not store a client secret`);
  }
}

test('PAY-01/02 real application wiring: auth, Origin, validation, Swagger and fail-closed booking integration', async () => {
  const database = await startTestDatabase();
  // No STRIPE_SECRET_KEY: the unconfigured gateway is registered, so no network call is possible.
  const app = await createApplication(readConfig(testEnvironment(database)));
  try {
    await app.listen(0, '127.0.0.1');
    const connection = app.get(getConnectionToken());
    for (const model of Object.values(connection.models)) await model.createIndexes();
    const { call, signIn } = client(await app.getUrl());
    const traveller = await signIn('wiring@example.com');
    const bookingId = randomId();

    const anonymous = await call('GET', `/api/bookings/Flight/${bookingId}/policies`);
    assert.equal(anonymous.status, 401);
    assert.equal((await anonymous.json()).code, 'AUTH_REQUIRED');
    assert.equal((await call('POST', '/api/payments', { key: 'k-anon', body: { bookingKind: 'Flight', bookingId } })).status, 401);
    const noOrigin = await call('POST', '/api/payments', { cookie: traveller.cookie, key: 'k-1', body: { bookingKind: 'Flight', bookingId }, withOrigin: false });
    assert.equal(noOrigin.status, 403);
    assert.equal((await noOrigin.json()).code, 'ORIGIN_REJECTED');

    const invalid = await call('POST', '/api/payments', { cookie: traveller.cookie, key: 'k-2', body: { bookingKind: 'Car', bookingId: 'nope', amountUsdMinor: 1 } });
    assert.equal(invalid.status, 400);
    const invalidBody = await invalid.json();
    assert.deepEqual([...new Set(invalidBody.fieldErrors.map(error => error.field))].sort(), ['amountUsdMinor', 'bookingId', 'bookingKind'], 'client-supplied amounts are rejected, not trusted');
    const missingKey = await call('POST', '/api/payments', { cookie: traveller.cookie, body: { bookingKind: 'Flight', bookingId } });
    assert.equal(missingKey.status, 400);
    assert.equal((await missingKey.json()).fieldErrors[0].field, 'Idempotency-Key');
    assert.equal((await call('GET', '/api/bookings/Boat/not-an-id/policies', { cookie: traveller.cookie })).status, 400);
    assert.equal((await call('POST', `/api/bookings/Flight/${bookingId}/accept-policies`, { cookie: traveller.cookie, key: 'k-3', body: { accepted: false, policyFingerprint: 'fp' } })).status, 400);

    for (const response of [
      await call('GET', `/api/bookings/Flight/${bookingId}/policies`, { cookie: traveller.cookie }),
      await call('POST', `/api/bookings/Flight/${bookingId}/accept-policies`, { cookie: traveller.cookie, key: 'k-4', body: { accepted: true, policyFingerprint: 'fp' } }),
      await call('POST', '/api/payments', { cookie: traveller.cookie, key: 'k-5', body: { bookingKind: 'Flight', bookingId } }),
    ]) {
      assert.equal(response.status, 503);
      assert.equal((await response.json()).code, 'BOOKING_INTEGRATION_UNAVAILABLE');
    }
    assert.equal(await connection.collection('payments').countDocuments(), 0, 'fail-closed integration creates no payment');
    assert.equal((await call('GET', '/api/payments/not-an-id', { cookie: traveller.cookie })).status, 400);
    assert.equal((await call('GET', `/api/payments/${randomId()}`, { cookie: traveller.cookie })).status, 404);
    assert.equal((await call('POST', `/api/payments/${randomId()}/retry`, { cookie: traveller.cookie, key: 'k-6', body: {} })).status, 404);

    const openapi = await (await call('GET', '/api/openapi.json')).json();
    for (const path of ['/api/bookings/{type}/{id}/policies', '/api/bookings/{type}/{id}/accept-policies', '/api/payments', '/api/payments/{id}/retry', '/api/payments/{id}']) assert.ok(openapi.paths[path], `Swagger documents ${path}`);
    assert.equal(openapi.paths['/api/payments/webhook'], undefined, 'webhook settlement remains PAY-SETTLE work');
    assert.ok(openapi.paths['/api/payments'].post.parameters.some(parameter => parameter.name === 'Idempotency-Key' && parameter.required));
    assert.ok(openapi.components.schemas.PaymentSessionDto.properties.clientSecret);
  } finally {
    await app.close();
    await database.server.stop();
  }
});

test('PAY-01/02/04 HTTP happy path: owner-only policies, acceptance, payment creation, idempotent repeat, read and retry', async () => {
  const database = await startTestDatabase();
  const stripe = await startFakeStripe();
  const config = readConfig(testEnvironment(database));
  const clock = { now: () => new Date() };
  const bookings = createStandInBookings(clock, null);
  const accounts = AccountsModule.register(config);
  class TestPaymentsModule {}
  Module({
    imports: [MongooseModule.forFeature(paymentDefinitions), accounts], controllers: [PaymentsController],
    providers: [
      PaymentsService,
      { provide: PAYMENT_BOOKING_SOURCE, useValue: bookings },
      { provide: STRIPE_PAYMENT_GATEWAY, useValue: new StripeRestGateway({ secretKey: fakeSecretKey, baseUrl: stripe.url, timeoutMilliseconds: 2_000 }) },
      { provide: PAYMENT_CLOCK, useValue: clock },
      { provide: PAYMENT_PROVIDER_RETRY_POLICY, useValue: { maxAttempts: 3, delayMilliseconds: 1 } },
    ],
  })(TestPaymentsModule);
  class TestRootModule {}
  Module({ imports: [MongooseModule.forRoot(database.uri, { dbName: database.databaseName, autoIndex: false, autoCreate: false }), accounts, TestPaymentsModule] })(TestRootModule);
  const app = await NestFactory.create(TestRootModule, { logger: ['error'], abortOnError: false, rawBody: true, bodyParser: false });
  configureApplication(app, config);
  try {
    await app.listen(0, '127.0.0.1');
    const connection = app.get(getConnectionToken());
    for (const model of Object.values(connection.models)) await model.createIndexes();
    const { call, signIn } = client(await app.getUrl());
    const owner = await signIn('owner@example.com');
    const stranger = await signIn('stranger@example.com');
    const hold = bookings.hold({ bookingKind: 'Hotel', ownerId: owner.id, totalUsdMinor: 91_500, policyAcceptedAt: null });
    const policiesPath = `/api/bookings/Hotel/${hold.bookingId}/policies`;
    const acceptPath = `/api/bookings/Hotel/${hold.bookingId}/accept-policies`;

    assert.equal((await call('GET', policiesPath, { cookie: stranger.cookie })).status, 404);
    const policies = await (await call('GET', policiesPath, { cookie: owner.cookie })).json();
    assert.equal(policies.acceptedAt, null);
    assert.equal(policies.hotelPolicy.checkInTime, '14:00');
    assert.equal(policies.flightPolicy, undefined);

    const early = await call('POST', '/api/payments', { cookie: owner.cookie, key: 'pay-early', body: { bookingKind: 'Hotel', bookingId: hold.bookingId } });
    assert.equal(early.status, 409, 'payment is blocked until policies are accepted');
    assert.match((await early.json()).message, /Accept the booking policies/);
    assert.equal((await call('POST', acceptPath, { cookie: owner.cookie, key: 'accept-1', body: { accepted: true, policyFingerprint: 'stale' } })).status, 409);
    assert.equal((await call('POST', acceptPath, { cookie: stranger.cookie, key: 'accept-2', body: { accepted: true, policyFingerprint: policies.policyFingerprint } })).status, 404);
    const accepted = await call('POST', acceptPath, { cookie: owner.cookie, key: 'accept-3', body: { accepted: true, policyFingerprint: policies.policyFingerprint } });
    assert.equal(accepted.status, 200);
    assert.match((await accepted.json()).acceptedAt, /Z$/);

    const created = await call('POST', '/api/payments', { cookie: owner.cookie, key: 'pay-1', body: { bookingKind: 'Hotel', bookingId: hold.bookingId } });
    assert.equal(created.status, 201);
    assert.equal(created.headers.get('cache-control'), 'no-store');
    const session = await created.json();
    assert.equal(session.clientSecret, 'pi_fake_1_secret_fakeClientSecret');
    assert.deepEqual({ ...session.payment, id: undefined }, {
      id: undefined, bookingKind: 'Hotel', bookingId: hold.bookingId, stripePaymentId: 'pi_fake_1', amountUsdMinor: 91_500, currency: 'USD',
      status: 'Pending', holdExpiresAt: new Date(hold.holdExpiresAtEpochSeconds * 1000).toISOString(),
    });
    const providerCreate = stripe.requests.find(request => request.method === 'POST');
    assert.equal(providerCreate.headers['idempotency-key'], `payment-intent:${session.payment.id}:1`);
    assert.equal(providerCreate.headers['stripe-version'], STRIPE_API_VERSION);
    assert.equal(new URLSearchParams(providerCreate.body).get('amount'), '91500');

    const repeated = await (await call('POST', '/api/payments', { cookie: owner.cookie, key: 'pay-1', body: { bookingKind: 'Hotel', bookingId: hold.bookingId } })).json();
    assert.equal(repeated.payment.id, session.payment.id);
    assert.equal(repeated.payment.stripePaymentId, 'pi_fake_1');
    assert.equal(stripe.intents.size, 1, 'repeating the request creates no second intent');

    const read = await call('GET', `/api/payments/${session.payment.id}`, { cookie: owner.cookie });
    assert.equal(read.status, 200);
    const readBody = await read.json();
    assert.deepEqual(readBody, session.payment);
    assert.equal(readBody.clientSecret, undefined);
    assert.equal((await call('GET', `/api/payments/${session.payment.id}`, { cookie: stranger.cookie })).status, 404);

    const retried = await call('POST', `/api/payments/${session.payment.id}/retry`, { cookie: owner.cookie, key: 'retry-1', body: {} });
    assert.equal(retried.status, 200);
    assert.equal(retried.headers.get('cache-control'), 'no-store');
    assert.equal((await retried.json()).payment.stripePaymentId, 'pi_fake_1');
    assert.equal((await call('POST', `/api/payments/${session.payment.id}/retry`, { cookie: stranger.cookie, key: 'retry-2', body: {} })).status, 404);
    assert.equal((await call('POST', `/api/payments/${session.payment.id}/retry`, { cookie: owner.cookie, key: 'retry-3', body: { amountUsdMinor: 1 } })).status, 400);

    const second = bookings.hold({ bookingKind: 'Flight', ownerId: owner.id, totalUsdMinor: 30_000 });
    stripe.failures.push(500, 502, 503);
    const outage = await call('POST', '/api/payments', { cookie: owner.cookie, key: 'pay-2', body: { bookingKind: 'Flight', bookingId: second.bookingId } });
    assert.equal(outage.status, 503);
    assert.equal((await outage.json()).code, 'PAYMENT_PROVIDER_UNAVAILABLE');
    const recovered = await call('POST', '/api/payments', { cookie: owner.cookie, key: 'pay-2', body: { bookingKind: 'Flight', bookingId: second.bookingId } });
    assert.equal(recovered.status, 201);
    assert.equal((await recovered.json()).payment.stripePaymentId, 'pi_fake_2');
    assert.equal(stripe.intents.size, 2);
    assert.ok(stripe.requests.every(request => request.headers.authorization === `Bearer ${fakeSecretKey}`));
    await noClientSecretStored(connection);
  } finally {
    await app.close();
    await stripe.close();
    await database.server.stop();
  }
});
