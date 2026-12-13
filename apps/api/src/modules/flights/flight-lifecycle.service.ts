import { PLATFORM_CURRENCY } from '../../platform/money';
import { Inject, Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import { runDatabaseTransaction, TransactionScope, transactionSession } from '../../database/transaction';
import { ApiException } from '../../platform/http';
import { Actor, assertAirlineScope } from '../accounts/actor';
import type { RefundPolicyBasis, RefundReason } from '../payments/payment.types';
import type { SucceededBookingPayment } from '../payments/payment.contracts';
import type { FlightBookingFacts, FlightBookingReadOperations } from './contracts';
import { CancellationConfirmDto } from './flight-booking.dto';
import { FlightBookingPresenter, FlightBookingView } from './flight-booking.presenter';
import { FlightBookingRecord, StoredCancellation, StoredClaim, StoredMembership, StoredSegment } from './flight-booking.records';
import { cancellationRefund, fingerprintOf, RefundQuote } from './flight-booking.rules';
import { FlightHoldsService } from './flight-holds.service';
import type { FlightModificationRecord } from './flight-modification.records';
import { moveSeats, releaseFlightHoldClaims } from './flight-inventory';
import { FlightSearchService } from './flight-search.service';
import { FlightSeatsService } from './flight-seats.service';
import type { FlightRecord, FlightView } from './flight-views';
import { FLIGHT_NOTIFICATION_WRITER, FLIGHT_REFUND_OPERATIONS, FlightNotificationWriter, FlightRefundOperations, FLIGHT_MODIFICATION_FUNDING, FlightModificationFunding } from './settlement-contracts';

export interface CancellationQuoteView {
  readonly bookingId: string; readonly status: FlightBookingRecord['status']; readonly refundMinor: number; readonly currency: 'EGP';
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

@Injectable()
export class FlightLifecycleService implements FlightBookingReadOperations {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel('Flight') private readonly flights: Model<FlightRecord>,
    @InjectModel('FlightBooking') private readonly bookings: Model<FlightBookingRecord>,
    @InjectModel('FlightModification') private readonly modifications: Model<FlightModificationRecord>,
    private readonly holds: FlightHoldsService,
    private readonly presenter: FlightBookingPresenter,
    private readonly search: FlightSearchService,
    private readonly seats: FlightSeatsService,
    @Inject(FLIGHT_REFUND_OPERATIONS) private readonly refunds: FlightRefundOperations,
    @Inject(FLIGHT_NOTIFICATION_WRITER) private readonly notifications: FlightNotificationWriter,
    @Inject(FLIGHT_MODIFICATION_FUNDING) private readonly funding: FlightModificationFunding,
  ) {}

  /** PAY-01/03 (FlightBookingReadOperations): frozen booking facts read in the caller's transaction. */
  async readPaymentBookingFacts(bookingId: string, scope: TransactionScope): Promise<FlightBookingFacts> {
    const session: ClientSession = transactionSession(this.connection, scope);
    if (!Types.ObjectId.isValid(bookingId)) throw new ApiException(404, 'NOT_FOUND', 'Flight booking not found');
    const booking: FlightBookingRecord | null = await this.bookings.findById(bookingId).session(session).lean<FlightBookingRecord>().exec();
    if (!booking) throw new ApiException(404, 'NOT_FOUND', 'Flight booking not found');
    return {
      bookingId: booking._id.toHexString(), ownerId: booking.ownerId.toHexString(), reference: booking.reference ?? null, status: booking.status,
      totalMinor: booking.totalMinor, holdExpiresAtEpochSeconds: booking.holdExpiresAtEpochSeconds, invalidated: booking.invalidation !== null,
      finalCompletionAt: (await this.finalArrival(booking, session)).toISOString(),
    };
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
        // No match means another pass or a cancellation already moved this booking on; there is nothing left to complete.
        const completed = await this.bookings.updateOne({ _id: booking._id, revision: booking.revision, status: 'Confirmed' }, { $set: { status: 'Completed', completedAt: now, inventoryClaims: claims }, $inc: { revision: 1 } }, { session }).exec();
        if (completed.matchedCount === 1) await this.holds.invalidateUnpaidModifications({ bookingId: booking._id }, now, transaction);
      });
    }
  }

  /** FLT-26/FLT-09: the refund the owner would get now, from the policy accepted at booking time. */
  async cancellationQuote(actor: Actor, bookingId: string, now: Date): Promise<CancellationQuoteView> {
    const booking: FlightBookingRecord = await this.ownConfirmed(actor, bookingId, now);
    const outbound: FlightRecord = await this.flightOf(booking.segments[0] as StoredSegment);
    return this.quoteView(booking, cancellationRefund(booking.totalMinor, booking.policySnapshot.tiers, outbound.departureAt, now), now);
  }

  /**
   * FLT-26/PAY-03: the owner cancels a Confirmed booking before the outbound departure after confirming the current quote.
   * In one transaction the whole booking is cancelled, its seats return to inventory and a positive refund is requested from
   * Payments with the frozen policy basis. A zero refund needs no refund request.
   */
  async cancelByTraveler(actor: Actor, bookingId: string, input: CancellationConfirmDto, requestKey: string, now: Date): Promise<FlightBookingView> {
    requireRequestKey(requestKey);
    if (input.confirmed !== true) throw new ApiException(400, 'CONFIRMATION_REQUIRED', 'Cancelling a booking requires explicit confirmation');
    const existing: FlightBookingRecord = await this.ownBooking(actor, bookingId, now);
    if (existing.status === 'Cancelled' && existing.cancellation?.cause === 'User') return this.presenter.view(existing, now);
    const booking: FlightBookingRecord = await this.ownConfirmed(actor, bookingId, now);
    const outbound: FlightRecord = await this.flightOf(booking.segments[0] as StoredSegment);
    const refund: RefundQuote = cancellationRefund(booking.totalMinor, booking.policySnapshot.tiers, outbound.departureAt, now);
    if (this.quoteView(booking, refund, now).fingerprint !== input.quoteFingerprint) throw new ApiException(409, 'STALE_QUOTE', 'The refund amount changed; review the new quote and confirm again');
    await runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<void> => {
      const session: ClientSession = transactionSession(this.connection, scope);
      await this.holds.invalidateUnpaidModifications({ bookingId: booking._id }, now, scope);
      await this.closeConfirmed(booking, { actorId: new Types.ObjectId(actor.id), cause: 'User', refundMinor: refund.refundMinor, policyVersion: booking.policySnapshot.version, occurredAt: now }, now, session);
      if (refund.refundMinor > 0) {
        await this.requestCancellationRefund(booking, refund.refundMinor, 'UserCancellation', { policyVersion: booking.policySnapshot.version, remainingDays: refund.completeDays, refundPercentage: refund.refundPercentage, quotedAt: now }, scope);
      }
      if (!booking.reference) throw new Error(`Confirmed flight booking ${bookingId} has no reference`);
      await this.notifications.append({
        recipientId: actor.id, sourceEventId: `FlightBookingCancelledByUser:${bookingId}`, subjectKind: 'FlightBooking',
        subjectId: bookingId, message: { kind: 'BookingCancellation', bookingReference: booking.reference },
      }, scope);
    });
    return this.presenter.view(await this.load(booking._id), now);
  }

  /**
   * FLT-06/30: the assigned moderator cancels a Scheduled flight. In one transaction the flight is Cancelled and hidden, pending
   * holds on it are invalidated and release all their seats (they stay PendingPayment until their original deadline), and every
   * Confirmed booking on it is cancelled as a whole with a 100% refund and a notice. A leg that has already been flown keeps its
   * consumed history; seats of legs still to fly return to inventory.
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
    await runDatabaseTransaction(this.connection, (scope: TransactionScope): Promise<void> => this.commitFlightCancellation(actor, flight, now, scope));
    return this.search.readDetail(actor, flightId, now);
  }

  private async commitFlightCancellation(actor: Actor, flight: FlightRecord, now: Date, scope: TransactionScope): Promise<void> {
    const session: ClientSession = transactionSession(this.connection, scope);
    const epoch: number = flight.eligibilityEpoch + 1;
    const cancelled = await this.flights.updateOne({ _id: flight._id, revision: flight.revision, status: 'Scheduled' }, { $set: { status: 'Cancelled', eligibilityEpoch: epoch, eligibilityChangedAt: now }, $inc: { revision: 1 } }, { session }).exec();
    if (cancelled.matchedCount !== 1) throw new ApiException(409, 'STATE_CONFLICT', 'The flight changed while it was being cancelled; reload and retry');
    await this.holds.invalidateUnpaidModifications({ flightId: flight._id }, now, scope);
    await this.seats.releaseForFlight(flight._id, session);
    const pending: FlightBookingRecord[] = await this.bookings.find({ 'segments.flightId': flight._id, status: 'PendingPayment', invalidation: null, holdExpiresAt: { $gt: now } }).session(session).lean<FlightBookingRecord[]>().exec();
    for (const booking of pending) {
      const released = await releaseFlightHoldClaims(this.flights, booking, now, session);
      const result = await this.bookings.updateOne({ _id: booking._id, revision: booking.revision }, {
        $set: { invalidation: { sourceKind: 'Flight', sourceId: flight._id, sourceEligibilityEpoch: epoch, effectiveAt: now, reason: 'FlightCancelled' }, inventoryReleasedAt: now, inventoryClaims: released.claims, flightMemberships: released.memberships },
        $inc: { revision: 1 },
      }, { session }).exec();
      if (result.matchedCount !== 1) throw new ApiException(409, 'STATE_CONFLICT', 'A booking changed while the flight was being cancelled; retry');
    }
    const confirmed: FlightBookingRecord[] = await this.bookings.find({ 'segments.flightId': flight._id, status: 'Confirmed' }).session(session).lean<FlightBookingRecord[]>().exec();
    for (const booking of confirmed) {
      if (booking.reference === undefined) throw new Error(`Confirmed flight booking ${booking._id.toHexString()} has no reference`);
      await this.holds.invalidateUnpaidModifications({ bookingId: booking._id }, now, scope);
      await this.closeConfirmed(booking, { actorId: new Types.ObjectId(actor.id), cause: 'Provider', refundMinor: booking.totalMinor, policyVersion: booking.policySnapshot.version, occurredAt: now }, now, session);
      await this.requestCancellationRefund(booking, booking.totalMinor, 'ProviderCancellation', { policyVersion: null, remainingDays: null, refundPercentage: 100, quotedAt: now }, scope);
      await this.notifications.append({
        recipientId: booking.ownerId.toHexString(), sourceEventId: `FlightBookingCancelledByProvider:${booking._id.toHexString()}`, subjectKind: 'FlightBooking',
        subjectId: booking._id.toHexString(), message: { kind: 'BookingCancellation', bookingReference: booking.reference },
      }, scope);
    }
  }

  /**
   * FLT-06/26: cancel a Confirmed booking as a whole in the caller's transaction. Booked seats of legs still to fly return to
   * inventory; a leg already flown keeps its seats as Consumed history. Each seat move happens exactly once.
   */
  private async closeConfirmed(booking: FlightBookingRecord, cancellation: StoredCancellation, now: Date, session: ClientSession): Promise<void> {
    const revisions: Map<string, number> = new Map<string, number>();
    const flown: Set<string> = new Set<string>();
    for (const claim of booking.inventoryClaims.filter((candidate: StoredClaim): boolean => candidate.disposition === 'Booked')) {
      const leg: Pick<FlightRecord, 'departureAt'> | null = await this.flights.findById(claim.flightId, { departureAt: 1 }).session(session).lean<Pick<FlightRecord, 'departureAt'>>().exec();
      if (!leg) throw new Error(`Booked flight ${claim.flightId.toHexString()} is missing`);
      if (leg.departureAt.getTime() <= now.getTime()) { flown.add(claim.flightId.toHexString()); continue; }
      revisions.set(claim.flightId.toHexString(), await moveSeats(this.flights, { flightId: claim.flightId, cabinClass: claim.cabinClass, heldDelta: 0, bookedDelta: -claim.seatCount }, session));
    }
    // FLT-28: chosen seats of legs still to fly are released with their inventory.
    await this.seats.releaseForBooking(booking._id, booking.segments.map((segment: StoredSegment): Types.ObjectId => segment.flightId).filter((flightId: Types.ObjectId): boolean => !flown.has(flightId.toHexString())), session);
    const claims: StoredClaim[] = booking.inventoryClaims.map((claim: StoredClaim): StoredClaim => {
      if (claim.disposition !== 'Booked') return claim;
      return flown.has(claim.flightId.toHexString()) ? { ...claim, disposition: 'Consumed', consumedAt: now } : { ...claim, disposition: 'Released', releasedAt: now };
    });
    const memberships: StoredMembership[] = booking.flightMemberships.map((membership: StoredMembership): StoredMembership => {
      const revision: number | undefined = revisions.get(membership.flightId.toHexString());
      return revision === undefined ? membership : { ...membership, confirmedUntilRevision: revision };
    });
    const result = await this.bookings.updateOne({ _id: booking._id, revision: booking.revision, status: 'Confirmed' }, { $set: { status: 'Cancelled', cancelledAt: cancellation.occurredAt, cancellation, inventoryClaims: claims, flightMemberships: memberships }, $inc: { revision: 1 } }, { session }).exec();
    if (result.matchedCount !== 1) throw new ApiException(409, 'STATE_CONFLICT', 'The booking changed while it was being cancelled; retry');
  }

  /** PAY-03: Payments resolves the booking's succeeded payment and records the refund with the frozen facts, in this transaction. */
  private async requestCancellationRefund(booking: FlightBookingRecord, amountMinor: number, reason: Extract<RefundReason, 'UserCancellation' | 'ProviderCancellation'>, policyBasis: RefundPolicyBasis, scope: TransactionScope): Promise<void> {
    const bookingId: string = booking._id.toHexString();
    const session: ClientSession = transactionSession(this.connection, scope);
    const adjusted = await this.modifications.exists({ bookingId: booking._id, $or: [
      { paymentAcceptance: { $ne: null } }, { 'application.financialKind': 'FareRefund' },
    ] }).session(session).exec();
    if (adjusted) {
      const reserved = await this.funding.reserveAdjustedCancellation({ bookingId, ownerId: booking.ownerId.toHexString(),
        bookingTotalMinor: booking.totalMinor, amountMinor, reason, policyBasis }, scope);
      if (!reserved.length || reserved.some(row => !Number.isSafeInteger(row.amountMinor) || row.amountMinor <= 0) ||
          reserved.reduce((sum: bigint, row): bigint => sum + BigInt(row.amountMinor), 0n) !== BigInt(amountMinor)) throw new Error('Cancellation allocations do not reconcile to the accepted refund');
      return;
    }
    const payment: SucceededBookingPayment | null = await this.refunds.findSucceededBookingPayment({ bookingKind: 'Flight', bookingId }, scope);
    if (payment === null) throw new ApiException(409, 'PAYMENT_NOT_FOUND', 'The booking has no succeeded payment to refund');
    if (payment.payerId !== booking.ownerId.toHexString()) throw new ApiException(409, 'PAYER_MISMATCH', 'The booking payment was not made by the booking owner');
    await this.refunds.requestRefund({
      paymentId: payment.paymentId, paymentIntentAttemptId: payment.paymentIntentAttemptId, bookingKind: 'Flight', bookingId, recipientId: payment.payerId,
      amountMinor, currency: PLATFORM_CURRENCY, reason, invalidationCause: null, policyBasis,
    }, scope);
  }

  private quoteView(booking: FlightBookingRecord, refund: RefundQuote, now: Date): CancellationQuoteView {
    return {
      bookingId: booking._id.toHexString(), status: booking.status, refundMinor: refund.refundMinor, currency: PLATFORM_CURRENCY, policyVersion: booking.policySnapshot.version,
      eligibleUntil: refund.eligibleUntil.toISOString(), computedAt: now.toISOString(),
      fingerprint: fingerprintOf({ bookingId: booking._id.toHexString(), revision: booking.revision, refundMinor: refund.refundMinor, tierDays: refund.tierDays, policyVersion: booking.policySnapshot.version }),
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
}
