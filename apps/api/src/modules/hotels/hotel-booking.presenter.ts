import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { AccountsService } from '../accounts/accounts.service';
import { PublicAuthorSummary } from '../accounts/contracts';
import { MediaAttachmentReader } from '../shared/media-attachment.reader';
import type { MediaAttachmentRead } from '../shared/shared.contracts';
import type { AuthorView, HotelBookingView, RoomQuoteView } from './hotel-bookings.dto';
import { HotelInventoryReader } from './hotel-inventory.reader';
import { HotelBookingRecord, HotelRecord, NO_RATING, RatingSummary, RoomRecord, RoomSnapshotRecord, StoredTier, toHotelView } from './hotel-records';
import type { HotelPoliciesView } from './hotels.dto';
import { effectiveStatus } from './reservation-rules';

/** ACC-12/16: public attribution; a deactivated account is shown as "Deleted user" with no id. */
export function authorView(accountId: string, authors: ReadonlyMap<string, PublicAuthorSummary>): AuthorView {
  const author: PublicAuthorSummary | undefined = authors.get(accountId);
  return author === undefined ? { id: null, name: 'Deleted user' } : { id: author.publicProfileVisible ? accountId : null, name: author.displayName };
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
    const ownerIds: string[] = [...new Set(bookings.map((booking: HotelBookingRecord): string => booking.ownerId.toString()))];
    const authors: Map<string, PublicAuthorSummary> = new Map((await this.accounts.readPublicAuthors(ownerIds)).map((author: PublicAuthorSummary): [string, PublicAuthorSummary] => [author.accountId, author]));
    return bookings.map((booking: HotelBookingRecord): HotelBookingView => {
      const hotel: HotelRecord | undefined = hotels.find((item: HotelRecord): boolean => item._id.equals(booking.hotelId));
      if (hotel === undefined) throw new Error(`Hotel ${booking.hotelId.toString()} of booking ${booking._id.toString()} is missing`);
      return this.view(booking, hotel, ratings.get(hotel._id.toString()) ?? NO_RATING, photos.get(hotel._id.toHexString()) ?? [], roomStatus, authors, now);
    });
  }

  private view(
    booking: HotelBookingRecord, hotelRecord: HotelRecord, rating: RatingSummary, photos: readonly MediaAttachmentRead[], roomStatus: ReadonlyMap<string, 'Active' | 'Deactivated'>,
    authors: ReadonlyMap<string, PublicAuthorSummary>, now: Date,
  ): HotelBookingView {
    const status = effectiveStatus(booking, now);
    const policy = booking.policySnapshot;
    const policies: HotelPoliciesView = {
      version: policy.version, timeZone: policy.timeZone, checkInTime: policy.checkInTime, checkOutTime: policy.checkOutTime,
      tiers: policy.tiers.map((tier: StoredTier) => ({ daysBefore: tier.daysBeforeCheckIn, refundPercentage: tier.refundPercentage })),
    };
    const hotelId: string = booking.hotelId.toString();
    return {
      summary: {
        id: booking._id.toString(), kind: 'Hotel', reference: status === 'PendingPayment' || status === 'Expired' ? null : booking.reference ?? null,
        owner: authorView(booking.ownerId.toString(), authors), providerName: hotelRecord.name,
        travelStartDate: booking.checkInDate, travelEndDate: booking.checkOutDate, totalUsdMinor: booking.totalUsdMinor, currency: 'USD', status,
        holdExpiresAt: status === 'PendingPayment' ? booking.holdExpiresAt.toISOString() : null, invalidationReason: null, refund: null,
      },
      hotel: toHotelView(hotelRecord, rating, null, photos), checkInDate: booking.checkInDate, checkOutDate: booking.checkOutDate, policies,
      rooms: booking.rooms.map((room: RoomSnapshotRecord): RoomQuoteView => ({
        room: {
          id: room.roomId.toString(), hotelId, roomNumber: room.roomNumber, type: room.type, bedCount: room.bedCount, maxOccupancy: room.maxOccupancy,
          nightlyPriceUsdMinor: room.nightlyPriceUsdMinor, status: roomStatus.get(room.roomId.toString()) ?? 'Deactivated',
        },
        adultCount: room.adultCount, childrenAges: [...room.childrenAges], nightCount: booking.nightCount,
        nightlyPriceUsdMinor: room.nightlyPriceUsdMinor, stayTotalUsdMinor: room.stayTotalUsdMinor,
      })),
      policyAcceptedAt: booking.policyAcceptedAt ? booking.policyAcceptedAt.toISOString() : null,
      cancellation: booking.cancellation
        ? { cause: booking.cancellation.cause === 'Provider' ? 'Provider' : 'User', refundUsdMinor: booking.cancellation.refundUsdMinor, occurredAt: booking.cancellation.occurredAt.toISOString() }
        : null,
    };
  }
}
