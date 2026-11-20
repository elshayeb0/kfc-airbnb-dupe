import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { ClientSession, Model, Types } from 'mongoose';
import { claimOccupies, DateRange, FreeRoom, isRoomFreeForStay, NightClaim, RoomCalendarFacts } from './hotel-availability';
import type { BookingStatusRecord, ClaimRecord, RangeRecord, RatingSummary, RoomRecord } from './hotel-records';

/** Nights that block calendar changes: Confirmed reservations and unexpired PendingPayment holds. */
export interface ReservedNights {
  readonly confirmed: readonly string[];
  readonly held: readonly string[];
}

interface ReviewRecord { readonly hotelId: Types.ObjectId; readonly rating: number; readonly deletedAt: Date | null; readonly moderationState: 'Visible' | 'Hidden' }
interface RatingAggregate { readonly _id: Types.ObjectId; readonly averageRating: number; readonly ratingCount: number }

/**
 * Read side of hotel inventory (HTL-04/06/08/11/12/15). It only reads the hotel domain's own collections;
 * every caller passes the transaction session when the read must be consistent with a following write.
 */
@Injectable()
export class HotelInventoryReader {
  constructor(
    @InjectModel('RoomAvailabilityRange') private readonly ranges: Model<RangeRecord>,
    @InjectModel('RoomNightInventory') private readonly claims: Model<ClaimRecord>,
    @InjectModel('HotelBooking') private readonly bookings: Model<BookingStatusRecord>,
    @InjectModel('Review') private readonly reviews: Model<ReviewRecord>,
  ) {}

  /** HTL-08/11/15: availability facts per room, limited to ranges and claims touching `window`. */
  async roomFacts(rooms: readonly RoomRecord[], window: DateRange, session: ClientSession | null): Promise<Map<string, RoomCalendarFacts>> {
    const roomIds: Types.ObjectId[] = rooms.map((room: RoomRecord): Types.ObjectId => room._id);
    // Sequential on purpose: a transaction session must not run two operations at once.
    const ranges: RangeRecord[] = await this.ranges.find({ roomId: { $in: roomIds }, startDate: { $lt: window.endDate }, endDate: { $gt: window.startDate } }).session(session).lean<RangeRecord[]>().exec();
    const claims: ClaimRecord[] = await this.claims.find({ roomId: { $in: roomIds }, stayDate: { $gte: window.startDate, $lt: window.endDate } }).session(session).lean<ClaimRecord[]>().exec();
    return new Map(rooms.map((room: RoomRecord): [string, RoomCalendarFacts] => {
      const own = (record: { readonly roomId: Types.ObjectId }): boolean => record.roomId.equals(room._id);
      const roomRanges: RangeRecord[] = ranges.filter(own);
      return [room._id.toString(), {
        active: room.status === 'Active',
        bookableRanges: roomRanges.filter((range: RangeRecord): boolean => range.kind === 'Bookable'),
        blockedRanges: roomRanges.filter((range: RangeRecord): boolean => range.kind === 'Blocked'),
        claims: claims.filter(own).map((claim: ClaimRecord): NightClaim => ({ stayDate: claim.stayDate, state: claim.state, holdExpiresAt: claim.holdExpiresAt })),
      }];
    }));
  }

  /** HTL-11/15: the rooms of `rooms` that are free for the whole stay. */
  async freeRooms(rooms: readonly RoomRecord[], stay: DateRange, now: Date): Promise<RoomRecord[]> {
    const facts: Map<string, RoomCalendarFacts> = await this.roomFacts(rooms, stay, null);
    return rooms.filter((room: RoomRecord): boolean => {
      const roomFacts: RoomCalendarFacts | undefined = facts.get(room._id.toString());
      return roomFacts !== undefined && isRoomFreeForStay(roomFacts, stay, now);
    });
  }

