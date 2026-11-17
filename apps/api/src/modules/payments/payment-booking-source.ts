import type { TransactionScope } from '../../database/transaction';
import type { BookingKind } from './payment.types';

/**
 * PAY-01/02/04: trusted booking facts Payments needs from the owning Flights/Hotels domain.
 *
 * PROPOSAL, NOT APPROVED: `policyFingerprint` and `policyAcceptedAt` are not yet part of the
 * approved `FlightBookingFacts`/`HotelBookingFacts` contracts. Until Flights/Hotels expose an
 * approved implementation, this payments-local interface is satisfied only by test stand-ins.
 */
export interface PaymentBookingFacts {
  readonly bookingKind: BookingKind;
  readonly bookingId: string;
  readonly ownerId: string;
  readonly status: 'PendingPayment' | 'Confirmed' | 'Completed' | 'Expired' | 'Cancelled';
  readonly totalUsdMinor: number;
  readonly holdExpiresAtEpochSeconds: number;
  readonly invalidated: boolean;
  readonly policyFingerprint: string;
  /** ISO 8601 UTC instant recorded by the owning booking domain; null until the owner accepts. */
  readonly policyAcceptedAt: string | null;
}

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
  readonly extraBagUnitPriceUsdMinor: number;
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
export interface PaymentBookingSource {
  /** Returns null when the booking does not exist. */
  readPaymentBookingFacts(bookingKind: BookingKind, bookingId: string, scope: TransactionScope): Promise<PaymentBookingFacts | null>;
  /** Returns null when the booking does not exist. */
  readHeldPolicies(bookingKind: BookingKind, bookingId: string, scope: TransactionScope): Promise<HeldBookingPolicies | null>;
  recordPolicyAcceptance(command: PolicyAcceptanceCommand, scope: TransactionScope): Promise<PolicyAcceptanceResult>;
}

export const PAYMENT_BOOKING_SOURCE: unique symbol = Symbol('PAYMENT_BOOKING_SOURCE');
