import { PLATFORM_CURRENCY } from '../../platform/money';
import type { PaymentBookingFacts } from './payment-booking-source';
import type { PaymentIntentStatus, PaymentState } from './payment.types';

export type PaymentIneligibility =
  | 'NotBookingOwner'
  | 'BookingNotPendingPayment'
  | 'BookingInvalidated'
  | 'HoldExpired'
  | 'PolicyNotAccepted'
  | 'InvalidBookingTotal'
  | 'InvalidBookingCurrency';

export type PaymentEligibility =
  | { readonly eligible: true; readonly amountMinor: number; readonly currency: 'EGP'; readonly holdExpiresAt: Date }
  | { readonly eligible: false; readonly reason: PaymentIneligibility };

/**
 * PAY-01/02/04, GEN-11: decide whether the actor may create or retry payment for a held booking.
 *
 * Amount, currency and deadline come only from trusted booking facts. The hold is valid only while
 * `nowEpochSeconds` is strictly before the original deadline; retries never extend it.
 * Ownership is checked first so callers can conceal foreign bookings as not found.
 */
export function assessPaymentEligibility(facts: PaymentBookingFacts, actorId: string, nowEpochSeconds: number): PaymentEligibility {
  if (facts.ownerId !== actorId) return { eligible: false, reason: 'NotBookingOwner' };
  if (facts.status !== 'PendingPayment') return { eligible: false, reason: 'BookingNotPendingPayment' };
  if (facts.invalidated) return { eligible: false, reason: 'BookingInvalidated' };
  if (!Number.isSafeInteger(facts.holdExpiresAtEpochSeconds) || nowEpochSeconds >= facts.holdExpiresAtEpochSeconds) return { eligible: false, reason: 'HoldExpired' };
  if (facts.policyAcceptedAt === null) return { eligible: false, reason: 'PolicyNotAccepted' };
  if (facts.currency !== PLATFORM_CURRENCY) return { eligible: false, reason: 'InvalidBookingCurrency' };
  if (!Number.isSafeInteger(facts.totalMinor) || facts.totalMinor <= 0) return { eligible: false, reason: 'InvalidBookingTotal' };
  return { eligible: true, amountMinor: facts.totalMinor, currency: facts.currency, holdExpiresAt: new Date(facts.holdExpiresAtEpochSeconds * 1000) };
}

/** PAY-01: one stable provider idempotency key per logical payment and intent generation. */
export function providerCreateKey(paymentId: string, sequence: number): string {
  if (!Number.isSafeInteger(sequence) || sequence < 1) throw new RangeError('Intent generation sequence must be a positive safe integer.');
  return `payment-intent:${paymentId}:${sequence}`;
}

export type AttemptDecision = 'CreateWithStoredKey' | 'ReconcileExisting' | 'ReplaceCancelled' | 'AlreadySucceeded';

export interface AttemptProviderState {
  readonly stripePaymentIntentId: string | null;
  readonly stripeStatus: PaymentIntentStatus | null;
}

/**
 * PAY-01: reconcile the same provider intent first. Only a verified cancelled intent may be replaced;
 * an attempt without a recorded intent repeats creation with its stored idempotency key.
 */
export function decideAttemptAction(attempt: AttemptProviderState): AttemptDecision {
  if (attempt.stripeStatus === 'succeeded') return 'AlreadySucceeded';
  if (attempt.stripeStatus === 'canceled') return 'ReplaceCancelled';
  if (attempt.stripePaymentIntentId === null) return 'CreateWithStoredKey';
  return 'ReconcileExisting';
}

export type PaymentStatusView = 'Pending' | 'Processing' | 'Succeeded' | 'Failed' | 'Cancelled';

export interface AttemptStatusFacts {
  readonly stripeStatus: PaymentIntentStatus | null;
  readonly lastAttemptOutcome: 'Pending' | 'Succeeded' | 'Failed' | null;
}

/** PAY-01: normalized operational status; only verified settlement (PAY-SETTLE) marks a payment Succeeded. */
export function paymentStatusView(state: PaymentState, attempt: AttemptStatusFacts | null): PaymentStatusView {
  if (state === 'Succeeded') return 'Succeeded';
  if (attempt === null) return 'Pending';
  if (attempt.stripeStatus === 'canceled') return 'Cancelled';
  if (attempt.stripeStatus === 'processing') return 'Processing';
  if (attempt.lastAttemptOutcome === 'Failed') return 'Failed';
  return 'Pending';
}

/**
 * Stripe API v1 retains idempotency keys for at least 24 hours and may remove them afterwards, so a later
 * resend can execute a new request (docs.stripe.com/error-low-level#post-requests). Payments stops resending a
 * stored key after 23 hours, a deliberate one-hour safety margin below Stripe's minimum retention.
 */
export const PROVIDER_KEY_SAFE_RESEND_MILLISECONDS: number = 23 * 60 * 60 * 1000;

/**
 * PAY-01: a stored provider idempotency key may be (re)sent only before the first submission is older than the
 * safe window. Afterwards the outcome must be reconciled (retrieve, Dashboard, webhooks), never resent.
 */
export function mayResendProviderKey(firstSubmittedAt: Date, now: Date): boolean {
  return now.getTime() - firstSubmittedAt.getTime() < PROVIDER_KEY_SAFE_RESEND_MILLISECONDS;
}
