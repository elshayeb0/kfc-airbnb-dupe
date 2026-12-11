import { PLATFORM_CURRENCY } from '../../platform/money';
import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { createHash } from 'node:crypto';
import { ClientSession, Model, Types } from 'mongoose';
import type { TransactionScope } from '../../database/transaction';
import { ApiException } from '../../platform/http';
import type { RefundStatusRead } from '../payments/payment.contracts';
import { policyRefundMinor } from '../payments/settlement-rules';
import { Actor, assertHotelScope } from '../accounts/actor';
import { localToday } from './hotel-availability';
import { canonicalJson, localTimeToInstant } from './hotel-booking-rules';
import { HotelBookingPresenter } from './hotel-booking.presenter';
import type { BookingGroupName, CancellationQuoteView, HotelBookingPage, HotelBookingView } from './hotel-bookings.dto';
import { HotelRequestKeys, requestFingerprint } from './hotel-idempotency';
import { ClaimRecord, HotelBookingRecord, parseObjectId, StoredTier } from './hotel-records';
import { HOTEL_NOTIFICATION_WRITER, HOTEL_REFUND_REQUESTS, HotelNotificationWriter, HotelRefundRequests } from './settlement-contracts';
import { calendarDaysBetween, effectiveStatus, groupFilter, selectRefundPercentage } from './reservation-rules';

const PAGE_SIZE = 10 as const;

/** HTL-21: what the owner confirmed: the explicit flag and the quote they saw. */
export interface CancellationConfirmation {
  readonly confirmed: boolean;
  readonly quoteFingerprint: string;
}

/** HTL-21: the refund facts of cancelling a Confirmed reservation at `now`. */
interface CancellationTerms {
  readonly status: 'Confirmed';
  readonly eligibleUntil: Date;
  readonly daysBefore: number;
  readonly refundPercentage: number;
  readonly refundMinor: number;
  readonly policyVersion: number;
  readonly fingerprint: string;
}

/**
 * HTL-21: cancellation is open until the start of the local check-in date. The tier comes from the accepted
 * policy snapshot using whole local calendar days before check-in, applied to the full accepted total. The
 * fingerprint binds the terms to the booking revision, policy version and amount, so a stale quote is detected.
 */
function cancellationTerms(booking: HotelBookingRecord, now: Date): CancellationTerms {
  const status = effectiveStatus(booking, now);
  if (status !== 'Confirmed') throw new ApiException(409, 'CANCELLATION_NOT_ALLOWED', `Only confirmed reservations can be cancelled; this one is ${status}`);
  const policy = booking.policySnapshot;
  const eligibleUntil: Date = localTimeToInstant(booking.checkInDate, '00:00', policy.timeZone);
  if (now.getTime() >= eligibleUntil.getTime()) throw new ApiException(409, 'CANCELLATION_CLOSED', 'Cancellation closed at the start of the local check-in date');
  const daysBefore: number = calendarDaysBetween(localToday(policy.timeZone, now), booking.checkInDate);
  const percentage: number = selectRefundPercentage(policy.tiers.map((tier: StoredTier) => ({ daysBefore: tier.daysBeforeCheckIn, refundPercentage: tier.refundPercentage })), daysBefore);
  const refund: number = policyRefundMinor(booking.totalMinor, percentage);
  const fingerprint: string = createHash('sha256').update(canonicalJson({
    bookingId: booking._id.toString(), revision: booking.revision, policyVersion: policy.version, daysBefore, refundMinor: refund,
  })).digest('hex');
  return { status, eligibleUntil, daysBefore, refundPercentage: percentage, refundMinor: refund, policyVersion: policy.version, fingerprint };
}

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
 * Reservation reads, cancellation quotes, cancellation and checkout completion (HTL-20/21/22/23). Foreign reservations are
 * reported as not found so their existence is not revealed. Statuses are reconciled with the clock on every read.
 */
