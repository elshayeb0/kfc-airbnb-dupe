import { PLATFORM_CURRENCY } from '../../platform/money';
import { Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import { runDatabaseTransaction, TransactionScope, transactionSession } from '../../database/transaction';
import type { HotelClock } from './hotel-clock';
import { ApiException } from '../../platform/http';
import { AccountsService } from '../accounts/accounts.service';
import { Actor } from '../accounts/actor';
import { AccountEligibility, isAcceptedTravellerEligible } from '../accounts/contracts';
import { addDays, DateRange, isRoomFreeForStay, localToday, nightCount, RoomCalendarFacts } from './hotel-availability';
import {
  assertGuestRules, HOLD_SECONDS, holdRequestFingerprint, HotelSelection, localTimeToInstant, PolicyFacts, previewFingerprint, QuoteFacts, quoteSelection,
  RoomPriceFacts, RoomQuoteFacts,
} from './hotel-booking-rules';
import type { HotelBookingView, HotelPreviewView, RoomQuoteView } from './hotel-bookings.dto';
import { HotelBookingPresenter } from './hotel-booking.presenter';
import { HotelInventoryReader } from './hotel-inventory.reader';
import { assertStayDates, ClaimRecord, HotelBookingRecord, HotelRecord, isDuplicateKeyError, isHotelBookable, parseObjectId, RoomRecord, toHotelPoliciesView } from './hotel-records';
import type { HotelPoliciesView } from './hotels.dto';

/** HTL-18: the request to hold a previewed selection. */
export interface HoldRequest {
  readonly selection: HotelSelection;
  readonly expectedPreviewFingerprint: string;
}

/** MongoDB codes meaning one transaction cannot hold the whole preplanned write (HTL-18, C-06). */
const ATOMIC_LIMIT_CODES: ReadonlySet<number> = new Set([10334, 257, 334]);

/** HTL-16/18: only an active registered traveller with a resolved password may book. */
function assertTraveller(actor: Actor): void {
  if (actor.role !== 'RegisteredUser' || actor.status !== 'Active' || actor.mustChangePassword) {
    throw new ApiException(403, 'ROLE_FORBIDDEN', 'Only registered travellers can book hotels');
  }
}

/** HTL-09/10: the hotel's current policy terms, which a bookable hotel always has. */
function policyFacts(hotel: HotelRecord): PolicyFacts {
  const policies: HotelPoliciesView | null = toHotelPoliciesView(hotel);
  if (policies === null) throw new ApiException(409, 'HOTEL_NOT_BOOKABLE', 'The hotel has not configured its check-in/out times and cancellation policy');
  return { version: policies.version, timeZone: policies.timeZone, checkInTime: policies.checkInTime, checkOutTime: policies.checkOutTime, tiers: policies.tiers };
}

function priceFacts(room: RoomRecord): RoomPriceFacts {
  return {
    roomId: room._id.toString(), roomNumber: room.roomNumber, type: room.type, bedCount: room.bedCount, maxOccupancy: room.maxOccupancy,
    nightlyPriceMinor: room.nightlyPriceMinor, priceVersion: room.priceVersion,
  };
}

function quoteView(quote: RoomQuoteFacts, hotelId: string, status: 'Active' | 'Deactivated'): RoomQuoteView {
  const room: RoomPriceFacts = quote.room;
  return {
    room: { id: room.roomId, hotelId, roomNumber: room.roomNumber, type: room.type, bedCount: room.bedCount, maxOccupancy: room.maxOccupancy, nightlyPriceMinor: room.nightlyPriceMinor, status },
    adultCount: quote.adultCount, childrenAges: [...quote.childrenAges], nightCount: quote.nightCount,
    nightlyPriceMinor: room.nightlyPriceMinor, stayTotalMinor: quote.stayTotalMinor,
  };
}

/** HTL-11/16/18: every selected room must be active and free for every night of the stay. */
function assertRoomsFree(rooms: readonly RoomRecord[], facts: Map<string, RoomCalendarFacts>, stay: DateRange, now: Date): void {
  const taken: RoomRecord | undefined = rooms.find((room: RoomRecord): boolean => {
    const roomFacts: RoomCalendarFacts | undefined = facts.get(room._id.toString());
    return roomFacts === undefined || !isRoomFreeForStay(roomFacts, stay, now);
  });
  if (taken !== undefined) throw new ApiException(409, 'INVENTORY_UNAVAILABLE', `Room ${taken.roomNumber} is not available for the whole stay; nothing was held`);
}

/** Every night of a half-open stay, as local dates. */
function stayNights(stay: DateRange): string[] {
  return Array.from({ length: nightCount(stay) }, (_: unknown, index: number): string => addDays(stay.startDate, index));
}

/**
 * Hotel reservations: non-reserving preview and atomic whole-stay holds (HTL-16/18), plus expiry that releases
 * only the expired booking's own claims, once. Holds take the same room guard as calendar edits (the room
 * `revision` increment) and also increment the hotel `revision`, so policy, room and calendar changes made at
 * the same time conflict with the hold instead of slipping past it.
 */
@Injectable()
export class HotelBookingsService {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel('Hotel') private readonly hotels: Model<HotelRecord>,
    @InjectModel('Room') private readonly rooms: Model<RoomRecord>,
    @InjectModel('RoomNightInventory') private readonly claims: Model<ClaimRecord>,
    @InjectModel('HotelBooking') private readonly bookings: Model<HotelBookingRecord>,
    private readonly inventory: HotelInventoryReader,
    private readonly accounts: AccountsService,
    private readonly presenter: HotelBookingPresenter,
  ) {}

  /**
   * HTL-16/PAY-02: price the whole selection from current facts and return a fingerprint of everything shown.
   * Nothing is reserved; the hold recomputes the same facts and rejects a stale fingerprint.
   */
  async previewSelection(actor: Actor, selection: HotelSelection, now: Date): Promise<HotelPreviewView> {
    assertTraveller(actor);
    const hotel: HotelRecord = await this.loadBookableHotel(selection.hotelId, null);
    const stay: DateRange = { startDate: selection.checkInDate, endDate: selection.checkOutDate };
    assertStayDates(stay, localToday(hotel.timeZone, now));
    const rooms: RoomRecord[] = await this.selectedRooms(hotel, selection, null);
    const policies: PolicyFacts = policyFacts(hotel);
    const quote: QuoteFacts = this.quote(selection, rooms, stay);
    assertRoomsFree(rooms, await this.inventory.roomFacts(rooms, stay, null), stay, now);
    return {
      selection: { hotelId: selection.hotelId, checkInDate: selection.checkInDate, checkOutDate: selection.checkOutDate, rooms: selection.rooms.map((room) => ({ roomId: room.roomId, adultCount: room.adultCount, childrenAges: [...room.childrenAges] })) },
      rooms: quote.rooms.map((room: RoomQuoteFacts): RoomQuoteView => quoteView(room, selection.hotelId, 'Active')),
      totalMinor: quote.totalMinor, currency: PLATFORM_CURRENCY,
      policies: { ...policies, tiers: policies.tiers.map((tier) => ({ daysBefore: tier.daysBefore, refundPercentage: tier.refundPercentage })) },
      fingerprint: previewFingerprint(selection, quote, policies),
      computedAt: now.toISOString(), reservesInventory: false,
    };
  }

  /**
   * HTL-16/18: hold every selected room for the whole stay as one PendingPayment reservation for exactly ten
   * minutes, or hold nothing. Inside one transaction it guards the hotel and rooms, rechecks traveller
   * eligibility, reprices and compares the preview fingerprint, releases expired holds on the requested
   * nights, checks availability and inserts one claim per room-night (the unique room/night index is the
   * final arbiter). The Idempotency-Key is stored on the booking: the same key and input return the same
   * reservation; the same key with other input is 409. `clock` is read at the start of every transaction attempt, so a
   * delayed or retried attempt checks the stay date, releases expired claims, checks availability and sets the ten-minute
   * deadline with its own fresh server time; a replay returns the stored reservation and never extends its deadline.
   */
  async holdSelection(actor: Actor, request: HoldRequest, requestKey: string, clock: HotelClock): Promise<HotelBookingView> {
    assertTraveller(actor);
    const requestFingerprint: string = holdRequestFingerprint(request.selection, request.expectedPreviewFingerprint);
    const replay: HotelBookingRecord | null = await this.findByRequestKey(actor.id, requestKey);
    if (replay !== null) return this.replayed(replay, requestFingerprint, clock.now());
    const account: AccountEligibility = await this.accounts.readBookingEligibility(actor.id);
    if (!isAcceptedTravellerEligible(account, account.eligibilityEpoch)) {
      throw new ApiException(409, 'BOOKING_ACCOUNT_INELIGIBLE', 'This account cannot book right now');
    }
    if (!account.emailVerified) throw new ApiException(403, 'EMAIL_NOT_VERIFIED', 'Verify your email before booking');
    try {
      const committed: { readonly bookingId: Types.ObjectId; readonly attemptedAt: Date } = await runDatabaseTransaction(this.connection,
        async (scope: TransactionScope): Promise<{ readonly bookingId: Types.ObjectId; readonly attemptedAt: Date }> => {
          const attemptedAt: Date = clock.now();
          const bookingId: Types.ObjectId = await this.holdInTransaction(scope, actor, request, { requestKey, requestFingerprint, ownerEpoch: account.eligibilityEpoch }, attemptedAt);
          return { bookingId, attemptedAt };
        });
      return this.presentOne(await this.loadBooking(committed.bookingId), committed.attemptedAt);
    } catch (error: unknown) {
      if (isDuplicateKeyError(error) && this.duplicateOn(error, 'clientRequestKey')) {
        const winner: HotelBookingRecord | null = await this.findByRequestKey(actor.id, requestKey);
        if (winner !== null) return this.replayed(winner, requestFingerprint, clock.now());
      }
      throw this.holdFailure(error);
    }
  }

  /**
   * HTL-18: expire up to `limit` PendingPayment holds whose fixed deadline has passed (oldest deadline first) and
   * release their claims, each in its own conditional transaction. Run by HotelMaintenanceWorker; safe to run
   * repeatedly and from several processes at once. Returns how many reservations this call expired.
   */
  async expireDueHolds(now: Date, limit: number): Promise<number> {
    const due: { _id: Types.ObjectId }[] = await this.bookings.find({ status: 'PendingPayment', holdExpiresAt: { $lte: now } })
      .sort({ holdExpiresAt: 1, _id: 1 }).limit(limit).select('_id').lean<{ _id: Types.ObjectId }[]>().exec();
    let expired: number = 0;
    for (const booking of due) {
      const changed: boolean = await runDatabaseTransaction(this.connection, (scope: TransactionScope): Promise<boolean> =>
        this.expireOverdueHold(booking._id, now, transactionSession(this.connection, scope)));
      if (changed) expired += 1;
    }
    return expired;
  }

  /** One hold transaction attempt; `now` is this attempt's fresh server time (read when the attempt starts). */
  private async holdInTransaction(
    scope: TransactionScope, actor: Actor, request: HoldRequest,
    identity: { readonly requestKey: string; readonly requestFingerprint: string; readonly ownerEpoch: number }, now: Date,
  ): Promise<Types.ObjectId> {
    const session: ClientSession = transactionSession(this.connection, scope);
    const selection: HotelSelection = request.selection;
    const hotel: HotelRecord = await this.guardHotel(selection.hotelId, session);
    const stay: DateRange = { startDate: selection.checkInDate, endDate: selection.checkOutDate };
    assertStayDates(stay, localToday(hotel.timeZone, now));
    await this.accounts.guardNewBookingEligibility(actor.id, identity.ownerEpoch, scope);
    const rooms: RoomRecord[] = await this.guardRooms(hotel, selection, session);
    const policies: PolicyFacts = policyFacts(hotel);
    const quote: QuoteFacts = this.quote(selection, rooms, stay);
    if (previewFingerprint(selection, quote, policies) !== request.expectedPreviewFingerprint) {
      throw new ApiException(409, 'PREVIEW_CHANGED', 'Prices, capacity or policies changed since the preview; refresh the summary');
    }
    await this.releaseExpiredClaims(rooms, stay, now, session);
    assertRoomsFree(rooms, await this.inventory.roomFacts(rooms, stay, session), stay, now);
    const createdSeconds: number = Math.floor(now.getTime() / 1000);
    const holdExpiresAt: Date = new Date((createdSeconds + HOLD_SECONDS) * 1000);
    const [booking] = await this.bookings.create([{
      ownerId: new Types.ObjectId(actor.id), hotelId: hotel._id, hotelEligibilityEpoch: hotel.eligibilityEpoch, ownerEligibilityEpoch: identity.ownerEpoch,
      status: 'PendingPayment' as const, currency: 'EGP' as const, checkInDate: stay.startDate, checkOutDate: stay.endDate, nightCount: nightCount(stay), totalMinor: quote.totalMinor,
      rooms: quote.rooms.map((room: RoomQuoteFacts) => ({
        roomId: new Types.ObjectId(room.room.roomId), roomNumber: room.room.roomNumber, type: room.room.type, bedCount: room.room.bedCount,
        maxOccupancy: room.room.maxOccupancy, adultCount: room.adultCount, childrenAges: [...room.childrenAges],
        nightlyPriceMinor: room.room.nightlyPriceMinor, priceVersion: room.room.priceVersion, stayTotalMinor: room.stayTotalMinor,
      })),
      policySnapshot: {
        version: policies.version, timeZone: policies.timeZone, checkInTime: policies.checkInTime, checkOutTime: policies.checkOutTime,
        tiers: policies.tiers.map((tier) => ({ daysBeforeCheckIn: tier.daysBefore, refundPercentage: tier.refundPercentage })),
      },
      holdCreatedAtEpochSeconds: createdSeconds, holdExpiresAtEpochSeconds: createdSeconds + HOLD_SECONDS, holdExpiresAt,
      effectiveCheckInAt: localTimeToInstant(stay.startDate, policies.checkInTime, policies.timeZone),
      effectiveCompletionAt: localTimeToInstant(stay.endDate, policies.checkOutTime, policies.timeZone),
      invalidation: null, inventoryReleasedAt: null, clientRequestKey: identity.requestKey, requestFingerprint: identity.requestFingerprint, revision: 0,
    }], { session });
    const bookingId: Types.ObjectId = (booking as unknown as { _id: Types.ObjectId })._id;
    const nights: string[] = stayNights(stay);
    await this.claims.insertMany(rooms.flatMap((room: RoomRecord) => nights.map((stayDate: string) => ({ roomId: room._id, bookingId, stayDate, state: 'Held', holdExpiresAt }))), { session });
    return bookingId;
  }

  /** HTL-18: free expired holds that sit on the requested nights, expiring their reservations once. */
  private async releaseExpiredClaims(rooms: readonly RoomRecord[], stay: DateRange, now: Date, session: ClientSession): Promise<void> {
    const stale: ClaimRecord[] = await this.claims.find({
      roomId: { $in: rooms.map((room: RoomRecord): Types.ObjectId => room._id) }, stayDate: { $gte: stay.startDate, $lt: stay.endDate },
      state: 'Held', holdExpiresAt: { $lte: now },
    }).session(session).lean<ClaimRecord[]>().exec();
    const bookingIds: string[] = [...new Set(stale.map((claim: ClaimRecord): string => claim.bookingId.toString()))];
    for (const bookingId of bookingIds) await this.expireOverdueHold(new Types.ObjectId(bookingId), now, session);
  }

  /**
   * HTL-18: move one overdue PendingPayment reservation to Expired and delete only its own expired Held
   * claims. The status change is conditional, so a second caller changes nothing. Returns whether it expired.
   */
  async expireOverdueHold(bookingId: Types.ObjectId, now: Date, session: ClientSession): Promise<boolean> {
    const result = await this.bookings.updateOne(
      { _id: bookingId, status: 'PendingPayment', holdExpiresAt: { $lte: now } },
      [{ $set: { status: 'Expired', expiredAt: now, inventoryReleasedAt: { $ifNull: ['$inventoryReleasedAt', now] }, revision: { $add: ['$revision', 1] } } }],
      { session, updatePipeline: true },
    ).exec();
    await this.claims.deleteMany({ bookingId, state: 'Held', holdExpiresAt: { $lte: now } }, { session }).exec();
    return result.modifiedCount === 1;
  }

  /** Hotel guard: an active, bookable hotel whose revision is bumped inside the hold transaction. */
  private async guardHotel(hotelId: string, session: ClientSession): Promise<HotelRecord> {
    const hotel: HotelRecord | null = await this.hotels.findOneAndUpdate(
      { _id: parseObjectId(hotelId, 'HOTEL_NOT_FOUND', 'Hotel not found'), status: 'Active' },
      { $inc: { revision: 1 } }, { returnDocument: 'after', session },
    ).lean<HotelRecord>().exec();
    if (hotel === null) throw new ApiException(404, 'HOTEL_NOT_FOUND', 'Hotel not found');
    if (!isHotelBookable(hotel)) throw new ApiException(409, 'HOTEL_NOT_BOOKABLE', 'The hotel has not configured its check-in/out times and cancellation policy');
    return hotel;
  }

  /** Room guard (shared with calendar edits): bump each selected room's revision and mark it reserved once. */
  private async guardRooms(hotel: HotelRecord, selection: HotelSelection, session: ClientSession): Promise<RoomRecord[]> {
    const guarded: RoomRecord[] = [];
    for (const roomId of [...new Set(selection.rooms.map((room) => room.roomId))].sort()) {
      const room: RoomRecord | null = await this.rooms.findOneAndUpdate(
        { _id: parseObjectId(roomId, 'HOTEL_ROOM_NOT_FOUND', 'Room not found'), hotelId: hotel._id },
        { $inc: { revision: 1 }, $set: { hasReservationHistory: true } }, { returnDocument: 'after', session },
      ).lean<RoomRecord>().exec();
      if (room === null) throw new ApiException(404, 'HOTEL_ROOM_NOT_FOUND', `Room ${roomId} not found in this hotel`);
      guarded.push(room);
    }
    return guarded;
  }

  private async loadBookableHotel(hotelId: string, session: ClientSession | null): Promise<HotelRecord> {
    const hotel: HotelRecord | null = await this.hotels.findOne({ _id: parseObjectId(hotelId, 'HOTEL_NOT_FOUND', 'Hotel not found'), status: 'Active' }).session(session).lean<HotelRecord>().exec();
    if (hotel === null) throw new ApiException(404, 'HOTEL_NOT_FOUND', 'Hotel not found');
    if (!isHotelBookable(hotel)) throw new ApiException(409, 'HOTEL_NOT_BOOKABLE', 'The hotel has not configured its check-in/out times and cancellation policy');
    return hotel;
  }

  private async selectedRooms(hotel: HotelRecord, selection: HotelSelection, session: ClientSession | null): Promise<RoomRecord[]> {
    const ids: Types.ObjectId[] = [...new Set(selection.rooms.map((room) => room.roomId))].map((id: string): Types.ObjectId => parseObjectId(id, 'HOTEL_ROOM_NOT_FOUND', 'Room not found'));
    return this.rooms.find({ _id: { $in: ids }, hotelId: hotel._id }).session(session).lean<RoomRecord[]>().exec();
  }

  /** HTL-16: guest rules, room status and price, from the rooms as they are now. */
  private quote(selection: HotelSelection, rooms: readonly RoomRecord[], stay: DateRange): QuoteFacts {
    const facts: Map<string, RoomPriceFacts> = new Map(rooms.map((room: RoomRecord): [string, RoomPriceFacts] => [room._id.toString(), priceFacts(room)]));
    assertGuestRules(selection, facts);
    const inactive: RoomRecord | undefined = rooms.find((room: RoomRecord): boolean => room.status !== 'Active');
    if (inactive !== undefined) throw new ApiException(409, 'INVENTORY_UNAVAILABLE', `Room ${inactive.roomNumber} is not available; nothing was held`);
    return quoteSelection(selection, facts, nightCount(stay));
  }

  private async findByRequestKey(ownerId: string, requestKey: string): Promise<HotelBookingRecord | null> {
    return this.bookings.findOne({ ownerId: new Types.ObjectId(ownerId), clientRequestKey: requestKey }).lean<HotelBookingRecord>().exec();
  }

  /** HTL-18 idempotency: same key and input replay the stored reservation; other input is a conflict. */
  private async replayed(booking: HotelBookingRecord, requestFingerprint: string, now: Date): Promise<HotelBookingView> {
    if (booking.requestFingerprint !== requestFingerprint) {
      throw new ApiException(409, 'IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was already used for a different hold request');
    }
    if (booking.status !== 'PendingPayment' || booking.holdExpiresAt.getTime() > now.getTime()) return this.presentOne(booking, now);

    await runDatabaseTransaction(this.connection, (scope: TransactionScope): Promise<boolean> =>
      this.expireOverdueHold(booking._id, now, transactionSession(this.connection, scope)));
    return this.presentOne(await this.loadBooking(booking._id), now);
  }

  private async presentOne(booking: HotelBookingRecord, now: Date): Promise<HotelBookingView> {
    const [view]: HotelBookingView[] = await this.presenter.present([booking], now);
    if (view === undefined) throw new Error(`Missing view for hotel reservation ${booking._id.toHexString()}`);
    return view;
  }

  private async loadBooking(bookingId: Types.ObjectId): Promise<HotelBookingRecord> {
    const booking: HotelBookingRecord | null = await this.bookings.findById(bookingId).lean<HotelBookingRecord>().exec();
    if (booking === null) throw new ApiException(404, 'HOTEL_BOOKING_NOT_FOUND', 'Reservation not found');
    return booking;
  }

  private duplicateOn(error: unknown, field: string): boolean {
    return typeof error === 'object' && error !== null && 'keyPattern' in error && typeof error.keyPattern === 'object' && error.keyPattern !== null && field in error.keyPattern;
  }

  /** HTL-18: a racing claim on any room-night means nothing was held; an oversized transaction is a 503. */
  private holdFailure(error: unknown): unknown {
    if (isDuplicateKeyError(error) && this.duplicateOn(error, 'stayDate')) {
      return new ApiException(409, 'INVENTORY_UNAVAILABLE', 'Another reservation took one of the selected room-nights; nothing was held');
    }
    if (typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'number' && ATOMIC_LIMIT_CODES.has(error.code)) {
      return new ApiException(503, 'ATOMIC_WORK_UNAVAILABLE', 'The reservation is too large to hold in one step; nothing was held');
    }
    return error;
  }
}
