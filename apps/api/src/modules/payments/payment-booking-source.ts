import type { TransactionScope } from '../../database/transaction';
import type { BookingKind, HoldInvalidationCause } from './payment.types';

/**
 * PAY-01/02/04: trusted booking facts Payments needs from the owning Flights/Hotels domain.
 *
 * PROPOSAL, NOT APPROVED: `policyFingerprint` and `policyAcceptedAt` are not yet part of the
 * approved `FlightBookingFacts`/`HotelBookingFacts` contracts. Until Flights/Hotels expose an
 * approved implementation, this payments-local interface is satisfied only by test stand-ins.
 */
export interface PaymentBookingFacts {
  readonly currency: 'EGP';
  readonly bookingKind: BookingKind;
  readonly bookingId: string;
  readonly ownerId: string;
  readonly status: 'PendingPayment' | 'Confirmed' | 'Completed' | 'Expired' | 'Cancelled';
  readonly totalMinor: number;
  readonly holdExpiresAtEpochSeconds: number;
  readonly invalidated: boolean;
  readonly policyFingerprint: string;
  /** ISO 8601 UTC instant recorded by the owning booking domain; null until the owner accepts. */
  readonly policyAcceptedAt: string | null;
  /** `FLT-`/`HTL-` reference once confirmed; null for held or never-confirmed bookings. */
  readonly bookingReference: string | null;
}

/**
 * PAY-01, GEN-11 (PAY-SETTLE proposal): confirm a held booking with a verified provider success.
 * The owning domain rechecks, in the caller's transaction, that the booking is still PendingPayment,
 * not invalidated or released, its claims are still owned, and `providerSucceededAt` is strictly before
 * the original hold deadline. It never revives an expired or released booking.
 */
export interface BookingConfirmationCommand {
  readonly bookingKind: BookingKind;
  readonly bookingId: string;
  readonly paymentId: string;
  readonly providerSucceededAt: Date;
}
/**
 * PAY-01, GEN-11 (owner outcome contract approved by Ziad on 19 Nov 2026). The owner checks in this order and returns
 * the first that applies: `NotPendingPayment`; `HoldInvalidated` (a real source invalidation, cause required);
 * `HoldExpired` (success not strictly before the original deadline); `PolicyNotAccepted` (no valid acceptance
 * evidence); `ClaimsUnavailable` (the exact expected claims are missing, released, substituted or extra, with no
 * source invalidation). `invalidationCause` is non-null exactly for `HoldInvalidated`; a cause is never invented.
 * A transient owner failure is thrown for bounded retry, never reported as an outcome. On any NotConfirmable the
 * owner books no claim and sends no notification.
 */
export type BookingNotConfirmableReason = 'HoldExpired' | 'HoldInvalidated' | 'NotPendingPayment' | 'ClaimsUnavailable' | 'PolicyNotAccepted';
export type BookingConfirmationResult =
  | { readonly outcome: 'Confirmed' | 'AlreadyConfirmed'; readonly bookingReference: string }
  | { readonly outcome: 'NotConfirmable'; readonly reason: BookingNotConfirmableReason; readonly invalidationCause: HoldInvalidationCause | null };

/**
 * PAY-01, GEN-11 (PAY-SETTLE proposal): expire an unpaid hold whose original deadline has passed. The owning
 * domain checks the deadline with its own clock and releases still-owned inventory exactly once.
 */
export interface HoldExpiryCommand {
  readonly bookingKind: BookingKind;
  readonly bookingId: string;
}
export type HoldExpiryResult = { readonly outcome: 'Expired' | 'AlreadyFinal' | 'NotYetDue' };

export interface PolicyTier {
  readonly daysBefore: number;
  readonly refundPercentage: number;
}
export interface CancellationPolicySnapshot {
  readonly version: number;
  readonly tiers: readonly PolicyTier[];
}
export interface BaggagePolicySnapshot {
  readonly version: number;
  readonly extraBagUnitPriceMinor: number;
  readonly maxExtraBagCount: number;
}
export interface HotelPolicySnapshot {
  readonly version: number;
  readonly timeZone: string;
  readonly checkInTime: string;
  readonly checkOutTime: string;
  readonly tiers: readonly PolicyTier[];
}
/**
 * PAY-02: the held booking's accepted-policy snapshot, in the catalog `BookingPolicies` field shapes.
 * PROPOSAL, NOT APPROVED: supplied by Flights (cancellation + per-leg baggage) or Hotels
 * (cancellation + local check-in/out times and zone). `ownerId` lets Payments conceal foreign bookings.
 */
export interface HeldBookingPolicies {
  readonly bookingKind: BookingKind;
  readonly bookingId: string;
  readonly ownerId: string;
  readonly version: number;
  readonly policyFingerprint: string;
  readonly acceptedAt: string | null;
  readonly flightPolicy: CancellationPolicySnapshot | null;
  readonly baggagePolicies: readonly BaggagePolicySnapshot[];
  readonly hotelPolicy: HotelPolicySnapshot | null;
}

