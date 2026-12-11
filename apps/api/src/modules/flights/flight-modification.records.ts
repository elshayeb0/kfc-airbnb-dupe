import type { Types } from 'mongoose';
import type { StoredMembership, StoredPolicySnapshot, StoredSegment } from './flight-booking.records';

/** FLT-27 internal journal; only owning transaction code may create/release claims. */
export type ModificationReleaseReason = 'Expired' | 'BookingClosed' | 'FlightChanged' | 'AccountInvalidated' | 'ProviderInvalidated' | 'SettlementRejected';

export interface FlightModificationRecord {
  readonly _id: Types.ObjectId;
  readonly bookingId: Types.ObjectId;
  readonly ownerId: Types.ObjectId;
  readonly requestKey: string;
  readonly requestFingerprint: string;
  readonly quoteFingerprint: string;
  readonly sourceBookingRevision: number;
  readonly ownerEligibilityEpoch: number;
  readonly segmentIndex: number;
  /** Outbound airline of the proposed booking; immutable cash attribution for this top-up. */
  readonly revenueAirlineId: Types.ObjectId;
  readonly original: StoredSegment;
  readonly replacement: StoredSegment;
  readonly originalPolicy: StoredPolicySnapshot;
  readonly replacementPolicy: StoredPolicySnapshot;
  readonly originalTotalUsdMinor: number;
  readonly replacementTotalUsdMinor: number;
  readonly originalDepartureAt: Date;
  readonly heldAt: Date;
  readonly deadline: Date;
  readonly status: 'Held' | 'Released' | 'Applied';
  readonly application: ModificationApplicationEvidence | null;
  readonly paymentAcceptance: ModificationPaymentAcceptance | null;
  readonly releasedAt: Date | null;
  readonly releaseReason: ModificationReleaseReason | null;
  readonly revision: number;
}

/** Frozen evidence of an applied change; no original membership interval is discarded. */
export interface ModificationApplicationEvidence {
  readonly appliedAt: Date;
  readonly priorBookingRevision: number;
  readonly originalMembership: StoredMembership;
  readonly replacementConfirmedRevision: number;
  readonly financialKind: 'EqualFare' | 'AdditionalPayment' | 'FareRefund';
  readonly financialAmountUsdMinor: number;
  readonly paymentId: Types.ObjectId | null;
  readonly refundIds: readonly Types.ObjectId[];
}

/** Accepted positive-delta terms bound to the exact Payments-owned logical payment. */
export interface ModificationPaymentAcceptance {
  readonly acceptedAt: Date;
  readonly paymentId: Types.ObjectId;
}
