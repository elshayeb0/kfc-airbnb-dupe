import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { ApiException } from '../../platform/http';
import { Actor, assertHotelScope } from '../accounts/actor';
import { ReferenceService } from '../reference/reference.service';
import { hotelReadiness } from './contracts';
import type { HotelInputDto, HotelPatchDto, HotelPoliciesInputDto, HotelPoliciesView, HotelTierView, HotelView } from './hotels.dto';

interface StoredTier { readonly daysBeforeCheckIn: number; readonly refundPercentage: number }
interface StoredPolicy { readonly version: number; readonly tiers: readonly StoredTier[] }
interface HotelRecord {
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

/** HTL-01: only an active administrator may create hotel profiles. */
function assertAdministrator(actor: Actor): void {
  if (actor.status !== 'Active' || actor.mustChangePassword || actor.role !== 'Administrator') {
    throw new ApiException(403, 'ROLE_FORBIDDEN', 'This operation requires an administrator');
  }
}

/** HTL-02/22: an assigned, active hotel moderator may inspect their own inactive hotel. */
function isAssignedModerator(actor: Actor | null, hotelId: string): boolean {
  return actor !== null && actor.status === 'Active' && !actor.mustChangePassword && actor.role === 'HotelModerator'
    && actor.moderatorAssignment?.kind === 'Hotel' && actor.moderatorAssignment.providerId === hotelId;
}

/** Reject anything that is not a canonical 24-character hotel identifier with the same 404 as a missing hotel. */
function parseHotelId(hotelId: string): Types.ObjectId {
  if (!Types.ObjectId.isValid(hotelId) || new Types.ObjectId(hotelId).toString() !== hotelId.toLowerCase()) {
    throw new ApiException(404, 'HOTEL_NOT_FOUND', 'Hotel not found');
  }
  return new Types.ObjectId(hotelId);
}

/** HTL-10: every cancellation threshold must be unique, whoever calls the operation. */
function assertUniqueThresholds(tiers: readonly { readonly daysBefore: number }[]): void {
  if (new Set(tiers.map((tier: { readonly daysBefore: number }): number => tier.daysBefore)).size !== tiers.length) {
    throw new ApiException(400, 'HOTEL_TIER_THRESHOLD_DUPLICATE', 'Cancellation thresholds must be unique');
  }
}

/** HTL-09/10: an identical policy request changes nothing, so a repeat has no duplicated effect. */
function samePolicies(record: HotelRecord, input: HotelPoliciesInputDto): boolean {
  const stored: StoredPolicy | null = record.cancellationPolicy;
  if (stored === null || record.checkInTime !== input.checkInTime || record.checkOutTime !== input.checkOutTime) return false;
  return stored.tiers.length === input.tiers.length && input.tiers.every((tier: { daysBefore: number; refundPercentage: number }): boolean =>
    stored.tiers.some((saved: StoredTier): boolean => saved.daysBeforeCheckIn === tier.daysBefore && saved.refundPercentage === tier.refundPercentage));
}

/** HTL-01/02/09/10: map a stored hotel to the agreed API shape; ratings, prices and photos arrive with later slices. */
function toHotelView(record: HotelRecord): HotelView {
  const policy: StoredPolicy | null = record.cancellationPolicy;
  const policies: HotelPoliciesView | null = policy !== null && record.checkInTime !== null && record.checkOutTime !== null
    ? {
      version: policy.version, timeZone: record.timeZone, checkInTime: record.checkInTime, checkOutTime: record.checkOutTime,
      tiers: policy.tiers.map((tier: StoredTier): HotelTierView => ({ daysBefore: tier.daysBeforeCheckIn, refundPercentage: tier.refundPercentage })),
    }
    : null;
  return {
    id: record._id.toString(), name: record.name, address: record.address, cityId: record.cityId, countryCode: record.countryCode,
    description: record.description, starClass: record.starClass, amenities: [...record.amenities], photos: [],
    status: record.status, policies, averageRating: null, ratingCount: 0, cheapestQualifyingNightlyPriceUsdMinor: null,
    bookable: record.status === 'Active' && hotelReadiness(record).ready,
  };
}

@Injectable()
export class HotelsService {
  constructor(
    @InjectModel('Hotel') private readonly hotels: Model<HotelRecord>,
    private readonly references: ReferenceService,
  ) {}

