import { MediaAttachmentReader } from '../shared/media-attachment.reader';
import { Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import { runDatabaseTransaction, TransactionScope, transactionSession } from '../../database/transaction';
import type { HotelClock } from './hotel-clock';
import { ApiException } from '../../platform/http';
import { AccountsService } from '../accounts/accounts.service';
import { Actor } from '../accounts/actor';
import { AccountEligibility, isAcceptedTravellerEligible, PublicAuthorSummary } from '../accounts/contracts';
import { addDays, DateRange, isRoomFreeForStay, localToday, nightCount, RoomCalendarFacts } from './hotel-availability';
import {
  assertGuestRules, HOLD_SECONDS, holdRequestFingerprint, HotelSelection, localTimeToInstant, PolicyFacts, previewFingerprint, QuoteFacts, quoteSelection,
  RoomPriceFacts, RoomQuoteFacts,
} from './hotel-booking-rules';
import type { HotelBookingView, HotelPreviewView, RoomQuoteView } from './hotel-bookings.dto';
import { HotelInventoryReader } from './hotel-inventory.reader';
import { assertStayDates, ClaimRecord, HotelRecord, isDuplicateKeyError, isHotelBookable, NO_RATING, parseObjectId, RoomRecord, StoredTier, toHotelPoliciesView, toHotelView } from './hotel-records';
import type { HotelPoliciesView, HotelView } from './hotels.dto';

/** HTL-18: the request to hold a previewed selection. */
export interface HoldRequest {
  readonly selection: HotelSelection;
  readonly expectedPreviewFingerprint: string;
}

interface RoomSnapshotRecord {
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
interface HotelBookingRecord {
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
  readonly invalidation: null;
  readonly inventoryReleasedAt: Date | null;
  readonly clientRequestKey: string;
  readonly requestFingerprint: string;
  readonly revision: number;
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
    nightlyPriceUsdMinor: room.nightlyPriceUsdMinor, priceVersion: room.priceVersion,
  };
}

function quoteView(quote: RoomQuoteFacts, hotelId: string, status: 'Active' | 'Deactivated'): RoomQuoteView {
  const room: RoomPriceFacts = quote.room;
  return {
    room: { id: room.roomId, hotelId, roomNumber: room.roomNumber, type: room.type, bedCount: room.bedCount, maxOccupancy: room.maxOccupancy, nightlyPriceUsdMinor: room.nightlyPriceUsdMinor, status },
    adultCount: quote.adultCount, childrenAges: [...quote.childrenAges], nightCount: quote.nightCount,
    nightlyPriceUsdMinor: room.nightlyPriceUsdMinor, stayTotalUsdMinor: quote.stayTotalUsdMinor,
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
    private readonly media: MediaAttachmentReader,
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
      totalUsdMinor: quote.totalUsdMinor, currency: 'USD',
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
    if (replay !== null) return this.replayed(replay, requestFingerprint, actor, clock.now());
    const account: AccountEligibility = await this.accounts.readBookingEligibility(actor.id);
    if (!isAcceptedTravellerEligible(account, account.eligibilityEpoch)) {
      throw new ApiException(409, 'BOOKING_ACCOUNT_INELIGIBLE', 'This account cannot book right now');
    }
    try {
      const bookingId: Types.ObjectId = await runDatabaseTransaction(this.connection, (scope: TransactionScope): Promise<Types.ObjectId> =>
        this.holdInTransaction(scope, actor, request, { requestKey, requestFingerprint, ownerEpoch: account.eligibilityEpoch }, clock.now()));
      return this.view(await this.loadBooking(bookingId), actor);
    } catch (error: unknown) {
      if (isDuplicateKeyError(error) && this.duplicateOn(error, 'clientRequestKey')) {
        const winner: HotelBookingRecord | null = await this.findByRequestKey(actor.id, requestKey);
        if (winner !== null) return this.replayed(winner, requestFingerprint, actor, clock.now());
      }
      throw this.holdFailure(error);
    }
  }

  /**
   * HTL-18: expire every PendingPayment hold whose fixed deadline has passed and release its claims.
   * Intended for a scheduled job (not wired yet); safe to run repeatedly and concurrently.
   * Returns how many reservations this call expired.
   */
  async expireDueHolds(now: Date): Promise<number> {
    const due: { _id: Types.ObjectId }[] = await this.bookings.find({ status: 'PendingPayment', holdExpiresAt: { $lte: now }, inventoryReleasedAt: null })
      .select('_id').lean<{ _id: Types.ObjectId }[]>().exec();
    let expired: number = 0;
    for (const booking of due) {
      const changed: boolean = await runDatabaseTransaction(this.connection, (scope: TransactionScope): Promise<boolean> =>
        this.expireBooking(booking._id, now, transactionSession(this.connection, scope)));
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
    await this.accounts.guardBookingEligibility(actor.id, identity.ownerEpoch, scope);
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
      status: 'PendingPayment' as const, checkInDate: stay.startDate, checkOutDate: stay.endDate, nightCount: nightCount(stay), totalUsdMinor: quote.totalUsdMinor,
      rooms: quote.rooms.map((room: RoomQuoteFacts) => ({
        roomId: new Types.ObjectId(room.room.roomId), roomNumber: room.room.roomNumber, type: room.room.type, bedCount: room.room.bedCount,
        maxOccupancy: room.room.maxOccupancy, adultCount: room.adultCount, childrenAges: [...room.childrenAges],
        nightlyPriceUsdMinor: room.room.nightlyPriceUsdMinor, priceVersion: room.room.priceVersion, stayTotalUsdMinor: room.stayTotalUsdMinor,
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
    for (const bookingId of bookingIds) await this.expireBooking(new Types.ObjectId(bookingId), now, session);
  }

  /**
   * HTL-18: move one overdue PendingPayment reservation to Expired and delete only its own expired Held
   * claims. The status change is conditional, so a second caller changes nothing. Returns whether it expired.
   */
  private async expireBooking(bookingId: Types.ObjectId, now: Date, session: ClientSession): Promise<boolean> {
    const result = await this.bookings.updateOne(
      { _id: bookingId, status: 'PendingPayment', holdExpiresAt: { $lte: now } },
      { $set: { status: 'Expired', expiredAt: now, inventoryReleasedAt: now }, $inc: { revision: 1 } },
      { session },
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
  /** HTL-18: replay the same reservation and reconcile its fixed deadline before returning it. */
  private async replayed(booking: HotelBookingRecord, requestFingerprint: string, actor: Actor, now: Date): Promise<HotelBookingView> {
    if (booking.requestFingerprint !== requestFingerprint) {
      throw new ApiException(409, 'IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was already used for a different hold request');
    }
    if (booking.status !== 'PendingPayment' || booking.holdExpiresAt.getTime() > now.getTime()) return this.view(booking, actor);

    await runDatabaseTransaction(this.connection, (scope: TransactionScope): Promise<boolean> =>
      this.expireBooking(booking._id, now, transactionSession(this.connection, scope)));
    return this.view(await this.loadBooking(booking._id), actor);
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

  /** HTL-16/18: reservation view built from the accepted snapshots, never from current room prices. */
  private async view(booking: HotelBookingRecord, actor: Actor): Promise<HotelBookingView> {
    const hotelRecord: HotelRecord | null = await this.hotels.findById(booking.hotelId).lean<HotelRecord>().exec();
    if (hotelRecord === null) throw new ApiException(404, 'HOTEL_NOT_FOUND', 'Hotel not found');
    const [ratings, photos] = await Promise.all([
      this.inventory.ratings([hotelRecord._id]),
      this.media.readOne('Hotel', { id: hotelRecord._id, assetIds: hotelRecord.photoAssetIds }, null),
    ]);
    const hotel: HotelView = toHotelView(hotelRecord, ratings.get(hotelRecord._id.toHexString()) ?? NO_RATING, null, photos);
    const currentRooms: RoomRecord[] = await this.rooms.find({ _id: { $in: booking.rooms.map((room: RoomSnapshotRecord): Types.ObjectId => room.roomId) } }).lean<RoomRecord[]>().exec();
    const authors: readonly PublicAuthorSummary[] = await this.accounts.readPublicAuthors([booking.ownerId.toString()]);
    const policy = booking.policySnapshot;
    const policies: HotelPoliciesView = {
      version: policy.version, timeZone: policy.timeZone, checkInTime: policy.checkInTime, checkOutTime: policy.checkOutTime,
      tiers: policy.tiers.map((tier: StoredTier) => ({ daysBefore: tier.daysBeforeCheckIn, refundPercentage: tier.refundPercentage })),
    };
    return {
      summary: {
        id: booking._id.toString(), kind: 'Hotel', reference: booking.reference ?? null,
        owner: { id: authors[0]?.publicProfileVisible ? booking.ownerId.toString() : null, name: authors[0]?.displayName ?? actor.name },
        providerName: hotel.name, travelStartDate: booking.checkInDate, travelEndDate: booking.checkOutDate,
        totalUsdMinor: booking.totalUsdMinor, currency: 'USD', status: booking.status,
        holdExpiresAt: booking.status === 'PendingPayment' ? booking.holdExpiresAt.toISOString() : null, invalidationReason: null, refund: null,
      },
      hotel, checkInDate: booking.checkInDate, checkOutDate: booking.checkOutDate, policies,
      rooms: booking.rooms.map((room: RoomSnapshotRecord): RoomQuoteView => quoteView({
        room: { roomId: room.roomId.toString(), roomNumber: room.roomNumber, type: room.type, bedCount: room.bedCount, maxOccupancy: room.maxOccupancy, nightlyPriceUsdMinor: room.nightlyPriceUsdMinor, priceVersion: room.priceVersion },
        adultCount: room.adultCount, childrenAges: room.childrenAges, nightCount: booking.nightCount, stayTotalUsdMinor: room.stayTotalUsdMinor,
      }, booking.hotelId.toString(), currentRooms.find((current: RoomRecord): boolean => current._id.equals(room.roomId))?.status ?? 'Deactivated')),
      policyAcceptedAt: booking.policyAcceptedAt ? booking.policyAcceptedAt.toISOString() : null, cancellation: null,
    };
  }
}
