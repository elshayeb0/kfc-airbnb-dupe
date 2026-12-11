import type { RefundOperations } from '../payments/payment.contracts';
import type { TransactionScope } from '../../database/transaction';
import type { HoldInvalidationCause, RefundPolicyBasis } from '../payments/payment.types';
import type { NotificationWriter } from '../shared/shared.contracts';

/**
 * HTL-17/18/21 settlement contract, hotel side (proposal following the PR #33 review decisions).
 *
 * Hotels OFFERS `HotelSettlementOperations` (token `HOTEL_SETTLEMENT_OPERATIONS`): narrow, transaction-scoped
 * operations Payments calls through one integration layer. Every operation runs inside the caller's
 * transaction and rechecks ownership, eligibility, the original deadline and owned claims itself.
 *
 * Hotels NEEDS two ports, provided by that integration layer (fail-closed until it exists):
 * - `HOTEL_NOTIFICATION_WRITER`: Shared's NotificationWriter, so confirmation notifications commit with the booking.
 * - `HOTEL_REFUND_REQUESTS`: Payments resolves the succeeded payment for the booking and records the refund;
 *   payment and attempt identities never leave Payments.
 *
 * Shapes mirror the PR #33 `PaymentBookingSource` proposal for `bookingKind: 'Hotel'`; the integration layer
 * adapts them, so neither feature module imports the other.
 */

/** PAY-01/02: the facts Payments needs about a hotel hold. */
export interface HotelPaymentFacts {
  readonly currency: 'EGP';
  readonly bookingId: string;
  readonly ownerId: string;
  readonly status: 'PendingPayment' | 'Confirmed' | 'Completed' | 'Expired' | 'Cancelled';
  readonly totalMinor: number;
  readonly holdExpiresAtEpochSeconds: number;
  readonly invalidated: boolean;
  readonly policyFingerprint: string;
  /** ISO 8601 UTC instant set by the hotel domain's own clock; null until the owner accepts. */
  readonly policyAcceptedAt: string | null;
  /** PAY-03: the `HTL-` reference once confirmed (kept after a later cancellation); null for a hold that was never confirmed. */
  readonly bookingReference: string | null;
}

/** PAY-02: the accepted hotel policy snapshot of a hold. */
export interface HotelHeldPolicies {
  readonly bookingId: string;
  readonly ownerId: string;
  readonly version: number;
  readonly policyFingerprint: string;
  readonly acceptedAt: string | null;
  readonly hotelPolicy: {
    readonly version: number;
    readonly timeZone: string;
    readonly checkInTime: string;
    readonly checkOutTime: string;
    readonly tiers: readonly { readonly daysBefore: number; readonly refundPercentage: number }[];
  };
}

export interface HotelPolicyAcceptanceCommand {
  readonly bookingId: string;
  readonly actorId: string;
  readonly policyFingerprint: string;
}
export type HotelPolicyAcceptanceResult =
  | { readonly accepted: true; readonly policyFingerprint: string; readonly acceptedAt: string }
  | { readonly accepted: false; readonly reason: 'BookingNotFound' | 'FingerprintMismatch' | 'BookingNotAcceptable' };

export interface HotelConfirmationCommand {
  readonly bookingId: string;
  readonly paymentId: string;
  readonly providerSucceededAt: Date;
}
export type HotelConfirmationResult =
  | { readonly outcome: 'Confirmed' | 'AlreadyConfirmed'; readonly bookingReference: string }
  | { readonly outcome: 'NotConfirmable'; readonly reason: HotelNotConfirmableReason; readonly invalidationCause: HoldInvalidationCause | null };

/**
 * PAY-01, GEN-11, HTL-17: why a paid hotel hold cannot be confirmed. Same values and meaning as the Payments
 * `BookingNotConfirmableReason` owner outcome contract (approved by Ziad on 19 Nov 2026, merged with PR #33).
 * The owner checks in this order and returns the first that applies:
 * `NotPendingPayment`; `HoldInvalidated` (a real source invalidation, cause required); `HoldExpired` (success not
 * strictly before the original deadline); `PolicyNotAccepted` (no valid acceptance evidence, PAY-02);
 * `ClaimsUnavailable` (the exact expected room-night claims are missing, released, substituted or extra).
 * `invalidationCause` is non-null exactly for `HoldInvalidated`; a cause is never invented. On any NotConfirmable
 * the hotel books no claim and writes no notification; Payments compensates the captured charge.
 */
export type HotelNotConfirmableReason = 'HoldExpired' | 'HoldInvalidated' | 'NotPendingPayment' | 'ClaimsUnavailable' | 'PolicyNotAccepted';

export type HotelHoldExpiryResult = { readonly outcome: 'Expired' | 'AlreadyFinal' | 'NotYetDue' };

/** HTL-17/18, PAY-01/02: what Hotels offers Payments (through the integration layer). */
export interface HotelSettlementOperations {
  /** Returns null when the booking does not exist. */
  readPaymentFacts(bookingId: string, scope: TransactionScope): Promise<HotelPaymentFacts | null>;
  /** Returns null when the booking does not exist. */
  readHeldPolicies(bookingId: string, scope: TransactionScope): Promise<HotelHeldPolicies | null>;
  recordPolicyAcceptance(command: HotelPolicyAcceptanceCommand, scope: TransactionScope): Promise<HotelPolicyAcceptanceResult>;
  confirmPaidBooking(command: HotelConfirmationCommand, scope: TransactionScope): Promise<HotelConfirmationResult>;
  expireUnpaidHold(bookingId: string, scope: TransactionScope): Promise<HotelHoldExpiryResult>;
}
export const HOTEL_SETTLEMENT_OPERATIONS: unique symbol = Symbol('HOTEL_SETTLEMENT_OPERATIONS');

/** HTL-17, GEN-01: Shared's NotificationWriter as seen by Hotels (provided by the integration layer). */
export type HotelNotificationWriter = NotificationWriter;
export const HOTEL_NOTIFICATION_WRITER: unique symbol = Symbol('HOTEL_NOTIFICATION_WRITER');

/** HTL-21, PAY-03: frozen cancellation facts Hotels hands to Payments; never a client-chosen amount. */
export interface HotelCancellationRefund {
  readonly bookingId: string;
  readonly recipientId: string;
  readonly amountMinor: number;
  readonly currency: 'EGP';
  readonly policyBasis: RefundPolicyBasis;
}
/**
 * HTL-21, PAY-03: Payments looks up the succeeded payment of an authorized cancellation and records the refund
 * in the same transaction. Hotels never stores payment or attempt identities.
 */
export interface HotelRefundRequests extends Pick<RefundOperations, 'readRefund'> {
  requestCancellationRefund(refund: HotelCancellationRefund, scope: TransactionScope): Promise<void>;
}
export const HOTEL_REFUND_REQUESTS: unique symbol = Symbol('HOTEL_REFUND_REQUESTS');
