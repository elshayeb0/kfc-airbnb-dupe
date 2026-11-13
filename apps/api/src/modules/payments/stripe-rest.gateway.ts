import { Logger } from '@nestjs/common';
import type { PaymentIntentStatus } from './payment.types';
import { CreatePaymentIntentCommand, ProviderPaymentIntent, StripeGatewayError, StripePaymentGateway } from './stripe-gateway';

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
function lastPaymentErrorCode(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (!isRecord(value)) throw new StripeGatewayError('invalid_provider_response', false, 'Stripe returned an unexpected last_payment_error');
  return safeCode(value['decline_code']) ?? safeCode(value['code']) ?? 'payment_failed';
}
/** Parse only the PaymentIntent fields Payments uses; anything unexpected is a non-recoverable provider error. */
function toProviderIntent(payload: unknown): ProviderPaymentIntent {
  if (!isRecord(payload)) throw new StripeGatewayError('invalid_provider_response', false, 'Stripe returned a non-object PaymentIntent');
  const { id, status, amount, currency, client_secret: clientSecret } = payload;
  if (typeof id !== 'string' || !intentIdPattern.test(id) || !isIntentStatus(status) || typeof amount !== 'number' || !Number.isSafeInteger(amount)
    || currency !== 'usd' || typeof clientSecret !== 'string' || clientSecret.length === 0) {
    throw new StripeGatewayError('invalid_provider_response', false, 'Stripe returned an incomplete or non-USD PaymentIntent');
  }
  return { id, status, amountUsdMinor: amount, currency: 'USD', clientSecret, lastPaymentErrorCode: lastPaymentErrorCode(payload['last_payment_error']) };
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
 * PAY-01 (Option A, pending Ziad's approval): Stripe test-mode PaymentIntent adapter over the REST API
 * using built-in fetch, so no SDK dependency is added. Card data never reaches the backend: the
 * browser confirms the intent with Stripe Elements using the transient client secret.
 *
 * Sends the pinned `Stripe-Version` and, for creation, the caller's stored `Idempotency-Key`.
 * It classifies failures only: network errors, timeouts and provider 5xx are recoverable; every other
 * response is not. Bounded retries happen once, in PaymentsService. Logs carry operation, HTTP status,
 * safe error code and Stripe request id; never the secret key, client secret or response bodies.
 */
export class StripeRestGateway implements StripePaymentGateway {
  private readonly logger: Logger = new Logger(StripeRestGateway.name);

  constructor(private readonly options: StripeRestGatewayOptions) {
    if (!/^sk_test_[A-Za-z0-9]+$/.test(options.secretKey)) throw new StripeGatewayError('invalid_configuration', false, 'Stripe adapter requires a test-mode secret key (sk_test_...)');
    if (!Number.isSafeInteger(options.timeoutMilliseconds) || options.timeoutMilliseconds < 1) throw new StripeGatewayError('invalid_configuration', false, 'Stripe adapter requires a positive timeout');
  }

  createPaymentIntent(command: CreatePaymentIntentCommand): Promise<ProviderPaymentIntent> {
    if (command.currency !== 'USD' || !Number.isSafeInteger(command.amountUsdMinor) || command.amountUsdMinor <= 0) {
      return Promise.reject(new StripeGatewayError('invalid_request', false, 'PaymentIntent creation requires a positive USD amount in minor units'));
    }
    return this.send('create_payment_intent', 'POST', '/v1/payment_intents', formBody(command), command.idempotencyKey);
  }

  retrievePaymentIntent(stripePaymentIntentId: string): Promise<ProviderPaymentIntent> {
    if (!intentIdPattern.test(stripePaymentIntentId)) return Promise.reject(new StripeGatewayError('invalid_request', false, 'A Stripe PaymentIntent id is required'));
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
      throw new StripeGatewayError(reason === 'TimeoutError' ? 'api_timeout' : 'api_connection_error', true, 'Stripe could not be reached');
    }
    const stripeRequestId: string | null = response.headers.get('request-id');
    const payload: unknown = await response.json().catch((): null => null);
    if (!response.ok) {
      const code: string = providerErrorCode(payload, response.status);
      const recoverable: boolean = response.status >= 500;
      this.logger.warn({ event: 'stripe_request_rejected', operation, status: response.status, code, recoverable, stripeRequestId });
      throw new StripeGatewayError(code, recoverable, `Stripe rejected ${operation} with HTTP ${response.status}`);
    }
    return toProviderIntent(payload);
  }
}
