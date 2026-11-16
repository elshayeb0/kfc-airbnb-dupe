import 'reflect-metadata';
import assert from 'node:assert/strict';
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
const fakeSecretKey = 'sk_test_fakeKey01';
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
      if (typeof failure === 'number') return send(failure, { error: { type: 'api_error' } });
      if (failure) { res.writeHead(failure.status, { 'Content-Type': 'application/json', ...failure.headers }); return res.end(JSON.stringify(failure.body)); }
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
  /** `options.origin`: the Origin header to send, or null to omit it (GET requests never send one). */
  const call = (method, path, options) => fetch(`${base}${path}`, {
    method, headers: { ...json, ...(options.origin !== null && method !== 'GET' ? { Origin: options.origin } : {}), ...(options.cookie ? { Cookie: options.cookie } : {}), ...(options.key ? { 'Idempotency-Key': options.key } : {}) },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  const signIn = async (email) => {
    const registered = await call('POST', '/api/auth/register', { body: { name: email.split('@')[0], email, password: 'travel12345', consent: true }, origin });
    assert.equal(registered.status, 201);
    const login = await call('POST', '/api/auth/login', { body: { email, password: 'travel12345' }, origin });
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

    const anonymous = await call('GET', `/api/bookings/Flight/${bookingId}/policies`, { origin: null });
    assert.equal(anonymous.status, 401);
    assert.equal((await anonymous.json()).code, 'AUTH_REQUIRED');
    assert.equal((await call('POST', '/api/payments', { key: 'k-anon', body: { bookingKind: 'Flight', bookingId }, origin })).status, 401);
    const noOrigin = await call('POST', '/api/payments', { cookie: traveller.cookie, key: 'k-1', body: { bookingKind: 'Flight', bookingId }, origin: null });
    assert.equal(noOrigin.status, 403);
    assert.equal((await noOrigin.json()).code, 'ORIGIN_REJECTED');

    const invalid = await call('POST', '/api/payments', { cookie: traveller.cookie, key: 'k-2', body: { bookingKind: 'Car', bookingId: 'nope', amountUsdMinor: 1 }, origin });
    assert.equal(invalid.status, 400);
    const invalidBody = await invalid.json();
    assert.deepEqual([...new Set(invalidBody.fieldErrors.map(error => error.field))].sort(), ['amountUsdMinor', 'bookingId', 'bookingKind'], 'client-supplied amounts are rejected, not trusted');
    const missingKey = await call('POST', '/api/payments', { cookie: traveller.cookie, body: { bookingKind: 'Flight', bookingId }, origin });
    assert.equal(missingKey.status, 400);
    assert.equal((await missingKey.json()).fieldErrors[0].field, 'Idempotency-Key');
    assert.equal((await call('GET', '/api/bookings/Boat/not-an-id/policies', { cookie: traveller.cookie, origin })).status, 400);
    assert.equal((await call('POST', `/api/bookings/Flight/${bookingId}/accept-policies`, { cookie: traveller.cookie, key: 'k-3', body: { accepted: false, policyFingerprint: 'fp' }, origin })).status, 400);

    for (const response of [
      await call('GET', `/api/bookings/Flight/${bookingId}/policies`, { cookie: traveller.cookie, origin }),
      await call('POST', `/api/bookings/Flight/${bookingId}/accept-policies`, { cookie: traveller.cookie, key: 'k-4', body: { accepted: true, policyFingerprint: 'fp' }, origin }),
      await call('POST', '/api/payments', { cookie: traveller.cookie, key: 'k-5', body: { bookingKind: 'Flight', bookingId }, origin }),
    ]) {
      assert.equal(response.status, 503);
      assert.equal((await response.json()).code, 'BOOKING_INTEGRATION_UNAVAILABLE');
    }
    assert.equal(await connection.collection('payments').countDocuments(), 0, 'fail-closed integration creates no payment');
    assert.equal((await call('GET', '/api/payments/not-an-id', { cookie: traveller.cookie, origin })).status, 400);
    assert.equal((await call('GET', `/api/payments/${randomId()}`, { cookie: traveller.cookie, origin })).status, 404);
    assert.equal((await call('POST', `/api/payments/${randomId()}/retry`, { cookie: traveller.cookie, key: 'k-6', body: {}, origin })).status, 404);

    const openapi = await (await call('GET', '/api/openapi.json', { origin: null })).json();
    for (const path of ['/api/bookings/{type}/{id}/policies', '/api/bookings/{type}/{id}/accept-policies', '/api/payments', '/api/payments/{id}/retry', '/api/payments/{id}']) assert.ok(openapi.paths[path], `Swagger documents ${path}`);
    assert.equal(openapi.paths['/api/payments/webhook'], undefined, 'webhook settlement remains PAY-SETTLE work');
    for (const [path, method] of [['/api/bookings/{type}/{id}/accept-policies', 'post'], ['/api/payments', 'post'], ['/api/payments/{id}/retry', 'post']]) {
      const header = openapi.paths[path][method].parameters.find(parameter => parameter.in === 'header' && parameter.name === 'Idempotency-Key');
      assert.ok(header?.required && header.description?.length > 10, `Swagger documents the required Idempotency-Key header on ${method.toUpperCase()} ${path}`);
    }
    for (const path of ['/api/bookings/{type}/{id}/policies', '/api/payments/{id}']) assert.ok(!(openapi.paths[path].get.parameters ?? []).some(parameter => parameter.name === 'Idempotency-Key'), `GET ${path} needs no Idempotency-Key`);
    const fromSwaggerUi = await call('POST', '/api/payments', { cookie: traveller.cookie, key: 'k-swagger', body: { bookingKind: 'Flight', bookingId }, origin: 'http://localhost:4000' });
    assert.equal((await fromSwaggerUi.json()).code, 'BOOKING_INTEGRATION_UNAVAILABLE', 'Swagger UI requests from the API origin pass the trusted-Origin check');
    assert.ok(openapi.components.schemas.PaymentSessionDto.properties.clientSecret);
    // The owning API catalog, the DTOs and Swagger must agree on every PAY-INTENT shape (field names and required fields).
    const catalog = JSON.parse(readFileSync(fileURLToPath(new URL('../../../docs/api/foundation-contracts.json', import.meta.url)), 'utf8'));
    for (const [catalogShape, swaggerShape] of [['BookingPolicies', 'BookingPoliciesDto'], ['PolicyAccept', 'PolicyAcceptDto'], ['PaymentCreate', 'PaymentCreateDto'], ['PaymentSession', 'PaymentSessionDto'], ['Payment', 'PaymentDto']]) {
      const contract = catalog.$defs[catalogShape];
      const generated = openapi.components.schemas[swaggerShape];
      assert.deepEqual(Object.keys(generated.properties).sort(), Object.keys(contract.properties).sort(), `${swaggerShape} fields match catalog ${catalogShape}`);
      assert.deepEqual([...(generated.required ?? [])].sort(), [...contract.required].sort(), `${swaggerShape} required fields match catalog ${catalogShape}`);
    }
    for (const [catalogPath, swaggerPath] of [['/api/payments', '/api/payments'], ['/api/payments/:id/retry', '/api/payments/{id}/retry']]) {
      const operation = catalog.operations.find(item => item.method === 'POST' && item.path === catalogPath);
      for (const status of [409, 502]) {
        const description = openapi.paths[swaggerPath].post.responses[String(status)].description;
        for (const error of operation.errors.filter(item => item.status === status)) {
          assert.ok(description.includes(error.code), `${swaggerPath} ${status} documents ${error.code}`);
        }
      }
    }
    assert.ok(catalog.$defs.BookingPolicies.required.includes('policyFingerprint'), 'the catalog exposes the fingerprint that acceptance needs');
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
      { provide: PAYMENT_PROVIDER_RETRY_POLICY, useValue: { maxAttempts: 3, delayMilliseconds: 1, maxDelayMilliseconds: 2_000 } },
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

    assert.equal((await call('GET', policiesPath, { cookie: stranger.cookie, origin })).status, 404);
    const policies = await (await call('GET', policiesPath, { cookie: owner.cookie, origin })).json();
    assert.equal(policies.acceptedAt, null);
    assert.equal(policies.hotelPolicy.checkInTime, '14:00');
    assert.equal(policies.flightPolicy, undefined);

    const early = await call('POST', '/api/payments', { cookie: owner.cookie, key: 'pay-early', body: { bookingKind: 'Hotel', bookingId: hold.bookingId }, origin });
    assert.equal(early.status, 409, 'payment is blocked until policies are accepted');
    assert.match((await early.json()).message, /Accept the booking policies/);
    assert.equal((await call('POST', acceptPath, { cookie: owner.cookie, key: 'accept-1', body: { accepted: true, policyFingerprint: 'stale' }, origin })).status, 409);
    assert.equal((await call('POST', acceptPath, { cookie: stranger.cookie, key: 'accept-2', body: { accepted: true, policyFingerprint: policies.policyFingerprint }, origin })).status, 404);
    const accepted = await call('POST', acceptPath, { cookie: owner.cookie, key: 'accept-3', body: { accepted: true, policyFingerprint: policies.policyFingerprint }, origin });
    assert.equal(accepted.status, 200);
    assert.match((await accepted.json()).acceptedAt, /Z$/);

    const created = await call('POST', '/api/payments', { cookie: owner.cookie, key: 'pay-1', body: { bookingKind: 'Hotel', bookingId: hold.bookingId }, origin });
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

    const repeated = await (await call('POST', '/api/payments', { cookie: owner.cookie, key: 'pay-1', body: { bookingKind: 'Hotel', bookingId: hold.bookingId }, origin })).json();
    assert.equal(repeated.payment.id, session.payment.id);
    assert.equal(repeated.payment.stripePaymentId, 'pi_fake_1');
    assert.equal(stripe.intents.size, 1, 'repeating the request creates no second intent');

    // Idempotency-Key contract (catalog IdempotencyHeader): actor- and operation-scoped, fingerprinted input.
    const otherHold = bookings.hold({ bookingKind: 'Flight', ownerId: owner.id, totalUsdMinor: 12_000 });
    const conflicting = await call('POST', '/api/payments', { cookie: owner.cookie, key: 'pay-1', body: { bookingKind: 'Flight', bookingId: otherHold.bookingId }, origin });
    assert.equal(conflicting.status, 409, 'the same key with a different body is rejected');
    assert.match((await conflicting.json()).message, /different request/);
    assert.equal(stripe.intents.size, 1);
    const strangerHold = bookings.hold({ bookingKind: 'Flight', ownerId: stranger.id, totalUsdMinor: 15_000 });
    const strangerSameKey = await call('POST', '/api/payments', { cookie: stranger.cookie, key: 'pay-1', body: { bookingKind: 'Flight', bookingId: strangerHold.bookingId }, origin });
    assert.equal(strangerSameKey.status, 201, 'another user\'s identical key does not interfere');
    assert.notEqual((await strangerSameKey.json()).payment.id, session.payment.id);
    const concurrentHold = bookings.hold({ bookingKind: 'Flight', ownerId: owner.id, totalUsdMinor: 17_000 });
    const concurrent = await Promise.all(Array.from({ length: 3 }, () => call('POST', '/api/payments', { cookie: owner.cookie, key: 'pay-concurrent', body: { bookingKind: 'Flight', bookingId: concurrentHold.bookingId }, origin })));
    assert.deepEqual(concurrent.map(response => response.status), [201, 201, 201]);
    const concurrentBodies = await Promise.all(concurrent.map(response => response.json()));
    assert.equal(new Set(concurrentBodies.map(body => body.payment.stripePaymentId)).size, 1, 'concurrent identical requests share one intent');

    const read = await call('GET', `/api/payments/${session.payment.id}`, { cookie: owner.cookie, origin });
    assert.equal(read.status, 200);
    const readBody = await read.json();
    assert.deepEqual(readBody, session.payment);
    assert.equal(readBody.clientSecret, undefined);
    assert.equal((await call('GET', `/api/payments/${session.payment.id}`, { cookie: stranger.cookie, origin })).status, 404);

    const retried = await call('POST', `/api/payments/${session.payment.id}/retry`, { cookie: owner.cookie, key: 'retry-1', body: {}, origin });
    assert.equal(retried.status, 200);
    assert.equal(retried.headers.get('cache-control'), 'no-store');
    assert.equal((await retried.json()).payment.stripePaymentId, 'pi_fake_1');
    assert.equal((await call('POST', `/api/payments/${session.payment.id}/retry`, { cookie: stranger.cookie, key: 'retry-2', body: {}, origin })).status, 404);
    assert.equal((await call('POST', `/api/payments/${session.payment.id}/retry`, { cookie: owner.cookie, key: 'retry-3', body: { amountUsdMinor: 1 }, origin })).status, 400);

    const second = bookings.hold({ bookingKind: 'Flight', ownerId: owner.id, totalUsdMinor: 30_000 });
    const intentsBeforeOutage = stripe.intents.size;
    stripe.failures.push(502, 503, 504);
    const outage = await call('POST', '/api/payments', { cookie: owner.cookie, key: 'pay-2', body: { bookingKind: 'Flight', bookingId: second.bookingId }, origin });
    assert.equal(outage.status, 503);
    assert.equal((await outage.json()).code, 'PAYMENT_PROVIDER_UNAVAILABLE');
    const recovered = await call('POST', '/api/payments', { cookie: owner.cookie, key: 'pay-2', body: { bookingKind: 'Flight', bookingId: second.bookingId }, origin });
    assert.equal(recovered.status, 201);
    assert.equal((await recovered.json()).payment.stripePaymentId, `pi_fake_${intentsBeforeOutage + 1}`);
    assert.equal(stripe.intents.size, intentsBeforeOutage + 1, 'the outage left exactly one intent for this booking');
    assert.ok(stripe.requests.every(request => request.headers.authorization === `Bearer ${fakeSecretKey}`));

    // Cached Stripe 500 (API v1 replays it for the same idempotency key): clear 409, no retry loop, no new key.
    const uncertainHold = bookings.hold({ bookingKind: 'Flight', ownerId: owner.id, totalUsdMinor: 22_000 });
    const requestsBefore = stripe.requests.length;
    stripe.failures.push({ status: 500, headers: {}, body: { error: { type: 'api_error' } } });
    const uncertain = await call('POST', '/api/payments', { cookie: owner.cookie, key: 'pay-uncertain', body: { bookingKind: 'Flight', bookingId: uncertainHold.bookingId }, origin });
    assert.equal(uncertain.status, 409);
    assert.equal((await uncertain.json()).code, 'PAYMENT_RECONCILIATION_REQUIRED');
    assert.equal(stripe.requests.length, requestsBefore + 1, 'one request; the cached 500 is not retried');
    const again = await call('POST', '/api/payments', { cookie: owner.cookie, key: 'pay-uncertain-2', body: { bookingKind: 'Flight', bookingId: uncertainHold.bookingId }, origin });
    assert.equal(again.status, 409, 'a new Idempotency-Key cannot get past the uncertain outcome');
    assert.equal(stripe.requests.length, requestsBefore + 1, 'nothing more is sent to Stripe');

    const providerCalls = async (key, booking) => {
      const before = stripe.requests.length;
      const startedAt = Date.now();
      const response = await call('POST', '/api/payments', { cookie: owner.cookie, key, body: { bookingKind: booking.bookingKind, bookingId: booking.bookingId }, origin });
      return { response, body: await response.json(), requests: stripe.requests.length - before, elapsedMilliseconds: Date.now() - startedAt };
    };
    const rateLimited = { status: 429, headers: { 'Retry-After': '1' }, body: { error: { type: 'rate_limit_error', code: 'rate_limit' } } };
    stripe.failures.push(rateLimited);
    const afterRateLimit = await providerCalls('pay-429', bookings.hold({ ownerId: owner.id }));
    assert.equal(afterRateLimit.response.status, 201, '429 is retried and then succeeds');
    assert.equal(afterRateLimit.requests, 2);
    assert.ok(afterRateLimit.elapsedMilliseconds >= 1_000, `Retry-After: 1 is honoured (waited ${afterRateLimit.elapsedMilliseconds} ms)`);

    stripe.failures.push({ status: 409, headers: {}, body: { error: { type: 'idempotency_error', code: 'idempotency_key_in_use' } } });
    const afterInProgress = await providerCalls('pay-409', bookings.hold({ ownerId: owner.id }));
    assert.equal(afterInProgress.response.status, 201, '409 idempotency request-in-progress is retried with the same key');
    assert.equal(afterInProgress.requests, 2);
    const [inProgressFirst, inProgressRetry] = stripe.requests.slice(-2);
    assert.equal(inProgressRetry.headers['idempotency-key'], inProgressFirst.headers['idempotency-key']);

    stripe.failures.push({ ...rateLimited, headers: { 'Retry-After': '60' } });
    const longRateLimit = await providerCalls('pay-429-long', bookings.hold({ ownerId: owner.id }));
    assert.equal(longRateLimit.response.status, 503, 'a Retry-After beyond the 2 s cap fails visibly instead of retrying early');
    assert.equal(longRateLimit.body.code, 'PAYMENT_PROVIDER_UNAVAILABLE');
    assert.equal(longRateLimit.requests, 1);

    stripe.failures.push({ status: 409, headers: {}, body: { error: { type: 'invalid_request_error', code: 'resource_already_exists' } } });
    const otherConflict = await providerCalls('pay-409-other', bookings.hold({ ownerId: owner.id }));
    assert.equal(otherConflict.response.status, 502, 'other 409 conflicts are not retried');
    assert.equal(otherConflict.body.code, 'PAYMENT_PROVIDER_REJECTED');
    assert.equal(otherConflict.requests, 1);

    stripe.failures.push(rateLimited, rateLimited, rateLimited);
    const exhausted = await providerCalls('pay-429-exhausted', bookings.hold({ ownerId: owner.id }));
    assert.equal(exhausted.response.status, 503, 'the same bounded retry count applies to 429');
    assert.equal(exhausted.requests, 3);
    await noClientSecretStored(connection);
  } finally {
    await app.close();
    await stripe.close();
    await database.server.stop();
  }
});
