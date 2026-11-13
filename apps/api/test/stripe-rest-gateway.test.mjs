import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { Logger } from '@nestjs/common';
import { STRIPE_API_VERSION, StripeRestGateway } from '../dist/modules/payments/stripe-rest.gateway.js';
import { StripeGatewayError } from '../dist/modules/payments/stripe-gateway.js';

/*
 * PAY-01 Option A adapter against a LOCAL fake HTTP server on 127.0.0.1. No real network calls and no
 * real Stripe key: the key below is an obviously fake placeholder accepted only by format.
 */
const secretKey = 'sk_test_isolatedPlaceholderKey000';
const clientSecret = 'pi_local_1_secret_localClientSecret';
const intent = { id: 'pi_local_1', object: 'payment_intent', status: 'requires_payment_method', amount: 48250, currency: 'usd', client_secret: clientSecret, last_payment_error: null };
const command = { idempotencyKey: 'payment-intent:65f000000000000000000001:1', amountUsdMinor: 48250, currency: 'USD', metadata: { paymentId: '65f000000000000000000001', paymentIntentAttemptId: '65f000000000000000000002', bookingKind: 'Flight', bookingId: '65f000000000000000000003' } };

/** Scripted local server: each request takes the next reply; every request is recorded. */
async function withFakeStripe(replies, run) {
  const requests = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      requests.push({ method: req.method, url: req.url, headers: req.headers, body });
      const reply = replies.shift() ?? { status: 500, body: { error: { type: 'api_error' } } };
      setTimeout(() => {
        res.writeHead(reply.status, { 'Content-Type': 'application/json', 'Request-Id': `req_local_${requests.length}` });
        res.end(typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body));
      }, reply.delayMilliseconds ?? 0);
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const logged = [];
  const capture = level => (...entries) => { logged.push({ level, entries }); };
  Logger.overrideLogger({ log: capture('log'), warn: capture('warn'), error: capture('error'), debug: capture('debug'), verbose: capture('verbose'), fatal: capture('fatal') });
  try {
    await run({ gateway: new StripeRestGateway({ secretKey, baseUrl, timeoutMilliseconds: 300 }), requests, logged, baseUrl });
  } finally {
    Logger.overrideLogger(['error', 'warn']);
    await new Promise(resolve => server.close(resolve));
  }
}
const gatewayError = (code, recoverable) => error => error instanceof StripeGatewayError && error.code === code && error.recoverable === recoverable;

test('PAY-01 adapter creates an intent with pinned version, stored idempotency key and form-encoded USD amount', async () => {
  await withFakeStripe([{ status: 200, body: intent }, { status: 200, body: { ...intent, status: 'requires_payment_method', last_payment_error: { code: 'card_declined', decline_code: 'insufficient_funds', message: 'Your card has insufficient funds.' } } }], async ({ gateway, requests, logged }) => {
    assert.deepEqual(await gateway.createPaymentIntent(command), { id: 'pi_local_1', status: 'requires_payment_method', amountUsdMinor: 48250, currency: 'USD', clientSecret, lastPaymentErrorCode: null });
    const [create] = requests;
    assert.equal(create.method, 'POST');
    assert.equal(create.url, '/v1/payment_intents');
    assert.equal(create.headers.authorization, `Bearer ${secretKey}`);
    assert.equal(create.headers['stripe-version'], STRIPE_API_VERSION);
    assert.equal(create.headers['idempotency-key'], command.idempotencyKey);
    assert.equal(create.headers['content-type'], 'application/x-www-form-urlencoded');
    assert.deepEqual(Object.fromEntries(new URLSearchParams(create.body)), {
      amount: '48250', currency: 'usd', 'automatic_payment_methods[enabled]': 'true', 'metadata[paymentId]': command.metadata.paymentId,
      'metadata[paymentIntentAttemptId]': command.metadata.paymentIntentAttemptId, 'metadata[bookingKind]': 'Flight', 'metadata[bookingId]': command.metadata.bookingId,
    });

    const retrieved = await gateway.retrievePaymentIntent('pi_local_1');
    assert.equal(retrieved.lastPaymentErrorCode, 'insufficient_funds');
    assert.equal(requests[1].method, 'GET');
    assert.equal(requests[1].url, '/v1/payment_intents/pi_local_1');
    assert.equal(requests[1].headers['idempotency-key'], undefined);
    assert.equal(requests[1].body, '');
    assert.ok(!JSON.stringify(logged).includes(secretKey) && !JSON.stringify(logged).includes(clientSecret));
  });
});

test('PAY-01 adapter marks only network, timeout and 5xx failures recoverable and logs no secrets', async () => {
  await withFakeStripe([
    { status: 500, body: { error: { type: 'api_error', message: `echo ${secretKey}` } } },
    { status: 503, body: 'upstream unavailable' },
    { status: 402, body: { error: { type: 'card_error', code: 'card_declined', decline_code: 'generic_decline' } } },
    { status: 400, body: { error: { type: 'idempotency_error', message: 'Keys for idempotent requests can only be used with the same parameters' } } },
    { status: 429, body: { error: { type: 'rate_limit_error', code: 'rate_limit' } } },
    { status: 200, body: intent, delayMilliseconds: 1000 },
    { status: 200, body: { ...intent, client_secret: undefined } },
    { status: 200, body: { ...intent, currency: 'eur' } },
  ], async ({ gateway, logged }) => {
    await assert.rejects(gateway.createPaymentIntent(command), gatewayError('api_error', true));
    await assert.rejects(gateway.createPaymentIntent(command), gatewayError('http_503', true));
    await assert.rejects(gateway.createPaymentIntent(command), gatewayError('generic_decline', false));
    await assert.rejects(gateway.createPaymentIntent(command), gatewayError('idempotency_error', false));
    await assert.rejects(gateway.createPaymentIntent(command), gatewayError('rate_limit', false));
    await assert.rejects(gateway.createPaymentIntent(command), gatewayError('api_timeout', true));
    await assert.rejects(gateway.retrievePaymentIntent('pi_local_1'), gatewayError('invalid_provider_response', false));
    await assert.rejects(gateway.retrievePaymentIntent('pi_local_1'), gatewayError('invalid_provider_response', false));
    await assert.rejects(gateway.retrievePaymentIntent('../v1/charges'), gatewayError('invalid_request', false));
    const text = JSON.stringify(logged);
    assert.ok(logged.some(entry => entry.level === 'warn'), 'failures produce structured warnings');
    assert.ok(text.includes('req_local_1'), 'warnings carry the Stripe request id');
    assert.ok(!text.includes(secretKey) && !text.includes('_secret_') && !text.includes('Bearer'), 'logs never include the secret key, client secret or authorization header');
  });
  const unreachable = new StripeRestGateway({ secretKey, baseUrl: 'http://127.0.0.1:1', timeoutMilliseconds: 300 });
  await assert.rejects(unreachable.createPaymentIntent(command), gatewayError('api_connection_error', true));
});

test('PAY-01 adapter refuses live or malformed secret keys', () => {
  for (const key of ['sk_live_isolatedPlaceholder', 'pk_test_isolatedPlaceholder', 'sk_test_', '']) {
    assert.throws(() => new StripeRestGateway({ secretKey: key, baseUrl: 'http://127.0.0.1:1', timeoutMilliseconds: 300 }), gatewayError('invalid_configuration', false));
  }
});