  /** HTL-05/06: nights of one room held by a Confirmed reservation or by an unexpired pending hold. */
  async reservedNights(roomId: Types.ObjectId, session: ClientSession, now: Date): Promise<ReservedNights> {
    const claims: ClaimRecord[] = await this.claims.find({ roomId }).session(session).lean<ClaimRecord[]>().exec();
    const bookedIds: Types.ObjectId[] = claims.filter((claim: ClaimRecord): boolean => claim.state === 'Booked').map((claim: ClaimRecord): Types.ObjectId => claim.bookingId);
    const confirmed: BookingStatusRecord[] = bookedIds.length === 0 ? [] : await this.bookings
      .find({ _id: { $in: bookedIds }, status: 'Confirmed' }).select('_id status').session(session).lean<BookingStatusRecord[]>().exec();
    const confirmedIds: Set<string> = new Set(confirmed.map((booking: BookingStatusRecord): string => booking._id.toString()));
    return {
      confirmed: claims.filter((claim: ClaimRecord): boolean => claim.state === 'Booked' && confirmedIds.has(claim.bookingId.toString())).map((claim: ClaimRecord): string => claim.stayDate),
      held: claims.filter((claim: ClaimRecord): boolean => claim.state === 'Held' && claimOccupies(claim, now)).map((claim: ClaimRecord): string => claim.stayDate),
    };
  }

  /** HTL-06: true when the room has ever been claimed or appears in any booking. */
  async hasAnyReservation(roomId: Types.ObjectId, session: ClientSession): Promise<boolean> {
    // Sequential on purpose: operations inside one transaction session must not run concurrently.
    const claim: ClaimRecord | null = await this.claims.findOne({ roomId }).session(session).lean<ClaimRecord>().exec();
    if (claim !== null) return true;
    const booking: BookingStatusRecord | null = await this.bookings.findOne({ 'rooms.roomId': roomId }).select('_id status').session(session).lean<BookingStatusRecord>().exec();
    return booking !== null;
  }

  /** HTL-08: confirmation references of the given bookings; holds have none. */
  async bookingReferences(bookingIds: readonly Types.ObjectId[]): Promise<Map<string, string | null>> {
    if (bookingIds.length === 0) return new Map();
    const bookings: BookingStatusRecord[] = await this.bookings.find({ _id: { $in: bookingIds } }).select('_id status reference').lean<BookingStatusRecord[]>().exec();
    return new Map(bookings.map((booking: BookingStatusRecord): [string, string | null] => [booking._id.toString(), booking.reference ?? null]));
  }

  /** HTL-08: claims of the given rooms inside the calendar window (for references and hold deadlines). */
  async claimsInWindow(roomIds: readonly Types.ObjectId[], window: DateRange): Promise<ClaimRecord[]> {
    return this.claims.find({ roomId: { $in: roomIds }, stayDate: { $gte: window.startDate, $lt: window.endDate } }).lean<ClaimRecord[]>().exec();
  }

  /** HTL-02/12: mean and count of visible, non-deleted reviews per hotel; unrated hotels are absent. */
  async ratings(hotelIds: readonly Types.ObjectId[]): Promise<Map<string, RatingSummary>> {
    if (hotelIds.length === 0) return new Map();
    const rows: RatingAggregate[] = await this.reviews.aggregate<RatingAggregate>([
      { $match: { hotelId: { $in: hotelIds }, deletedAt: null, moderationState: 'Visible' } },
      { $group: { _id: '$hotelId', averageRating: { $avg: '$rating' }, ratingCount: { $sum: 1 } } },
    ]).exec();
    return new Map(rows.map((row: RatingAggregate): [string, RatingSummary] => [row._id.toString(), { averageRating: row.averageRating, ratingCount: row.ratingCount }]));
  }
}

/** HTL-11/12: the price facts search needs from a free room. */
export function toFreeRoom(room: RoomRecord): FreeRoom {
  return { roomId: room._id.toString(), maxOccupancy: room.maxOccupancy, nightlyPriceUsdMinor: room.nightlyPriceUsdMinor };
}
