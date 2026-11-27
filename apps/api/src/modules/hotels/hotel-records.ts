import type { MediaAttachmentRead } from '../shared/shared.contracts';
import { Types } from 'mongoose';
import { BadRequestException } from '@nestjs/common';
import { ApiException } from '../../platform/http';
import { hotelReadiness } from './contracts';
import type { DateRange } from './hotel-availability';
import type { HotelPoliciesView, HotelTierView, HotelView, RoomView } from './hotels.dto';

/** Private stored shapes of the hotel domain. They never leave this module. */
export interface StoredTier { readonly daysBeforeCheckIn: number; readonly refundPercentage: number }
export interface StoredPolicy { readonly version: number; readonly tiers: readonly StoredTier[] }
export interface HotelRecord {
  readonly _id: Types.ObjectId;
  readonly name: string;
  readonly address: string;
  readonly description: string;
  readonly cityId: string;
  readonly countryCode: string;
  readonly timeZone: string;
  readonly starClass: number;
  readonly amenities: readonly string[];
  readonly photoAssetIds: readonly Types.ObjectId[];
  readonly status: 'Active' | 'Deactivated';
  readonly checkInTime: string | null;
  readonly checkOutTime: string | null;
  readonly cancellationPolicy: StoredPolicy | null;
  readonly revision: number;
  readonly eligibilityEpoch: number;
  readonly eligibilityChangedAt: Date;
}
export interface RoomRecord {
  readonly _id: Types.ObjectId;
  readonly hotelId: Types.ObjectId;
  readonly roomNumber: string;
  readonly type: string;
  readonly bedCount: number;
  readonly maxOccupancy: number;
  readonly nightlyPriceUsdMinor: number;
  readonly status: 'Active' | 'Deactivated';
  readonly priceVersion: number;
  readonly hasReservationHistory: boolean;
  readonly revision: number;
}
export interface RangeRecord {
  readonly _id: Types.ObjectId;
  readonly roomId: Types.ObjectId;
  readonly kind: 'Bookable' | 'Blocked';
  readonly startDate: string;
  readonly endDate: string;
}
export interface ClaimRecord {
  readonly roomId: Types.ObjectId;
  readonly bookingId: Types.ObjectId;
  readonly stayDate: string;
  readonly state: 'Held' | 'Booked';
  readonly holdExpiresAt: Date | null;
}
export interface BookingStatusRecord {
  readonly _id: Types.ObjectId;
  readonly status: 'PendingPayment' | 'Confirmed' | 'Completed' | 'Expired' | 'Cancelled';
  readonly reference?: string;
}

export interface RoomSnapshotRecord {
  readonly roomId: Types.ObjectId;
  readonly roomNumber: string;
  readonly type: string;
  readonly bedCount: number;
  readonly maxOccupancy: number;
  readonly adultCount: number;
  readonly childrenAges: readonly number[];
  readonly nightlyPriceUsdMinor: number;
  readonly priceVersion: number;
  readonly stayTotalUsdMinor: number;
}
export interface HotelBookingRecord {
  readonly _id: Types.ObjectId;
  readonly ownerId: Types.ObjectId;
  readonly hotelId: Types.ObjectId;
  readonly reference?: string;
  readonly status: 'PendingPayment' | 'Confirmed' | 'Completed' | 'Expired' | 'Cancelled';
  readonly checkInDate: string;
  readonly checkOutDate: string;
  readonly rooms: readonly RoomSnapshotRecord[];
  readonly nightCount: number;
  readonly totalUsdMinor: number;
  readonly policySnapshot: { readonly version: number; readonly timeZone: string; readonly checkInTime: string; readonly checkOutTime: string; readonly tiers: readonly StoredTier[] };
  readonly policyAcceptedAt?: Date;
  readonly holdExpiresAt: Date;
  readonly holdCreatedAtEpochSeconds: number;
  readonly holdExpiresAtEpochSeconds: number;
  readonly ownerEligibilityEpoch: number;
  readonly hotelEligibilityEpoch: number;
  readonly effectiveCheckInAt: Date;
  readonly effectiveCompletionAt: Date;
  readonly invalidation: { readonly reason: 'FlightCancelled' | 'TravellerIneligible' | 'ProviderDeactivated' } | null;
  readonly inventoryReleasedAt: Date | null;
  readonly confirmedAt?: Date;
  readonly cancelledAt?: Date;
  readonly cancellation?: BookingCancellationRecord;
  readonly clientRequestKey: string;
  readonly requestFingerprint: string;
  readonly revision: number;
}
/** HTL-21: frozen facts of a traveller cancellation. */
export interface BookingCancellationRecord {
  readonly actorId: Types.ObjectId;
  readonly cause: string;
  readonly refundUsdMinor: number;
  readonly policyVersion: number;
  readonly occurredAt: Date;
}
export interface ReviewRecord {
  readonly _id: Types.ObjectId;
  readonly hotelBookingId: Types.ObjectId;
  readonly hotelId: Types.ObjectId;
  readonly authorId: Types.ObjectId;
  readonly rating: number;
  readonly body?: string;
  readonly moderationState: 'Visible' | 'Hidden';
  readonly deletedAt: Date | null;
  readonly reply: ReviewReplyRecord | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}
