import { Logger } from '@nestjs/common';
import type { PaymentIntentStatus } from './payment.types';
import { CreatePaymentIntentCommand, PROVIDER_OUTCOME_UNCERTAIN, ProviderPaymentIntent, StripeGatewayError, StripePaymentGateway } from './stripe-gateway';

/** Pinned Stripe API version; change deliberately and re-verify the parsed PaymentIntent fields. */
export const STRIPE_API_VERSION: string = '2024-06-20';
export const STRIPE_API_BASE_URL: string = 'https://api.stripe.com';

export interface StripeRestGatewayOptions {
  /** Stripe test-mode secret key (`sk_test_...`). Never logged or returned. */
  readonly secretKey: string;
  /** `https://api.stripe.com` in the application; a local fake server in tests. */
  readonly baseUrl: string;
  readonly timeoutMilliseconds: number;
}

const intentStatuses: readonly PaymentIntentStatus[] = ['requires_payment_method', 'requires_confirmation', 'requires_action', 'processing', 'requires_capture', 'canceled', 'succeeded'];
const intentIdPattern: RegExp = /^pi_[A-Za-z0-9_]{1,200}$/;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function isIntentStatus(value: unknown): value is PaymentIntentStatus {
  return typeof value === 'string' && (intentStatuses as readonly string[]).includes(value);
}
function safeCode(value: unknown): string | null {
  return typeof value === 'string' && /^[a-z0-9_]{1,100}$/.test(value) ? value : null;
}
/** Stripe error bodies are `{ error: { type, code, decline_code } }`; only safe identifier codes are kept. */
function providerErrorCode(payload: unknown, status: number): string {
  const error: unknown = isRecord(payload) ? payload['error'] : null;
  if (isRecord(error)) return safeCode(error['decline_code']) ?? safeCode(error['code']) ?? safeCode(error['type']) ?? `http_${status}`;
  return `http_${status}`;
}
/**
 * Retry only failures that cannot have produced a different outcome for the same idempotent request:
 * provider 5xx, rate limiting (429) and Stripe's 409 `idempotency_key_in_use` ("request in progress").
 */
function isRecoverableResponse(status: number, code: string): boolean {
  return status >= 500 || status === 429 || (status === 409 && code === 'idempotency_key_in_use');
}
/**
 * Stripe API v1 caches a keyed POST's 500 and replays it (marked Idempotent-Replayed: true) while the key is
 * retained; the outcome is indeterminate and resending cannot change it (docs.stripe.com/error-low-level).
 */
function isUncertainKeyedOutcome(keyed: boolean, status: number, replayed: boolean): boolean {
  return keyed && (status === 500 || (replayed && status >= 500));
}
/** Stripe-Should-Retry: "true"/"false" overrides the status-based decision; absent means use the status. */
function shouldRetry(header: string | null, status: number, code: string): boolean {
  if (header === 'true') return true;
  if (header === 'false') return false;
  return isRecoverableResponse(status, code);
}
/** Retry-After as delta-seconds or an HTTP date; malformed values are ignored. */
function parseRetryAfter(header: string | null, nowEpochMilliseconds: number): number | null {
  if (header === null) return null;
  const value: string = header.trim();
  if (/^\d{1,6}$/.test(value)) return Number(value) * 1000;
  const date: number = Date.parse(value);
  return Number.isNaN(date) ? null : Math.max(0, date - nowEpochMilliseconds);
}
function lastPaymentErrorCode(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (!isRecord(value)) throw new StripeGatewayError('invalid_provider_response', false, 'Stripe returned an unexpected last_payment_error', null);
  return safeCode(value['decline_code']) ?? safeCode(value['code']) ?? 'payment_failed';
}
/** Parse only the PaymentIntent fields Payments uses; anything unexpected is a non-recoverable provider error. */
function toProviderIntent(payload: unknown): ProviderPaymentIntent {
  if (!isRecord(payload)) throw new StripeGatewayError('invalid_provider_response', false, 'Stripe returned a non-object PaymentIntent', null);
  const { id, status, amount, currency, client_secret: clientSecret } = payload;
  if (typeof id !== 'string' || !intentIdPattern.test(id) || !isIntentStatus(status) || typeof amount !== 'number' || !Number.isSafeInteger(amount)
    || typeof currency !== 'string' || !/^[a-z]{3}$/.test(currency) || typeof clientSecret !== 'string' || clientSecret.length === 0) {
    throw new StripeGatewayError('invalid_provider_response', false, 'Stripe returned an incomplete PaymentIntent', null);
  }
  return { id, status, amountUsdMinor: amount, currency: currency.toUpperCase(), clientSecret, lastPaymentErrorCode: lastPaymentErrorCode(payload['last_payment_error']) };
}
function formBody(command: CreatePaymentIntentCommand): string {
  const fields: readonly (readonly [string, string])[] = [
    ['amount', String(command.amountUsdMinor)], ['currency', 'usd'], ['automatic_payment_methods[enabled]', 'true'],
    ['metadata[paymentId]', command.metadata.paymentId], ['metadata[paymentIntentAttemptId]', command.metadata.paymentIntentAttemptId],
    ['metadata[bookingKind]', command.metadata.bookingKind], ['metadata[bookingId]', command.metadata.bookingId],
  ];
  return new URLSearchParams(fields.map(([name, value]: readonly [string, string]): [string, string] => [name, value])).toString();
}

