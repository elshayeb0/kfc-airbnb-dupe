import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { ApiException } from '../../platform/http';
import { Actor, assertHotelScope } from '../accounts/actor';
import { ReferenceService } from '../reference/reference.service';
import { cheapestNightlyPrice, DateRange, FreeRoom, hotelQualifies, localToday } from './hotel-availability';
import { HotelInventoryReader, toFreeRoom } from './hotel-inventory.reader';
import { assertStayDates, HotelRecord, isHotelBookable, NO_RATING, parseObjectId, RatingSummary, RoomRecord, StoredPolicy, StoredTier, toHotelView } from './hotel-records';
import type { HotelSearchOperations, HotelStaySearch } from './contracts';
import type { HotelInputDto, HotelPage, HotelPatchDto, HotelPoliciesInputDto, HotelSort, HotelView } from './hotels.dto';

/** HTL-02/11: a stay plus the party it must hold. */
export interface StayRequest {
  readonly stay: DateRange;
  readonly guests: number;
  readonly rooms: number;
}

/** HTL-11/12: normalized search criteria; the HTTP layer turns omitted values into explicit nulls/ones. */
export interface HotelSearchCriteria extends StayRequest {
  readonly cityId: string | null;
  readonly countryCode: string | null;
  readonly minNightlyPriceUsdMinor: number | null;
  readonly maxNightlyPriceUsdMinor: number | null;
  readonly minRating: number | null;
  readonly sort: HotelSort | null;
  readonly page: number;
}

interface SearchResult { readonly hotel: HotelRecord; readonly price: number; readonly rating: RatingSummary }

const PAGE_SIZE = 10 as const;
/** The westernmost civil time zone: a date before its "today" is in the past everywhere on Earth. */
const EARLIEST_TIME_ZONE: string = 'Etc/GMT+12';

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

/** HTL-11/12: validate search inputs every caller must respect. */
function assertSearchCriteria(criteria: HotelSearchCriteria, now: Date): void {
  if (criteria.cityId === null && criteria.countryCode === null) {
    throw new ApiException(400, 'HOTEL_SEARCH_LOCATION_REQUIRED', 'Search by city or by country');
  }
  assertStayDates(criteria.stay, localToday(EARLIEST_TIME_ZONE, now));
  if (criteria.minNightlyPriceUsdMinor !== null && criteria.maxNightlyPriceUsdMinor !== null && criteria.minNightlyPriceUsdMinor > criteria.maxNightlyPriceUsdMinor) {
    throw new ApiException(400, 'HOTEL_SEARCH_PRICE_RANGE_INVALID', 'The minimum nightly price cannot exceed the maximum');
  }
}

/** HTL-12: inclusive price bounds and a minimum rating that excludes unrated hotels. */
function passesFilters(result: SearchResult, criteria: HotelSearchCriteria): boolean {
  if (criteria.minNightlyPriceUsdMinor !== null && result.price < criteria.minNightlyPriceUsdMinor) return false;
  if (criteria.maxNightlyPriceUsdMinor !== null && result.price > criteria.maxNightlyPriceUsdMinor) return false;
  if (criteria.minRating === null) return true;
  return result.rating.averageRating !== null && result.rating.averageRating >= criteria.minRating;
}

/** HTL-12: requested ordering with the hotel id as the stable tie-breaker; unrated hotels sort last by rating. */
function compareResults(sort: HotelSort | null): (left: SearchResult, right: SearchResult) => number {
  return (left: SearchResult, right: SearchResult): number => {
    const byId: number = left.hotel._id.toString().localeCompare(right.hotel._id.toString());
    if (sort === 'PriceAsc') return left.price - right.price || byId;
    if (sort === 'PriceDesc') return right.price - left.price || byId;
    if (sort === 'RatingDesc') return (right.rating.averageRating ?? 0) - (left.rating.averageRating ?? 0) || byId;
    return byId;
  };
}

