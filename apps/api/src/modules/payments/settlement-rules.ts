import { PLATFORM_CURRENCY } from '../../platform/money';
import type { BookingNotConfirmableReason } from './payment-booking-source';
import type { HoldInvalidationCause } from './payment.types';
import type { TrustedRefundInstruction } from './payment.contracts';
import type { RefundReason, RefundStatus } from './payment.types';
import type { ProviderRefundStatus } from './stripe-gateway';

/** Bounded recovery: a receipt or refund action is retried at most this many times, then left visible for reconciliation. */
export const MAX_RECOVERY_ATTEMPTS: number = 6;

/**
 * PAY-01, GEN-11: a verified provider success can confirm a booking only when it happened strictly before
 * the original hold deadline. Retries never move the deadline.
 */
export function isTimelySuccess(providerSucceededAt: Date, holdExpiresAtEpochSeconds: number): boolean {
  return Number.isSafeInteger(holdExpiresAtEpochSeconds) && providerSucceededAt.getTime() < holdExpiresAtEpochSeconds * 1000;
}

/**
 * PAY-03, PAY-04: refund in EGP minor units for a tier percentage, rounded half-up to whole cents; 100%
 * returns the exact paid amount. Percentages may have at most two decimals.
 */
export function policyRefundMinor(paidMinor: number, refundPercentage: number): number {
  if (!Number.isSafeInteger(paidMinor) || paidMinor <= 0) throw new RangeError('Paid amount must be a positive safe integer in EGP minor units.');
  const basisPoints: number = Math.round(refundPercentage * 100);
  if (!Number.isFinite(refundPercentage) || refundPercentage < 0 || refundPercentage > 100 || Math.abs(refundPercentage * 100 - basisPoints) > 1e-9) {
    throw new RangeError('Refund percentage must be between 0 and 100 with at most two decimals.');
  }
  return Number((BigInt(paidMinor) * BigInt(basisPoints) + 5000n) / 10000n);
}

/** PAY-03: booking-visible refund status from the verified provider status; never optimistic success. */
export function refundStatusFromProvider(status: ProviderRefundStatus): RefundStatus {
  if (status === 'succeeded') return 'Refunded';
  if (status === 'failed' || status === 'canceled') return 'Failed';
  return 'Pending';
}

/**
 * PAY-01, GEN-11: a captured charge that cannot confirm its booking is compensated in full. An invalidated
 * hold is `InvalidatedBookingPayment`; unavailable claims or missing policy acceptance (no source cause) are
 * `UnconfirmableBookingPayment`; an expired, late or already-final hold is `ExpiredBookingPayment`.
 */
export function compensationReason(reason: BookingNotConfirmableReason | 'LateSuccess'): RefundReason {
  if (reason === 'HoldInvalidated') return 'InvalidatedBookingPayment';
  if (reason === 'ClaimsUnavailable' || reason === 'PolicyNotAccepted') return 'UnconfirmableBookingPayment';
  return 'ExpiredBookingPayment';
}

/**
 * PAY-01, GEN-11: the owner outcome contract requires `invalidationCause` exactly for `HoldInvalidated`. Returns
 * the integrity code of a violation, or null. A violation is never compensated automatically: the settlement
 * rolls back and stays flagged for reconciliation, and no cause is invented.
 */
export function notConfirmableContractViolation(reason: BookingNotConfirmableReason | 'LateSuccess', cause: HoldInvalidationCause | null): string | null {
  if (reason === 'HoldInvalidated') return cause === null ? 'invalidation_cause_missing' : null;
  return cause === null ? null : 'unexpected_invalidation_cause';
}

/** Exponential recovery backoff from 30 s, capped at 15 minutes. */
export function nextRecoveryAttemptAt(now: Date, attemptCount: number): Date {
  const delaySeconds: number = Math.min(30 * 2 ** Math.max(0, attemptCount - 1), 900);
  return new Date(now.getTime() + delaySeconds * 1000);
}

export type StripeEventCategory = 'PaymentIntent' | 'Refund' | 'Ignored';

/** PAY-01/03: only PaymentIntent and Refund events drive reconciliation; everything else is acknowledged without effect. */
export function stripeEventCategory(eventType: string, objectType: string): StripeEventCategory {
  if (objectType === 'payment_intent' && eventType.startsWith('payment_intent.')) return 'PaymentIntent';
  if (objectType === 'refund' && (eventType.startsWith('refund.') || eventType === 'charge.refund.updated')) return 'Refund';
  return 'Ignored';
}

export type RefundInstructionCheck = { readonly valid: true } | { readonly valid: false; readonly reason: string };

/**
 * PAY-03: validate frozen cancellation facts from the owning booking domain against the paid amount.
 * Provider, expiry and invalidation compensation refund 100%; user cancellation follows the accepted tier.
 */
export function checkRefundInstruction(instruction: TrustedRefundInstruction, paidMinor: number): RefundInstructionCheck {
  const { amountMinor, reason, invalidationCause, policyBasis } = instruction;
  if (reason === 'FlightFareDifference' || reason === 'UnappliedFlightModification') return { valid: false, reason: 'Fare differences require the modification funding operation, not cancellation settlement' };
  if (instruction.currency !== PLATFORM_CURRENCY) return { valid: false, reason: 'Refunds use the single EGP platform currency' };
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) return { valid: false, reason: 'Only a positive refund amount creates a refund' };
  if (amountMinor > paidMinor) return { valid: false, reason: 'A refund cannot exceed the paid amount' };
  if ((reason === 'InvalidatedBookingPayment') !== (invalidationCause !== null)) return { valid: false, reason: 'An invalidation cause is required exactly for invalidated-booking refunds' };
  if (reason === 'UserCancellation') {
    let expected: number;
    try { expected = policyRefundMinor(paidMinor, policyBasis.refundPercentage); } catch { return { valid: false, reason: 'The accepted policy tier percentage is invalid' }; }
    return expected === amountMinor ? { valid: true } : { valid: false, reason: 'The refund amount does not match the accepted cancellation tier' };
  }
  if (policyBasis.refundPercentage !== 100 || amountMinor !== paidMinor) return { valid: false, reason: 'Provider, expiry and invalidation refunds return the full paid amount' };
  return { valid: true };
}