/**
 * PAY-01 (Option A, approved by Ziad in the PR #32 review): Stripe test-mode PaymentIntent adapter over the REST API
 * using built-in fetch, so no SDK dependency is added. Card data never reaches the backend: the
 * browser confirms the intent with Stripe Elements using the transient client secret.
 *
 * Sends the pinned `Stripe-Version` and, for creation, the caller's stored `Idempotency-Key`.
 * It classifies failures only: network errors, timeouts, provider 5xx, 429 rate limiting and the 409
 * idempotency "request in progress" conflict are recoverable (with any Retry-After hint), and an explicit
 * Stripe-Should-Retry header overrides that. A keyed POST answered with 500 (or a replayed 5xx) is
 * provider_outcome_uncertain and never retried. Every other response is not recoverable. Bounded retries happen once, in PaymentsService. Logs carry operation, HTTP status,
 * safe error code and Stripe request id; never the secret key, client secret or response bodies.
 */
export class StripeRestGateway implements StripePaymentGateway {
  private readonly logger: Logger = new Logger(StripeRestGateway.name);

  constructor(private readonly options: StripeRestGatewayOptions) {
    if (!/^sk_test_[A-Za-z0-9]+$/.test(options.secretKey)) throw new StripeGatewayError('invalid_configuration', false, 'Stripe adapter requires a test-mode secret key (sk_test_...)', null);
    if (!Number.isSafeInteger(options.timeoutMilliseconds) || options.timeoutMilliseconds < 1) throw new StripeGatewayError('invalid_configuration', false, 'Stripe adapter requires a positive timeout', null);
  }

  createPaymentIntent(command: CreatePaymentIntentCommand): Promise<ProviderPaymentIntent> {
    if (command.currency !== 'USD' || !Number.isSafeInteger(command.amountUsdMinor) || command.amountUsdMinor <= 0) {
      return Promise.reject(new StripeGatewayError('invalid_request', false, 'PaymentIntent creation requires a positive USD amount in minor units', null));
    }
    return this.send('create_payment_intent', 'POST', '/v1/payment_intents', formBody(command), command.idempotencyKey);
  }

  retrievePaymentIntent(stripePaymentIntentId: string): Promise<ProviderPaymentIntent> {
    if (!intentIdPattern.test(stripePaymentIntentId)) return Promise.reject(new StripeGatewayError('invalid_request', false, 'A Stripe PaymentIntent id is required', null));
    return this.send('retrieve_payment_intent', 'GET', `/v1/payment_intents/${stripePaymentIntentId}`, null, null);
  }

  private async send(operation: string, method: 'GET' | 'POST', path: string, body: string | null, idempotencyKey: string | null): Promise<ProviderPaymentIntent> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.options.secretKey}`, 'Stripe-Version': STRIPE_API_VERSION, Accept: 'application/json',
      ...(body === null ? {} : { 'Content-Type': 'application/x-www-form-urlencoded' }),
      ...(idempotencyKey === null ? {} : { 'Idempotency-Key': idempotencyKey }),
    };
    let response: Response;
    try {
      response = await fetch(new URL(path, this.options.baseUrl), { method, headers, body, signal: AbortSignal.timeout(this.options.timeoutMilliseconds) });
    } catch (error: unknown) {
      const reason: string = error instanceof Error ? error.name : 'UnknownError';
      this.logger.warn({ event: 'stripe_request_unreachable', operation, reason });
      throw new StripeGatewayError(reason === 'TimeoutError' ? 'api_timeout' : 'api_connection_error', true, 'Stripe could not be reached', null);
    }
    const stripeRequestId: string | null = response.headers.get('request-id');
    const payload: unknown = await response.json().catch((): null => null);
    if (!response.ok) {
      const providerCode: string = providerErrorCode(payload, response.status);
      const replayed: boolean = response.headers.get('idempotent-replayed') === 'true';
      const uncertain: boolean = isUncertainKeyedOutcome(idempotencyKey !== null, response.status, replayed);
      const code: string = uncertain ? PROVIDER_OUTCOME_UNCERTAIN : providerCode;
      const recoverable: boolean = !uncertain && shouldRetry(response.headers.get('stripe-should-retry'), response.status, providerCode);
      const retryAfterMilliseconds: number | null = recoverable ? parseRetryAfter(response.headers.get('retry-after'), Date.now()) : null;
      this.logger.warn({ event: 'stripe_request_rejected', operation, status: response.status, code, providerCode, replayed, recoverable, retryAfterMilliseconds, stripeRequestId });
      throw new StripeGatewayError(code, recoverable, `Stripe rejected ${operation} with HTTP ${response.status}`, retryAfterMilliseconds);
    }
    return toProviderIntent(payload);
  }
}
