import type { Types } from 'mongoose';
import type { StoredPolicySnapshot, StoredSegment } from './flight-booking.records';

/** FLT-27 internal journal; only owning transaction code may create/release claims. */
export type ModificationReleaseReason = 'Expired' | 'BookingClosed' | 'FlightChanged' | 'AccountInvalidated' | 'ProviderInvalidated';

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
  readonly original: StoredSegment;
  readonly replacement: StoredSegment;
  readonly originalPolicy: StoredPolicySnapshot;
  readonly replacementPolicy: StoredPolicySnapshot;
  readonly originalTotalUsdMinor: number;
  readonly replacementTotalUsdMinor: number;
  readonly originalDepartureAt: Date;
  readonly heldAt: Date;
  readonly deadline: Date;
  readonly status: 'Held' | 'Released';
  readonly releasedAt: Date | null;
  readonly releaseReason: ModificationReleaseReason | null;
  readonly revision: number;
}
