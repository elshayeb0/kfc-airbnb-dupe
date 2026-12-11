import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { Logger } from '@nestjs/common';
import { STRIPE_API_VERSION, StripeRestGateway } from '../dist/modules/payments/stripe-rest.gateway.js';
import { StripeGatewayError } from '../dist/modules/payments/stripe-gateway.js';
import { nextRetryDelay } from '../dist/platform/provider-retry.js';

/*
 * PAY-01 Option A adapter against a LOCAL fake HTTP server on 127.0.0.1. No real network calls and no
 * real Stripe key: the key below is an obviously fake placeholder accepted only by format.
 */
const secretKey = 'sk_test_fakeKey01';
const clientSecret = 'pi_local_1_secret_localClientSecret';
const intent = { id: 'pi_local_1', object: 'payment_intent', status: 'requires_payment_method', amount: 48250, currency: 'egp', client_secret: clientSecret, last_payment_error: null };
const command = { idempotencyKey: 'payment-intent:65f000000000000000000001:1', amountMinor: 48250, currency: 'EGP', metadata: { paymentId: '65f000000000000000000001', paymentIntentAttemptId: '65f000000000000000000002', bookingKind: 'Flight', bookingId: '65f000000000000000000003' } };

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
        res.writeHead(reply.status, { 'Content-Type': 'application/json', 'Request-Id': `req_local_${requests.length}`, ...(reply.headers ?? {}) });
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
    await run({ gateway: new StripeRestGateway({ secretKey, baseUrl, timeoutMilliseconds: 2_000 }), requests, logged, baseUrl });
  } finally {
    Logger.overrideLogger(['error', 'warn']);
    await new Promise(resolve => server.close(resolve));
  }
}
const gatewayError = (code, recoverable) => error => error instanceof StripeGatewayError && error.code === code && error.recoverable === recoverable && error.retryAfterMilliseconds === null;
const retryableAfter = (code, retryAfterMilliseconds) => error => error instanceof StripeGatewayError && error.code === code && error.recoverable && error.retryAfterMilliseconds === retryAfterMilliseconds;

