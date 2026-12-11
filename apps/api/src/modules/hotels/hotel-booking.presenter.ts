import { PLATFORM_CURRENCY } from '../../platform/money';
import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import { AccountsService } from '../accounts/accounts.service';
import { PublicAuthorSummary } from '../accounts/contracts';
import { MediaAttachmentReader } from '../shared/media-attachment.reader';
import type { MediaAttachmentRead } from '../shared/shared.contracts';
import type { AuthorView, BookingSummaryView, HotelBookingView, RoomQuoteView } from './hotel-bookings.dto';
import { HotelInventoryReader } from './hotel-inventory.reader';
import { HotelBookingRecord, HotelRecord, NO_RATING, RatingSummary, RoomRecord, RoomSnapshotRecord, StoredTier, toHotelView } from './hotel-records';
import type { HotelPoliciesView } from './hotels.dto';
import { effectiveStatus } from './reservation-rules';

/** ACC-12/16: public attribution; a deactivated account is shown as "Deleted user" with no id. */
export function authorView(accountId: string, authors: ReadonlyMap<string, PublicAuthorSummary>): AuthorView {
  const author: PublicAuthorSummary | undefined = authors.get(accountId);
  return author === undefined ? { id: null, name: 'Deleted user' } : { id: author.publicProfileVisible ? accountId : null, name: author.displayName };
}

function bookingSummary(
  booking: HotelBookingRecord, providerName: string, authors: ReadonlyMap<string, PublicAuthorSummary>, now: Date,
): BookingSummaryView {
  const status = effectiveStatus(booking, now);
  return {
    id: booking._id.toHexString(), kind: 'Hotel', reference: status === 'PendingPayment' || status === 'Expired' ? null : booking.reference ?? null,
    owner: authorView(booking.ownerId.toHexString(), authors), providerName,
    travelStartDate: booking.checkInDate, travelEndDate: booking.checkOutDate, totalMinor: booking.totalMinor,
    currency: PLATFORM_CURRENCY, status, holdExpiresAt: status === 'PendingPayment' ? booking.holdExpiresAt.toISOString() : null,
    invalidationReason: booking.invalidation?.reason ?? null, refund: null,
  };
}

/**
 * HTL-16/18/20/22: builds reservation views from accepted snapshots only (never current prices). Status is the
 * reconciled status, so an overdue hold reads as Expired and a stay past checkout reads as Completed.
 * Loads hotels, room states, ratings and authors once per batch.
 */
@Injectable()
export class HotelBookingPresenter {
  constructor(
    @InjectModel('Hotel') private readonly hotels: Model<HotelRecord>,
    @InjectModel('Room') private readonly rooms: Model<RoomRecord>,
    private readonly inventory: HotelInventoryReader,
    private readonly accounts: AccountsService,
    private readonly media: MediaAttachmentReader,
  ) {}

  async present(bookings: readonly HotelBookingRecord[], now: Date): Promise<HotelBookingView[]> {
    if (bookings.length === 0) return [];
    const hotelIds: Types.ObjectId[] = [...new Map(bookings.map((booking: HotelBookingRecord): [string, Types.ObjectId] => [booking.hotelId.toString(), booking.hotelId])).values()];
    const hotels: HotelRecord[] = await this.hotels.find({ _id: { $in: hotelIds } }).lean<HotelRecord[]>().exec();
    const [ratings, photos] = await Promise.all([
      this.inventory.ratings(hotelIds),
      this.media.read('Hotel', hotels.map((hotel: HotelRecord) => ({ id: hotel._id, assetIds: hotel.photoAssetIds })), null),
    ]);
    const roomIds: Types.ObjectId[] = bookings.flatMap((booking: HotelBookingRecord): Types.ObjectId[] => booking.rooms.map((room: RoomSnapshotRecord): Types.ObjectId => room.roomId));
    const roomStatus: Map<string, 'Active' | 'Deactivated'> = new Map((await this.rooms.find({ _id: { $in: roomIds } }).select('_id status').lean<RoomRecord[]>().exec())
      .map((room: RoomRecord): [string, 'Active' | 'Deactivated'] => [room._id.toString(), room.status]));
    const authors: ReadonlyMap<string, PublicAuthorSummary> = await this.loadAuthors(bookings);
    return bookings.map((booking: HotelBookingRecord): HotelBookingView => {
      const hotel: HotelRecord | undefined = hotels.find((item: HotelRecord): boolean => item._id.equals(booking.hotelId));
      if (hotel === undefined) throw new Error(`Hotel ${booking.hotelId.toString()} of booking ${booking._id.toString()} is missing`);
      return this.view(booking, hotel, ratings.get(hotel._id.toString()) ?? NO_RATING, photos.get(hotel._id.toHexString()) ?? [], roomStatus, authors, now);
    });
  }