@Injectable()
export class HotelReservationsService {
  constructor(
    @InjectModel('HotelBooking') private readonly bookings: Model<HotelBookingRecord>,
    @InjectModel('RoomNightInventory') private readonly claims: Model<ClaimRecord>,
    @Inject(HOTEL_REFUND_REQUESTS) private readonly refunds: HotelRefundRequests,
    @Inject(HOTEL_NOTIFICATION_WRITER) private readonly notifications: HotelNotificationWriter,
    private readonly presenter: HotelBookingPresenter,
    private readonly requestKeys: HotelRequestKeys,
  ) {}

  /** HTL-20: the traveller's own reservations, newest check-in first, optionally one group. */
  async listOwnReservations(actor: Actor, group: BookingGroupName | null, page: number, now: Date): Promise<HotelBookingPage> {
    assertTraveller(actor);
    return this.page(actor, { ownerId: new Types.ObjectId(actor.id), ...(group === null ? {} : groupFilter(group, now)) }, page, now);
  }

  /** HTL-22: reservations of the moderator's assigned hotel (guest, dates, status). */
  async listHotelReservations(actor: Actor, hotelId: string, group: BookingGroupName | null, page: number, now: Date): Promise<HotelBookingPage> {
    assertHotelScope(actor, hotelId);
    return this.page(actor, { hotelId: parseObjectId(hotelId, 'HOTEL_NOT_FOUND', 'Hotel not found'), ...(group === null ? {} : groupFilter(group, now)) }, page, now);
  }

  /** HTL-20/22: full details for the owner, an administrator or the assigned hotel moderator. */
  async readReservation(actor: Actor, bookingId: string, now: Date): Promise<HotelBookingView> {
    const booking: HotelBookingRecord = await this.loadVisible(actor, bookingId);
    const [view]: HotelBookingView[] = await this.presenter.present([booking], now);
    return this.withRefund(actor, booking, view as HotelBookingView);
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
    const terms: CancellationTerms = cancellationTerms(booking, now);
    return {
      bookingId, status: terms.status, refundMinor: terms.refundMinor, currency: PLATFORM_CURRENCY, policyVersion: terms.policyVersion,
      eligibleUntil: terms.eligibleUntil.toISOString(), fingerprint: terms.fingerprint, computedAt: now.toISOString(),
    };
  }