/**
 * PAY-02: acceptance of the held booking's policy snapshot. The caller supplies no timestamp:
 * the owning booking operation sets `acceptedAt` from its own server clock.
 */
export interface PolicyAcceptanceCommand {
  readonly bookingKind: BookingKind;
  readonly bookingId: string;
  readonly actorId: string;
  readonly policyFingerprint: string;
}

export type PolicyAcceptanceResult =
  | { readonly accepted: true; readonly policyFingerprint: string; readonly acceptedAt: string }
  | { readonly accepted: false; readonly reason: 'BookingNotFound' | 'FingerprintMismatch' | 'BookingNotAcceptable' };

/**
 * PAY-01/02: the owning booking domain enforces ownership, held state and fingerprint for acceptance,
 * sets `acceptedAt` from its own server clock, rejects unless that instant is strictly before the
 * original hold deadline, and never overwrites an earlier acceptance. Payments never receives a foreign model.
 */
/** FLT-27: facts frozen by Payments and explicitly accepted by the owning Flights journal.
 * Implementations must guard booking/claim/eligibility in the supplied transaction.
 * No client or unverified provider response may supply these facts. */
export interface ModificationPaymentIdentity {
  readonly modificationId: string;
  readonly bookingId: string;
  readonly ownerId: string;
  readonly paymentId: string;
  readonly amountMinor: number;
  readonly originalTotalMinor: number;
  readonly replacementTotalMinor: number;
  readonly quoteFingerprint: string;
  readonly deadline: Date;
}
export interface ModificationCaptureCommand extends ModificationPaymentIdentity {
  readonly providerSucceededAt: Date;
}
export type ModificationCaptureResult = { readonly outcome: 'Applied' | 'Compensate' };
export interface ModificationFareRefundIdentity {
  readonly modificationId: string;
  readonly bookingId: string;
  readonly ownerId: string;
  readonly refundId: string;
  readonly originalTotalMinor: number;
  readonly replacementTotalMinor: number;
  readonly quoteFingerprint: string;
  readonly deadline: Date;
}
export interface ModificationPaymentOwner {
  /** Verify the exact durable allocation is part of an applied lower-fare journal. */
  authorizeFareRefund?(identity: ModificationFareRefundIdentity, scope: TransactionScope): Promise<boolean>;
  /** Verify current accepted terms, active claim and eligible owner. Must write a revision guard. */
  authorizeSubmission(identity: ModificationPaymentIdentity, scope: TransactionScope): Promise<boolean>;
  /** Atomically apply or release the replacement. Compensate must preserve the original booking. */
  settleVerifiedCapture(command: ModificationCaptureCommand, scope: TransactionScope): Promise<ModificationCaptureResult>;
  /** True when an intent must be cancelled, including expiry or invalidation. */
  shouldCancel(identity: ModificationPaymentIdentity, scope: TransactionScope): Promise<boolean>;
  /** Release the exact claim after verified intent cancellation; idempotent. */
  expireCancelledIntent(identity: ModificationPaymentIdentity, scope: TransactionScope): Promise<HoldExpiryResult>;
  /** Payments has atomically fenced an expired CreateIntent action before its first submission. */
  expireUnsubmittedIntent(identity: ModificationPaymentIdentity, scope: TransactionScope): Promise<HoldExpiryResult>;
}

export interface PaymentBookingSource {
  /** Absent until the complete Flights owner is connected; all modification provider operations fail closed. */
  readonly modificationPayments?: ModificationPaymentOwner;
  /** Returns null when the booking does not exist. */
  readPaymentBookingFacts(bookingKind: BookingKind, bookingId: string, scope: TransactionScope): Promise<PaymentBookingFacts | null>;
  /** Returns null when the booking does not exist. */
  readHeldPolicies(bookingKind: BookingKind, bookingId: string, scope: TransactionScope): Promise<HeldBookingPolicies | null>;
  recordPolicyAcceptance(command: PolicyAcceptanceCommand, scope: TransactionScope): Promise<PolicyAcceptanceResult>;
  /**
   * PAY-01/GEN-11 (Ziad's 19 Nov decision): the owner rechecks eligibility, the original deadline and its owned
   * claims, and writes the booking confirmation notification itself through Shared's NotificationWriter in this
   * scope. Payments never sends a booking confirmation notification; it only appends refund outcome notifications.
   */
  confirmPaidBooking(command: BookingConfirmationCommand, scope: TransactionScope): Promise<BookingConfirmationResult>;
  expireUnpaidHold(command: HoldExpiryCommand, scope: TransactionScope): Promise<HoldExpiryResult>;
}

export const PAYMENT_BOOKING_SOURCE: unique symbol = Symbol('PAYMENT_BOOKING_SOURCE');
