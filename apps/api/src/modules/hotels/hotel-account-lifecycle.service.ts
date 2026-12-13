import { Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, QueryFilter, Types } from 'mongoose';
import type {
  AdminBookingCriteria, AdminBookingDomainPage, BookingHoldInvalidation, BookingProvider, BookingProviderReader, ProviderStatusChange,
} from '../accounts/booking-lifecycle.contracts';
import { TransactionScope, transactionSession } from '../../database/transaction';
import { ApiException } from '../../platform/http';
import { HotelBookingPresenter } from './hotel-booking.presenter';
import { ClaimRecord, HotelBookingRecord, HotelRecord, parseObjectId } from './hotel-records';
import { groupFilter } from './reservation-rules';

/** BON-01: an internal caller passed something that is not a booking id; this is a programming error. */
function providerReadId(value: string, what: string): Types.ObjectId {
  if (!/^[0-9a-fA-F]{24}$/.test(value)) throw new Error(`Invalid ${what} id for a provider read: ${JSON.stringify(value)}`);
  return new Types.ObjectId(value);
}

@Injectable()
export class HotelAccountLifecycleService implements BookingProviderReader {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel('Hotel') private readonly hotels: Model<HotelRecord>,
    @InjectModel('HotelBooking') private readonly bookings: Model<HotelBookingRecord>,
    @InjectModel('RoomNightInventory') private readonly claims: Model<ClaimRecord>,
    private readonly presenter: HotelBookingPresenter,
  ) {}

  /** ACC-12: block self-deactivation through the accepted checkout instant, including stays in progress. */
  async hasIncompleteConfirmedBooking(ownerId: string, now: Date, scope: TransactionScope): Promise<boolean> {
    const session: ClientSession = transactionSession(this.connection, scope);
    const booking = await this.bookings.exists({
      ownerId: parseObjectId(ownerId, 'ACCOUNT_NOT_FOUND', 'Account not found'),
      status: 'Confirmed',
      effectiveCompletionAt: { $gt: now },
    }).session(session).exec();
    return booking !== null;
  }

  /** ACC-12/15/16: release the entire stay's Held claims while keeping the original hold deadline. */
  async invalidatePendingHolds(input: BookingHoldInvalidation, scope: TransactionScope): Promise<readonly string[]> {
    const session: ClientSession = transactionSession(this.connection, scope);
    if (input.target === 'Airline') throw new ApiException(400, 'INVALID_PROVIDER_KIND', 'Hotel holds require a user or hotel source');
    const sourceId: Types.ObjectId = parseObjectId(input.id, 'NOT_FOUND', 'Eligibility source not found');
    const filter: QueryFilter<HotelBookingRecord> = {
      status: 'PendingPayment',
      invalidation: null,
      holdExpiresAt: { $gt: input.effectiveAt },
      ...(input.target === 'User'
        ? { ownerId: sourceId, ownerEligibilityEpoch: { $lt: input.eligibilityEpoch } }
        : { hotelId: sourceId, hotelEligibilityEpoch: { $lt: input.eligibilityEpoch } }),
    };
    const affected: Pick<HotelBookingRecord, '_id' | 'ownerId'>[] = await this.bookings.find(filter)
      .select('_id ownerId').session(session).lean<Pick<HotelBookingRecord, '_id' | 'ownerId'>[]>().exec();
    if (affected.length === 0) return [];
    const ids: Types.ObjectId[] = affected.map((booking): Types.ObjectId => booking._id);
    const result = await this.bookings.updateMany({ ...filter, _id: { $in: ids } }, {
      $set: {
        invalidation: {
          sourceKind: input.target, sourceId, sourceEligibilityEpoch: input.eligibilityEpoch, effectiveAt: input.effectiveAt,
          reason: input.target === 'User' ? 'TravellerIneligible' : 'ProviderDeactivated',
        },
        inventoryReleasedAt: input.effectiveAt,
      },
      $inc: { revision: 1 },
    }, { session }).exec();
    if (result.modifiedCount !== ids.length) throw new ApiException(409, 'STATE_CONFLICT', 'A hotel hold changed during eligibility invalidation; retry');
    await this.claims.deleteMany({ bookingId: { $in: ids }, state: 'Held' }, { session }).exec();
    return [...new Set(affected.map((booking): string => booking.ownerId.toHexString()))];
  }

  /** ACC-15: provider status and booking eligibility change together and an identical replay is inert. */
  async setProviderStatus(id: string, status: 'Active' | 'Deactivated', now: Date, scope: TransactionScope): Promise<ProviderStatusChange | null> {
    const session: ClientSession = transactionSession(this.connection, scope);
    const hotelId: Types.ObjectId = parseObjectId(id, 'HOTEL_NOT_FOUND', 'Hotel not found');
    const changed: Pick<HotelRecord, 'eligibilityEpoch' | 'revision'> | null = await this.hotels.findOneAndUpdate(
      { _id: hotelId, status: { $ne: status } },
      { $set: { status, eligibilityChangedAt: now }, $inc: { eligibilityEpoch: 1, revision: 1 } },
      { returnDocument: 'after', session },
    ).select('eligibilityEpoch revision').lean<Pick<HotelRecord, 'eligibilityEpoch' | 'revision'>>().exec();
    if (changed !== null) return { eligibilityEpoch: changed.eligibilityEpoch, revision: changed.revision };
    if (!(await this.hotels.exists({ _id: hotelId }).session(session).exec())) throw new ApiException(404, 'HOTEL_NOT_FOUND', 'Hotel not found');
    return null;
  }

  /** ACC-15: notify distinct travellers whose live hold or unfinished confirmation is affected. */
  async listAffectedProviderTravellers(id: string, now: Date, scope: TransactionScope): Promise<readonly string[]> {
    const session: ClientSession = transactionSession(this.connection, scope);
    const owners: Types.ObjectId[] = await this.bookings.distinct('ownerId', {
      hotelId: parseObjectId(id, 'HOTEL_NOT_FOUND', 'Hotel not found'),
      $or: [
        { status: 'PendingPayment', invalidation: null, holdExpiresAt: { $gt: now } },
        { status: 'Confirmed', effectiveCompletionAt: { $gt: now } },
      ],
    }).session(session).exec();
    return owners.map((owner: Types.ObjectId): string => owner.toHexString());
  }

  /** ACC-17: a read-only prefix sorted by accepted local check-in date and booking id. */
  async listAdminBookings(criteria: AdminBookingCriteria, limit: number, scope: TransactionScope): Promise<AdminBookingDomainPage> {
    const session: ClientSession = transactionSession(this.connection, scope);
    const now: Date = new Date();
    const group = criteria.status === 'Confirmed' ? 'Upcoming' : criteria.status === 'Completed' ? 'Past' : criteria.status;
    const fromDate = criteria.fromDate === null ? {} : { $gte: criteria.fromDate };
    const toDate = criteria.toDate === null ? {} : { $lte: criteria.toDate };
    const filter: QueryFilter<HotelBookingRecord> = {
      ...(group === null ? {} : groupFilter(group, now)),
      ...(criteria.fromDate === null && criteria.toDate === null ? {} : { checkInDate: { ...fromDate, ...toDate } }),
    };
    const total: number = await this.bookings.countDocuments(filter).session(session).exec();
    if (total === 0 || limit === 0) return { items: [], total };
    const bookings: HotelBookingRecord[] = await this.bookings.find(filter)
      .sort({ checkInDate: -1, _id: -1 }).limit(Math.min(limit, total)).session(session).lean<HotelBookingRecord[]>().exec();
    return { items: await this.presenter.presentSummaries(bookings, now, session), total };
  }

  /** BON-01: the hotel each requested booking's revenue belongs to, with the hotel's current name. Reads only. */
  async readBookingProviders(bookingIds: readonly string[], scope: TransactionScope): Promise<readonly BookingProvider[]> {
    const session: ClientSession = transactionSession(this.connection, scope);
    const ids: Types.ObjectId[] = [...new Set(bookingIds)].map((id: string): Types.ObjectId => providerReadId(id, 'hotel booking'));
    if (ids.length === 0) return [];
    const bookings: Pick<HotelBookingRecord, '_id' | 'hotelId'>[] = await this.bookings.find({ _id: { $in: ids } })
      .select('_id hotelId').session(session).lean<Pick<HotelBookingRecord, '_id' | 'hotelId'>[]>().exec();
    if (bookings.length !== ids.length) throw new Error(`Payments reference ${ids.length - bookings.length} hotel booking(s) that do not exist`);
    const hotelOf: ReadonlyMap<string, Types.ObjectId> = new Map(bookings.map((booking): [string, Types.ObjectId] => [booking._id.toHexString(), booking.hotelId]));
    const hotels: Pick<HotelRecord, '_id' | 'name'>[] = await this.hotels.find({ _id: { $in: [...hotelOf.values()] } })
      .select('_id name').session(session).lean<Pick<HotelRecord, '_id' | 'name'>[]>().exec();
    const names: ReadonlyMap<string, string> = new Map(hotels.map((hotel): [string, string] => [hotel._id.toHexString(), hotel.name]));
    return ids.map((id: Types.ObjectId): BookingProvider => {
      const hotelId: Types.ObjectId | undefined = hotelOf.get(id.toHexString());
      const name: string | undefined = hotelId === undefined ? undefined : names.get(hotelId.toHexString());
      if (hotelId === undefined || name === undefined) throw new Error(`The hotel of hotel booking ${id.toHexString()} does not exist`);
      return { bookingId: id.toHexString(), providerId: hotelId.toHexString(), providerName: name };
    });
  }
}