/** HTL-26: stored hotel reply; only body and timestamps leave this domain. */
export interface ReviewReplyRecord {
  readonly body: string;
  readonly authorId: Types.ObjectId;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** HTL-02/12: public rating aggregate over visible, non-deleted reviews. */
export interface RatingSummary { readonly averageRating: number | null; readonly ratingCount: number }
export const NO_RATING: RatingSummary = { averageRating: null, ratingCount: 0 };

/** Accept only canonical 24-character identifiers; anything else is reported exactly like a missing record. */
export function parseObjectId(value: string, notFoundCode: string, notFoundMessage: string): Types.ObjectId {
  if (!Types.ObjectId.isValid(value) || new Types.ObjectId(value).toString() !== value.toLowerCase()) {
    throw new ApiException(404, notFoundCode, notFoundMessage);
  }
  return new Types.ObjectId(value);
}

/** HTL-04/11: a half-open range needs real dates and a strictly later end date. */
export function assertValidRange(range: DateRange, code: string, label: string): void {
  if (!(range.endDate > range.startDate)) throw new ApiException(400, code, `${label} end date ${range.endDate} must be after start date ${range.startDate}`);
}

/** HTL-11: checkout must follow check-in and the stay cannot start before the given local `today`. */
export function assertStayDates(stay: DateRange, today: string): void {
  assertValidRange(stay, 'HOTEL_STAY_DATES_INVALID', 'Stay');
  if (stay.startDate < today) throw new ApiException(400, 'HOTEL_STAY_IN_PAST', `Check-in date ${stay.startDate} is in the past`);
}

/**
 * HTL-01/05: PATCH fields may be omitted but never null, whoever calls the operation. Rejected with the standard
 * 400 and one field error per null field (the HTTP DTO already enforces this; this protects non-HTTP callers).
 */
export function assertNoNullFields(patch: object): void {
  const nullFields: string[] = Object.entries(patch).filter(([, value]: [string, unknown]): boolean => value === null).map(([field]: [string, unknown]): string => field);
  if (nullFields.length === 0) return;
  const fieldErrors = nullFields.map((field: string) => ({ field, code: 'notNull', message: `${field} cannot be null` }));
  throw new BadRequestException({ message: fieldErrors.map((error) => error.message), fieldErrors });
}

/** True for MongoDB duplicate-key errors, so a unique index can report a specific conflict. */
export function isDuplicateKeyError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
}

/** HTL-01/11: only an active hotel with check-in/out times and a cancellation policy can be booked. */
export function isHotelBookable(record: HotelRecord): boolean {
  return record.status === 'Active' && hotelReadiness(record).ready;
}

/** HTL-09/10: map the configured cancellation and local check-in/out policy. */
export function toHotelPoliciesView(record: HotelRecord): HotelPoliciesView | null {
  const policy: StoredPolicy | null = record.cancellationPolicy;
  return policy !== null && record.checkInTime !== null && record.checkOutTime !== null
    ? {
      version: policy.version, timeZone: record.timeZone, checkInTime: record.checkInTime, checkOutTime: record.checkOutTime,
      tiers: policy.tiers.map((tier: StoredTier): HotelTierView => ({ daysBefore: tier.daysBeforeCheckIn, refundPercentage: tier.refundPercentage })),
    }
    : null;
}

/** HTL-01/02/09/10/12: map a stored hotel to the agreed API shape with its current photos (GEN-08). */
export function toHotelView(record: HotelRecord, rating: RatingSummary, cheapestNightlyPriceUsdMinor: number | null, photos: readonly MediaAttachmentRead[]): HotelView {
  return {
    id: record._id.toString(), name: record.name, address: record.address, cityId: record.cityId, countryCode: record.countryCode,
    description: record.description, starClass: record.starClass, amenities: [...record.amenities], photos: [...photos],
    status: record.status, policies: toHotelPoliciesView(record), averageRating: rating.averageRating, ratingCount: rating.ratingCount,
    cheapestQualifyingNightlyPriceUsdMinor: cheapestNightlyPriceUsdMinor, bookable: isHotelBookable(record),
  };
}

/** HTL-03/05: map a stored room to the API shape, without a stay total. */
export function toRoomView(record: RoomRecord): RoomView {
  return {
    id: record._id.toString(), hotelId: record.hotelId.toString(), roomNumber: record.roomNumber, type: record.type,
    bedCount: record.bedCount, maxOccupancy: record.maxOccupancy, nightlyPriceUsdMinor: record.nightlyPriceUsdMinor, status: record.status,
  };
}

/** HTL-15: map a free room with the total price of the searched stay (nightly price times nights). */
export function toPricedRoomView(record: RoomRecord, nights: number): RoomView {
  return { ...toRoomView(record), stayTotalUsdMinor: exactStayTotalUsdMinor(record, nights) };
}

/**
 * HTL-15: the exact stay total in USD cents (nightly price times nights), computed without floating-point
 * rounding. A total beyond the safe-integer money range is rejected with an actionable error, never rounded.
 */
export function exactStayTotalUsdMinor(record: RoomRecord, nights: number): number {
  const exact: bigint = BigInt(record.nightlyPriceUsdMinor) * BigInt(nights);
  if (exact > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new ApiException(400, 'HOTEL_STAY_TOTAL_TOO_LARGE',
      `The ${nights}-night total for room ${record.roomNumber} exceeds the largest exact USD cent amount (${Number.MAX_SAFE_INTEGER}); search a shorter stay`);
  }
  return Number(exact);
}
