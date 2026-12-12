import { Inject, Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { createHash } from 'node:crypto';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import { TransactionScope, transactionSession } from '../../database/transaction';
import { ApiException } from '../../platform/http';
import { AccountEligibility, isAcceptedTravellerEligible } from '../accounts/contracts';
import { AccountsService } from '../accounts/accounts.service';
import type { HoldInvalidationCause } from '../payments/payment.types';
import { addDays, nightCount } from './hotel-availability';
import { canonicalJson } from './hotel-booking-rules';
import { HotelBookingsService } from './hotel-bookings.service';
import { ClaimRecord, HotelBookingRecord, HotelRecord, parseObjectId, StoredTier } from './hotel-records';
import {
  HOTEL_NOTIFICATION_WRITER, HotelConfirmationCommand, HotelConfirmationResult, HotelHeldPolicies, HotelHoldExpiryResult, HotelNotificationWriter,
  HotelPaymentFacts, HotelPolicyAcceptanceCommand, HotelPolicyAcceptanceResult, HotelSettlementOperations,
} from './settlement-contracts';

/**
 * PAY-02: fingerprint of the accepted terms a traveller agrees to before paying: the frozen policy snapshot,
 * the room snapshots and the total. Derived from the booking, so no extra field is stored.
 */
export function bookingPolicyFingerprint(booking: HotelBookingRecord): string {
  return createHash('sha256').update(canonicalJson({
    bookingId: booking._id.toString(), policy: booking.policySnapshot, totalMinor: booking.totalMinor,
    rooms: booking.rooms.map((room) => ({ roomId: room.roomId.toString(), nightlyPriceMinor: room.nightlyPriceMinor, adultCount: room.adultCount, childrenAges: room.childrenAges })),
  })).digest('hex');
}

/** HTL-17: the confirmation reference is derived from the unique booking id, so it is unique and stable on retries. */
export function bookingReference(booking: HotelBookingRecord): string {
  return `HTL-${booking._id.toHexString().toUpperCase()}`;
}

/**
 * Hotel settlement operations Payments calls inside its own transaction (HTL-17/18, PAY-01/02), through the
 * integration layer. Each one rechecks the hotel domain's own rules: ownership, the original deadline,
 * invalidation, traveller and hotel eligibility, and that the booking still owns all its claims. Time comes from
 * this domain's server clock, never from the caller (except the verified provider success instant).
 */
@Injectable()
export class HotelSettlementService implements HotelSettlementOperations {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel('Hotel') private readonly hotels: Model<HotelRecord>,
    @InjectModel('HotelBooking') private readonly bookings: Model<HotelBookingRecord>,
    @InjectModel('RoomNightInventory') private readonly claims: Model<ClaimRecord>,
    @Inject(HOTEL_NOTIFICATION_WRITER) private readonly notifications: HotelNotificationWriter,
    private readonly holds: HotelBookingsService,
    private readonly accounts: AccountsService,
  ) {}

  /** PAY-01: facts of a hotel hold; null when it does not exist. */
  async readPaymentFacts(bookingId: string, scope: TransactionScope): Promise<HotelPaymentFacts | null> {
    const booking: HotelBookingRecord | null = await this.find(bookingId, this.session(scope));
    if (booking === null) return null;
    return {
      bookingId: booking._id.toString(), ownerId: booking.ownerId.toString(), status: booking.status, totalMinor: booking.totalMinor, currency: booking.currency,
      holdExpiresAtEpochSeconds: booking.holdExpiresAtEpochSeconds, invalidated: booking.invalidation !== null,
      policyFingerprint: bookingPolicyFingerprint(booking), policyAcceptedAt: booking.policyAcceptedAt ? booking.policyAcceptedAt.toISOString() : null,
      // PAY-03: only confirmation assigns the reference, so a never-confirmed hold has none.
      bookingReference: booking.reference ?? null,
    };
  }

  /** PAY-02: the frozen policy snapshot of a hotel hold; null when it does not exist. */
  async readHeldPolicies(bookingId: string, scope: TransactionScope): Promise<HotelHeldPolicies | null> {
    const booking: HotelBookingRecord | null = await this.find(bookingId, this.session(scope));
    if (booking === null) return null;
    const policy = booking.policySnapshot;
    return {
      bookingId: booking._id.toString(), ownerId: booking.ownerId.toString(), version: policy.version,
      policyFingerprint: bookingPolicyFingerprint(booking), acceptedAt: booking.policyAcceptedAt ? booking.policyAcceptedAt.toISOString() : null,
      hotelPolicy: {
        version: policy.version, timeZone: policy.timeZone, checkInTime: policy.checkInTime, checkOutTime: policy.checkOutTime,
        tiers: policy.tiers.map((tier: StoredTier) => ({ daysBefore: tier.daysBeforeCheckIn, refundPercentage: tier.refundPercentage })),
      },
    };
  }

  /**
   * PAY-02: the owner accepts the frozen terms of their own pending, uninvalidated hold. The acceptance instant
   * comes from this server's clock and must be strictly before the original deadline; it is never overwritten.
   */
  async recordPolicyAcceptance(command: HotelPolicyAcceptanceCommand, scope: TransactionScope): Promise<HotelPolicyAcceptanceResult> {
    const session: ClientSession = this.session(scope);
    const booking: HotelBookingRecord | null = await this.find(command.bookingId, session);
    if (booking === null || booking.ownerId.toString() !== command.actorId) return { accepted: false, reason: 'BookingNotFound' };
    const fingerprint: string = bookingPolicyFingerprint(booking);
    if (command.policyFingerprint !== fingerprint) return { accepted: false, reason: 'FingerprintMismatch' };
    const now: Date = new Date();
    if (booking.status !== 'PendingPayment' || booking.invalidation !== null || now.getTime() >= booking.holdExpiresAt.getTime()) {
      return { accepted: false, reason: 'BookingNotAcceptable' };
    }
    if (booking.policyAcceptedAt) return { accepted: true, policyFingerprint: fingerprint, acceptedAt: booking.policyAcceptedAt.toISOString() };
    const updated: HotelBookingRecord | null = await this.bookings.findOneAndUpdate(
      { _id: booking._id, status: 'PendingPayment', invalidation: null, policyAcceptedAt: null },
      { $set: { policyAcceptedAt: now }, $inc: { revision: 1 } }, { returnDocument: 'after', session },
    ).lean<HotelBookingRecord>().exec();
    if (updated === null || !updated.policyAcceptedAt) return { accepted: false, reason: 'BookingNotAcceptable' };
    return { accepted: true, policyFingerprint: fingerprint, acceptedAt: updated.policyAcceptedAt.toISOString() };
  }

  /**
   * HTL-17, PAY-01/02, GEN-11: confirm a hold whose payment the provider verified. A malformed success instant is
   * rejected (400). Otherwise the outcome contract order applies: NotPendingPayment, HoldInvalidated (recorded
   * invalidation or traveller/hotel ineligible at the captured epochs, with that cause), HoldExpired (success not
   * strictly before the original deadline), PolicyNotAccepted, ClaimsUnavailable (not exactly every selected room
   * for every night). Every refusal returns before any write, so no claim is booked and no notification is written. Then, in the caller's transaction: Confirmed with a unique reference, all Held claims become Booked
   * once, and the confirmation notification is written. A repeat returns AlreadyConfirmed with the same reference.
   */
  async confirmPaidBooking(command: HotelConfirmationCommand, scope: TransactionScope): Promise<HotelConfirmationResult> {
    // A malformed instant compares false against every deadline, so it is rejected before anything is read or written.
    if (!(command.providerSucceededAt instanceof Date) || !Number.isFinite(command.providerSucceededAt.getTime())) {
      throw new ApiException(400, 'HTTP_400', 'providerSucceededAt must be a valid instant');
    }
    const session: ClientSession = this.session(scope);
    const booking: HotelBookingRecord | null = await this.find(command.bookingId, session);
    if (booking === null) throw new ApiException(404, 'HOTEL_BOOKING_NOT_FOUND', 'Reservation not found');
    if ((booking.status === 'Confirmed' || booking.status === 'Completed') && booking.reference) return { outcome: 'AlreadyConfirmed', bookingReference: booking.reference };
    // The owner outcome contract order (PAY-01, GEN-11): every check below is read-only, so a refusal writes nothing.
    if (booking.status !== 'PendingPayment') return { outcome: 'NotConfirmable', reason: 'NotPendingPayment', invalidationCause: null };
    const sourceCause: HoldInvalidationCause | null = await this.sourceInvalidation(booking, session);
    if (sourceCause !== null) return { outcome: 'NotConfirmable', reason: 'HoldInvalidated', invalidationCause: sourceCause };
    if (command.providerSucceededAt.getTime() >= booking.holdExpiresAt.getTime()) return { outcome: 'NotConfirmable', reason: 'HoldExpired', invalidationCause: null };
    // PAY-02: the owner must have accepted the frozen terms before the original deadline, whoever calls this.
    if (!booking.policyAcceptedAt || booking.policyAcceptedAt.getTime() >= booking.holdExpiresAt.getTime()) {
      return { outcome: 'NotConfirmable', reason: 'PolicyNotAccepted', invalidationCause: null };
    }
    // HTL-17/18: the hold must own exactly every selected room for every night; missing, moved or extra claims fail.
    if (!(await this.ownsExactClaims(booking, session))) return { outcome: 'NotConfirmable', reason: 'ClaimsUnavailable', invalidationCause: null };
    // The guards write (revision bumps) only when they pass; a failure here is a concurrent eligibility change.
    if (!(await this.travellerStillEligible(booking, scope))) return { outcome: 'NotConfirmable', reason: 'HoldInvalidated', invalidationCause: 'TravellerIneligible' };
    if (!(await this.hotelStillEligible(booking, session))) return { outcome: 'NotConfirmable', reason: 'HoldInvalidated', invalidationCause: 'ProviderDeactivated' };

    const reference: string = bookingReference(booking);
    const confirmed = await this.bookings.updateOne(
      { _id: booking._id, status: 'PendingPayment', revision: booking.revision },
      { $set: { status: 'Confirmed', reference, confirmedAt: new Date() }, $inc: { revision: 1 } }, { session },
    ).exec();
    if (confirmed.modifiedCount !== 1) throw new ApiException(409, 'STATE_CONFLICT', 'The reservation changed while it was being confirmed; retry');
    await this.claims.updateMany({ bookingId: booking._id, state: 'Held' }, { $set: { state: 'Booked', holdExpiresAt: null } }, { session }).exec();
    await this.notifications.append({
      recipientId: booking.ownerId.toString(), sourceEventId: `HotelBookingConfirmed:${booking._id.toString()}`,
      subjectKind: 'HotelBooking', subjectId: booking._id.toString(), message: { kind: 'BookingConfirmation', bookingReference: reference },
    }, scope);
    return { outcome: 'Confirmed', bookingReference: reference };
  }

  /**
   * HTL-18: expire an unpaid hold whose original deadline (checked with this domain's clock) has passed,
   * releasing only its own claims, once.
   */
  async expireUnpaidHold(bookingId: string, scope: TransactionScope): Promise<HotelHoldExpiryResult> {
    const session: ClientSession = this.session(scope);
    const booking: HotelBookingRecord | null = await this.find(bookingId, session);
    if (booking === null) throw new ApiException(404, 'HOTEL_BOOKING_NOT_FOUND', 'Reservation not found');
    if (booking.status !== 'PendingPayment') return { outcome: 'AlreadyFinal' };
    const now: Date = new Date();
    if (booking.holdExpiresAt.getTime() > now.getTime()) return { outcome: 'NotYetDue' };
    return { outcome: (await this.holds.expireOverdueHold(booking._id, now, session)) ? 'Expired' : 'AlreadyFinal' };
  }

  /**
   * HTL-17/22, ACC-12/15: the real source invalidation of a pending hold, read without writing: the recorded
   * invalidation, else an ineligible traveller or hotel at the epochs captured by the hold. Null when none applies.
   */
  private async sourceInvalidation(booking: HotelBookingRecord, session: ClientSession): Promise<HoldInvalidationCause | null> {
    if (booking.invalidation !== null) return booking.invalidation.reason;
    const account: AccountEligibility = await this.accounts.readBookingEligibility(booking.ownerId.toString());
    if (!isAcceptedTravellerEligible(account, booking.ownerEligibilityEpoch)) return 'TravellerIneligible';
    const activeHotels: number = await this.hotels.countDocuments({ _id: booking.hotelId, status: 'Active', eligibilityEpoch: booking.hotelEligibilityEpoch }).session(session).exec();
    return activeHotels === 1 ? null : 'ProviderDeactivated';
  }

  /** HTL-17/18: the Held claims are exactly {every selected room} x {every night of [checkIn, checkOut)}. */
  private async ownsExactClaims(booking: HotelBookingRecord, session: ClientSession): Promise<boolean> {
    const nights: string[] = Array.from({ length: nightCount({ startDate: booking.checkInDate, endDate: booking.checkOutDate }) },
      (_: unknown, index: number): string => addDays(booking.checkInDate, index));
    const expected: Set<string> = new Set(booking.rooms.flatMap((room) => nights.map((night: string): string => `${room.roomId.toString()}|${night}`)));
    const held: ClaimRecord[] = await this.claims.find({ bookingId: booking._id, state: 'Held' }).session(session).lean<ClaimRecord[]>().exec();
    const actual: Set<string> = new Set(held.map((claim: ClaimRecord): string => `${claim.roomId.toString()}|${claim.stayDate}`));
    return held.length === expected.size && actual.size === expected.size && [...expected].every((key: string): boolean => actual.has(key));
  }

  /** ACC-12/15: the traveller must still be eligible at the epoch captured by the hold (guarded in this transaction). */
  private async travellerStillEligible(booking: HotelBookingRecord, scope: TransactionScope): Promise<boolean> {
    try {
      await this.accounts.guardBookingEligibility(booking.ownerId.toString(), booking.ownerEligibilityEpoch, scope);
      return true;
    } catch (error: unknown) {
      if (error instanceof ApiException && error.getStatus() === 409) return false;
      throw error;
    }
  }

  /** HTL-17/22: the hotel must still be active at the epoch captured by the hold; bumping its revision guards it. */
  private async hotelStillEligible(booking: HotelBookingRecord, session: ClientSession): Promise<boolean> {
    const hotel: HotelRecord | null = await this.hotels.findOneAndUpdate(
      { _id: booking.hotelId, status: 'Active', eligibilityEpoch: booking.hotelEligibilityEpoch },
      { $inc: { revision: 1 } }, { returnDocument: 'after', session },
    ).lean<HotelRecord>().exec();
    return hotel !== null;
  }

  private find(bookingId: string, session: ClientSession): Promise<HotelBookingRecord | null> {
    if (!Types.ObjectId.isValid(bookingId)) return Promise.resolve(null);
    return this.bookings.findById(parseObjectId(bookingId, 'HOTEL_BOOKING_NOT_FOUND', 'Reservation not found')).session(session).lean<HotelBookingRecord>().exec();
  }

  private session(scope: TransactionScope): ClientSession {
    return transactionSession(this.connection, scope);
  }
}