test('PAY-01 adapter creates an intent with pinned version, stored idempotency key and form-encoded EGP amount', async () => {
  await withFakeStripe([{ status: 200, body: intent }, { status: 200, body: { ...intent, status: 'requires_payment_method', last_payment_error: { code: 'card_declined', decline_code: 'insufficient_funds', message: 'Your card has insufficient funds.' } } }], async ({ gateway, requests, logged }) => {
    assert.deepEqual(await gateway.createPaymentIntent(command), { id: 'pi_local_1', status: 'requires_payment_method', amountMinor: 48250, currency: 'EGP', clientSecret, lastPaymentErrorCode: null, attemptIdFromMetadata: null });
    await assert.rejects(gateway.createPaymentIntent({ ...command, currency: 'USD' }), gatewayError('invalid_request', false));
    assert.equal(requests.length, 1, 'foreign transaction currency is rejected before provider submission');
    const [create] = requests;
    assert.equal(create.method, 'POST');
    assert.equal(create.url, '/v1/payment_intents');
    assert.equal(create.headers.authorization, `Bearer ${secretKey}`);
    assert.equal(create.headers['stripe-version'], STRIPE_API_VERSION);
    assert.equal(create.headers['idempotency-key'], command.idempotencyKey);
    assert.equal(create.headers['content-type'], 'application/x-www-form-urlencoded');
    assert.deepEqual(Object.fromEntries(new URLSearchParams(create.body)), {
      amount: '48250', currency: 'egp', 'automatic_payment_methods[enabled]': 'true', 'metadata[paymentId]': command.metadata.paymentId,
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

test('PAY-01 adapter marks only network, timeout, 5xx, 429 and 409 request-in-progress failures recoverable and logs no secrets', async () => {
  await withFakeStripe([
    { status: 500, body: { error: { type: 'api_error', message: `echo ${secretKey}` } } },
    { status: 503, body: 'upstream unavailable' },
    { status: 402, body: { error: { type: 'card_error', code: 'card_declined', decline_code: 'generic_decline' } } },
    { status: 400, body: { error: { type: 'idempotency_error', message: 'Keys for idempotent requests can only be used with the same parameters' } } },
    { status: 429, headers: { 'Retry-After': '2' }, body: { error: { type: 'rate_limit_error', code: 'rate_limit' } } },
    { status: 409, body: { error: { type: 'idempotency_error', code: 'idempotency_key_in_use' } } },
    { status: 409, body: { error: { type: 'invalid_request_error', code: 'resource_already_exists' } } },
    { status: 200, body: intent, delayMilliseconds: 1000 },
    { status: 200, body: { ...intent, client_secret: undefined } },
    { status: 200, body: { ...intent, currency: 'eur' } },
  ], async ({ gateway, logged, baseUrl }) => {
    await assert.rejects(gateway.createPaymentIntent(command), gatewayError('provider_outcome_uncertain', false), 'a keyed POST answered with 500 has an uncertain outcome and is not retried');
    await assert.rejects(gateway.createPaymentIntent(command), gatewayError('http_503', true));
    await assert.rejects(gateway.createPaymentIntent(command), gatewayError('generic_decline', false));
    await assert.rejects(gateway.createPaymentIntent(command), gatewayError('idempotency_error', false));
    await assert.rejects(gateway.createPaymentIntent(command), retryableAfter('rate_limit', 2000), '429 is retryable and carries Retry-After');
    await assert.rejects(gateway.createPaymentIntent(command), gatewayError('idempotency_key_in_use', true), '409 request-in-progress is retryable');
    await assert.rejects(gateway.createPaymentIntent(command), gatewayError('resource_already_exists', false), 'other 409 conflicts are not retried');
    await assert.rejects(new StripeRestGateway({ secretKey, baseUrl, timeoutMilliseconds: 300 }).createPaymentIntent(command), gatewayError('api_timeout', true), 'a deliberately short timeout still classifies as recoverable');
    await assert.rejects(gateway.retrievePaymentIntent('pi_local_1'), gatewayError('invalid_provider_response', false));
    assert.equal((await gateway.retrievePaymentIntent('pi_local_1')).currency, 'EUR', 'preserve the provider currency so Payments can flag a mismatch');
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
  for (const key of ['sk_live_fakeKey01', 'pk_test_fakeKey01', 'sk_test_', '']) {
    assert.throws(() => new StripeRestGateway({ secretKey: key, baseUrl: 'http://127.0.0.1:1', timeoutMilliseconds: 300 }), gatewayError('invalid_configuration', false));
  }
});

test('PAY-01 retry waits back off exponentially within the cap and never undercut Retry-After', () => {
  const policy = { maxAttempts: 3, delayMilliseconds: 200, maxDelayMilliseconds: 2_000 };
  assert.deepEqual([1, 2, 3, 5].map(attempt => nextRetryDelay(policy, attempt, null)), [200, 400, 800, 2_000]);
  assert.equal(nextRetryDelay(policy, 1, 1_500), 1_500, 'Retry-After longer than the backoff is honoured');
  assert.equal(nextRetryDelay(policy, 3, 100), 800, 'a shorter Retry-After never shortens the backoff');
  assert.equal(nextRetryDelay(policy, 1, 60_000), null, 'a Retry-After beyond the cap stops retrying instead of retrying early');
});

test('PAY-01/03 adapter cancels intents and creates/retrieves refunds with idempotency keys and safe parsing', async () => {
  const refund = { id: 're_local_1', object: 'refund', status: 'pending', amount: 48250, currency: 'egp', payment_intent: 'pi_local_1', metadata: { refundId: '65f0000000000000000000ff' }, failure_reason: null };
  await withFakeStripe([
    { status: 200, body: { ...intent, status: 'canceled', metadata: { paymentIntentAttemptId: command.metadata.paymentIntentAttemptId } } },
    { status: 200, body: refund },
    { status: 200, body: { ...refund, status: 'failed', failure_reason: 'expired_or_canceled_card' } },
    { status: 200, body: { ...refund, currency: 'eur' } },
  ], async ({ gateway, requests, logged }) => {
    const canceled = await gateway.cancelPaymentIntent('pi_local_1', 'cancel-intent:65f000000000000000000002');
    assert.equal(canceled.status, 'canceled');
    assert.equal(canceled.attemptIdFromMetadata, command.metadata.paymentIntentAttemptId);
    assert.equal(requests[0].url, '/v1/payment_intents/pi_local_1/cancel');
    assert.equal(requests[0].headers['idempotency-key'], 'cancel-intent:65f000000000000000000002');
    assert.equal(new URLSearchParams(requests[0].body).get('cancellation_reason'), 'abandoned');

    const created = await gateway.createRefund({ idempotencyKey: 'refund:65f000000000000000000001', paymentIntentId: 'pi_local_1', amountMinor: 48250, currency: 'EGP', metadata: { refundId: '65f0000000000000000000ff', paymentId: command.metadata.paymentId, bookingKind: 'Flight', bookingId: command.metadata.bookingId } });
    assert.deepEqual(created, { id: 're_local_1', status: 'pending', amountMinor: 48250, currency: 'EGP', paymentIntentId: 'pi_local_1', refundIdFromMetadata: '65f0000000000000000000ff', failureReason: null });
    assert.equal(requests[1].url, '/v1/refunds');
    assert.equal(requests[1].headers['idempotency-key'], 'refund:65f000000000000000000001');
    assert.deepEqual(Object.fromEntries(new URLSearchParams(requests[1].body)), {
      payment_intent: 'pi_local_1', amount: '48250', reason: 'requested_by_customer', 'metadata[refundId]': '65f0000000000000000000ff',
      'metadata[paymentId]': command.metadata.paymentId, 'metadata[bookingKind]': 'Flight', 'metadata[bookingId]': command.metadata.bookingId,
    });

    const failed = await gateway.retrieveRefund('re_local_1');
    assert.equal(failed.status, 'failed');
    assert.equal(failed.failureReason, 'expired_or_canceled_card');
    assert.equal(requests[2].method, 'GET');
    assert.equal(requests[2].url, '/v1/refunds/re_local_1');
    assert.equal((await gateway.retrieveRefund('re_local_1')).currency, 'EUR', 'preserve the refund currency so settlement can flag a mismatch');
    await assert.rejects(gateway.retrieveRefund('../v1/charges'), gatewayError('invalid_request', false));
    await assert.rejects(gateway.createRefund({ idempotencyKey: 'k', paymentIntentId: 'pi_local_1', amountMinor: 0, currency: 'EGP', metadata: {} }), gatewayError('invalid_request', false));
    assert.ok(!JSON.stringify(logged).includes(secretKey));
  });
});

test('PAY-01 adapter follows Stripe idempotency docs: cached or replayed 5xx is uncertain, Stripe-Should-Retry overrides, GET 500 is retryable', async () => {
  await withFakeStripe([
    { status: 503, headers: { 'Idempotent-Replayed': 'true' }, body: { error: { type: 'api_error' } } },
    { status: 503, headers: { 'Stripe-Should-Retry': 'false' }, body: { error: { type: 'api_error' } } },
    { status: 400, headers: { 'Stripe-Should-Retry': 'true' }, body: { error: { type: 'invalid_request_error', code: 'lock_timeout' } } },
    { status: 500, body: { error: { type: 'api_error' } } },
  ], async ({ gateway, requests, logged }) => {
    await assert.rejects(gateway.createPaymentIntent(command), gatewayError('provider_outcome_uncertain', false), 'a replayed 5xx for a keyed POST is a cached result');
    await assert.rejects(gateway.createPaymentIntent(command), gatewayError('api_error', false), 'Stripe-Should-Retry: false stops retries');
    await assert.rejects(gateway.createPaymentIntent(command), gatewayError('lock_timeout', true), 'Stripe-Should-Retry: true allows a retry with the same key');
    await assert.rejects(gateway.retrievePaymentIntent('pi_local_1'), gatewayError('api_error', true), 'an unkeyed GET 500 is safe to retry (GET is idempotent by definition)');
    assert.equal(requests.length, 4);
    assert.ok(JSON.stringify(logged).includes('"replayed":true'));
  });
});