  /** HTL-01: an administrator creates an unconfigured profile; the zone comes from the reference city. */
  async createHotel(actor: Actor, input: HotelInputDto, now: Date): Promise<HotelView> {
    assertAdministrator(actor);
    const timeZone: string = await this.verifiedZone(input.cityId, input.countryCode);
    const created = await this.hotels.create({
      name: input.name, address: input.address, description: input.description, cityId: input.cityId,
      countryCode: input.countryCode, timeZone, starClass: input.starClass, amenities: input.amenities,
      photoAssetIds: [], status: 'Active', checkInTime: null, checkOutTime: null, cancellationPolicy: null,
      revision: 0, eligibilityEpoch: 0, eligibilityChangedAt: now,
    });
    return toHotelView(created.toObject<HotelRecord>());
  }

  /** HTL-02: public details of an active hotel; the assigned moderator may also see an inactive one. */
  async getHotel(actor: Actor | null, hotelId: string): Promise<HotelView> {
    const record: HotelRecord = await this.loadHotel(hotelId);
    if (record.status !== 'Active' && !isAssignedModerator(actor, hotelId)) throw new ApiException(404, 'HOTEL_NOT_FOUND', 'Hotel not found');
    return toHotelView(record);
  }

  /** HTL-01: the assigned moderator edits the profile; a changed city or country is re-verified. */
  async updateHotel(actor: Actor, hotelId: string, patch: HotelPatchDto): Promise<HotelView> {
    assertHotelScope(actor, hotelId);
    const supplied: [string, unknown][] = Object.entries(patch).filter(([, value]: [string, unknown]): boolean => value !== undefined);
    if (supplied.length === 0) throw new ApiException(400, 'HOTEL_PATCH_EMPTY', 'Supply at least one field to change');
    const current: HotelRecord = await this.loadHotel(hotelId);
    const locationChanged: boolean = patch.cityId !== undefined || patch.countryCode !== undefined;
    const timeZone: string = locationChanged
      ? await this.verifiedZone(patch.cityId ?? current.cityId, patch.countryCode ?? current.countryCode)
      : current.timeZone;
    return this.saveChanges(current, { ...Object.fromEntries(supplied), timeZone });
  }

  /** HTL-09/10: times and cancellation tiers are configured together and versioned. */
  async setPolicies(actor: Actor, hotelId: string, input: HotelPoliciesInputDto): Promise<HotelView> {
    assertHotelScope(actor, hotelId);
    assertUniqueThresholds(input.tiers);
    const current: HotelRecord = await this.loadHotel(hotelId);
    if (samePolicies(current, input)) return toHotelView(current);
    const timeZone: string = await this.verifiedZone(current.cityId, current.countryCode);
    return this.saveChanges(current, {
      timeZone, checkInTime: input.checkInTime, checkOutTime: input.checkOutTime,
      cancellationPolicy: {
        version: (current.cancellationPolicy?.version ?? 0) + 1,
        tiers: input.tiers.map((tier: { daysBefore: number; refundPercentage: number }): StoredTier => ({ daysBeforeCheckIn: tier.daysBefore, refundPercentage: tier.refundPercentage })),
      },
    });
  }

  /** HTL-01: the reference city must exist, agree with the country and have one authoritative zone. */
  private async verifiedZone(cityId: string, countryCode: string): Promise<string> {
    const city = await this.references.hotelCityFacts(cityId, null);
    if (city.countryCode !== countryCode) throw new ApiException(400, 'HOTEL_CITY_COUNTRY_MISMATCH', `City ${cityId} does not belong to country ${countryCode}`);
    return city.timeZone;
  }

  private async loadHotel(hotelId: string): Promise<HotelRecord> {
    const record: HotelRecord | null = await this.hotels.findById(parseHotelId(hotelId)).lean<HotelRecord>().exec();
    if (record === null) throw new ApiException(404, 'HOTEL_NOT_FOUND', 'Hotel not found');
    return record;
  }

  /** Optimistic write: it succeeds only if nobody changed the hotel since it was read. */
  private async saveChanges(current: HotelRecord, changes: Record<string, unknown>): Promise<HotelView> {
    const updated: HotelRecord | null = await this.hotels
      .findOneAndUpdate({ _id: current._id, revision: current.revision }, { $set: changes, $inc: { revision: 1 } }, { returnDocument: 'after' })
      .lean<HotelRecord>().exec();
    if (updated === null) throw new ApiException(409, 'HOTEL_REVISION_CONFLICT', 'The hotel changed while you were editing; reload it and retry');
    return toHotelView(updated);
  }
}