@Injectable()
export class HotelsService implements HotelSearchOperations {
  constructor(
    @InjectModel('Hotel') private readonly hotels: Model<HotelRecord>,
    @InjectModel('Room') private readonly rooms: Model<RoomRecord>,
    private readonly references: ReferenceService,
    private readonly inventory: HotelInventoryReader,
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
    return toHotelView(created.toObject<HotelRecord>(), NO_RATING, null);
  }

  /** HTL-02: public details of an active hotel; the assigned moderator may also see an inactive one. */
  async getHotel(actor: Actor | null, hotelId: string): Promise<HotelView> {
    const record: HotelRecord = await this.loadVisibleHotel(actor, hotelId);
    return toHotelView(record, await this.ratingOf(record), null);
  }

  /**
   * HTL-02/12: details for a searched stay. The cheapest qualifying nightly price is the cheapest free room,
   * reported only when the hotel can hold the party in the requested number of rooms; otherwise it is null.
   */
  async getHotelForStay(actor: Actor | null, hotelId: string, request: StayRequest, now: Date): Promise<HotelView> {
    const record: HotelRecord = await this.loadVisibleHotel(actor, hotelId);
    assertStayDates(request.stay, localToday(record.timeZone, now));
    const freeRooms: FreeRoom[] = isHotelBookable(record) ? (await this.freeRoomsByHotel([record], request.stay, now)).get(record._id.toString()) ?? [] : [];
    const price: number | null = hotelQualifies(freeRooms, request.rooms, request.guests) ? cheapestNightlyPrice(freeRooms) : null;
    return toHotelView(record, await this.ratingOf(record), price);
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
    if (samePolicies(current, input)) return toHotelView(current, await this.ratingOf(current), null);
    const timeZone: string = await this.verifiedZone(current.cityId, current.countryCode);
    return this.saveChanges(current, {
      timeZone, checkInTime: input.checkInTime, checkOutTime: input.checkOutTime,
      cancellationPolicy: {
        version: (current.cancellationPolicy?.version ?? 0) + 1,
        tiers: input.tiers.map((tier: { daysBefore: number; refundPercentage: number }): StoredTier => ({ daysBeforeCheckIn: tier.daysBefore, refundPercentage: tier.refundPercentage })),
      },
    });
  }

  /**
   * HTL-11/ITN-25: the exported cross-domain search. It is the same search as GET /hotels/search for one city,
   * with no price, rating or sort filters, so every availability and date rule stays in this domain.
   */
  async searchStays(request: HotelStaySearch, now: Date): Promise<HotelPage> {
    return this.searchHotels({
      cityId: request.cityId, countryCode: null, stay: { startDate: request.checkInDate, endDate: request.checkOutDate },
      guests: request.guests, rooms: request.rooms, minNightlyPriceUsdMinor: null, maxNightlyPriceUsdMinor: null,
      minRating: null, sort: null, page: request.page,
    }, now);
  }

  /**
   * HTL-11/12: active, fully configured hotels in the city/country that have enough free rooms for the whole
   * stay to hold every guest. Filters run before stable ten-item paging. A hotel whose local "today" is
   * already past the check-in date is excluded, so time zones never let a past stay through.
   */
  async searchHotels(criteria: HotelSearchCriteria, now: Date): Promise<HotelPage> {
    assertSearchCriteria(criteria, now);
    const candidates: HotelRecord[] = (await this.hotels.find({
      status: 'Active', checkInTime: { $ne: null }, checkOutTime: { $ne: null }, cancellationPolicy: { $ne: null },
      ...(criteria.cityId === null ? {} : { cityId: criteria.cityId }),
      ...(criteria.countryCode === null ? {} : { countryCode: criteria.countryCode }),
    }).lean<HotelRecord[]>().exec()).filter((hotel: HotelRecord): boolean => criteria.stay.startDate >= localToday(hotel.timeZone, now));
    const freeByHotel: Map<string, FreeRoom[]> = await this.freeRoomsByHotel(candidates, criteria.stay, now);
    const ratings: Map<string, RatingSummary> = await this.inventory.ratings(candidates.map((hotel: HotelRecord): Types.ObjectId => hotel._id));
    const results: SearchResult[] = candidates.flatMap((hotel: HotelRecord): SearchResult[] => {
      const freeRooms: FreeRoom[] = freeByHotel.get(hotel._id.toString()) ?? [];
      const price: number | null = cheapestNightlyPrice(freeRooms);
      if (price === null || !hotelQualifies(freeRooms, criteria.rooms, criteria.guests)) return [];
      return [{ hotel, price, rating: ratings.get(hotel._id.toString()) ?? NO_RATING }];
    }).filter((result: SearchResult): boolean => passesFilters(result, criteria)).sort(compareResults(criteria.sort));
    const pageItems: SearchResult[] = results.slice((criteria.page - 1) * PAGE_SIZE, criteria.page * PAGE_SIZE);
    return {
      items: pageItems.map((result: SearchResult): HotelView => toHotelView(result.hotel, result.rating, result.price)),
      page: criteria.page, pageSize: PAGE_SIZE, total: results.length,
    };
  }

