import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { createHash } from 'node:crypto';
import { Model, Types } from 'mongoose';
import { ApiException } from '../../platform/http';
import { Actor, assertHotelScope } from '../accounts/actor';
import { localToday } from './hotel-availability';
import { canonicalJson, localTimeToInstant } from './hotel-booking-rules';
import { HotelBookingPresenter } from './hotel-booking.presenter';
import type { BookingGroupName, CancellationQuoteView, HotelBookingPage, HotelBookingView } from './hotel-bookings.dto';
import { HotelBookingRecord, parseObjectId, StoredTier } from './hotel-records';
import { calendarDaysBetween, effectiveStatus, groupFilter, refundUsdMinor, selectRefundPercentage } from './reservation-rules';

const PAGE_SIZE = 10 as const;

/** HTL-20/21/23: owner-only actions require an active registered traveller. */
function assertTraveller(actor: Actor): void {
  if (actor.role !== 'RegisteredUser' || actor.status !== 'Active' || actor.mustChangePassword) {
    throw new ApiException(403, 'ROLE_FORBIDDEN', 'Only registered travellers can use their reservations');
  }
}

/** HTL-20/22: owner, administrator, or the moderator assigned to the reservation's hotel. */
function canRead(actor: Actor, booking: HotelBookingRecord): boolean {
  if (actor.status !== 'Active' || actor.mustChangePassword) return false;
  if (actor.role === 'Administrator') return true;
  if (actor.role === 'HotelModerator') return actor.moderatorAssignment?.kind === 'Hotel' && actor.moderatorAssignment.providerId === booking.hotelId.toString();
  return actor.role === 'RegisteredUser' && booking.ownerId.toString() === actor.id;
}

/**
 * Reservation reads, cancellation quotes and checkout completion (HTL-20/21/22/23). Foreign reservations are
 * reported as not found so their existence is not revealed. Statuses are reconciled with the clock on every read.
 */
@Injectable()
export class HotelReservationsService {
  constructor(
    @InjectModel('HotelBooking') private readonly bookings: Model<HotelBookingRecord>,
    private readonly presenter: HotelBookingPresenter,
  ) {}

  /** HTL-20: the traveller's own reservations, newest check-in first, optionally one group. */
  async listOwnReservations(actor: Actor, group: BookingGroupName | null, page: number, now: Date): Promise<HotelBookingPage> {
    assertTraveller(actor);
    return this.page({ ownerId: new Types.ObjectId(actor.id), ...(group === null ? {} : groupFilter(group, now)) }, page, now);
  }

  /** HTL-22: reservations of the moderator's assigned hotel (guest, dates, status). */
  async listHotelReservations(actor: Actor, hotelId: string, group: BookingGroupName | null, page: number, now: Date): Promise<HotelBookingPage> {
    assertHotelScope(actor, hotelId);
    return this.page({ hotelId: parseObjectId(hotelId, 'HOTEL_NOT_FOUND', 'Hotel not found'), ...(group === null ? {} : groupFilter(group, now)) }, page, now);
  }

  /** HTL-20/22: full details for the owner, an administrator or the assigned hotel moderator. */
  async readReservation(actor: Actor, bookingId: string, now: Date): Promise<HotelBookingView> {
    const booking: HotelBookingRecord = await this.loadVisible(actor, bookingId);
    const [view]: HotelBookingView[] = await this.presenter.present([booking], now);
    return view as HotelBookingView;
  }

  /**
   * HTL-21: the refund the owner would receive if they cancelled a Confirmed reservation now. Cancellation is
   * open until the start of the local check-in date; the tier comes from the accepted policy snapshot and uses
   * whole local calendar days before check-in; the refund applies to the full accepted total. The fingerprint
   * binds the quote to the booking revision, policy version and amount so a later cancel can detect staleness.
   */
  async quoteCancellation(actor: Actor, bookingId: string, now: Date): Promise<CancellationQuoteView> {
    assertTraveller(actor);
    const booking: HotelBookingRecord = await this.loadVisible(actor, bookingId);
    const status = effectiveStatus(booking, now);
    if (status !== 'Confirmed') throw new ApiException(409, 'CANCELLATION_NOT_ALLOWED', `Only confirmed reservations can be cancelled; this one is ${status}`);
    const policy = booking.policySnapshot;
    const eligibleUntil: Date = localTimeToInstant(booking.checkInDate, '00:00', policy.timeZone);
    if (now.getTime() >= eligibleUntil.getTime()) throw new ApiException(409, 'CANCELLATION_CLOSED', 'Cancellation closed at the start of the local check-in date');
    const daysBefore: number = calendarDaysBetween(localToday(policy.timeZone, now), booking.checkInDate);
    const percentage: number = selectRefundPercentage(policy.tiers.map((tier: StoredTier) => ({ daysBefore: tier.daysBeforeCheckIn, refundPercentage: tier.refundPercentage })), daysBefore);
    const refund: number = refundUsdMinor(booking.totalUsdMinor, percentage);
    const fingerprint: string = createHash('sha256').update(canonicalJson({
      bookingId, revision: booking.revision, policyVersion: policy.version, daysBefore, refundUsdMinor: refund,
    })).digest('hex');
    return {
      bookingId, status, refundUsdMinor: refund, currency: 'USD', policyVersion: policy.version,
      eligibleUntil: eligibleUntil.toISOString(), fingerprint, computedAt: now.toISOString(),
    };
  }

  /**
   * HTL-23: store Completed for up to `limit` Confirmed reservations whose accepted local checkout instant has
   * passed (oldest first), each with a conditional update. Run by HotelMaintenanceWorker; reads also reconcile,
   * but are not the only trigger. Idempotent and safe across processes.
   */
  async completeDueStays(now: Date, limit: number): Promise<number> {
    const due: { _id: Types.ObjectId }[] = await this.bookings.find({ status: 'Confirmed', effectiveCompletionAt: { $lte: now } })
      .sort({ effectiveCompletionAt: 1, _id: 1 }).limit(limit).select('_id').lean<{ _id: Types.ObjectId }[]>().exec();
    let completed: number = 0;
    for (const booking of due) {
      // The condition is rechecked on write, so a concurrent cancellation or another process completing it wins once.
      const result = await this.bookings.updateOne(
        { _id: booking._id, status: 'Confirmed', effectiveCompletionAt: { $lte: now } },
        { $set: { status: 'Completed', completedAt: now }, $inc: { revision: 1 } },
      ).exec();
      completed += result.modifiedCount;
    }
    return completed;
  }

  private async page(filter: Record<string, unknown>, page: number, now: Date): Promise<HotelBookingPage> {
    const [records, total]: [HotelBookingRecord[], number] = await Promise.all([
      this.bookings.find(filter).sort({ checkInDate: -1, _id: -1 }).skip((page - 1) * PAGE_SIZE).limit(PAGE_SIZE).lean<HotelBookingRecord[]>().exec(),
      this.bookings.countDocuments(filter).exec(),
    ]);
    return { items: await this.presenter.present(records, now), page, pageSize: PAGE_SIZE, total };
  }

  private async loadVisible(actor: Actor, bookingId: string): Promise<HotelBookingRecord> {
    const booking: HotelBookingRecord | null = await this.bookings.findById(parseObjectId(bookingId, 'HOTEL_BOOKING_NOT_FOUND', 'Reservation not found')).lean<HotelBookingRecord>().exec();
    if (booking === null || !canRead(actor, booking)) throw new ApiException(404, 'HOTEL_BOOKING_NOT_FOUND', 'Reservation not found');
    return booking;
  }
}
