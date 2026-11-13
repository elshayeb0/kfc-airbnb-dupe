import type { BookingKind, PaymentIntentStatus } from './payment.types';

/**
 * PAY-01: the provider facts Payments uses from a Stripe PaymentIntent.
 * `clientSecret` is transient: return it to the payer only, never persist or log it.
 */
export interface ProviderPaymentIntent {
  readonly id: string;
  readonly status: PaymentIntentStatus;
  readonly amountUsdMinor: number;
  readonly currency: 'USD';
  readonly clientSecret: string;
  /** Safe provider decline/error code of the last confirmation attempt (for example `card_declined`); never card data. */
  readonly lastPaymentErrorCode: string | null;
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
 * PAY-01: provider port for Stripe test-mode PaymentIntents used with Stripe Elements, so card data
 * never reaches the backend. No concrete adapter exists yet: the client choice (REST via fetch or the
 * official SDK) awaits Ziad's approval.
 */
export interface StripePaymentGateway {
  createPaymentIntent(command: CreatePaymentIntentCommand): Promise<ProviderPaymentIntent>;
  retrievePaymentIntent(stripePaymentIntentId: string): Promise<ProviderPaymentIntent>;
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

export function isRecoverableStripeFailure(error: unknown): boolean {
  return error instanceof StripeGatewayError && error.recoverable;
}

export function stripeRetryAfter(error: unknown): number | null {
  return error instanceof StripeGatewayError ? error.retryAfterMilliseconds : null;
}
