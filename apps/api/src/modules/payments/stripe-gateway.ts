import type { BookingKind, PaymentIntentStatus } from './payment.types';

/**
 * PAY-01: the provider facts Payments uses from a Stripe PaymentIntent.
 * `clientSecret` is transient: return it to the payer only, never persist or log it.
 */
export interface ProviderPaymentIntent {
  readonly id: string;
  readonly status: PaymentIntentStatus;
  readonly amountUsdMinor: number;
  readonly currency: string;
  readonly clientSecret: string;
  /** Safe provider decline/error code of the last confirmation attempt (for example `card_declined`); never card data. */
  readonly lastPaymentErrorCode: string | null;
  /** `metadata.paymentIntentAttemptId` set at creation; links an intent whose id was never recorded (crash recovery). */
  readonly attemptIdFromMetadata: string | null;
}

export type ProviderRefundStatus = 'pending' | 'requires_action' | 'succeeded' | 'failed' | 'canceled';

/** PAY-03: verified Stripe Refund facts. */
export interface ProviderRefund {
  readonly id: string;
  readonly status: ProviderRefundStatus;
  readonly amountUsdMinor: number;
  /** Uppercased ISO currency as Stripe reports it; settlement flags anything other than USD for reconciliation. */
  readonly currency: string;
  readonly paymentIntentId: string;
  /** `metadata.refundId` set at creation; links a refund whose id was never recorded (crash recovery). */
  readonly refundIdFromMetadata: string | null;
  /** Safe provider failure reason code, for example `expired_or_canceled_card`. */
  readonly failureReason: string | null;
}

export interface CreateRefundCommand {
  /** Sent as the Stripe `Idempotency-Key`: one logical refund per payment, never a second refund on retry. */
  readonly idempotencyKey: string;
  readonly paymentIntentId: string;
  readonly amountUsdMinor: number;
  readonly currency: 'USD';
  readonly metadata: Readonly<{ refundId: string; paymentId: string; bookingKind: BookingKind; bookingId: string }>;
}

/** Safe non-card linkage metadata (C-03 interpretation). */
export interface PaymentIntentMetadata {
  readonly paymentId: string;
  readonly paymentIntentAttemptId: string;
  readonly bookingKind: BookingKind;
  readonly bookingId: string;
}

export interface CreatePaymentIntentCommand {
  /** Sent as the Stripe `Idempotency-Key`; repeating it with identical parameters returns the same intent. */
  readonly idempotencyKey: string;
  readonly amountUsdMinor: number;
  readonly currency: 'USD';
  readonly metadata: PaymentIntentMetadata;
}

/**
 * PAY-01/03: provider port for Stripe test-mode PaymentIntents (used with Stripe Elements, so card data
 * never reaches the backend) and Refunds. Implemented by the fetch-based StripeRestGateway (Option A, approved by Ziad).
 */
export interface StripePaymentGateway {
  createPaymentIntent(command: CreatePaymentIntentCommand): Promise<ProviderPaymentIntent>;
  retrievePaymentIntent(stripePaymentIntentId: string): Promise<ProviderPaymentIntent>;
  /** PAY-01: cancel an unpaid intent after the hold expires; the idempotency key makes repeats safe. */
  cancelPaymentIntent(stripePaymentIntentId: string, idempotencyKey: string): Promise<ProviderPaymentIntent>;
  createRefund(command: CreateRefundCommand): Promise<ProviderRefund>;
  retrieveRefund(stripeRefundId: string): Promise<ProviderRefund>;
}

export const STRIPE_PAYMENT_GATEWAY: unique symbol = Symbol('STRIPE_PAYMENT_GATEWAY');

/**
 * A provider failure with a safe error code. `recoverable` marks network/timeout, provider 5xx, rate
 * limiting (429) and Stripe's idempotency "request in progress" conflict (409). `retryAfterMilliseconds`
 * carries the provider's Retry-After hint, or null when none was given.
 */
export class StripeGatewayError extends Error {
  constructor(readonly code: string, readonly recoverable: boolean, message: string, readonly retryAfterMilliseconds: number | null) {
    super(message);
    this.name = 'StripeGatewayError';
  }
}

/**
 * PAY-01: a keyed POST answered with HTTP 500 (or any replayed 5xx) has an indeterminate outcome. Stripe API v1
 * caches that 500 for the idempotency key and replays it while the key is retained, so resending cannot resolve
 * it; the operation must be reconciled (docs.stripe.com/error-low-level#server-errors).
 */
export const PROVIDER_OUTCOME_UNCERTAIN: string = 'provider_outcome_uncertain';

export function isRecoverableStripeFailure(error: unknown): boolean {
  return error instanceof StripeGatewayError && error.recoverable;
}

export function stripeRetryAfter(error: unknown): number | null {
  return error instanceof StripeGatewayError ? error.retryAfterMilliseconds : null;
}
