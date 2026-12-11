import { Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, PipelineStage, QueryFilter, Types } from 'mongoose';
import { TransactionScope, transactionSession } from '../../database/transaction';
import { ApiException } from '../../platform/http';
import { AccountsService } from '../accounts/accounts.service';
import type {
  AdminBookingCriteria, AdminBookingDomainPage, BookingHoldInvalidation, BookingLifecycleOperations,
  BookingProvider, BookingProviderReader, LifecycleProviderStatus, ProviderStatusChange,
} from '../accounts/booking-lifecycle.contracts';
import type { PublicAuthorSummary } from '../accounts/contracts';
import type { AirportFacts } from '../reference/contracts';
import { ReferenceService } from '../reference/reference.service';
import type { AirlineRecord } from './airlines.service';
import { BookingSummaryView, FlightBookingPresenter, FlightBookingSummaryRecord } from './flight-booking.presenter';
import type { FlightModificationRecord } from './flight-modification.records';
import { FlightBookingRecord, StoredInvalidation } from './flight-booking.records';
import { releaseFlightHoldClaims } from './flight-inventory';
import { FlightHoldsService } from './flight-holds.service';
import type { FlightRecord } from './flight-views';
import { utcToLocalFlightTime } from './flights.time';

type Arrival = Pick<FlightRecord, '_id' | 'arrivalAt' | 'arrivalAirportCode'>;
type Departure = Pick<FlightRecord, 'departureLocalDate' | 'airlineId'>;
interface ScheduleRow {
  readonly _id: Types.ObjectId;
  readonly ownerId: Types.ObjectId;
  readonly status: FlightBookingRecord['status'];
  readonly arrival: Arrival | null;
}
interface AdminBookingRow extends FlightBookingSummaryRecord {
  readonly status: FlightBookingRecord['status'];
  readonly arrival: Arrival | null;
  readonly departure: Departure | null;
}

function flightLookup(
  index: 0 | -1, output: 'departures' | 'arrivals', projection: Readonly<Record<string, 1>>,
): PipelineStage.Lookup {
  return {
    $lookup: {
      from: 'flights',
      let: { flightId: { $arrayElemAt: ['$segments.flightId', index] } },
      pipeline: [{ $match: { $expr: { $eq: ['$_id', '$$flightId'] } } }, { $project: projection }],
      as: output,
    },
  };
}

const lookupArrival: PipelineStage.Lookup = flightLookup(-1, 'arrivals', { arrivalAt: 1, arrivalAirportCode: 1 });
const lookupDeparture: PipelineStage.Lookup = flightLookup(0, 'departures', { departureLocalDate: 1, airlineId: 1 });
const setArrival: PipelineStage.Set = { $set: { arrival: { $ifNull: [{ $first: '$arrivals' }, null] } } };

function requireArrival(booking: Pick<ScheduleRow, '_id' | 'arrival'>): Arrival {
  if (booking.arrival === null) throw new Error(`Flight booking ${booking._id.toHexString()} is missing its final flight`);
  return booking.arrival;
}

function requireId(id: string, message: string): Types.ObjectId {
  if (!Types.ObjectId.isValid(id)) throw new ApiException(400, 'INVALID_ID', message);
  return new Types.ObjectId(id);
}

/** Flight-owned account/provider lifecycle effects and read-only admin booking visibility. */
/** BON-01: an internal caller passed something that is not a booking id; this is a programming error. */
function providerReadId(value: string, what: string): Types.ObjectId {
  if (!/^[0-9a-fA-F]{24}$/.test(value)) throw new Error(`Invalid ${what} id for a provider read: ${JSON.stringify(value)}`);
  return new Types.ObjectId(value);
}