  /**
   * HTL-21: the owner cancels a Confirmed reservation as a whole, before the start of the local check-in date,
   * after seeing the quote. In one transaction: the quote is recomputed and must match, the reservation becomes
   * Cancelled with a frozen cancellation snapshot, every room-night is released once, and a positive refund is
   * handed to Payments through the refund port (which resolves the payment). A zero refund records no refund.
   * The Idempotency-Key replays the same cancelled reservation; reusing it with another quote is a conflict.
   */
  async cancelReservation(actor: Actor, bookingId: string, confirmation: CancellationConfirmation, requestKey: string, now: Date): Promise<HotelBookingView> {
    assertTraveller(actor);
    // HTL-21: explicit confirmation is an invariant of the operation, checked before any read, write or key record.
    if (confirmation.confirmed !== true) {
      const message: string = 'Cancelling requires explicit confirmation (confirmed: true)';
      throw new BadRequestException({ message: [message], fieldErrors: [{ field: 'confirmed', code: 'equals', message }] });
    }
    const quoteFingerprint: string = confirmation.quoteFingerprint;
    await this.loadVisible(actor, bookingId);
    return this.requestKeys.run(
      { actorId: actor.id, operation: 'CancelBooking', requestKey, requestFingerprint: requestFingerprint('CancelBooking', { bookingId, quoteFingerprint }) },
      async (session: ClientSession, scope: TransactionScope): Promise<Types.ObjectId> => {
        const booking: HotelBookingRecord | null = await this.bookings.findById(new Types.ObjectId(bookingId)).session(session).lean<HotelBookingRecord>().exec();
        if (booking === null || booking.ownerId.toString() !== actor.id) throw new ApiException(404, 'HOTEL_BOOKING_NOT_FOUND', 'Reservation not found');
        const terms: CancellationTerms = cancellationTerms(booking, now);
        if (terms.fingerprint !== quoteFingerprint) throw new ApiException(409, 'CANCELLATION_QUOTE_CHANGED', 'The cancellation terms changed; get a new quote');
        const cancelled = await this.bookings.updateOne(
          { _id: booking._id, status: 'Confirmed', revision: booking.revision },
          { $set: { status: 'Cancelled', cancelledAt: now, cancellation: { actorId: booking.ownerId, cause: 'User', refundMinor: terms.refundMinor, policyVersion: terms.policyVersion, occurredAt: now } }, $inc: { revision: 1 } },
          { session },
        ).exec();
        if (cancelled.modifiedCount !== 1) throw new ApiException(409, 'STATE_CONFLICT', 'The reservation changed while it was being cancelled; retry');
        await this.claims.deleteMany({ bookingId: booking._id, state: 'Booked' }, { session }).exec();
        const cancelledId: string = booking._id.toHexString();
        if (terms.refundMinor > 0) {
          await this.refunds.requestCancellationRefund({
            bookingId: cancelledId, recipientId: booking.ownerId.toString(), amountMinor: terms.refundMinor, currency: PLATFORM_CURRENCY,
            policyBasis: { policyVersion: terms.policyVersion, remainingDays: terms.daysBefore, refundPercentage: terms.refundPercentage, quotedAt: now },
          }, scope);
        }
        if (!booking.reference) throw new Error(`Confirmed reservation missing reference: ${cancelledId}`);
        await this.notifications.append({
          recipientId: actor.id, sourceEventId: `HotelBookingCancelledByUser:${cancelledId}`, subjectKind: 'HotelBooking',
          subjectId: cancelledId, message: { kind: 'BookingCancellation', bookingReference: booking.reference },
        }, scope);
        return booking._id;
      },
      async (cancelledId: Types.ObjectId): Promise<HotelBookingView> => this.readReservation(actor, cancelledId.toString(), now),
    );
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

  private async page(actor: Actor, filter: Record<string, unknown>, page: number, now: Date): Promise<HotelBookingPage> {
    const [records, total]: [HotelBookingRecord[], number] = await Promise.all([
      this.bookings.find(filter).sort({ checkInDate: -1, _id: -1 }).skip((page - 1) * PAGE_SIZE).limit(PAGE_SIZE).lean<HotelBookingRecord[]>().exec(),
      this.bookings.countDocuments(filter).exec(),
    ]);
    const views: HotelBookingView[] = await this.presenter.present(records, now);
    const items: HotelBookingView[] = await Promise.all(records.map((record, index): Promise<HotelBookingView> => this.withRefund(actor, record, views[index] as HotelBookingView)));
    return { items, page, pageSize: PAGE_SIZE, total };
  }

  /** PAY-03: the authorized traveller and administrator can read current refund status. */
  private async withRefund(actor: Actor, booking: HotelBookingRecord, view: HotelBookingView): Promise<HotelBookingView> {
    if (actor.role === 'HotelModerator' || !(booking.cancellation?.refundMinor || booking.invalidation || view.summary.status === 'Expired')) return view;
    const refund: RefundStatusRead | null = await this.refunds.readRefund({
      actorId: booking.ownerId.toHexString(), bookingKind: 'Hotel', bookingId: booking._id.toHexString(),
    });
    return refund === null ? view : { ...view, summary: { ...view.summary, refund: { ...refund, updatedAt: refund.updatedAt.toISOString() } } };
  }

  private async loadVisible(actor: Actor, bookingId: string): Promise<HotelBookingRecord> {
    const booking: HotelBookingRecord | null = await this.bookings.findById(parseObjectId(bookingId, 'HOTEL_BOOKING_NOT_FOUND', 'Reservation not found')).lean<HotelBookingRecord>().exec();
    if (booking === null || !canRead(actor, booking)) throw new ApiException(404, 'HOTEL_BOOKING_NOT_FOUND', 'Reservation not found');
    return booking;
  }
}
