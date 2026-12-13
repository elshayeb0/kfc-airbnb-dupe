import { Types } from 'mongoose';
import type { FlightBookingStatus, FlightCabinClass } from './contracts';
import type { PassengerCategory, StoredTierRule } from './flight-booking.rules';

/** Private shapes of the flightBookings collection; other domains use the narrow operations instead. */
export interface StoredPassengerCharge {
  readonly passengerId: Types.ObjectId; readonly category: PassengerCategory; readonly occupiesSeat: boolean;
  readonly fareMinor: number; readonly extraBagWeightsKg: readonly number[]; readonly extraBaggageMinor: number;
}
export interface StoredSegmentBaggage {
  readonly version: number; readonly freeBagCount: number; readonly maxBagWeightKg: number;
  readonly extraBagUnitPriceMinor: number; readonly maxExtraBagCount: number;
}
export interface StoredSegment {
  readonly flightId: Types.ObjectId; readonly airlineId: Types.ObjectId; readonly airlineEligibilityEpoch: number;
  readonly flightEligibilityEpoch: number; readonly flightRevision: number; readonly cabinClass: FlightCabinClass;
  readonly flightNumber: string; readonly departureAirportCode: string; readonly arrivalAirportCode: string;
  readonly selectedDepartureAt: Date; readonly selectedArrivalAt: Date; readonly cabinFareMinor: number; readonly priceVersion: number;
  readonly passengerCharges: readonly StoredPassengerCharge[]; readonly seatCount: number; readonly totalMinor: number;
  readonly baggagePolicy: StoredSegmentBaggage;
}
export interface StoredPassenger { readonly passengerId: Types.ObjectId; readonly fullName: string; readonly dateOfBirth: string; readonly passportOrIdNumber: string }
export type ClaimDisposition = 'Held' | 'Booked' | 'Released' | 'Consumed';
export interface StoredClaim {
  readonly flightId: Types.ObjectId; readonly cabinClass: FlightCabinClass; readonly seatCount: number;
  readonly disposition: ClaimDisposition; readonly releasedAt: Date | null; readonly consumedAt: Date | null;
}
export interface StoredMembership {
  readonly flightId: Types.ObjectId; readonly heldFromRevision: number; readonly heldUntilRevision: number | null;
  readonly confirmedFromRevision: number | null; readonly confirmedUntilRevision: number | null;
}
export type InvalidationReason = 'FlightCancelled' | 'TravellerIneligible' | 'ProviderDeactivated';
export interface StoredInvalidation {
  readonly sourceKind: 'User' | 'Airline' | 'Hotel' | 'Flight'; readonly sourceId: Types.ObjectId; readonly sourceEligibilityEpoch: number;
  readonly effectiveAt: Date; readonly reason: InvalidationReason;
}
export interface StoredCancellation { readonly actorId: Types.ObjectId; readonly cause: 'User' | 'Provider'; readonly refundMinor: number; readonly policyVersion: number; readonly occurredAt: Date }
export interface StoredPolicySnapshot { readonly version: number; readonly tiers: readonly StoredTierRule[] }

export interface FlightBookingRecord {
  readonly currency: 'EGP';
  readonly _id: Types.ObjectId; readonly ownerId: Types.ObjectId; readonly reference?: string; readonly status: FlightBookingStatus;
  readonly segments: readonly StoredSegment[]; readonly passengers: readonly StoredPassenger[]; readonly totalMinor: number;
  readonly policySnapshot: StoredPolicySnapshot; readonly policyAcceptedAt?: Date;
  readonly holdCreatedAtEpochSeconds: number; readonly holdExpiresAtEpochSeconds: number; readonly holdExpiresAt: Date;
  readonly ownerEligibilityEpoch: number; readonly invalidation: StoredInvalidation | null; readonly inventoryReleasedAt: Date | null;
  readonly flightMemberships: readonly StoredMembership[]; readonly inventoryClaims: readonly StoredClaim[];
  readonly clientRequestKey: string; readonly requestFingerprint: string;
  readonly confirmedAt?: Date; readonly completedAt?: Date; readonly expiredAt?: Date; readonly cancelledAt?: Date;
  readonly cancellation?: StoredCancellation; readonly revision: number; readonly createdAt?: Date;
}

/** Claims and memberships after one flight's held seats are released. Pure; returns new arrays. */
export function releaseHeldClaims(booking: FlightBookingRecord, flightRevisions: ReadonlyMap<string, number>, at: Date): { readonly claims: StoredClaim[]; readonly memberships: StoredMembership[] } {
  return {
    claims: booking.inventoryClaims.map((claim: StoredClaim): StoredClaim => claim.disposition === 'Held' ? { ...claim, disposition: 'Released', releasedAt: at } : claim),
    memberships: booking.flightMemberships.map((membership: StoredMembership): StoredMembership => {
      const revision: number | undefined = flightRevisions.get(membership.flightId.toHexString());
      return revision !== undefined && membership.heldUntilRevision === null ? { ...membership, heldUntilRevision: revision } : membership;
    }),
  };
}