  /** ACC-17: summaries need only provider names and account attribution, with no room or media reads. */
  async presentSummaries(bookings: readonly HotelBookingRecord[], now: Date, session: ClientSession): Promise<BookingSummaryView[]> {
    const hotelIds: Types.ObjectId[] = bookings.map((booking): Types.ObjectId => booking.hotelId);
    const hotels: Pick<HotelRecord, '_id' | 'name'>[] = await this.hotels.find({ _id: { $in: hotelIds } }).select('_id name')
      .session(session).lean<Pick<HotelRecord, '_id' | 'name'>[]>().exec();
    const names: Map<string, string> = new Map(hotels.map((hotel): [string, string] => [hotel._id.toHexString(), hotel.name]));
    const authors: ReadonlyMap<string, PublicAuthorSummary> = await this.loadAuthors(bookings);
    return bookings.map((booking): BookingSummaryView => {
      const name: string | undefined = names.get(booking.hotelId.toHexString());
      if (name === undefined) throw new Error(`Hotel ${booking.hotelId.toHexString()} of booking ${booking._id.toHexString()} is missing`);
      return bookingSummary(booking, name, authors, now);
    });
  }

  private async loadAuthors(bookings: readonly HotelBookingRecord[]): Promise<ReadonlyMap<string, PublicAuthorSummary>> {
    const ownerIds: string[] = [...new Set(bookings.map((booking): string => booking.ownerId.toHexString()))];
    const authors: readonly PublicAuthorSummary[] = await this.accounts.readPublicAuthors(ownerIds);
    return new Map(authors.map((author): [string, PublicAuthorSummary] => [author.accountId, author]));
  }

  private view(
    booking: HotelBookingRecord, hotelRecord: HotelRecord, rating: RatingSummary, photos: readonly MediaAttachmentRead[], roomStatus: ReadonlyMap<string, 'Active' | 'Deactivated'>,
    authors: ReadonlyMap<string, PublicAuthorSummary>, now: Date,
  ): HotelBookingView {
    const policy = booking.policySnapshot;
    const policies: HotelPoliciesView = {
      version: policy.version, timeZone: policy.timeZone, checkInTime: policy.checkInTime, checkOutTime: policy.checkOutTime,
      tiers: policy.tiers.map((tier: StoredTier) => ({ daysBefore: tier.daysBeforeCheckIn, refundPercentage: tier.refundPercentage })),
    };
    const hotelId: string = booking.hotelId.toString();
    return {
      summary: bookingSummary(booking, hotelRecord.name, authors, now),
      hotel: toHotelView(hotelRecord, rating, null, photos), checkInDate: booking.checkInDate, checkOutDate: booking.checkOutDate, policies,
      rooms: booking.rooms.map((room: RoomSnapshotRecord): RoomQuoteView => ({
        room: {
          id: room.roomId.toString(), hotelId, roomNumber: room.roomNumber, type: room.type, bedCount: room.bedCount, maxOccupancy: room.maxOccupancy,
          nightlyPriceMinor: room.nightlyPriceMinor, status: roomStatus.get(room.roomId.toString()) ?? 'Deactivated',
        },
        adultCount: room.adultCount, childrenAges: [...room.childrenAges], nightCount: booking.nightCount,
        nightlyPriceMinor: room.nightlyPriceMinor, stayTotalMinor: room.stayTotalMinor,
      })),
      policyAcceptedAt: booking.policyAcceptedAt ? booking.policyAcceptedAt.toISOString() : null,
      cancellation: booking.cancellation
        ? { cause: booking.cancellation.cause === 'Provider' ? 'Provider' : 'User', refundMinor: booking.cancellation.refundMinor, occurredAt: booking.cancellation.occurredAt.toISOString() }
        : null,
    };
  }
}
