import { Inject, Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import { runDatabaseTransaction, TransactionScope, transactionSession } from '../../database/transaction';
import { ApiException } from '../../platform/http';
import type { Actor } from '../accounts/actor';
import { AccountsService } from '../accounts/accounts.service';
import type { SucceededBookingPayment } from '../payments/payment.contracts';
import type { AirlineRecord } from './airlines.service';
import type { FlightBookingRecord, StoredClaim, StoredMembership, StoredSegment } from './flight-booking.records';
import { assertRoundTripShape, fingerprintOf, type LegShape } from './flight-booking.rules';
import { systemFlightClock, type FlightClock } from './flight-clock';
import type { ModificationPaymentOwner, ModificationPaymentIdentity, ModificationCaptureCommand, ModificationCaptureResult, HoldExpiryResult, ModificationFareRefundIdentity } from '../payments/payment-booking-source';
import type { ModificationFundingRequest, PreparedModificationPayment, ReservedFareRefund } from '../payments/modification-funding.service';
import { moveSeats } from './flight-inventory';
import type { FlightModificationRecord, ModificationApplicationEvidence } from './flight-modification.records';
import { FlightSeatsService } from './flight-seats.service';
import type { CabinRecord, FlightRecord } from './flight-views';
import { FLIGHT_REFUND_OPERATIONS, FlightRefundOperations, FLIGHT_MODIFICATION_FUNDING, FlightModificationFunding, FLIGHT_NOTIFICATION_WRITER, FlightNotificationWriter } from './settlement-contracts';

interface ReplacementFacts {
  readonly booking: FlightBookingRecord;
  readonly original: StoredSegment;
  readonly membership: StoredMembership;
}

function conflict(message: string): never {
  throw new ApiException(409, 'MODIFICATION_NOT_APPLICABLE', message);
}
function leg(flight: FlightRecord): LegShape {
  return { flightId: flight._id.toHexString(), departureAirportCode: flight.departureAirportCode,
    arrivalAirportCode: flight.arrivalAirportCode, departureAt: flight.departureAt, arrivalAt: flight.arrivalAt };
}

/** Internal Flights owner for modification settlement. No HTTP caller or production
 * Stripe owner composition until cancellation, notification and revenue integration qualify. */
@Injectable()
export class FlightModificationSettlementService implements ModificationPaymentOwner {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel('FlightModification') private readonly modifications: Model<FlightModificationRecord>,
    @InjectModel('FlightBooking') private readonly bookings: Model<FlightBookingRecord>,
    @InjectModel('Flight') private readonly flights: Model<FlightRecord>,
    @InjectModel('Airline') private readonly airlines: Model<AirlineRecord>,
    private readonly accounts: AccountsService,
    private readonly seats: FlightSeatsService,
    @Inject(FLIGHT_REFUND_OPERATIONS) private readonly payments: FlightRefundOperations,
    @Inject(FLIGHT_MODIFICATION_FUNDING) private readonly funding: FlightModificationFunding,
    @Inject(FLIGHT_NOTIFICATION_WRITER) private readonly notifications: FlightNotificationWriter,
  ) {}

  /** Owner-only read for the nested HTTP resource. Never returns a different booking's journal. */
  async authorizeFareRefund(identity: ModificationFareRefundIdentity, scope: TransactionScope): Promise<boolean> {
    const journal: FlightModificationRecord = await this.ownedJournal(identity.ownerId, identity.modificationId, identity.quoteFingerprint, transactionSession(this.connection, scope));
    return journal.bookingId.toHexString() === identity.bookingId && journal.status === 'Applied' &&
      journal.originalTotalUsdMinor === identity.originalTotalUsdMinor && journal.replacementTotalUsdMinor === identity.replacementTotalUsdMinor &&
      journal.deadline.getTime() === identity.deadline.getTime() && journal.application?.financialKind === 'FareRefund' &&
      journal.application.refundIds.some((id: Types.ObjectId): boolean => id.toHexString() === identity.refundId);
  }

  /** Owner-scoped discovery; no booking, inventory or payment mutation. */
  async readActiveOwnModification(actor: Actor, bookingId: string, enabled: boolean): Promise<FlightModificationRecord | null> {
    this.assertActor(actor, true);
    if (![bookingId, actor.id].every(value => /^[a-fA-F0-9]{24}$/.test(value))) throw new ApiException(404, 'NOT_FOUND', 'Flight booking not found');
    const ownerId = new Types.ObjectId(actor.id);
    const bookingObjectId = new Types.ObjectId(bookingId);
    if (!await this.bookings.exists({ _id: bookingObjectId, ownerId })) throw new ApiException(404, 'NOT_FOUND', 'Flight booking not found');
    if (!enabled) return null;
    // Held remains active after its deadline until owning lifecycle processing releases it.
    return this.modifications.findOne({ bookingId: bookingObjectId, ownerId, status: 'Held' }).lean<FlightModificationRecord>().exec();
  }

  async readOwnModification(actor: Actor, bookingId: string, modificationId: string): Promise<FlightModificationRecord> {
    this.assertActor(actor, true);
    if (![bookingId, modificationId, actor.id].every(value => /^[a-fA-F0-9]{24}$/.test(value))) throw new ApiException(404, 'NOT_FOUND', 'Modification not found');
    const journal: FlightModificationRecord | null = await this.modifications.findOne({ _id: new Types.ObjectId(modificationId), bookingId: new Types.ObjectId(bookingId), ownerId: new Types.ObjectId(actor.id) }).lean<FlightModificationRecord>().exec();
    if (!journal) throw new ApiException(404, 'NOT_FOUND', 'Modification not found');
    return journal;
  }

  async applyEqualFare(actor: Actor, modificationId: string, acceptedFingerprint: string, confirmed: boolean, clock: FlightClock): Promise<FlightModificationRecord> {
    if (actor.role !== 'RegisteredUser' || actor.status !== 'Active' || actor.mustChangePassword) throw new ApiException(403, 'ROLE_FORBIDDEN', 'Only eligible travellers can apply a modification');
    if (confirmed !== true) throw new ApiException(400, 'CONFIRMATION_REQUIRED', 'Explicit modification confirmation is required');
    if (!Types.ObjectId.isValid(modificationId)) throw new ApiException(404, 'NOT_FOUND', 'Modification not found');
    return runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<FlightModificationRecord> => {
      const session: ClientSession = transactionSession(this.connection, scope);
      const journal: FlightModificationRecord | null = await this.modifications.findById(modificationId).session(session).lean<FlightModificationRecord>().exec();
      if (!journal || journal.ownerId.toHexString() !== actor.id) throw new ApiException(404, 'NOT_FOUND', 'Modification not found');
      if (journal.quoteFingerprint !== acceptedFingerprint) conflict('Review and accept the reserved quote');
      await this.accounts.guardNewBookingEligibility(actor.id, journal.ownerEligibilityEpoch, scope);
      if (journal.status === 'Applied') return journal;
      const now: Date = clock.now();
      if (journal.status !== 'Held' || now < journal.heldAt || now >= journal.deadline) conflict('Replacement reservation is no longer active');
      if (journal.originalTotalUsdMinor !== journal.replacementTotalUsdMinor) conflict('This replacement requires the full financial settlement integration');
      const facts = await this.validateReplacement(journal, now, scope);
      const adjusted = await this.modifications.exists({ bookingId: facts.booking._id, $or: [
        { paymentAcceptance: { $ne: null } }, { 'application.financialKind': 'FareRefund' },
      ] }).session(session).exec();
      if (adjusted) {
        await this.funding.guardEqualFare(this.fundingRequest(journal), scope);
      } else {
        const paid: SucceededBookingPayment | null = await this.payments.findSucceededBookingPayment({ bookingKind: 'Flight', bookingId: facts.booking._id.toHexString() }, scope);
        if (!paid || paid.payerId !== actor.id || paid.currency !== 'USD' || paid.amountUsdMinor !== facts.booking.totalUsdMinor) conflict('Original verified payment could not be reconciled');
      }
      return this.applyReplacement(journal, facts, now, { financialKind: 'EqualFare', financialAmountUsdMinor: 0, paymentId: null, refundIds: [] }, scope);
    });
  }

  /** Explicit acceptance; the payment identity and journal bind atomically.
   * No Stripe call occurs inside the transaction. */
  async prepareHigherFare(actor: Actor, modificationId: string, acceptedFingerprint: string, confirmed: boolean, clock: FlightClock): Promise<PreparedModificationPayment> {
    this.assertActor(actor, confirmed);
    return runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<PreparedModificationPayment> => {
      const session: ClientSession = transactionSession(this.connection, scope);
      const journal: FlightModificationRecord = await this.ownedJournal(actor.id, modificationId, acceptedFingerprint, session);
      const now: Date = clock.now();
      if (journal.replacementTotalUsdMinor <= journal.originalTotalUsdMinor) conflict('Only a higher fare requires additional payment');
      await this.validateReplacement(journal, now, scope);
      const prepared: PreparedModificationPayment = await this.funding.prepareAdditionalPayment(this.fundingRequest(journal), scope);
      if (!Types.ObjectId.isValid(prepared.paymentId) || prepared.amountUsdMinor !== journal.replacementTotalUsdMinor - journal.originalTotalUsdMinor ||
          prepared.deadline.getTime() !== journal.deadline.getTime()) throw new Error('Payment preparation does not match the reserved modification');
      const paymentId: Types.ObjectId = new Types.ObjectId(prepared.paymentId);
      if (journal.paymentAcceptance) {
        if (!journal.paymentAcceptance.paymentId.equals(paymentId)) throw new Error('Modification payment identity changed');
        return prepared;
      }
      const changed = await this.modifications.updateOne({ _id: journal._id, revision: journal.revision, status: 'Held', paymentAcceptance: null },
        { $set: { paymentAcceptance: { acceptedAt: now, paymentId } }, $inc: { revision: 1 } }, { session, runValidators: true }).exec();
      if (changed.matchedCount !== 1) conflict('Modification acceptance changed; retry');
      return prepared;
    });
  }

  /** Lower fare: reserve all refund obligations and apply the booking together.
   * Never submit provider requests from the owning transaction. */
  async applyLowerFare(actor: Actor, modificationId: string, acceptedFingerprint: string, confirmed: boolean, clock: FlightClock): Promise<FlightModificationRecord> {
    this.assertActor(actor, confirmed);
    return runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<FlightModificationRecord> => {
      const session: ClientSession = transactionSession(this.connection, scope);
      const journal: FlightModificationRecord = await this.ownedJournal(actor.id, modificationId, acceptedFingerprint, session);
      if (journal.replacementTotalUsdMinor >= journal.originalTotalUsdMinor) conflict('Only a lower fare creates a fare refund');
      await this.accounts.guardNewBookingEligibility(actor.id, journal.ownerEligibilityEpoch, scope);
      if (journal.status === 'Applied') return journal;
      const now: Date = clock.now();
      const facts = await this.validateReplacement(journal, now, scope);
      const refunds: readonly ReservedFareRefund[] = await this.funding.reserveFareDifference(this.fundingRequest(journal), scope);
      const expected: number = journal.originalTotalUsdMinor - journal.replacementTotalUsdMinor;
      if (!refunds.length || refunds.some(row => !Types.ObjectId.isValid(row.refundId) || !Number.isSafeInteger(row.amountUsdMinor) || row.amountUsdMinor <= 0) ||
          new Set(refunds.map(row => row.refundId)).size !== refunds.length ||
          refunds.reduce((sum: bigint, row: ReservedFareRefund): bigint => sum + BigInt(row.amountUsdMinor), 0n) !== BigInt(expected)) throw new Error('Refund obligations do not reconcile to the reserved fare difference');
      return this.applyReplacement(journal, facts, now, { financialKind: 'FareRefund', financialAmountUsdMinor: expected,
        paymentId: null, refundIds: refunds.map(row => new Types.ObjectId(row.refundId)) }, scope);
    });
  }

  /** Payments invokes this only for an already prepared, accepted identity. */
  async authorizeSubmission(identity: ModificationPaymentIdentity, scope: TransactionScope): Promise<boolean> {
    const session: ClientSession = transactionSession(this.connection, scope);
    const journal: FlightModificationRecord = await this.paymentJournal(identity, session);
    try {
      await this.validateReplacement(journal, systemFlightClock.now(), scope);
      // Serialize submission authorization against invalidation of this journal.
      const guard = await this.modifications.updateOne({ _id: journal._id, revision: journal.revision, status: 'Held' },
        { $inc: { revision: 1 } }, { session }).exec();
      return guard.matchedCount === 1;
    } catch (error: unknown) {
      if (this.isExpectedIneligibility(error)) return false;
      throw error;
    }
  }

  /** Capture is already verified by Payments, in the same active transaction.
   * Never catch a mutation-phase error and commit a partially changed booking. */
  async settleVerifiedCapture(command: ModificationCaptureCommand, scope: TransactionScope): Promise<ModificationCaptureResult> {
    const session: ClientSession = transactionSession(this.connection, scope);
    const journal: FlightModificationRecord = await this.paymentJournal(command, session);
    if (journal.status === 'Applied') {
      if (journal.application?.financialKind !== 'AdditionalPayment' || !journal.application.paymentId?.equals(new Types.ObjectId(command.paymentId))) throw new Error('Applied modification evidence conflicts with the capture');
      return { outcome: 'Applied' };
    }
    if (journal.status === 'Released') return { outcome: 'Compensate' };
    const now: Date = systemFlightClock.now();
    if (!Number.isFinite(command.providerSucceededAt.getTime()) || !journal.paymentAcceptance ||
        command.providerSucceededAt.getTime() < Math.floor(journal.paymentAcceptance.acceptedAt.getTime() / 1000) * 1000 || command.providerSucceededAt > now) throw new Error('Invalid verified modification capture instant');
    if (command.providerSucceededAt >= journal.deadline || now >= journal.deadline) {
      await this.releaseClaim(journal, now, 'Expired', session);
      return { outcome: 'Compensate' };
    }
    let facts: ReplacementFacts;
    try { facts = await this.validateReplacement(journal, now, scope); }
    catch (error: unknown) {
      if (!this.isExpectedIneligibility(error)) throw error;
      // Only preflight failures can be compensated here. The booking and seat
      // claims have not been changed. Any unexpected failure aborts for recovery.
      await this.releaseClaim(journal, now, 'SettlementRejected', session);
      return { outcome: 'Compensate' };
    }
    await this.applyReplacement(journal, facts, now, { financialKind: 'AdditionalPayment', financialAmountUsdMinor: command.amountUsdMinor,
      paymentId: new Types.ObjectId(command.paymentId), refundIds: [] }, scope);
    return { outcome: 'Applied' };
  }

  async shouldCancel(identity: ModificationPaymentIdentity, scope: TransactionScope): Promise<boolean> {
    const journal: FlightModificationRecord = await this.paymentJournal(identity, transactionSession(this.connection, scope));
    if (journal.status !== 'Held') return journal.status === 'Released';
    try { await this.validateReplacement(journal, systemFlightClock.now(), scope); return false; }
    catch (error: unknown) { if (this.isExpectedIneligibility(error)) return true; throw error; }
  }

  async expireCancelledIntent(identity: ModificationPaymentIdentity, scope: TransactionScope): Promise<HoldExpiryResult> {
    const session: ClientSession = transactionSession(this.connection, scope);
    const journal: FlightModificationRecord = await this.paymentJournal(identity, session);
    if (journal.status !== 'Held') return { outcome: 'AlreadyFinal' };
    const now: Date = systemFlightClock.now();
    // A verified terminal provider cancellation makes this generation unusable.
    await this.releaseClaim(journal, now, now >= journal.deadline ? 'Expired' : 'SettlementRejected', session);
    return { outcome: 'Expired' };
  }

  async expireUnsubmittedIntent(identity: ModificationPaymentIdentity, scope: TransactionScope): Promise<HoldExpiryResult> {
    const session: ClientSession = transactionSession(this.connection, scope);
    const journal: FlightModificationRecord = await this.paymentJournal(identity, session);
    if (journal.status !== 'Held') return { outcome: 'AlreadyFinal' };
    const now: Date = systemFlightClock.now();
    if (now < journal.deadline) return { outcome: 'NotYetDue' };
    await this.releaseClaim(journal, now, 'Expired', session);
    return { outcome: 'Expired' };
  }

  private assertActor(actor: Actor, confirmed: boolean): void {
    if (actor.role !== 'RegisteredUser' || actor.status !== 'Active' || actor.mustChangePassword) throw new ApiException(403, 'ROLE_FORBIDDEN', 'Only eligible travellers can apply a modification');
    if (confirmed !== true) throw new ApiException(400, 'CONFIRMATION_REQUIRED', 'Explicit modification confirmation is required');
  }

  private async ownedJournal(ownerId: string, modificationId: string, fingerprint: string, session: ClientSession): Promise<FlightModificationRecord> {
    if (!Types.ObjectId.isValid(modificationId)) throw new ApiException(404, 'NOT_FOUND', 'Modification not found');
    const journal: FlightModificationRecord | null = await this.modifications.findById(modificationId).session(session).lean<FlightModificationRecord>().exec();
    if (!journal || journal.ownerId.toHexString() !== ownerId) throw new ApiException(404, 'NOT_FOUND', 'Modification not found');
    if (journal.quoteFingerprint !== fingerprint) conflict('Review and accept the reserved quote');
    return journal;
  }

  private fundingRequest(journal: FlightModificationRecord): ModificationFundingRequest {
    return { modificationId: journal._id.toHexString(), bookingId: journal.bookingId.toHexString(), ownerId: journal.ownerId.toHexString(),
      originalTotalUsdMinor: journal.originalTotalUsdMinor, replacementTotalUsdMinor: journal.replacementTotalUsdMinor,
      quoteFingerprint: journal.quoteFingerprint, deadline: journal.deadline };
  }

  private async paymentJournal(identity: ModificationPaymentIdentity, session: ClientSession): Promise<FlightModificationRecord> {
    const journal: FlightModificationRecord = await this.ownedJournal(identity.ownerId, identity.modificationId, identity.quoteFingerprint, session);
    if (journal.bookingId.toHexString() !== identity.bookingId || journal.paymentAcceptance?.paymentId.toHexString() !== identity.paymentId ||
        journal.originalTotalUsdMinor !== identity.originalTotalUsdMinor || journal.replacementTotalUsdMinor !== identity.replacementTotalUsdMinor ||
        journal.deadline.getTime() !== identity.deadline.getTime() ||
        identity.amountUsdMinor <= 0 || identity.amountUsdMinor !== journal.replacementTotalUsdMinor - journal.originalTotalUsdMinor) throw new Error('Payment identity does not match accepted modification evidence');
    return journal;
  }

  private isExpectedIneligibility(error: unknown): boolean {
    if (!(error instanceof ApiException)) return false;
    const body = error.getResponse();
    return typeof body === 'object' && body !== null && 'code' in body &&
      ['MODIFICATION_NOT_APPLICABLE', 'BOOKING_ACCOUNT_INELIGIBLE', 'DUPLICATE_SEGMENT', 'NOT_A_ROUND_TRIP', 'RETURN_BEFORE_OUTBOUND_ARRIVAL'].includes(String(body.code));
  }

  private async releaseClaim(journal: FlightModificationRecord, now: Date, reason: 'Expired' | 'SettlementRejected', session: ClientSession): Promise<void> {
    const changed = await this.modifications.updateOne({ _id: journal._id, revision: journal.revision, status: 'Held' },
      { $set: { status: 'Released', releasedAt: now, releaseReason: reason }, $inc: { revision: 1 } }, { session }).exec();
    if (changed.matchedCount !== 1) throw new Error('Modification changed during compensation');
    await moveSeats(this.flights, { flightId: journal.replacement.flightId, cabinClass: journal.replacement.cabinClass, heldDelta: -journal.replacement.seatCount, bookedDelta: 0 }, session);
  }

  private async validateReplacement(journal: FlightModificationRecord, now: Date, scope: TransactionScope): Promise<ReplacementFacts> {
      const session: ClientSession = transactionSession(this.connection, scope);
      if (journal.status !== 'Held' || now < journal.heldAt || now >= journal.deadline) conflict('Replacement reservation is no longer active');
      await this.accounts.guardNewBookingEligibility(journal.ownerId.toHexString(), journal.ownerEligibilityEpoch, scope);
      const booking: FlightBookingRecord | null = await this.bookings.findById(journal.bookingId).session(session).lean<FlightBookingRecord>().exec();
      if (!booking || !booking.ownerId.equals(journal.ownerId) || booking.status !== 'Confirmed' || booking.revision !== journal.sourceBookingRevision + 1 ||
          booking.invalidation !== null || booking.inventoryReleasedAt !== null || booking.totalUsdMinor !== journal.originalTotalUsdMinor ||
          fingerprintOf(booking.policySnapshot) !== fingerprintOf(journal.originalPolicy) || !booking.reference || !booking.policyAcceptedAt) conflict('Original booking changed');
      const expectedRevenueAirline = journal.segmentIndex === 0 ? journal.replacement.airlineId : booking.segments[0]?.airlineId;
      if (!expectedRevenueAirline || !journal.revenueAirlineId.equals(expectedRevenueAirline)) throw new Error('Modification revenue attribution does not match the accepted outbound');
      const original: StoredSegment | undefined = booking.segments[journal.segmentIndex];
      if (!original || !original.flightId.equals(journal.original.flightId) || original.cabinClass !== journal.original.cabinClass ||
          original.seatCount !== journal.original.seatCount || original.totalUsdMinor !== journal.original.totalUsdMinor ||
          booking.segments.some((segment: StoredSegment): boolean => segment.flightId.equals(journal.replacement.flightId))) conflict('Original segment changed');
      const claim: StoredClaim | undefined = booking.inventoryClaims.find((item: StoredClaim): boolean => item.flightId.equals(original.flightId));
      const membership: StoredMembership | undefined = booking.flightMemberships.find((item: StoredMembership): boolean => item.flightId.equals(original.flightId));
      if (!claim || claim.disposition !== 'Booked' || claim.cabinClass !== original.cabinClass || claim.seatCount !== original.seatCount ||
          !membership || membership.confirmedFromRevision === null || membership.confirmedUntilRevision !== null) conflict('Original inventory evidence changed');
      const replacement: FlightRecord | null = await this.flights.findById(journal.replacement.flightId).session(session).lean<FlightRecord>().exec();
      const cabin: CabinRecord | undefined = replacement?.cabins.find((item: CabinRecord): boolean => item.cabinClass === journal.replacement.cabinClass);
      if (!replacement || !cabin || replacement.status !== 'Scheduled' || replacement.departureAt <= now ||
          replacement.eligibilityEpoch !== journal.replacement.flightEligibilityEpoch ||
          !replacement.airlineId.equals(journal.replacement.airlineId) ||
          replacement.departureAirportCode !== journal.replacement.departureAirportCode || replacement.arrivalAirportCode !== journal.replacement.arrivalAirportCode ||
          replacement.departureAt.getTime() !== journal.replacement.selectedDepartureAt.getTime() ||
          replacement.arrivalAt.getTime() !== journal.replacement.selectedArrivalAt.getTime() ||
          cabin.priceVersion !== journal.replacement.priceVersion || cabin.fareUsdMinor !== journal.replacement.cabinFareUsdMinor ||
          cabin.freeBagCount !== journal.replacement.baggagePolicy.freeBagCount || cabin.maxBagWeightKg !== journal.replacement.baggagePolicy.maxBagWeightKg ||
          cabin.heldSeats < journal.replacement.seatCount) conflict('Replacement flight or cabin changed');
      const airline: AirlineRecord | null = await this.airlines.findById(replacement.airlineId).session(session).lean<AirlineRecord>().exec();
      if (!airline || airline.status !== 'Active' || airline.eligibilityEpoch !== journal.replacement.airlineEligibilityEpoch ||
          !airline.extraBaggagePolicy || airline.extraBaggagePolicy.version !== journal.replacement.baggagePolicy.version ||
          airline.extraBaggagePolicy.extraBagUnitPriceUsdMinor !== journal.replacement.baggagePolicy.extraBagUnitPriceUsdMinor ||
          airline.extraBaggagePolicy.maxExtraBagCount !== journal.replacement.baggagePolicy.maxExtraBagCount ||
          !airline.cancellationPolicy || fingerprintOf(airline.cancellationPolicy) !== fingerprintOf(journal.replacementPolicy)) conflict('Replacement provider terms changed');
      const guardAirline = await this.airlines.updateOne({ _id: airline._id, revision: airline.revision }, { $inc: { revision: 1 } }, { session }).exec();
      if (guardAirline.matchedCount !== 1) conflict('Replacement provider changed');
      const current: FlightRecord[] = [];
      for (const segment of booking.segments) {
        const flight: FlightRecord | null = await this.flights.findById(segment.flightId).session(session).lean<FlightRecord>().exec();
        if (!flight || flight.status === 'Cancelled') conflict('Original flight changed');
        if (segment.flightId.equals(original.flightId)) {
          if (flight.status !== 'Scheduled' || flight.departureAt <= now || flight.departureAt.getTime() !== journal.originalDepartureAt.getTime() ||
              flight.departureAirportCode !== original.departureAirportCode || flight.arrivalAirportCode !== original.arrivalAirportCode) conflict('Original flight is no longer eligible');
        } else {
          const guard = await this.flights.updateOne({ _id: flight._id, revision: flight.revision }, { $inc: { revision: 1 } }, { session }).exec();
          if (guard.matchedCount !== 1) conflict('Unchanged booking leg changed');
        }
        current.push(flight);
      }
      const nextLegs: FlightRecord[] = current.map((flight: FlightRecord, index: number): FlightRecord => index === journal.segmentIndex ? replacement : flight);
      if (nextLegs[0] && nextLegs[1]) assertRoundTripShape(leg(nextLegs[0]), leg(nextLegs[1]));
      return { booking, original, membership };
  }

  private async applyReplacement(journal: FlightModificationRecord, facts: ReplacementFacts, now: Date,
    financial: Pick<ModificationApplicationEvidence, 'financialKind' | 'financialAmountUsdMinor' | 'paymentId' | 'refundIds'>,
    scope: TransactionScope): Promise<FlightModificationRecord> {
      const session: ClientSession = transactionSession(this.connection, scope);
      const { booking, original, membership } = facts;
      const oldRevision: number = await moveSeats(this.flights, { flightId: original.flightId, cabinClass: original.cabinClass, heldDelta: 0, bookedDelta: -original.seatCount }, session);
      const newRevision: number = await moveSeats(this.flights, { flightId: journal.replacement.flightId, cabinClass: journal.replacement.cabinClass, heldDelta: -journal.replacement.seatCount, bookedDelta: journal.replacement.seatCount }, session);
      await this.seats.releaseForBooking(booking._id, [original.flightId], session);
      const segments: StoredSegment[] = booking.segments.map((segment: StoredSegment, index: number): StoredSegment => index === journal.segmentIndex ? journal.replacement : segment);
      const claims: StoredClaim[] = booking.inventoryClaims.map((item: StoredClaim): StoredClaim => item.flightId.equals(original.flightId) ? {
        flightId: journal.replacement.flightId, cabinClass: journal.replacement.cabinClass, seatCount: journal.replacement.seatCount, disposition: 'Booked', releasedAt: null, consumedAt: null,
      } : item);
      const memberships: StoredMembership[] = booking.flightMemberships.map((item: StoredMembership): StoredMembership => item.flightId.equals(original.flightId) ? {
        flightId: journal.replacement.flightId, heldFromRevision: journal.replacement.flightRevision, heldUntilRevision: newRevision, confirmedFromRevision: newRevision, confirmedUntilRevision: null,
      } : item);
      const application: ModificationApplicationEvidence = { appliedAt: now, priorBookingRevision: booking.revision, originalMembership: { ...membership, confirmedUntilRevision: oldRevision }, replacementConfirmedRevision: newRevision, ...financial };
      const changed = await this.bookings.updateOne({ _id: booking._id, revision: booking.revision, status: 'Confirmed' }, {
        $set: { segments, inventoryClaims: claims, flightMemberships: memberships, totalUsdMinor: journal.replacementTotalUsdMinor,
          policySnapshot: journal.segmentIndex === 0 ? journal.replacementPolicy : journal.originalPolicy }, $inc: { revision: 1 },
      }, { session, runValidators: true }).exec();
      if (changed.matchedCount !== 1) conflict('Original booking changed');
      const applied: FlightModificationRecord | null = await this.modifications.findOneAndUpdate({ _id: journal._id, revision: journal.revision, status: 'Held' }, {
        $set: { status: 'Applied', application }, $inc: { revision: 1 },
      }, { session, returnDocument: 'after', runValidators: true }).lean<FlightModificationRecord>().exec();
      if (!applied) conflict('Replacement journal changed');
      if (!booking.reference) throw new Error('Confirmed booking reference is missing');
      await this.notifications.append({
        recipientId: booking.ownerId.toHexString(), sourceEventId: 'flight-modification:' + journal._id.toHexString() + ':applied',
        subjectKind: 'FlightBooking', subjectId: booking._id.toHexString(),
        message: { kind: 'FlightModification', bookingReference: booking.reference,
          originalFlightNumber: original.flightNumber, replacementFlightNumber: journal.replacement.flightNumber,
          departureAt: journal.replacement.selectedDepartureAt, arrivalAt: journal.replacement.selectedArrivalAt,
          originalTotalUsdMinor: journal.originalTotalUsdMinor, replacementTotalUsdMinor: journal.replacementTotalUsdMinor },
      }, scope);
      return applied;
  }
}