@Injectable()
export class FlightAccountLifecycleService implements BookingLifecycleOperations, BookingProviderReader {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel('Flight') private readonly flights: Model<FlightRecord>,
    @InjectModel('Airline') private readonly airlines: Model<AirlineRecord>,
    @InjectModel('FlightBooking') private readonly bookings: Model<FlightBookingRecord>,
    @InjectModel('FlightModification') private readonly modifications: Model<FlightModificationRecord>,
    private readonly holds: FlightHoldsService,
    private readonly accounts: AccountsService,
    private readonly reference: ReferenceService,
    private readonly presenter: FlightBookingPresenter,
  ) {}

  /** ACC-12/15/16: release all held legs once, without extending a deadline or changing confirmed inventory. */
  async invalidatePendingHolds(input: BookingHoldInvalidation, scope: TransactionScope): Promise<readonly string[]> {
    if (input.target === 'Hotel') return [];
    const session: ClientSession = transactionSession(this.connection, scope);
    const id: Types.ObjectId = requireId(input.id, 'Invalid flight hold subject');
    await this.holds.invalidateUnpaidModifications(input.target === 'User' ? { ownerId: id, epoch: input.eligibilityEpoch } : { airlineId: id, epoch: input.eligibilityEpoch }, input.effectiveAt, scope);
    const match: QueryFilter<FlightBookingRecord> = input.target === 'User'
      ? { ownerId: id, ownerEligibilityEpoch: { $lt: input.eligibilityEpoch } }
      : { segments: { $elemMatch: { airlineId: id, airlineEligibilityEpoch: { $lt: input.eligibilityEpoch } } } };
    const bookings: FlightBookingRecord[] = await this.bookings.find({ ...match, status: 'PendingPayment', invalidation: null })
      .session(session).lean<FlightBookingRecord[]>().exec();
    const owners: Set<string> = new Set<string>();
    const invalidation: StoredInvalidation = {
      sourceKind: input.target,
      sourceId: id,
      sourceEligibilityEpoch: input.eligibilityEpoch,
      effectiveAt: input.effectiveAt,
      reason: input.target === 'User' ? 'TravellerIneligible' : 'ProviderDeactivated',
    };
    for (const booking of bookings) {
      if (booking.holdExpiresAt.getTime() <= input.effectiveAt.getTime()) {
        await this.holds.expireInScope(booking._id, input.effectiveAt, scope);
        continue;
      }
      const released = await releaseFlightHoldClaims(this.flights, booking, input.effectiveAt, session);
      const result = await this.bookings.updateOne(
        { _id: booking._id, revision: booking.revision, status: 'PendingPayment', invalidation: null },
        { $set: { invalidation, inventoryReleasedAt: input.effectiveAt, inventoryClaims: released.claims, flightMemberships: released.memberships }, $inc: { revision: 1 } },
        { session },
      ).exec();
      if (result.matchedCount !== 1) throw new ApiException(409, 'STATE_CONFLICT', 'A flight hold changed during account or airline deactivation. Retry the request.');
      owners.add(booking.ownerId.toHexString());
    }
    return [...owners];
  }

  /** ACC-12: confirmed trips block account removal until the last leg's current arrival. */
  async hasIncompleteConfirmedBooking(ownerId: string, now: Date, scope: TransactionScope): Promise<boolean> {
    const id: Types.ObjectId = requireId(ownerId, 'Invalid flight booking account');
    const session: ClientSession = transactionSession(this.connection, scope);
    const rows: ScheduleRow[] = await this.scheduleRows({ ownerId: id, status: 'Confirmed' }, session);
    for (const row of rows) {
      const arrival: Arrival = requireArrival(row);
      if (arrival.arrivalAt > now) return true;
      // Serialize against a concurrent edit of the effective arrival used by this decision.
      const guard = await this.flights.updateOne(
        { _id: arrival._id, arrivalAt: arrival.arrivalAt }, { $inc: { revision: 1 } }, { session, timestamps: false },
      ).exec();
      if (guard.matchedCount !== 1) throw new ApiException(409, 'STATE_CONFLICT', 'A flight schedule changed while checking the account. Retry the request.');
    }
    return false;
  }

  /** ACC-15: change only the airline's eligibility and revision in the caller's transaction. */
  async setProviderStatus(id: string, status: LifecycleProviderStatus, now: Date, scope: TransactionScope): Promise<ProviderStatusChange | null> {
    const airlineId: Types.ObjectId = requireId(id, 'Invalid airline identifier');
    const session: ClientSession = transactionSession(this.connection, scope);
    const updated: ProviderStatusChange | null = await this.airlines.findOneAndUpdate(
      { _id: airlineId, status: { $ne: status } },
      { $set: { status, eligibilityChangedAt: now }, $inc: { eligibilityEpoch: 1, revision: 1 } },
      { returnDocument: 'after', session },
    ).select('eligibilityEpoch revision -_id').lean<ProviderStatusChange>().exec();
    if (updated === null && !await this.airlines.exists({ _id: airlineId }).session(session)) {
      throw new ApiException(404, 'NOT_FOUND', 'Airline not found');
    }
    return updated;
  }

  /** ACC-15: select travelers with a live hold or a confirmed trip that has not finally arrived. */
  async listAffectedProviderTravellers(id: string, now: Date, scope: TransactionScope): Promise<readonly string[]> {
    const airlineId: Types.ObjectId = requireId(id, 'Invalid airline identifier');
    const session: ClientSession = transactionSession(this.connection, scope);
    const rows: ScheduleRow[] = await this.scheduleRows({
      'segments.airlineId': airlineId,
      $or: [{ status: 'Confirmed' }, { status: 'PendingPayment', invalidation: null, holdExpiresAt: { $gt: now } }],
    }, session);
    return [...new Set(rows.filter((row: ScheduleRow): boolean => row.status === 'PendingPayment'
      || requireArrival(row).arrivalAt > now).map((row: ScheduleRow): string => row.ownerId.toHexString()))];
  }

  /** ACC-17: use current airport-local dates and report effective status without mutating bookings. */
  async listAdminBookings(criteria: AdminBookingCriteria, limit: number, scope: TransactionScope): Promise<AdminBookingDomainPage> {
    const session: ClientSession = transactionSession(this.connection, scope);
    const now: Date = new Date();
    const date: { $gte?: string; $lte?: string } = {
      ...(criteria.fromDate === null ? {} : { $gte: criteria.fromDate }),
      ...(criteria.toDate === null ? {} : { $lte: criteria.toDate }),
    };
    const filter: Record<string, unknown> = {
      ...(criteria.status === null ? {} : { status: criteria.status }),
      ...(Object.keys(date).length === 0 ? {} : { 'departure.departureLocalDate': date }),
    };
    const selection: PipelineStage[] = [
      { $project: { ownerId: 1, status: 1, reference: 1, totalUsdMinor: 1, holdExpiresAt: 1, invalidation: 1, cancellation: 1, 'segments.flightId': 1 } },
      lookupDeparture, lookupArrival, setArrival,
      {
        $set: {
          departure: { $ifNull: [{ $first: '$departures' }, null] },
          status: {
            $switch: {
              branches: [
                { case: { $and: [{ $eq: ['$status', 'PendingPayment'] }, { $lte: ['$holdExpiresAt', now] }] }, then: 'Expired' },
                { case: { $and: [{ $eq: ['$status', 'Confirmed'] }, { $ne: ['$arrival', null] }, { $lte: ['$arrival.arrivalAt', now] }] }, then: 'Completed' },
              ],
              default: '$status',
            },
          },
        },
      },
      { $match: filter },
    ];
    const [count]: { total: number }[] = await this.bookings.aggregate<{ total: number }>([...selection, { $count: 'total' }]).session(session).exec();
    const total: number = count?.total ?? 0;
    const take: number = Math.min(limit, total);
    if (take === 0) return { items: [], total };
    const rows: AdminBookingRow[] = await this.bookings.aggregate<AdminBookingRow>([
      ...selection, { $sort: { 'departure.departureLocalDate': -1, _id: -1 } }, { $limit: take },
    ]).session(session).exec();
    const authors: readonly PublicAuthorSummary[] = await this.accounts.readPublicAuthors(rows.map((row: AdminBookingRow): string => row.ownerId.toHexString()));
    const owners: ReadonlyMap<string, PublicAuthorSummary> = new Map(authors.map((author: PublicAuthorSummary): [string, PublicAuthorSummary] => [author.accountId, author]));
    const items: BookingSummaryView[] = [];
    for (const row of rows) {
      const departure: Departure | null = row.departure;
      const arrival: Arrival = requireArrival(row);
      if (departure === null) throw new Error(`Flight booking ${row._id.toHexString()} is missing its first flight`);
      const airline: Pick<AirlineRecord, 'name'> | null = await this.airlines.findById(departure.airlineId, { name: 1 })
        .session(session).lean<Pick<AirlineRecord, 'name'>>().exec();
      const owner: PublicAuthorSummary | undefined = owners.get(row.ownerId.toHexString());
      if (airline === null || owner === undefined) throw new Error(`Flight booking ${row._id.toHexString()} is missing its airline or owner`);
      const airport: AirportFacts = await this.reference.airportFacts(arrival.arrivalAirportCode, scope);
      items.push(await this.presenter.summary(
        row, owner, airline.name, departure.departureLocalDate,
        utcToLocalFlightTime(arrival.arrivalAt, airport.timeZone).date, 'Hidden',
      ));
    }
    return { items, total };
  }

  private scheduleRows(filter: QueryFilter<FlightBookingRecord>, session: ClientSession): Promise<ScheduleRow[]> {
    return this.bookings.aggregate<ScheduleRow>([
      { $match: filter }, lookupArrival, setArrival, { $project: { ownerId: 1, status: 1, arrival: 1 } },
    ]).session(session).exec();
  }

  /**
   * BON-01: the airline each requested booking's revenue belongs to (the outbound, first segment's airline, matching the
   * admin booking list and the outbound cancellation tiers) with the airline's current name. Reads only.
   */
  /** A positive-delta capture (including a subsequently compensated capture) is attributed to the frozen proposed outbound airline. */
  async readModificationCashProviders(requests: readonly { readonly bookingId: string; readonly modificationId: string }[], scope: TransactionScope): Promise<ReadonlyMap<string, BookingProvider>> {
    const session: ClientSession = transactionSession(this.connection, scope);
    const ids: Types.ObjectId[] = [...new Set(requests.map(row => row.modificationId))].map(value => providerReadId(value, 'flight modification'));
    if (!ids.length) return new Map();
    const journals: Pick<FlightModificationRecord, '_id' | 'bookingId' | 'revenueAirlineId' | 'paymentAcceptance'>[] = await this.modifications.find({ _id: { $in: ids } })
      .select('bookingId revenueAirlineId paymentAcceptance').session(session).lean<Pick<FlightModificationRecord, '_id' | 'bookingId' | 'revenueAirlineId' | 'paymentAcceptance'>[]>().exec();
    const byId = new Map(journals.map(row => [row._id.toHexString(), row]));
    const airlines: Pick<AirlineRecord, '_id' | 'name'>[] = await this.airlines.find({ _id: { $in: journals.map(row => row.revenueAirlineId) } })
      .select('name').session(session).lean<Pick<AirlineRecord, '_id' | 'name'>[]>().exec();
    const names = new Map(airlines.map(row => [row._id.toHexString(), row.name]));
    const result: Map<string, BookingProvider> = new Map();
    for (const request of requests) {
      const journal = byId.get(request.modificationId);
      if (!journal || journal.bookingId.toHexString() !== request.bookingId || !journal.paymentAcceptance) throw new Error('Modification cash has no matching accepted journal');
      const providerId: string = journal.revenueAirlineId.toHexString();
      const providerName: string | undefined = names.get(providerId);
      if (providerName === undefined) throw new Error('Modification cash airline does not exist');
      result.set(request.modificationId, { bookingId: request.bookingId, providerId, providerName });
    }
    return result;
  }

  async readBookingProviders(bookingIds: readonly string[], scope: TransactionScope): Promise<readonly BookingProvider[]> {
    const session: ClientSession = transactionSession(this.connection, scope);
    const ids: Types.ObjectId[] = [...new Set(bookingIds)].map((id: string): Types.ObjectId => providerReadId(id, 'flight booking'));
    if (ids.length === 0) return [];
    const bookings: { _id: Types.ObjectId; segments: { airlineId: Types.ObjectId }[] }[] = await this.bookings.find({ _id: { $in: ids } })
      .select('_id segments.airlineId').session(session).lean<{ _id: Types.ObjectId; segments: { airlineId: Types.ObjectId }[] }[]>().exec();
    if (bookings.length !== ids.length) throw new Error(`Payments reference ${ids.length - bookings.length} flight booking(s) that do not exist`);
    const outbound: Map<string, Types.ObjectId> = new Map(bookings.map((booking): [string, Types.ObjectId] => {
      const first: { airlineId: Types.ObjectId } | undefined = booking.segments[0];
      if (first === undefined) throw new Error(`Flight booking ${booking._id.toHexString()} has no segment`);
      return [booking._id.toHexString(), first.airlineId];
    }));
    // The first applied outbound replacement retains the initial booking's
    // original airline. Later replacements must never rewrite its past cash.
    const history: Pick<FlightModificationRecord, 'bookingId' | 'original'>[] = await this.modifications.find({
      bookingId: { $in: ids }, status: 'Applied', segmentIndex: 0,
    }).sort({ sourceBookingRevision: 1, _id: 1 }).select('bookingId original.airlineId').session(session)
      .lean<Pick<FlightModificationRecord, 'bookingId' | 'original'>[]>().exec();
    const seen: Set<string> = new Set<string>();
    for (const row of history) {
      const key: string = row.bookingId.toHexString();
      if (!seen.has(key)) { outbound.set(key, row.original.airlineId); seen.add(key); }
    }
    const airlines: Pick<AirlineRecord, '_id' | 'name'>[] = await this.airlines.find({ _id: { $in: [...outbound.values()] } })
      .select('_id name').session(session).lean<Pick<AirlineRecord, '_id' | 'name'>[]>().exec();
    const names: ReadonlyMap<string, string> = new Map(airlines.map((airline): [string, string] => [airline._id.toHexString(), airline.name]));
    return ids.map((id: Types.ObjectId): BookingProvider => {
      const airlineId: Types.ObjectId | undefined = outbound.get(id.toHexString());
      const name: string | undefined = airlineId === undefined ? undefined : names.get(airlineId.toHexString());
      if (airlineId === undefined || name === undefined) throw new Error(`The airline of flight booking ${id.toHexString()} does not exist`);
      return { bookingId: id.toHexString(), providerId: airlineId.toHexString(), providerName: name };
    });
  }
}
