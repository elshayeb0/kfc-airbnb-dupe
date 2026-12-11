import { Inject, Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { randomBytes } from 'node:crypto';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import { TransactionScope, transactionSession } from '../../database/transaction';
import { ApiException } from '../../platform/http';
import { AccountsService } from '../accounts/accounts.service';
import type { AccountEligibility } from '../accounts/contracts';
import type {
  BookingConfirmationCommand, BookingConfirmationResult, BookingNotConfirmableReason, HeldBookingPolicies, HoldExpiryCommand, HoldExpiryResult,
  PaymentBookingFacts, PaymentBookingSource, PolicyAcceptanceCommand, PolicyAcceptanceResult,
} from '../payments/payment-booking-source';
import type { BookingKind, HoldInvalidationCause } from '../payments/payment.types';
import type { AirlineRecord } from './airlines.service';
import type { FlightBookingRecord, StoredClaim, StoredMembership, StoredSegment } from './flight-booking.records';
import { fingerprintOf } from './flight-booking.rules';
import { FlightHoldsService } from './flight-holds.service';
import { moveSeats } from './flight-inventory';
import type { FlightRecord } from './flight-views';
import { toTierViews } from './flights.rules';
import { FLIGHT_NOTIFICATION_WRITER, FlightNotificationWriter } from './settlement-contracts';

type NotConfirmable = Extract<BookingConfirmationResult, { readonly outcome: 'NotConfirmable' }>;

function notConfirmable(reason: Exclude<BookingNotConfirmableReason, 'HoldInvalidated'>): NotConfirmable {
  return { outcome: 'NotConfirmable', reason, invalidationCause: null };
}
function invalidated(cause: HoldInvalidationCause): NotConfirmable {
  return { outcome: 'NotConfirmable', reason: 'HoldInvalidated', invalidationCause: cause };
}

/** PAY-02: the accepted terms of a flight hold: the outbound cancellation tiers and every leg's extra-baggage policy. */
export function flightPolicyFingerprint(booking: Pick<FlightBookingRecord, 'policySnapshot' | 'segments'>): string {
  return fingerprintOf({
    cancellation: { version: booking.policySnapshot.version, tiers: booking.policySnapshot.tiers.map((tier) => ({ daysBeforeDeparture: tier.daysBeforeDeparture, refundPercentage: tier.refundPercentage })) },
    baggage: booking.segments.map((segment: StoredSegment) => ({ version: segment.baggagePolicy.version, extraBagUnitPriceMinor: segment.baggagePolicy.extraBagUnitPriceMinor, maxExtraBagCount: segment.baggagePolicy.maxExtraBagCount })),
  });
}

/** FLT-22/23: one Held claim per segment with the same flight, cabin and seat count, and nothing else. */
function ownsExactClaims(booking: FlightBookingRecord): boolean {
  return booking.inventoryReleasedAt === null && booking.inventoryClaims.length === booking.segments.length
    && booking.segments.every((segment: StoredSegment): boolean => booking.inventoryClaims.filter((claim: StoredClaim): boolean =>
      claim.flightId.equals(segment.flightId) && claim.cabinClass === segment.cabinClass && claim.seatCount === segment.seatCount && claim.disposition === 'Held').length === 1);
}

function requireFlightKind(bookingKind: BookingKind): void {
  if (bookingKind !== 'Flight') throw new ApiException(400, 'WRONG_BOOKING_KIND', `The flight booking source cannot handle ${bookingKind} bookings`);
}

/** FLT-23: a unique, human-readable booking reference; the unique index rejects the rare collision. */
function newReference(): string {
  return `FLT-${randomBytes(5).toString('hex').toUpperCase()}`;
}

/**
 * PAY-01/02/03, FLT-22/23, GEN-11: the approved Payments `PaymentBookingSource` for flight bookings. Every operation runs
 * inside the caller's transaction and rechecks ownership, eligibility, the original deadline and the owned claims itself.
 * Conclusive non-confirmable states are returned as outcomes so Payments can compensate; transient failures stay errors.
 */
@Injectable()
export class FlightPaymentOperations implements PaymentBookingSource {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel('Flight') private readonly flights: Model<FlightRecord>,
    @InjectModel('Airline') private readonly airlines: Model<AirlineRecord>,
    @InjectModel('FlightBooking') private readonly bookings: Model<FlightBookingRecord>,
    private readonly accounts: AccountsService,
    private readonly holds: FlightHoldsService,
    @Inject(FLIGHT_NOTIFICATION_WRITER) private readonly notifications: FlightNotificationWriter,
  ) {}

  /** PAY-01/04: the facts Payments needs; null for an unknown booking. */
  async readPaymentBookingFacts(bookingKind: BookingKind, bookingId: string, scope: TransactionScope): Promise<PaymentBookingFacts | null> {
    const booking: FlightBookingRecord | null = await this.find(bookingKind, bookingId, scope);
    if (booking === null) return null;
    return {
      bookingKind: 'Flight', bookingId: booking._id.toHexString(), ownerId: booking.ownerId.toHexString(), status: booking.status,
      totalMinor: booking.totalMinor, currency: booking.currency, holdExpiresAtEpochSeconds: booking.holdExpiresAtEpochSeconds, invalidated: booking.invalidation !== null,
      policyFingerprint: flightPolicyFingerprint(booking), policyAcceptedAt: booking.policyAcceptedAt?.toISOString() ?? null, bookingReference: booking.reference ?? null,
    };
  }

  /** PAY-02: the held cancellation tiers and per-leg extra-baggage policies; null for an unknown booking. */
  async readHeldPolicies(bookingKind: BookingKind, bookingId: string, scope: TransactionScope): Promise<HeldBookingPolicies | null> {
    const booking: FlightBookingRecord | null = await this.find(bookingKind, bookingId, scope);
    if (booking === null) return null;
    return {
      bookingKind: 'Flight', bookingId: booking._id.toHexString(), ownerId: booking.ownerId.toHexString(), version: booking.policySnapshot.version,
      policyFingerprint: flightPolicyFingerprint(booking), acceptedAt: booking.policyAcceptedAt?.toISOString() ?? null,
      flightPolicy: { version: booking.policySnapshot.version, tiers: toTierViews(booking.policySnapshot.tiers) },
      baggagePolicies: booking.segments.map((segment: StoredSegment) => ({ version: segment.baggagePolicy.version, extraBagUnitPriceMinor: segment.baggagePolicy.extraBagUnitPriceMinor, maxExtraBagCount: segment.baggagePolicy.maxExtraBagCount })),
      hotelPolicy: null,
    };
  }

  /**
   * PAY-02: the owner accepts the held terms. Only a PendingPayment, non-invalidated hold whose fingerprint matches, and only
   * strictly before the original deadline by this domain's clock. An earlier acceptance is never overwritten.
   */
  async recordPolicyAcceptance(command: PolicyAcceptanceCommand, scope: TransactionScope): Promise<PolicyAcceptanceResult> {
    const booking: FlightBookingRecord | null = await this.find(command.bookingKind, command.bookingId, scope);
    if (booking === null || booking.ownerId.toHexString() !== command.actorId) return { accepted: false, reason: 'BookingNotFound' };
    const now: Date = new Date();
    if (booking.status !== 'PendingPayment' || booking.invalidation !== null || now.getTime() >= booking.holdExpiresAt.getTime()) return { accepted: false, reason: 'BookingNotAcceptable' };
    const fingerprint: string = flightPolicyFingerprint(booking);
    if (fingerprint !== command.policyFingerprint) return { accepted: false, reason: 'FingerprintMismatch' };
    if (booking.policyAcceptedAt !== undefined && booking.policyAcceptedAt !== null) return { accepted: true, policyFingerprint: fingerprint, acceptedAt: booking.policyAcceptedAt.toISOString() };
    const session: ClientSession = transactionSession(this.connection, scope);
    const result = await this.bookings.updateOne({ _id: booking._id, revision: booking.revision, status: 'PendingPayment', policyAcceptedAt: null }, { $set: { policyAcceptedAt: now }, $inc: { revision: 1 } }, { session }).exec();
    if (result.matchedCount !== 1) throw new ApiException(409, 'STATE_CONFLICT', 'The booking changed while the policies were being accepted; retry');
    return { accepted: true, policyFingerprint: fingerprint, acceptedAt: now.toISOString() };
  }

  /**
   * PAY-01/FLT-23: confirm a hold after Payments verified the provider success. Outcomes are checked in the agreed order:
   * NotPendingPayment, HoldInvalidated (recorded or live source invalidation, with its real cause), HoldExpired (hold deadline or leg departure),
   * PolicyNotAccepted, ClaimsUnavailable. On success held seats become booked, a unique `FLT-` reference is issued and the
   * confirmation notice is written in the same transaction. On any NotConfirmable nothing is written.
   */
  async confirmPaidBooking(command: BookingConfirmationCommand, scope: TransactionScope): Promise<BookingConfirmationResult> {
    if (!(command.providerSucceededAt instanceof Date) || !Number.isFinite(command.providerSucceededAt.getTime())) throw new ApiException(400, 'INVALID_PROVIDER_SUCCESS_TIME', 'providerSucceededAt must be a valid instant');
    const booking: FlightBookingRecord | null = await this.find(command.bookingKind, command.bookingId, scope);
    if (booking === null) throw new ApiException(404, 'NOT_FOUND', 'Flight booking not found');
    if ((booking.status === 'Confirmed' || booking.status === 'Completed') && booking.reference !== undefined) return { outcome: 'AlreadyConfirmed', bookingReference: booking.reference };
    if (booking.status !== 'PendingPayment') return notConfirmable('NotPendingPayment');
    if (booking.invalidation !== null) return invalidated(booking.invalidation.reason);
    const session: ClientSession = transactionSession(this.connection, scope);
    const cutoffFailure: NotConfirmable | null = await this.confirmationCutoffFailure(booking, command.providerSucceededAt, session);
    if (cutoffFailure !== null) return cutoffFailure;
    if (booking.policyAcceptedAt === undefined || booking.policyAcceptedAt === null || booking.policyAcceptedAt.getTime() >= booking.holdExpiresAt.getTime()) return notConfirmable('PolicyNotAccepted');
    if (!ownsExactClaims(booking)) return notConfirmable('ClaimsUnavailable');
    // Serialize with concurrent account and airline changes; a conflict here is transient and retried by Payments.
    await this.accounts.guardBookingEligibility(booking.ownerId.toHexString(), booking.ownerEligibilityEpoch, scope);
    for (const segment of booking.segments) {
      const guarded = await this.airlines.updateOne({ _id: segment.airlineId, status: 'Active', eligibilityEpoch: segment.airlineEligibilityEpoch }, { $inc: { revision: 1 } }, { session }).exec();
      if (guarded.matchedCount !== 1) throw new ApiException(409, 'STATE_CONFLICT', 'The airline changed while the booking was being confirmed; retry');
    }
    const revisions: Map<string, number> = new Map<string, number>();
    for (const claim of booking.inventoryClaims) {
      revisions.set(claim.flightId.toHexString(), await moveSeats(this.flights, { flightId: claim.flightId, cabinClass: claim.cabinClass, heldDelta: -claim.seatCount, bookedDelta: claim.seatCount }, session));
    }
    const claims: StoredClaim[] = booking.inventoryClaims.map((claim: StoredClaim): StoredClaim => ({ ...claim, disposition: 'Booked' }));
    const memberships: StoredMembership[] = booking.flightMemberships.map((membership: StoredMembership): StoredMembership => {
      const revision: number | undefined = revisions.get(membership.flightId.toHexString());
      if (revision === undefined) throw new Error(`Membership of flight ${membership.flightId.toHexString()} has no claim`);
      return { ...membership, heldUntilRevision: revision, confirmedFromRevision: revision };
    });
    const reference: string = newReference();
    const result = await this.bookings.updateOne(
      { _id: booking._id, revision: booking.revision, status: 'PendingPayment' },
      { $set: { status: 'Confirmed', confirmedAt: new Date(), reference, inventoryClaims: claims, flightMemberships: memberships }, $inc: { revision: 1 } },
      { session },
    ).exec();
    if (result.matchedCount !== 1) throw new ApiException(409, 'STATE_CONFLICT', 'The booking changed while it was being confirmed; retry');
    await this.notifications.append({
      recipientId: booking.ownerId.toHexString(), sourceEventId: `FlightBookingConfirmed:${booking._id.toHexString()}`, subjectKind: 'FlightBooking',
      subjectId: booking._id.toHexString(), message: { kind: 'BookingConfirmation', bookingReference: reference },
    }, scope);
    return { outcome: 'Confirmed', bookingReference: reference };
  }

  /** PAY-01/GEN-11: Payments asks the owner to expire an unpaid hold after cancelling its PaymentIntent; this domain's clock decides. */
  async expireUnpaidHold(command: HoldExpiryCommand, scope: TransactionScope): Promise<HoldExpiryResult> {
    requireFlightKind(command.bookingKind);
    if (!Types.ObjectId.isValid(command.bookingId)) throw new ApiException(404, 'NOT_FOUND', 'Flight booking not found');
    return { outcome: await this.holds.expireInScope(new Types.ObjectId(command.bookingId), new Date(), scope) };
  }

  private async find(bookingKind: BookingKind, bookingId: string, scope: TransactionScope): Promise<FlightBookingRecord | null> {
    requireFlightKind(bookingKind);
    if (!Types.ObjectId.isValid(bookingId)) return null;
    return this.bookings.findById(bookingId).session(transactionSession(this.connection, scope)).lean<FlightBookingRecord>().exec();
  }

  /** FLT-23/PAY-01: check live invalidation before testing the hold deadline and current departure of each leg. */
  private async confirmationCutoffFailure(booking: FlightBookingRecord, providerSucceededAt: Date, session: ClientSession): Promise<NotConfirmable | null> {
    // This Accounts read is outside the transaction (its operation takes no session). It is still safe: before any write,
    // confirmPaidBooking calls guardBookingEligibility in the same transaction, which fails if the epoch changed meanwhile.
    const account: AccountEligibility = await this.accounts.readBookingEligibility(booking.ownerId.toHexString());
    if (account.role !== 'RegisteredUser' || account.status !== 'Active' || account.mustChangePassword || account.eligibilityEpoch !== booking.ownerEligibilityEpoch) return invalidated('TravellerIneligible');
    let cutoff: number = booking.holdExpiresAt.getTime();
    for (const segment of booking.segments) {
      const airline: Pick<AirlineRecord, 'status' | 'eligibilityEpoch'> | null = await this.airlines.findById(segment.airlineId, { status: 1, eligibilityEpoch: 1 }).session(session).lean<Pick<AirlineRecord, 'status' | 'eligibilityEpoch'>>().exec();
      if (!airline || airline.status !== 'Active' || airline.eligibilityEpoch !== segment.airlineEligibilityEpoch) return invalidated('ProviderDeactivated');
      const flight: Pick<FlightRecord, 'status' | 'eligibilityEpoch' | 'departureAt'> | null = await this.flights.findById(segment.flightId, { status: 1, eligibilityEpoch: 1, departureAt: 1 }).session(session).lean<Pick<FlightRecord, 'status' | 'eligibilityEpoch' | 'departureAt'>>().exec();
      if (!flight || flight.status === 'Cancelled' || flight.eligibilityEpoch !== segment.flightEligibilityEpoch) return invalidated('FlightCancelled');
      cutoff = Math.min(cutoff, flight.departureAt.getTime());
    }
    return providerSucceededAt.getTime() >= cutoff ? notConfirmable('HoldExpired') : null;
  }
}
