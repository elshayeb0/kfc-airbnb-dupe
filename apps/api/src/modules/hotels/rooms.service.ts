import { Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import type { ClientSession, Connection, Model } from 'mongoose';
import { Types } from 'mongoose';
import { runDatabaseTransaction, TransactionScope, transactionSession } from '../../database/transaction';
import { ApiException } from '../../platform/http';
import { Actor, assertHotelScope } from '../accounts/actor';
import {
  addDays, calendarStatus, CalendarStatus, compareRanges, DateRange, hasInternalOverlap, localToday, nightCount, rangeContains, rangesOverlap, RoomCalendarFacts,
} from './hotel-availability';
import { HotelRequestKeys, requestFingerprint } from './hotel-idempotency';
import { HotelInventoryReader, ReservedNights } from './hotel-inventory.reader';
import {
  assertNoNullFields, assertStayDates, assertValidRange, ClaimRecord, HotelRecord, isDuplicateKeyError, isHotelBookable, parseObjectId, RangeRecord, RoomRecord, toPricedRoomView, toRoomView,
} from './hotel-records';
import type { AvailabilityResultView, CalendarCellView, CalendarPage, DateRangeView, RoomInputDto, RoomPage, RoomPatchDto, RoomView } from './hotels.dto';

/** HTL-05/06: the complete replacement calendar of one room. */
export interface AvailabilityChange {
  readonly bookableRanges: readonly DateRange[];
  readonly blockedRanges: readonly DateRange[];
}

const PAGE_SIZE = 10 as const;

/** HTL-04/06: every range must be a real half-open interval and ranges of one kind must not share a night. */
function assertRangeList(ranges: readonly DateRange[], label: string): void {
  for (const range of ranges) assertValidRange(range, 'HOTEL_DATE_RANGE_INVALID', label);
  if (hasInternalOverlap(ranges)) throw new ApiException(400, 'HOTEL_AVAILABILITY_OVERLAP', `${label} ranges must not overlap each other`);
}

/** HTL-05: removing bookability must keep every night of a Confirmed reservation bookable. */
function assertConfirmedNightsKept(reserved: ReservedNights, bookableRanges: readonly DateRange[]): void {
  const removed: string | undefined = reserved.confirmed.find((night: string): boolean => !bookableRanges.some((range: DateRange): boolean => rangeContains(range, night)));
  if (removed !== undefined) throw new ApiException(409, 'HOTEL_AVAILABILITY_CONFIRMED_REMOVAL', `Availability cannot be removed for ${removed}: it has a confirmed reservation`);
}

/** HTL-06: a block cannot cover a night of a Confirmed reservation or of an unexpired pending hold. */
function assertBlocksAvoidReservations(reserved: ReservedNights, blockedRanges: readonly DateRange[]): void {
  const reservedNight: string | undefined = [...reserved.confirmed, ...reserved.held]
    .find((night: string): boolean => blockedRanges.some((range: DateRange): boolean => rangeContains(range, night)));
  if (reservedNight !== undefined) throw new ApiException(409, 'HOTEL_BLOCK_OVERLAPS_RESERVATION', `Cannot block ${reservedNight}: it has a confirmed or pending reservation`);
}

/** HTL-06: a room with Confirmed or pending nights cannot be deactivated. */
function assertNoReservations(reserved: ReservedNights): void {
  if (reserved.confirmed.length > 0 || reserved.held.length > 0) {
    throw new ApiException(409, 'HOTEL_ROOM_RESERVED', 'The room has confirmed or pending reservations');
  }
}

function toRangeView(range: DateRange): DateRangeView {
  return { startDate: range.startDate, endDate: range.endDate };
}

/**
 * Rooms and room calendars (HTL-03/04/05/06/08/15). Every calendar-changing write runs in one transaction that
 * first increments the room's `revision`. That write is the shared room guard: a concurrent calendar change or
 * hold (HTL-HOLD must bump the same field) conflicts and is retried, so neither can act on stale claims.
 */
@Injectable()
export class RoomsService {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel('Hotel') private readonly hotels: Model<HotelRecord>,
    @InjectModel('Room') private readonly rooms: Model<RoomRecord>,
    @InjectModel('RoomAvailabilityRange') private readonly ranges: Model<RangeRecord>,
    private readonly inventory: HotelInventoryReader,
    private readonly requestKeys: HotelRequestKeys,
  ) {}

  /** HTL-03: the assigned moderator adds a room with a number/name unique within the hotel. */
  async createRoom(actor: Actor, hotelId: string, input: RoomInputDto, requestKey: string): Promise<RoomView> {
    assertHotelScope(actor, hotelId);
    const hotel: HotelRecord = await this.loadHotel(hotelId);
    const canonical = {
      hotelId, roomNumber: input.roomNumber, type: input.type, bedCount: input.bedCount, maxOccupancy: input.maxOccupancy,
      nightlyPriceUsdMinor: input.nightlyPriceUsdMinor,
    };
    try {
      return await this.requestKeys.run(
        { actorId: actor.id, operation: 'CreateRoom', requestKey, requestFingerprint: requestFingerprint('CreateRoom', canonical) },
        async (session: ClientSession): Promise<Types.ObjectId> => {
          const [created] = await this.rooms.create([{
            ...canonical, hotelId: hotel._id, status: 'Active', priceVersion: 0, hasReservationHistory: false, revision: 0,
          }], { session });
          return (created as unknown as { _id: Types.ObjectId })._id;
        },
        async (roomId: Types.ObjectId): Promise<RoomView> => toRoomView(await this.loadRoom(hotel._id, roomId)),
      );
    } catch (error: unknown) {
      throw this.roomNumberConflict(error, input.roomNumber);
    }
  }

  /**
   * HTL-05/06: edit beds, occupancy, price, number/type or status. A price change starts a new price version for
   * new reservations only; accepted reservations keep their snapshots. Deactivation is rejected while the room
   * has Confirmed or unexpired pending nights.
   */
  async updateRoom(actor: Actor, hotelId: string, roomId: string, patch: RoomPatchDto, now: Date): Promise<RoomView> {
    assertHotelScope(actor, hotelId);
    assertNoNullFields(patch);
    const supplied: [string, unknown][] = Object.entries(patch).filter(([, value]: [string, unknown]): boolean => value !== undefined);
    if (supplied.length === 0) throw new ApiException(400, 'HOTEL_ROOM_PATCH_EMPTY', 'Supply at least one field to change');
    try {
      return await runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<RoomView> => {
        const session: ClientSession = transactionSession(this.connection, scope);
        const room: RoomRecord = await this.guardRoom(hotelId, roomId, session);
        if (patch.status === 'Deactivated' && room.status === 'Active') assertNoReservations(await this.inventory.reservedNights(room._id, session, now));
        const priceChanged: boolean = patch.nightlyPriceUsdMinor !== undefined && patch.nightlyPriceUsdMinor !== room.nightlyPriceUsdMinor;
        const updated: RoomRecord | null = await this.rooms.findOneAndUpdate(
          { _id: room._id },
          { $set: { ...Object.fromEntries(supplied), ...(priceChanged ? { priceVersion: room.priceVersion + 1 } : {}) } },
          { returnDocument: 'after', session },
        ).lean<RoomRecord>().exec();
        if (updated === null) throw new ApiException(404, 'HOTEL_ROOM_NOT_FOUND', 'Room not found');
        return toRoomView(updated);
      });
    } catch (error: unknown) {
      throw this.roomNumberConflict(error, patch.roomNumber ?? '');
    }
  }

  /** HTL-06: delete only a room that was never reserved; its calendar ranges go with it. */
  async deleteRoom(actor: Actor, hotelId: string, roomId: string): Promise<void> {
    assertHotelScope(actor, hotelId);
    await runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<void> => {
      const session: ClientSession = transactionSession(this.connection, scope);
      const room: RoomRecord = await this.guardRoom(hotelId, roomId, session);
      if (room.hasReservationHistory || await this.inventory.hasAnyReservation(room._id, session)) {
        throw new ApiException(409, 'HOTEL_ROOM_HAS_RESERVATIONS', 'A room that has ever been reserved cannot be deleted; deactivate it instead');
      }
      await this.ranges.deleteMany({ roomId: room._id }, { session }).exec();
      await this.rooms.deleteOne({ _id: room._id }, { session }).exec();
    });
  }

  /** HTL-04: add bookable ranges that overlap neither each other nor the room's existing bookable ranges. */
  async addAvailability(actor: Actor, hotelId: string, roomId: string, ranges: readonly DateRange[], requestKey: string): Promise<AvailabilityResultView> {
    assertHotelScope(actor, hotelId);
    assertRangeList(ranges, 'Bookable');
    // Range order does not change the request, so the canonical input lists them sorted.
    const canonical = { hotelId, roomId, ranges: [...ranges].sort(compareRanges).map(toRangeView) };
    return this.requestKeys.run(
      { actorId: actor.id, operation: 'AddAvailability', requestKey, requestFingerprint: requestFingerprint('AddAvailability', canonical) },
      async (session: ClientSession): Promise<Types.ObjectId> => {
        const room: RoomRecord = await this.guardRoom(hotelId, roomId, session);
        const existing: RangeRecord[] = await this.ranges.find({ roomId: room._id, kind: 'Bookable' }).session(session).lean<RangeRecord[]>().exec();
        const clash: DateRange | undefined = ranges.find((range: DateRange): boolean => existing.some((stored: RangeRecord): boolean => rangesOverlap(stored, range)));
        if (clash !== undefined) throw new ApiException(409, 'HOTEL_AVAILABILITY_OVERLAP', `Range ${clash.startDate}..${clash.endDate} overlaps an existing bookable range`);
        await this.ranges.insertMany(ranges.map((range: DateRange) => ({ roomId: room._id, kind: 'Bookable', startDate: range.startDate, endDate: range.endDate, revision: 0 })), { session });
        return room._id;
      },
      // A replay re-reads the room: if it was deleted since, the defined answer is HOTEL_ROOM_NOT_FOUND, not an empty calendar.
      async (storedRoomId: Types.ObjectId): Promise<AvailabilityResultView> => this.availabilityOf((await this.loadRoom(parseObjectId(hotelId, 'HOTEL_NOT_FOUND', 'Hotel not found'), storedRoomId))._id, null),
    );
  }

  /**
   * HTL-05/06: replace all bookable and blocked ranges atomically. Confirmed nights must stay bookable; removing
   * bookability under an unexpired hold is allowed and the hold stays valid; a block cannot cover any Confirmed
   * or unexpired pending night.
   */
  async replaceAvailability(actor: Actor, hotelId: string, roomId: string, change: AvailabilityChange, now: Date): Promise<AvailabilityResultView> {
    assertHotelScope(actor, hotelId);
    assertRangeList(change.bookableRanges, 'Bookable');
    assertRangeList(change.blockedRanges, 'Blocked');
    return runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<AvailabilityResultView> => {
      const session: ClientSession = transactionSession(this.connection, scope);
      const room: RoomRecord = await this.guardRoom(hotelId, roomId, session);
      const reserved: ReservedNights = await this.inventory.reservedNights(room._id, session, now);
      assertConfirmedNightsKept(reserved, change.bookableRanges);
      assertBlocksAvoidReservations(reserved, change.blockedRanges);
      await this.ranges.deleteMany({ roomId: room._id }, { session }).exec();
      const documents = [
        ...change.bookableRanges.map((range: DateRange) => ({ roomId: room._id, kind: 'Bookable', startDate: range.startDate, endDate: range.endDate, revision: 0 })),
        ...change.blockedRanges.map((range: DateRange) => ({ roomId: room._id, kind: 'Blocked', startDate: range.startDate, endDate: range.endDate, revision: 0 })),
      ];
      if (documents.length > 0) await this.ranges.insertMany(documents, { session });
      return this.availabilityOf(room._id, session);
    });
  }

  /**
   * HTL-08: the assigned moderator's room-by-date calendar for `[startDate, endDate)`, ten cells per page,
   * ordered by room number then date. Only Booked cells carry a reservation reference; Held cells carry their
   * deadline instead of a fabricated reference.
   */
  async readCalendar(actor: Actor, hotelId: string, window: DateRange, page: number, now: Date): Promise<CalendarPage> {
    assertHotelScope(actor, hotelId);
    assertValidRange(window, 'HOTEL_CALENDAR_RANGE_INVALID', 'Calendar');
    const hotel: HotelRecord = await this.loadHotel(hotelId);
    const rooms: RoomRecord[] = await this.rooms.find({ hotelId: hotel._id }).sort({ roomNumber: 1, _id: 1 }).lean<RoomRecord[]>().exec();
    const days: number = nightCount(window);
    const first: number = (page - 1) * PAGE_SIZE;
    const last: number = Math.min(first + PAGE_SIZE, rooms.length * days);
    const cells: { room: RoomRecord; date: string }[] = [];
    for (let index: number = first; index < last; index += 1) cells.push({ room: rooms[Math.floor(index / days)] as RoomRecord, date: addDays(window.startDate, index % days) });
    const pageRooms: RoomRecord[] = [...new Set(cells.map((cell: { room: RoomRecord }): RoomRecord => cell.room))];
    const facts: Map<string, RoomCalendarFacts> = await this.inventory.roomFacts(pageRooms, window, null);
    const claims: ClaimRecord[] = await this.inventory.claimsInWindow(pageRooms.map((room: RoomRecord): Types.ObjectId => room._id), window);
    const references: Map<string, string | null> = await this.inventory.bookingReferences(claims.filter((claim: ClaimRecord): boolean => claim.state === 'Booked').map((claim: ClaimRecord): Types.ObjectId => claim.bookingId));
    return {
      items: cells.map((cell: { room: RoomRecord; date: string }): CalendarCellView => {
        const status: CalendarStatus = calendarStatus(facts.get(cell.room._id.toString()) as RoomCalendarFacts, cell.date, now);
        const claim: ClaimRecord | undefined = claims.find((item: ClaimRecord): boolean => item.roomId.equals(cell.room._id) && item.stayDate === cell.date);
        return {
          roomId: cell.room._id.toString(), roomNumber: cell.room.roomNumber, date: cell.date, status,
          reservationReference: status === 'Booked' && claim !== undefined ? references.get(claim.bookingId.toString()) ?? null : null,
          holdExpiresAt: status === 'Held' && claim?.holdExpiresAt ? claim.holdExpiresAt.toISOString() : null,
        };
      }),
      page, pageSize: PAGE_SIZE, total: rooms.length * days,
    };
  }

  /**
   * HTL-15: every room of an active hotel that is free for the whole stay, cheapest first, with the stay total.
   * An unconfigured hotel cannot be booked, so it lists no rooms. Paging only splits the list; a reservation
   * may still select rooms from any page.
   */
  async listAvailableRooms(hotelId: string, stay: DateRange, page: number, now: Date): Promise<RoomPage> {
    const hotel: HotelRecord = await this.loadHotel(hotelId);
    if (hotel.status !== 'Active') throw new ApiException(404, 'HOTEL_NOT_FOUND', 'Hotel not found');
    assertStayDates(stay, localToday(hotel.timeZone, now));
    const rooms: RoomRecord[] = isHotelBookable(hotel) ? await this.rooms.find({ hotelId: hotel._id, status: 'Active' }).lean<RoomRecord[]>().exec() : [];
    const free: RoomRecord[] = (await this.inventory.freeRooms(rooms, stay, now)).sort((left: RoomRecord, right: RoomRecord): number =>
      left.nightlyPriceUsdMinor - right.nightlyPriceUsdMinor || left._id.toString().localeCompare(right._id.toString()));
    const nights: number = nightCount(stay);
    return {
      items: free.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map((room: RoomRecord): RoomView => toPricedRoomView(room, nights)),
      page, pageSize: PAGE_SIZE, total: free.length,
    };
  }

  /** Shared room guard: load the hotel's room and bump its revision inside the caller's transaction. */
  private async guardRoom(hotelId: string, roomId: string, session: ClientSession): Promise<RoomRecord> {
    const room: RoomRecord | null = await this.rooms.findOneAndUpdate(
      { _id: parseObjectId(roomId, 'HOTEL_ROOM_NOT_FOUND', 'Room not found'), hotelId: parseObjectId(hotelId, 'HOTEL_NOT_FOUND', 'Hotel not found') },
      { $inc: { revision: 1 } },
      { returnDocument: 'after', session },
    ).lean<RoomRecord>().exec();
    if (room === null) throw new ApiException(404, 'HOTEL_ROOM_NOT_FOUND', 'Room not found');
    return room;
  }

  private async availabilityOf(roomId: Types.ObjectId, session: ClientSession | null): Promise<AvailabilityResultView> {
    const stored: RangeRecord[] = await this.ranges.find({ roomId }).session(session).lean<RangeRecord[]>().exec();
    const ofKind = (kind: 'Bookable' | 'Blocked'): DateRangeView[] => stored.filter((range: RangeRecord): boolean => range.kind === kind).sort(compareRanges).map(toRangeView);
    return { roomId: roomId.toString(), bookableRanges: ofKind('Bookable'), blockedRanges: ofKind('Blocked') };
  }

  private async loadRoom(hotelId: Types.ObjectId, roomId: Types.ObjectId): Promise<RoomRecord> {
    const room: RoomRecord | null = await this.rooms.findOne({ _id: roomId, hotelId }).lean<RoomRecord>().exec();
    if (room === null) throw new ApiException(404, 'HOTEL_ROOM_NOT_FOUND', 'Room not found');
    return room;
  }

  private async loadHotel(hotelId: string): Promise<HotelRecord> {
    const record: HotelRecord | null = await this.hotels.findById(parseObjectId(hotelId, 'HOTEL_NOT_FOUND', 'Hotel not found')).lean<HotelRecord>().exec();
    if (record === null) throw new ApiException(404, 'HOTEL_NOT_FOUND', 'Hotel not found');
    return record;
  }

  /** HTL-03: report a duplicate room number specifically; any other error is passed on unchanged. */
  private roomNumberConflict(error: unknown, roomNumber: string): unknown {
    return isDuplicateKeyError(error) ? new ApiException(409, 'HOTEL_ROOM_NUMBER_TAKEN', `Room ${roomNumber} already exists in this hotel`) : error;
  }
}
