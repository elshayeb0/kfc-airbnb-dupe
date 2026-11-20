import { Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { randomBytes } from 'node:crypto';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import { isHeldPaymentEligible } from '../../database/booking-evidence';
import { runDatabaseTransaction, TransactionScope, transactionSession } from '../../database/transaction';
import { ApiException } from '../../platform/http';
import { AccountsService } from '../accounts/accounts.service';
import { Actor, assertAirlineScope } from '../accounts/actor';
import type { VerifiedPaymentSuccess } from '../payments/payment.contracts';
import type { AirlineRecord } from './airlines.service';
import type { FlightBookingFacts, FlightBookingReadOperations } from './contracts';
import { CancellationConfirmDto } from './flight-booking.dto';
import { FlightBookingPresenter, FlightBookingView } from './flight-booking.presenter';
import { FlightBookingRecord, releaseHeldClaims, StoredClaim, StoredMembership, StoredSegment } from './flight-booking.records';
import { cancellationRefund, fingerprintOf, RefundQuote } from './flight-booking.rules';
import { FlightHoldsService } from './flight-holds.service';
import { moveSeats } from './flight-inventory';
import { FlightSearchService } from './flight-search.service';
import type { FlightRecord, FlightView } from './flight-views';

export interface CancellationQuoteView {
  readonly bookingId: string; readonly status: FlightBookingRecord['status']; readonly refundUsdMinor: number; readonly currency: 'USD';
  readonly policyVersion: number; readonly eligibleUntil: string; readonly fingerprint: string; readonly computedAt: string;
}
/** Which Confirmed bookings a completion pass looks at. */
export type CompletionScope = { readonly ownerId: Types.ObjectId } | { readonly bookingId: Types.ObjectId };

function isOwner(actor: Actor, booking: FlightBookingRecord): boolean {
  return booking.ownerId.toHexString() === actor.id;
}

function requireRequestKey(requestKey: string): void {
  const key: string = requestKey.trim();
  if (key.length === 0 || key.length > 128) throw new ApiException(400, 'IDEMPOTENCY_KEY_REQUIRED', 'An Idempotency-Key header of 1-128 characters is required');
}

/** FLT-23: a unique, human-readable booking reference; the unique index rejects the rare collision. */
function newReference(): string {
  return `FLT-${randomBytes(5).toString('hex').toUpperCase()}`;
}

@Injectable()
export class FlightLifecycleService implements FlightBookingReadOperations {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel('Flight') private readonly flights: Model<FlightRecord>,
    @InjectModel('Airline') private readonly airlines: Model<AirlineRecord>,
    @InjectModel('FlightBooking') private readonly bookings: Model<FlightBookingRecord>,
    private readonly accounts: AccountsService,
    private readonly holds: FlightHoldsService,
    private readonly presenter: FlightBookingPresenter,
    private readonly search: FlightSearchService,
  ) {}

  /**
   * FLT-23/PAY-01/GEN-11: called by the payment domain inside its transaction after Stripe success is verified.
   * Confirms only if success happened strictly before the original deadline, the hold still owns every claim and the
   * traveler, airline and flight are still eligible at the captured epochs. Held seats become booked seats.
   * Integration point: the GEN-01 confirmation notification must be appended in this same transaction once SHR-NOTIFY provides a writer.
   */
  async confirmFromVerifiedPayment(success: VerifiedPaymentSuccess, scope: TransactionScope): Promise<FlightBookingFacts> {
    const session: ClientSession = transactionSession(this.connection, scope);
    if (success.bookingKind !== 'Flight' || !Types.ObjectId.isValid(success.bookingId)) throw new ApiException(400, 'INVALID_BOOKING_PAYMENT', 'The payment does not belong to a flight booking');
    const booking: FlightBookingRecord | null = await this.bookings.findById(success.bookingId).session(session).lean<FlightBookingRecord>().exec();
    if (!booking) throw new ApiException(404, 'NOT_FOUND', 'Flight booking not found');
    if (booking.status === 'Confirmed' && booking.confirmedAt !== undefined) return this.facts(booking, session);
    if (success.amountUsdMinor !== booking.totalUsdMinor || success.currency !== 'USD') throw new ApiException(409, 'PAYMENT_AMOUNT_MISMATCH', 'The paid amount does not match the booking total');
    await this.accounts.guardBookingEligibility(booking.ownerId.toHexString(), booking.ownerEligibilityEpoch, scope);
    const providersEligible: boolean = await this.segmentsStillEligible(booking, success.providerEventOccurredAt, session);
    const eligible: boolean = isHeldPaymentEligible({
      holdCreatedAtEpochSeconds: booking.holdCreatedAtEpochSeconds, holdExpiresAtEpochSeconds: booking.holdExpiresAtEpochSeconds, holdExpiresAt: booking.holdExpiresAt,
      status: booking.status, invalidation: booking.invalidation, inventoryReleasedAt: booking.inventoryReleasedAt,
      claimsStillOwned: booking.inventoryClaims.every((claim: StoredClaim): boolean => claim.disposition === 'Held'), capturedEpochsStillEligible: providersEligible,
    }, success.providerEventOccurredAt);
    if (!eligible) throw new ApiException(409, 'HOLD_NOT_CONFIRMABLE', 'The hold expired, was released or is no longer eligible; the payment must be refunded');
    const revisions: Map<string, number> = new Map<string, number>();
    for (const claim of booking.inventoryClaims) {
      revisions.set(claim.flightId.toHexString(), await moveSeats(this.flights, { flightId: claim.flightId, cabinClass: claim.cabinClass, heldDelta: -claim.seatCount, bookedDelta: claim.seatCount }, session));
    }
    const claims: StoredClaim[] = booking.inventoryClaims.map((claim: StoredClaim): StoredClaim => ({ ...claim, disposition: 'Booked' }));
    const memberships: StoredMembership[] = booking.flightMemberships.map((membership: StoredMembership): StoredMembership => {
      const revision: number = revisions.get(membership.flightId.toHexString()) as number;
      return { ...membership, heldUntilRevision: revision, confirmedFromRevision: revision };
    });
    const reference: string = newReference();
    const result = await this.bookings.updateOne({ _id: booking._id, revision: booking.revision, status: 'PendingPayment' }, { $set: { status: 'Confirmed', confirmedAt: success.verifiedAt, reference, inventoryClaims: claims, flightMemberships: memberships }, $inc: { revision: 1 } }, { session }).exec();
    if (result.matchedCount !== 1) throw new ApiException(409, 'STATE_CONFLICT', 'The booking changed while it was being confirmed');
    return this.facts({ ...booking, status: 'Confirmed', reference }, session);
  }

  /** PAY-01/03: payment reads frozen booking facts in its own transaction. */
  async readPaymentBookingFacts(bookingId: string, scope: TransactionScope): Promise<FlightBookingFacts> {
    const session: ClientSession = transactionSession(this.connection, scope);
    if (!Types.ObjectId.isValid(bookingId)) throw new ApiException(404, 'NOT_FOUND', 'Flight booking not found');
    const booking: FlightBookingRecord | null = await this.bookings.findById(bookingId).session(session).lean<FlightBookingRecord>().exec();
    if (!booking) throw new ApiException(404, 'NOT_FOUND', 'Flight booking not found');
    return this.facts(booking, session);
  }

  /** ACC-12/16: an account with a Confirmed trip that has not finished cannot be removed. */
  async hasIncompleteConfirmedBooking(ownerId: string, nowIso: string): Promise<boolean> {
    if (!Types.ObjectId.isValid(ownerId)) throw new ApiException(400, 'INVALID_ACCOUNT_ID', 'Account identity must be a valid application ID');
    const now: Date = new Date(nowIso);
    if (Number.isNaN(now.getTime())) throw new ApiException(400, 'INVALID_INSTANT', 'Current time must be an ISO instant');
    const confirmed: FlightBookingRecord[] = await this.bookings.find({ ownerId: new Types.ObjectId(ownerId), status: 'Confirmed' }).lean<FlightBookingRecord[]>().exec();
    for (const booking of confirmed) if ((await this.finalArrival(booking, null)).getTime() > now.getTime()) return true;
    return false;
  }

  /** GEN-11/FLT-25: a Confirmed booking becomes Completed only after the final leg's current arrival; its seats are then consumed. */
  async completeFinishedBookings(scope: CompletionScope, now: Date): Promise<void> {
    const filter: Record<string, unknown> = 'ownerId' in scope ? { ownerId: scope.ownerId, status: 'Confirmed' } : { _id: scope.bookingId, status: 'Confirmed' };
    const confirmed: FlightBookingRecord[] = await this.bookings.find(filter).lean<FlightBookingRecord[]>().exec();
    for (const booking of confirmed) {
      if ((await this.finalArrival(booking, null)).getTime() > now.getTime()) continue;
      await runDatabaseTransaction(this.connection, async (transaction: TransactionScope): Promise<void> => {
        const session: ClientSession = transactionSession(this.connection, transaction);
        const claims: StoredClaim[] = booking.inventoryClaims.map((claim: StoredClaim): StoredClaim => claim.disposition === 'Booked' ? { ...claim, disposition: 'Consumed', consumedAt: now } : claim);
        await this.bookings.updateOne({ _id: booking._id, revision: booking.revision, status: 'Confirmed' }, { $set: { status: 'Completed', completedAt: now, inventoryClaims: claims }, $inc: { revision: 1 } }, { session }).exec();
      });
    }
  }

  /** FLT-26/FLT-09: the refund the owner would get now, from the policy accepted at booking time. */
  async cancellationQuote(actor: Actor, bookingId: string, now: Date): Promise<CancellationQuoteView> {
    const booking: FlightBookingRecord = await this.ownConfirmed(actor, bookingId, now);
    const outbound: FlightRecord = await this.flightOf(booking.segments[0] as StoredSegment);
    return this.quoteView(booking, cancellationRefund(booking.totalUsdMinor, booking.policySnapshot.tiers, outbound.departureAt, now), now);
  }

  /**
   * FLT-26/PAY-03: the owner cancels a Confirmed booking before the outbound departure after confirming the current quote.
   * The whole booking is cancelled and its seats return to inventory. A positive refund must be issued through PAY-03 in the
   * same transaction; until that refund operation exists, such a cancellation is refused rather than leaving the refund out.
   */
  async cancelByTraveler(actor: Actor, bookingId: string, input: CancellationConfirmDto, requestKey: string, now: Date): Promise<FlightBookingView> {
    requireRequestKey(requestKey);
    const existing: FlightBookingRecord = await this.ownBooking(actor, bookingId, now);
    if (existing.status === 'Cancelled' && existing.cancellation?.cause === 'User') return this.presenter.view(existing, now);
    const booking: FlightBookingRecord = await this.ownConfirmed(actor, bookingId, now);
    const outbound: FlightRecord = await this.flightOf(booking.segments[0] as StoredSegment);
    const refund: RefundQuote = cancellationRefund(booking.totalUsdMinor, booking.policySnapshot.tiers, outbound.departureAt, now);
    if (this.quoteView(booking, refund, now).fingerprint !== input.quoteFingerprint) throw new ApiException(409, 'STALE_QUOTE', 'The refund amount changed; review the new quote and confirm again');
    if (refund.refundUsdMinor > 0) throw new ApiException(503, 'REFUND_UNAVAILABLE', 'Cancellations with a refund need the payment refund operation, which is not available yet');
    await runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<void> => {
      const session: ClientSession = transactionSession(this.connection, scope);
      await this.releaseBooked(booking, { actorId: new Types.ObjectId(actor.id), cause: 'User', refundUsdMinor: 0, policyVersion: booking.policySnapshot.version, occurredAt: now }, session);
    });
    return this.presenter.view(await this.load(booking._id), now);
  }

  /**
   * FLT-06/30: the assigned moderator cancels a Scheduled flight. The flight is Cancelled and hidden at once, and pending
   * holds on it are invalidated and release all their seats; they stay PendingPayment until their original deadline.
   * Confirmed bookings need a 100% refund (PAY-03) and a notice (GEN-01); until both exist, a flight with Confirmed
   * bookings is refused rather than cancelled without them.
   */
  async cancelFlight(actor: Actor, flightId: string, requestKey: string, now: Date): Promise<FlightView> {
    requireRequestKey(requestKey);
    if (!Types.ObjectId.isValid(flightId)) throw new ApiException(404, 'NOT_FOUND', 'Flight not found');
    const flight: FlightRecord | null = await this.flights.findById(flightId).lean<FlightRecord>().exec();
    if (!flight) throw new ApiException(404, 'NOT_FOUND', 'Flight not found');
    assertAirlineScope(actor, flight.airlineId.toHexString());
    if (flight.status === 'Cancelled') return this.search.readDetail(actor, flightId, now);
    if (flight.status !== 'Scheduled' || flight.departureAt.getTime() <= now.getTime()) throw new ApiException(409, 'FLIGHT_NOT_CANCELLABLE', 'Only Scheduled flights that have not departed can be cancelled');
    await this.holds.expireOverdueHolds({ flightIds: [flight._id] }, now);
    if (await this.bookings.exists({ 'segments.flightId': flight._id, status: 'Confirmed' })) {
      throw new ApiException(503, 'PROVIDER_CANCELLATION_UNAVAILABLE', 'Flights with Confirmed bookings need refunds and notifications, which are not available yet');
    }
    await runDatabaseTransaction(this.connection, (scope: TransactionScope): Promise<void> => this.commitFlightCancellation(flight, now, scope));
    return this.search.readDetail(actor, flightId, now);
  }

  private async commitFlightCancellation(flight: FlightRecord, now: Date, scope: TransactionScope): Promise<void> {
    const session: ClientSession = transactionSession(this.connection, scope);
    const epoch: number = flight.eligibilityEpoch + 1;
    const cancelled = await this.flights.updateOne({ _id: flight._id, revision: flight.revision, status: 'Scheduled' }, { $set: { status: 'Cancelled', eligibilityEpoch: epoch, eligibilityChangedAt: now }, $inc: { revision: 1 } }, { session }).exec();
    if (cancelled.matchedCount !== 1) throw new ApiException(409, 'STATE_CONFLICT', 'The flight changed while it was being cancelled; reload and retry');
    const pending: FlightBookingRecord[] = await this.bookings.find({ 'segments.flightId': flight._id, status: 'PendingPayment', invalidation: null, holdExpiresAt: { $gt: now } }).session(session).lean<FlightBookingRecord[]>().exec();
    for (const booking of pending) {
      const revisions: Map<string, number> = new Map<string, number>();
      for (const claim of booking.inventoryClaims.filter((candidate: StoredClaim): boolean => candidate.disposition === 'Held')) {
        revisions.set(claim.flightId.toHexString(), await moveSeats(this.flights, { flightId: claim.flightId, cabinClass: claim.cabinClass, heldDelta: -claim.seatCount, bookedDelta: 0 }, session));
      }
      const released = releaseHeldClaims(booking, revisions, now);
      const result = await this.bookings.updateOne({ _id: booking._id, revision: booking.revision }, {
        $set: { invalidation: { sourceKind: 'Flight', sourceId: flight._id, sourceEligibilityEpoch: epoch, effectiveAt: now, reason: 'FlightCancelled' }, inventoryReleasedAt: now, inventoryClaims: released.claims, flightMemberships: released.memberships },
        $inc: { revision: 1 },
      }, { session }).exec();
      if (result.matchedCount !== 1) throw new ApiException(409, 'STATE_CONFLICT', 'A booking changed while the flight was being cancelled; retry');
    }
  }

  /** Booked seats go back to inventory and the booking becomes Cancelled, in the caller's transaction. */
  private async releaseBooked(booking: FlightBookingRecord, cancellation: NonNullable<FlightBookingRecord['cancellation']>, session: ClientSession): Promise<void> {
    const revisions: Map<string, number> = new Map<string, number>();
    for (const claim of booking.inventoryClaims.filter((candidate: StoredClaim): boolean => candidate.disposition === 'Booked')) {
      revisions.set(claim.flightId.toHexString(), await moveSeats(this.flights, { flightId: claim.flightId, cabinClass: claim.cabinClass, heldDelta: 0, bookedDelta: -claim.seatCount }, session));
    }
    const claims: StoredClaim[] = booking.inventoryClaims.map((claim: StoredClaim): StoredClaim => claim.disposition === 'Booked' ? { ...claim, disposition: 'Released', releasedAt: cancellation.occurredAt } : claim);
    const memberships: StoredMembership[] = booking.flightMemberships.map((membership: StoredMembership): StoredMembership => {
      const revision: number | undefined = revisions.get(membership.flightId.toHexString());
      return revision === undefined ? membership : { ...membership, confirmedUntilRevision: revision };
    });
    const result = await this.bookings.updateOne({ _id: booking._id, revision: booking.revision, status: 'Confirmed' }, { $set: { status: 'Cancelled', cancelledAt: cancellation.occurredAt, cancellation, inventoryClaims: claims, flightMemberships: memberships }, $inc: { revision: 1 } }, { session }).exec();
    if (result.matchedCount !== 1) throw new ApiException(409, 'STATE_CONFLICT', 'The booking changed while it was being cancelled; retry');
  }

  private quoteView(booking: FlightBookingRecord, refund: RefundQuote, now: Date): CancellationQuoteView {
    return {
      bookingId: booking._id.toHexString(), status: booking.status, refundUsdMinor: refund.refundUsdMinor, currency: 'USD', policyVersion: booking.policySnapshot.version,
      eligibleUntil: refund.eligibleUntil.toISOString(), computedAt: now.toISOString(),
      fingerprint: fingerprintOf({ bookingId: booking._id.toHexString(), revision: booking.revision, refundUsdMinor: refund.refundUsdMinor, tierDays: refund.tierDays, policyVersion: booking.policySnapshot.version }),
    };
  }

  /** The owner's booking after deadlines and completion are reconciled; others learn nothing about it. */
  private async ownBooking(actor: Actor, bookingId: string, now: Date): Promise<FlightBookingRecord> {
    if (!Types.ObjectId.isValid(bookingId)) throw new ApiException(404, 'NOT_FOUND', 'Flight booking not found');
    const id: Types.ObjectId = new Types.ObjectId(bookingId);
    const found: FlightBookingRecord | null = await this.bookings.findById(id).lean<FlightBookingRecord>().exec();
    if (!found || !isOwner(actor, found)) throw new ApiException(404, 'NOT_FOUND', 'Flight booking not found');
    await this.holds.expireOverdueHolds({ bookingId: id }, now);
    await this.completeFinishedBookings({ bookingId: id }, now);
    return this.load(id);
  }

  private async ownConfirmed(actor: Actor, bookingId: string, now: Date): Promise<FlightBookingRecord> {
    const booking: FlightBookingRecord = await this.ownBooking(actor, bookingId, now);
    if (booking.status !== 'Confirmed') throw new ApiException(409, 'BOOKING_NOT_CANCELLABLE', 'Only Confirmed bookings can be cancelled');
    return booking;
  }

  private async load(bookingId: Types.ObjectId): Promise<FlightBookingRecord> {
    const booking: FlightBookingRecord | null = await this.bookings.findById(bookingId).lean<FlightBookingRecord>().exec();
    if (!booking) throw new Error(`Flight booking ${bookingId.toHexString()} disappeared`);
    return booking;
  }

  private async flightOf(segment: StoredSegment): Promise<FlightRecord> {
    const flight: FlightRecord | null = await this.flights.findById(segment.flightId).lean<FlightRecord>().exec();
    if (!flight) throw new Error(`Booked flight ${segment.flightId.toHexString()} is missing`);
    return flight;
  }

  /** The current arrival of the last leg, which can move after a compatible schedule edit. */
  private async finalArrival(booking: FlightBookingRecord, session: ClientSession | null): Promise<Date> {
    const last: StoredSegment = booking.segments[booking.segments.length - 1] as StoredSegment;
    const flight: Pick<FlightRecord, 'arrivalAt'> | null = await this.flights.findById(last.flightId, { arrivalAt: 1 }).session(session).lean<Pick<FlightRecord, 'arrivalAt'>>().exec();
    if (!flight) throw new Error(`Booked flight ${last.flightId.toHexString()} is missing`);
    return flight.arrivalAt;
  }

  /** FLT-06/22: every leg's flight and airline must still be eligible at the epochs captured by the hold. */
  private async segmentsStillEligible(booking: FlightBookingRecord, succeededAt: Date, session: ClientSession): Promise<boolean> {
    for (const segment of booking.segments) {
      const flight: FlightRecord | null = await this.flights.findById(segment.flightId).session(session).lean<FlightRecord>().exec();
      const airline = await this.airlines.updateOne({ _id: segment.airlineId, status: 'Active', eligibilityEpoch: segment.airlineEligibilityEpoch }, { $inc: { revision: 1 } }, { session }).exec();
      if (!flight || flight.status !== 'Scheduled' || flight.eligibilityEpoch !== segment.flightEligibilityEpoch || flight.departureAt.getTime() <= succeededAt.getTime() || airline.matchedCount !== 1) return false;
    }
    return true;
  }

  private async facts(booking: FlightBookingRecord, session: ClientSession): Promise<FlightBookingFacts> {
    return {
      bookingId: booking._id.toHexString(), ownerId: booking.ownerId.toHexString(), reference: booking.reference ?? null, status: booking.status,
      totalUsdMinor: booking.totalUsdMinor, holdExpiresAtEpochSeconds: booking.holdExpiresAtEpochSeconds, invalidated: booking.invalidation !== null,
      finalCompletionAt: (await this.finalArrival(booking, session)).toISOString(),
    };
  }
}