  /** HTL-11/15: free rooms of each hotel for the stay, grouped by hotel id. */
  private async freeRoomsByHotel(hotels: readonly HotelRecord[], stay: DateRange, now: Date): Promise<Map<string, FreeRoom[]>> {
    if (hotels.length === 0) return new Map();
    const rooms: RoomRecord[] = await this.rooms.find({ hotelId: { $in: hotels.map((hotel: HotelRecord): Types.ObjectId => hotel._id) }, status: 'Active' }).lean<RoomRecord[]>().exec();
    const free: RoomRecord[] = await this.inventory.freeRooms(rooms, stay, now);
    const grouped: Map<string, FreeRoom[]> = new Map();
    for (const room of free) grouped.set(room.hotelId.toString(), [...(grouped.get(room.hotelId.toString()) ?? []), toFreeRoom(room)]);
    return grouped;
  }

  /** HTL-02: hide a deactivated hotel from everyone except its assigned moderator. */
  private async loadVisibleHotel(actor: Actor | null, hotelId: string): Promise<HotelRecord> {
    const record: HotelRecord = await this.loadHotel(hotelId);
    if (record.status !== 'Active' && !isAssignedModerator(actor, hotelId)) throw new ApiException(404, 'HOTEL_NOT_FOUND', 'Hotel not found');
    return record;
  }

  private async ratingOf(record: HotelRecord): Promise<RatingSummary> {
    return (await this.inventory.ratings([record._id])).get(record._id.toString()) ?? NO_RATING;
  }

  /** HTL-01: the reference city must exist, agree with the country and have one authoritative zone. */
  private async verifiedZone(cityId: string, countryCode: string): Promise<string> {
    const city = await this.references.hotelCityFacts(cityId, null);
    if (city.countryCode !== countryCode) throw new ApiException(400, 'HOTEL_CITY_COUNTRY_MISMATCH', `City ${cityId} does not belong to country ${countryCode}`);
    return city.timeZone;
  }

  private async loadHotel(hotelId: string): Promise<HotelRecord> {
    const record: HotelRecord | null = await this.hotels.findById(parseObjectId(hotelId, 'HOTEL_NOT_FOUND', 'Hotel not found')).lean<HotelRecord>().exec();
    if (record === null) throw new ApiException(404, 'HOTEL_NOT_FOUND', 'Hotel not found');
    return record;
  }

  /** Optimistic write: it succeeds only if nobody changed the hotel since it was read. */
  private async saveChanges(current: HotelRecord, changes: Record<string, unknown>): Promise<HotelView> {
    const updated: HotelRecord | null = await this.hotels
      .findOneAndUpdate({ _id: current._id, revision: current.revision }, { $set: changes, $inc: { revision: 1 } }, { returnDocument: 'after' })
      .lean<HotelRecord>().exec();
    if (updated === null) throw new ApiException(409, 'HOTEL_REVISION_CONFLICT', 'The hotel changed while you were editing; reload it and retry');
    return toHotelView(updated, await this.ratingOf(updated), null);
  }
}
