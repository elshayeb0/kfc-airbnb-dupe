import { Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import { runDatabaseTransaction, TransactionScope, transactionSession } from '../../database/transaction';
import { ApiException } from '../../platform/http';
import { AccountsService } from '../accounts/accounts.service';
import type { Actor } from '../accounts/actor';
import type { AccountEligibility } from '../accounts/contracts';
import type { AirportFacts } from '../reference/contracts';
import { ReferenceService } from '../reference/reference.service';
import { AirlineRecord, AirlineView, AirlinesService } from './airlines.service';
import { FlightHoldDto, FlightSelectionDto, PassengerDto, SegmentSelectionDto } from './flight-booking.dto';
import type { FlightModificationQuoteView, FlightModificationQuoteInputDto } from './flight-modification.dto';
import type { FlightModificationRecord, ModificationReleaseReason } from './flight-modification.records';
import { modificationDeadline } from './flight-modification.rules';
import { requireIdempotencyKey } from './flight-request-keys';
import { FlightBookingPresenter, FlightBookingView, SegmentQuoteView } from './flight-booking.presenter';
import type { FlightClock } from './flight-clock';
import { FlightBookingRecord, StoredClaim, StoredMembership, StoredSegment } from './flight-booking.records';
import { assertPassengerMix, assertSelectionShape, assertRoundTripShape, fingerprintOf, type LegShape, passengerCategory, PassengerCategory, passengerCharge, PassengerChargeQuote, SegmentBaggageTerms } from './flight-booking.rules';
import { moveSeats, readOverdueHeldSeats, releaseFlightHoldClaims } from './flight-inventory';
import { airportOrBadRequest, availableSeats, CabinRecord, FlightRecord, OverdueHeldSeats, toFlightView } from './flight-views';
import { TierView, toTierViews } from './flights.rules';

const holdSeconds: number = 600;

interface SegmentQuote {
  readonly flight: FlightRecord; readonly airline: AirlineRecord; readonly airlineView: AirlineView; readonly cabin: CabinRecord;
  readonly departure: AirportFacts; readonly arrival: AirportFacts; readonly overdue: OverdueHeldSeats;
  readonly charges: readonly PassengerChargeQuote[]; readonly seatCount: number; readonly totalUsdMinor: number;
  readonly baggage: SegmentBaggageTerms & { readonly version: number };
}
interface SelectionQuote {
  readonly segments: readonly SegmentQuote[]; readonly totalUsdMinor: number;
  readonly cancellationPolicy: NonNullable<AirlineRecord['cancellationPolicy']>; readonly fingerprint: string;
}
interface ModificationFacts {
  readonly view: FlightModificationQuoteView;
  readonly booking: FlightBookingRecord;
  readonly original: StoredSegment;
  readonly current: readonly FlightRecord[];
  readonly selected: FlightRecord;
  readonly replacement: SegmentQuote;
  readonly passengers: readonly PassengerDto[];
  readonly eligibility: AccountEligibility;
  readonly policy: NonNullable<AirlineRecord['cancellationPolicy']>;
}
export interface FlightPreviewView {
  readonly selection: FlightSelectionDto; readonly segments: readonly SegmentQuoteView[]; readonly totalUsdMinor: number; readonly currency: 'USD';
  readonly cancellationPolicy: { readonly version: number; readonly tiers: readonly TierView[] }; readonly fingerprint: string;
  readonly computedAt: string; readonly reservesInventory: false;
}
export type HoldExpiryOutcome = 'Expired' | 'AlreadyFinal' | 'NotYetDue';
/** Which PendingPayment bookings an expiry pass looks at. */
export type HoldScope = { readonly flightIds: readonly Types.ObjectId[] } | { readonly ownerId: Types.ObjectId } | { readonly bookingId: Types.ObjectId };

/** FLT-22: an expiry pass looks only at bookings whose deadline is at or before `now`. */
function overdueFilter(scope: HoldScope, now: Date): Record<string, unknown> {
  const base: Record<string, unknown> = { status: 'PendingPayment', holdExpiresAt: { $lte: now } };
  if ('flightIds' in scope) return { ...base, 'inventoryClaims.flightId': { $in: scope.flightIds } };
  if ('ownerId' in scope) return { ...base, ownerId: scope.ownerId };
  return { ...base, _id: scope.bookingId };
}

function isDuplicateRequestKey(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000
    && 'keyPattern' in error && typeof error.keyPattern === 'object' && error.keyPattern !== null && 'clientRequestKey' in error.keyPattern;
}

/** The facts a traveler accepts: any change to price, schedule, eligibility or policy gives a new fingerprint. */
function selectionFingerprint(selection: FlightSelectionDto, segments: readonly SegmentQuote[], cancellationVersion: number, totalUsdMinor: number): string {
  return fingerprintOf({
    selection, cancellationVersion, totalUsdMinor,
    segments: segments.map((segment: SegmentQuote) => ({
      flightId: segment.flight._id.toHexString(), departureAt: segment.flight.departureAt, arrivalAt: segment.flight.arrivalAt,
      flightEpoch: segment.flight.eligibilityEpoch, airlineEpoch: segment.airline.eligibilityEpoch, cabinClass: segment.cabin.cabinClass,
      fareUsdMinor: segment.cabin.fareUsdMinor, priceVersion: segment.cabin.priceVersion, baggage: segment.baggage, charges: segment.charges,
    })),
  });
}

@Injectable()
export class FlightHoldsService {
  constructor(
    private readonly airlineViews: AirlinesService,
    @InjectConnection() private readonly connection: Connection,
    @InjectModel('Flight') private readonly flights: Model<FlightRecord>,
    @InjectModel('Airline') private readonly airlines: Model<AirlineRecord>,
    @InjectModel('FlightBooking') private readonly bookings: Model<FlightBookingRecord>,
    private readonly reference: ReferenceService,
    private readonly accounts: AccountsService,
    private readonly presenter: FlightBookingPresenter,
    @InjectModel('FlightModification') private readonly modifications: Model<FlightModificationRecord>,
  ) {}

  /** FLT-19/21: a non-reserving summary of flights, passengers, baggage and total; it never creates a booking or a hold. */
  async preview(actor: Actor, selection: FlightSelectionDto, now: Date): Promise<FlightPreviewView> {
    assertSelectionShape(selection);
    await this.eligibleTraveller(actor);
    const quote: SelectionQuote = await this.quote(selection, now);
    return {
      selection,
      segments: quote.segments.map((segment: SegmentQuote): SegmentQuoteView => ({
        flight: toFlightView(segment.flight, [segment.cabin], segment.airlineView, segment.departure, segment.arrival, segment.overdue, now),
        cabinClass: segment.cabin.cabinClass, charges: segment.charges, seatCount: segment.seatCount, totalUsdMinor: segment.totalUsdMinor,
        baggagePolicy: { version: segment.baggage.version, extraBagUnitPriceUsdMinor: segment.baggage.extraBagUnitPriceUsdMinor, maxExtraBagCount: segment.baggage.maxExtraBagCount },
      })),
      totalUsdMinor: quote.totalUsdMinor, currency: 'USD',
      cancellationPolicy: { version: quote.cancellationPolicy.version, tiers: toTierViews(quote.cancellationPolicy.tiers) },
      fingerprint: quote.fingerprint, computedAt: now.toISOString(), reservesInventory: false,
    };
  }

  /**
   * FLT-27 quotation only: no booking, inventory or financial writes.
   * Price the selected replacement with existing booking rules; preserve unchanged leg prices.
   * Any future acceptance operation must revalidate mutable facts inside its transaction.
   */
  async previewModification(actor: Actor, bookingId: string, input: FlightModificationQuoteInputDto, now: Date): Promise<FlightModificationQuoteView> {
    return (await this.priceModification(actor, bookingId, input, now)).view;
  }

  private async priceModification(actor: Actor, bookingId: string, input: FlightModificationQuoteInputDto, now: Date): Promise<ModificationFacts> {
    if (!Types.ObjectId.isValid(bookingId)) throw new ApiException(404, 'NOT_FOUND', 'Flight booking not found');
    const booking: FlightBookingRecord | null = await this.bookings.findById(bookingId).lean<FlightBookingRecord>().exec();
    if (!booking || booking.ownerId.toHexString() !== actor.id) throw new ApiException(404, 'NOT_FOUND', 'Flight booking not found');
    const eligibility: AccountEligibility = await this.eligibleTraveller(actor);
    if (booking.status !== 'Confirmed' || booking.invalidation !== null || booking.inventoryReleasedAt !== null) {
      throw new ApiException(409, 'BOOKING_NOT_MODIFIABLE', 'Only an eligible Confirmed booking can be changed');
    }
    const original: StoredSegment | undefined = booking.segments[input.segmentIndex];
    if (!original) throw new ApiException(400, 'INVALID_SEGMENT', 'Select an existing booking segment');
    if (original.flightId.toHexString() === input.replacementFlightId.toLowerCase()) {
      throw new ApiException(400, 'SAME_FLIGHT', 'Select a different flight');
    }
    const current: FlightRecord[] = [];
    for (const leg of booking.segments) {
      const flight: FlightRecord | null = await this.flights.findById(leg.flightId).lean<FlightRecord>().exec();
      if (!flight || flight.status === 'Cancelled') throw new ApiException(409, 'BOOKING_NOT_MODIFIABLE', 'A booked flight is no longer available');
      current.push(flight);
    }
    const selected: FlightRecord = current[input.segmentIndex] as FlightRecord;
    if (selected.status !== 'Scheduled' || selected.departureAt.getTime() <= now.getTime()) {
      throw new ApiException(409, 'BOOKING_NOT_MODIFIABLE', 'The selected flight has already departed');
    }
    const candidate: FlightRecord | null = await this.flights.findById(input.replacementFlightId).lean<FlightRecord>().exec();
    if (!candidate) throw new ApiException(404, 'NOT_FOUND', 'Flight not found');
    if (candidate.departureAirportCode !== original.departureAirportCode || candidate.arrivalAirportCode !== original.arrivalAirportCode) {
      throw new ApiException(400, 'MODIFICATION_ROUTE_MISMATCH', 'The replacement must fly the same route');
    }
    if (!candidate.cabins.some(cabin => cabin.cabinClass === original.cabinClass)) {
      throw new ApiException(400, 'MODIFICATION_CABIN_MISMATCH', 'The replacement must offer the original cabin');
    }
    const passengers: PassengerDto[] = booking.passengers.map(passenger => {
      const charge = original.passengerCharges.find(item => item.passengerId.equals(passenger.passengerId));
      if (!charge) throw new Error('Missing stored passenger charge for the selected segment');
      const bagWeightKg: number = charge.extraBagWeightsKg[0] ?? 0;
      if (charge.extraBagWeightsKg.some(weight => weight !== bagWeightKg)) throw new Error('Inconsistent stored baggage weights');
      return { fullName: passenger.fullName, birthDate: passenger.dateOfBirth, documentNumber: passenger.passportOrIdNumber,
        extraBags: charge.extraBagWeightsKg.length, bagWeightKg };
    });
    const replacement: SegmentQuote = await this.quoteSegment({ flightId: input.replacementFlightId, cabinClass: original.cabinClass }, passengers, now);
    if (replacement.flight.departureAirportCode !== original.departureAirportCode || replacement.flight.arrivalAirportCode !== original.arrivalAirportCode) {
      throw new ApiException(409, 'STATE_CONFLICT', 'The replacement route changed; request a new quote');
    }
    const legs: FlightRecord[] = current.map((flight, index) => index === input.segmentIndex ? replacement.flight : flight);
    const [outbound, inbound] = legs;
    if (outbound && inbound) {
      const shape = (flight: FlightRecord): LegShape => ({ flightId: flight._id.toHexString(), departureAirportCode: flight.departureAirportCode,
        arrivalAirportCode: flight.arrivalAirportCode, departureAt: flight.departureAt, arrivalAt: flight.arrivalAt });
      assertRoundTripShape(shape(outbound), shape(inbound));
    }
    const policy = replacement.airline.cancellationPolicy;
    if (policy === null) throw new ApiException(409, 'PROVIDER_NOT_BOOKABLE', 'The replacement airline has no cancellation policy');
    const replacementTotalUsdMinor: number = booking.totalUsdMinor - original.totalUsdMinor + replacement.totalUsdMinor;
    if (!Number.isSafeInteger(replacementTotalUsdMinor) || replacementTotalUsdMinor < 0) throw new ApiException(400, 'AMOUNT_TOO_LARGE', 'The booking amount is too large');
    const differenceUsdMinor: number = replacementTotalUsdMinor - booking.totalUsdMinor;
    // Existing booking cancellation is governed by the outbound airline.
    // Replacing the return leg must not silently replace the whole-booking policy.
    const effectivePolicy = input.segmentIndex === 0 ? policy : booking.policySnapshot;
    const fingerprint = fingerprintOf({
      bookingId, bookingRevision: booking.revision, ownerEligibilityEpoch: eligibility.eligibilityEpoch,
      segmentIndex: input.segmentIndex, originalFlightId: original.flightId.toHexString(),
      originalTotalUsdMinor: booking.totalUsdMinor, replacementTotalUsdMinor,
      current: current.map(flight => ({ id: flight._id.toHexString(), departureAt: flight.departureAt, arrivalAt: flight.arrivalAt, status: flight.status, epoch: flight.eligibilityEpoch })),
      replacement: selectionFingerprint({ segments: [{ flightId: input.replacementFlightId, cabinClass: original.cabinClass }], passengers }, [replacement], policy.version, replacement.totalUsdMinor),
      policy: { version: policy.version, tiers: toTierViews(policy.tiers) },
      effectivePolicy: { version: effectivePolicy.version, tiers: toTierViews(effectivePolicy.tiers) },
    });
    const view: FlightModificationQuoteView = {
      bookingId, bookingRevision: booking.revision, segmentIndex: input.segmentIndex, originalFlightId: original.flightId.toHexString(),
      replacement: {
        flight: toFlightView(replacement.flight, [replacement.cabin], replacement.airlineView, replacement.departure, replacement.arrival, replacement.overdue, now),
        cabinClass: replacement.cabin.cabinClass, charges: [...replacement.charges], seatCount: replacement.seatCount,
        totalUsdMinor: replacement.totalUsdMinor,
        baggagePolicy: { version: replacement.baggage.version, extraBagUnitPriceUsdMinor: replacement.baggage.extraBagUnitPriceUsdMinor, maxExtraBagCount: replacement.baggage.maxExtraBagCount },
      },
      originalTotalUsdMinor: booking.totalUsdMinor, replacementTotalUsdMinor, differenceUsdMinor,
      additionalPaymentUsdMinor: Math.max(0, differenceUsdMinor), refundUsdMinor: Math.max(0, -differenceUsdMinor),
      currency: 'USD', replacementCancellationPolicy: { version: effectivePolicy.version, tiers: [...toTierViews(effectivePolicy.tiers)] },
      fingerprint, computedAt: now.toISOString(), reservesInventory: false,
    };
    return { view, booking, original, current, selected, replacement, passengers, eligibility, policy };
  }

  /**
   * Internal-only FLT-27 reservation foundation. Do not expose via HTTP or call from
   * production workflows until payment/invalidation/recovery hooks are integrated.
   * Original booking and its booked claims remain intact; a revision write serializes
   * this operation against cancellation, seating and other booking changes.
   */
  async reserveModification(actor: Actor, bookingId: string, input: FlightModificationQuoteInputDto,
    expectedFingerprint: string, requestKey: string, clock: FlightClock): Promise<FlightModificationRecord> {
    const key: string = requireIdempotencyKey(requestKey);
    if (!Types.ObjectId.isValid(bookingId) || !Types.ObjectId.isValid(actor.id)) throw new ApiException(404, 'NOT_FOUND', 'Flight booking not found');
    const ownerId: Types.ObjectId = new Types.ObjectId(actor.id);
    await this.eligibleTraveller(actor);
    const requestFingerprint: string = fingerprintOf({ bookingId, input, expectedFingerprint });
    const replay = async (session: ClientSession | null): Promise<FlightModificationRecord | null> => {
      const found: FlightModificationRecord | null = await this.modifications.findOne({ ownerId, requestKey: key }).session(session).lean<FlightModificationRecord>().exec();
      if (found && found.requestFingerprint !== requestFingerprint) throw new ApiException(409, 'IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was used for a different modification');
      return found;
    };
    const earlier: FlightModificationRecord | null = await replay(null);
    if (earlier) return earlier;
    const facts: ModificationFacts = await this.priceModification(actor, bookingId, input, clock.now());
    if (facts.view.fingerprint !== expectedFingerprint) throw new ApiException(409, 'STALE_PREVIEW', 'Review the updated replacement quote');
    await this.expireOverdueHolds({ flightIds: [facts.replacement.flight._id] }, clock.now());
    try {
      return await runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<FlightModificationRecord> => {
        const session: ClientSession = transactionSession(this.connection, scope);
        const raced: FlightModificationRecord | null = await replay(session);
        if (raced) return raced;
        const now: Date = clock.now();
        if (facts.selected.departureAt <= now || facts.replacement.flight.departureAt <= now) throw new ApiException(409, 'BOOKING_NOT_MODIFIABLE', 'An affected flight has departed');
        const deadline: Date = modificationDeadline(now, facts.selected.departureAt, facts.replacement.flight.departureAt);
        const active = await this.modifications.exists({ bookingId: facts.booking._id, status: 'Held' }).session(session).exec();
        if (active) throw new ApiException(409, 'MODIFICATION_IN_PROGRESS', 'This booking already has an active modification');
        await this.accounts.guardNewBookingEligibility(actor.id, facts.eligibility.eligibilityEpoch, scope);
        const guardedBooking = await this.bookings.updateOne({
          _id: facts.booking._id, ownerId, revision: facts.booking.revision, status: 'Confirmed',
          invalidation: null, inventoryReleasedAt: null,
          inventoryClaims: { $elemMatch: { flightId: facts.original.flightId, cabinClass: facts.original.cabinClass, seatCount: facts.original.seatCount, disposition: 'Booked' } },
        }, { $inc: { revision: 1 } }, { session }).exec();
        if (guardedBooking.matchedCount !== 1) throw new ApiException(409, 'STALE_PREVIEW', 'The original booking changed; review a new quote');
        // Guard every original leg's current schedule/eligibility, including an unaffected return.
        for (const leg of facts.current) {
          const guarded = await this.flights.updateOne({ _id: leg._id, revision: leg.revision, status: leg.status, eligibilityEpoch: leg.eligibilityEpoch },
            { $inc: { revision: 1 } }, { session }).exec();
          if (guarded.matchedCount !== 1) throw new ApiException(409, 'STALE_PREVIEW', 'An original flight changed; review a new quote');
        }
        await this.guardAirline(facts.replacement, session);
        const revision: number = await this.claimSeats(facts.replacement, now, session);
        const segment: SegmentQuote = facts.replacement;
        const replacement: StoredSegment = {
          flightId: segment.flight._id, airlineId: segment.airline._id, airlineEligibilityEpoch: segment.airline.eligibilityEpoch,
          flightEligibilityEpoch: segment.flight.eligibilityEpoch, flightRevision: revision, cabinClass: segment.cabin.cabinClass,
          flightNumber: segment.flight.flightNumber, departureAirportCode: segment.flight.departureAirportCode, arrivalAirportCode: segment.flight.arrivalAirportCode,
          selectedDepartureAt: segment.flight.departureAt, selectedArrivalAt: segment.flight.arrivalAt, cabinFareUsdMinor: segment.cabin.fareUsdMinor, priceVersion: segment.cabin.priceVersion,
          passengerCharges: segment.charges.map((charge: PassengerChargeQuote) => {
            const passenger = facts.booking.passengers[charge.passengerIndex];
            const inputPassenger = facts.passengers[charge.passengerIndex];
            if (!passenger || !inputPassenger) throw new Error('Missing modification passenger');
            return { passengerId: passenger.passengerId, category: charge.category, occupiesSeat: charge.seatCount === 1,
              fareUsdMinor: charge.fareUsdMinor, extraBagWeightsKg: Array.from({ length: inputPassenger.extraBags }, (): number => inputPassenger.bagWeightKg), extraBaggageUsdMinor: charge.baggageUsdMinor };
          }),
          seatCount: segment.seatCount, totalUsdMinor: segment.totalUsdMinor,
          baggagePolicy: { version: segment.baggage.version, freeBagCount: segment.baggage.freeBagCount, maxBagWeightKg: segment.baggage.maxBagWeightKg,
            extraBagUnitPriceUsdMinor: segment.baggage.extraBagUnitPriceUsdMinor, maxExtraBagCount: segment.baggage.maxExtraBagCount },
        };
        const id: Types.ObjectId = new Types.ObjectId();
        const record: FlightModificationRecord = {
          _id: id, bookingId: facts.booking._id, ownerId, requestKey: key, requestFingerprint, quoteFingerprint: expectedFingerprint,
          sourceBookingRevision: facts.booking.revision, ownerEligibilityEpoch: facts.eligibility.eligibilityEpoch, segmentIndex: input.segmentIndex,
          original: facts.original, replacement, originalPolicy: facts.booking.policySnapshot, replacementPolicy: facts.policy,
          revenueAirlineId: input.segmentIndex === 0 ? replacement.airlineId : (facts.booking.segments[0] as StoredSegment).airlineId,
          originalTotalUsdMinor: facts.booking.totalUsdMinor, replacementTotalUsdMinor: facts.view.replacementTotalUsdMinor,
          originalDepartureAt: facts.selected.departureAt, heldAt: now, deadline, status: 'Held', releasedAt: null, releaseReason: null, application: null, paymentAcceptance: null, revision: 0,
        };
        await this.modifications.create([record], { session });
        return record;
      });
    } catch (error: unknown) {
      if (typeof error !== 'object' || error === null || !('code' in error) || error.code !== 11000) throw error;
      const winner: FlightModificationRecord | null = await replay(null);
      if (winner) return winner;
      if (await this.modifications.exists({ bookingId: facts.booking._id, status: 'Held' })) throw new ApiException(409, 'MODIFICATION_IN_PROGRESS', 'This booking already has an active modification');
      throw error;
    }
  }

  /**
   * Internal-only expiry of an unpaid replacement. The journal and held seat
   * decrement commit together. No TTL deletion; repeated or racing expiry is safe.
   * Future payment integration must add reconciliation before invoking this operation.
   */
  async expireUnpaidModification(id: Types.ObjectId, clock: FlightClock): Promise<'Released' | 'AlreadyReleased' | 'AlreadyApplied' | 'NotYetDue'> {
    return runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<'Released' | 'AlreadyReleased' | 'AlreadyApplied' | 'NotYetDue'> => {
      const session: ClientSession = transactionSession(this.connection, scope);
      const journal: FlightModificationRecord | null = await this.modifications.findById(id).session(session).lean<FlightModificationRecord>().exec();
      if (!journal) throw new ApiException(404, 'NOT_FOUND', 'Modification not found');
      if (journal.status === 'Released') return 'AlreadyReleased';
      if (journal.status === 'Applied') return 'AlreadyApplied';
      const now: Date = clock.now();
      if (now < journal.deadline) return 'NotYetDue';
      await this.releaseUnpaidClaim(journal, now, 'Expired', session);
      return 'Released';
    });
  }


  /** Unpaid journal claims only. Future provider captures must be reconciled before
   * using this transition; no payment integration is enabled in the current slice. */
  private async releaseUnpaidClaim(journal: FlightModificationRecord, at: Date, reason: ModificationReleaseReason, session: ClientSession): Promise<void> {
    const changed = await this.modifications.updateOne({ _id: journal._id, status: 'Held', revision: journal.revision }, {
      $set: { status: 'Released', releasedAt: at, releaseReason: reason }, $inc: { revision: 1 },
    }, { session }).exec();
    if (changed.matchedCount !== 1) throw new ApiException(409, 'STATE_CONFLICT', 'Modification changed; retry');
    await moveSeats(this.flights, { flightId: journal.replacement.flightId, cabinClass: journal.replacement.cabinClass,
      heldDelta: -journal.replacement.seatCount, bookedDelta: 0 }, session);
  }

  /** Bounded recovery pass. Each claim has its own atomic expiry transaction. */
  async expireDueModifications(clock: FlightClock, limit: number): Promise<number> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new RangeError('Invalid modification recovery batch size');
    const due: Pick<FlightModificationRecord, '_id'>[] = await this.modifications.find({ status: 'Held', deadline: { $lte: clock.now() } }, { _id: 1 })
      .sort({ deadline: 1, _id: 1 }).limit(limit).lean<Pick<FlightModificationRecord, '_id'>[]>().exec();
    let released: number = 0;
    for (const item of due) if (await this.expireUnpaidModification(item._id, clock) === 'Released') released++;
    return released;
  }

  /** Release every unpaid replacement for a closed booking, affected flight or invalidated account/provider.
   * Include original round-trip legs, even when the replaced leg is different. */
  async invalidateUnpaidModifications(target: { readonly bookingId: Types.ObjectId } | { readonly flightId: Types.ObjectId }
    | { readonly ownerId: Types.ObjectId; readonly epoch: number } | { readonly airlineId: Types.ObjectId; readonly epoch: number },
    at: Date, scope: TransactionScope): Promise<void> {
    const session: ClientSession = transactionSession(this.connection, scope);
    let filter: Record<string, unknown>;
    let reason: ModificationReleaseReason;
    if ('bookingId' in target) {
      filter = { bookingId: target.bookingId };
      reason = 'BookingClosed';
    } else if ('ownerId' in target) {
      filter = { ownerId: target.ownerId, ownerEligibilityEpoch: { $lt: target.epoch } };
      reason = 'AccountInvalidated';
    } else {
      const bookingFilter: Record<string, unknown> = 'flightId' in target ? { 'segments.flightId': target.flightId }
        : { segments: { $elemMatch: { airlineId: target.airlineId, airlineEligibilityEpoch: { $lt: target.epoch } } } };
      const originals: Pick<FlightBookingRecord, '_id'>[] = await this.bookings.find({ ...bookingFilter, status: { $in: ['Confirmed', 'Completed', 'Cancelled'] } }, { _id: 1 })
        .session(session).lean<Pick<FlightBookingRecord, '_id'>[]>().exec();
      filter = { $or: [{ bookingId: { $in: originals.map(item => item._id) } }, 'flightId' in target
        ? { 'replacement.flightId': target.flightId }
        : { 'replacement.airlineId': target.airlineId, 'replacement.airlineEligibilityEpoch': { $lt: target.epoch } }] };
      reason = 'flightId' in target ? 'FlightChanged' : 'ProviderInvalidated';
    }
    const active: FlightModificationRecord[] = await this.modifications.find({ ...filter, status: 'Held' }).session(session).lean<FlightModificationRecord[]>().exec();
    for (const journal of active) await this.releaseUnpaidClaim(journal, at, reason, session);
  }

  /**
   * FLT-22/GEN-11: reprice, check the preview fingerprint, then in one transaction guard the traveler, airlines and flights
   * and claim the seats of every leg. Either all legs are held or none. Each transaction attempt reads fresh server time,
   * rechecks departure with it and fixes the deadline at that attempt + 600 s, so a delayed or retried attempt can neither
   * hold a departed flight nor shorten the payment window. Repeating the same request with the same Idempotency-Key
   * returns the same booking and never extends it.
   */
  async hold(actor: Actor, input: FlightHoldDto, requestKey: string, clock: FlightClock): Promise<FlightBookingView> {
    const now: Date = clock.now();
    const key: string = requestKey.trim();
    if (key.length === 0 || key.length > 128) throw new ApiException(400, 'IDEMPOTENCY_KEY_REQUIRED', 'An Idempotency-Key header of 1-128 characters is required');
    assertSelectionShape(input.selection);
    const requestFingerprint: string = fingerprintOf({ selection: input.selection, expectedPreviewFingerprint: input.expectedPreviewFingerprint });
    const ownerId: Types.ObjectId = new Types.ObjectId(actor.id);
    const replay: FlightBookingView | null = await this.replay(ownerId, key, requestFingerprint, now);
    if (replay !== null) return replay;
    const eligibility: AccountEligibility = await this.eligibleTraveller(actor);
    const flightIds: Types.ObjectId[] = input.selection.segments.map((segment: SegmentSelectionDto): Types.ObjectId => new Types.ObjectId(segment.flightId));
    await this.expireOverdueHolds({ flightIds }, now);
    const quote: SelectionQuote = await this.quote(input.selection, now);
    if (quote.fingerprint !== input.expectedPreviewFingerprint) throw new ApiException(409, 'STALE_PREVIEW', 'Prices, schedule or policies changed since the preview; review the new summary and try again');
    try {
      const bookingId: Types.ObjectId = await runDatabaseTransaction(this.connection, (scope: TransactionScope): Promise<Types.ObjectId> => this.claimAndCreate(ownerId, eligibility.eligibilityEpoch, input.selection, quote, key, requestFingerprint, clock.now(), scope));
      return this.presenter.view(await this.loadBooking(bookingId), clock.now());
    } catch (error: unknown) {
      if (!isDuplicateRequestKey(error)) throw error;
      const concurrent: FlightBookingView | null = await this.replay(ownerId, key, requestFingerprint, clock.now());
      if (concurrent === null) throw error;
      return concurrent;
    }
  }

  /**
   * FLT-22/GEN-11: PendingPayment bookings whose deadline has passed become Expired and give back their held seats.
   * Each booking expires in its own transaction; a booking already invalidated keeps its earlier release evidence.
   */
  async expireOverdueHolds(scope: HoldScope, now: Date): Promise<void> {
    const overdue: Pick<FlightBookingRecord, '_id'>[] = await this.bookings.find(overdueFilter(scope, now), { _id: 1 }).lean<Pick<FlightBookingRecord, '_id'>[]>().exec();
    for (const booking of overdue) {
      await runDatabaseTransaction(this.connection, (transaction: TransactionScope): Promise<HoldExpiryOutcome> => this.expireInScope(booking._id, now, transaction));
    }
  }

  /**
   * FLT-22/GEN-11/PAY-01: expire one hold inside the caller's transaction, using this domain's clock (`now`).
   * Only a PendingPayment hold at or past its original deadline expires; its still-held claims are released exactly once,
   * and an earlier invalidation keeps its release evidence. Payments' expiry recovery and the owner's own reads both use this.
   */
  async expireInScope(bookingId: Types.ObjectId, now: Date, scope: TransactionScope): Promise<HoldExpiryOutcome> {
    const session: ClientSession = transactionSession(this.connection, scope);
    const booking: FlightBookingRecord | null = await this.bookings.findById(bookingId).session(session).lean<FlightBookingRecord>().exec();
    if (!booking) throw new ApiException(404, 'NOT_FOUND', 'Flight booking not found');
    if (booking.status !== 'PendingPayment') return 'AlreadyFinal';
    if (booking.holdExpiresAt.getTime() > now.getTime()) return 'NotYetDue';
    const released = await releaseFlightHoldClaims(this.flights, booking, now, session);
    const result = await this.bookings.updateOne(
      { _id: booking._id, revision: booking.revision },
      { $set: { status: 'Expired', expiredAt: now, inventoryClaims: released.claims, flightMemberships: released.memberships, inventoryReleasedAt: booking.inventoryReleasedAt ?? now }, $inc: { revision: 1 } },
      { session },
    ).exec();
    if (result.matchedCount !== 1) throw new ApiException(409, 'STATE_CONFLICT', 'The booking changed while it was expiring; retry');
    return 'Expired';
  }

  /** ACC-12/15/16: only an active registered traveler without a pending password change can book. */
  private async eligibleTraveller(actor: Actor): Promise<AccountEligibility> {
    const eligibility: AccountEligibility = await this.accounts.readBookingEligibility(actor.id);
    if (eligibility.role !== 'RegisteredUser' || eligibility.status !== 'Active' || eligibility.mustChangePassword) throw new ApiException(403, 'BOOKING_ACCOUNT_INELIGIBLE', 'Only an active registered traveler can book flights');
    if (!eligibility.emailVerified) throw new ApiException(403, 'EMAIL_NOT_VERIFIED', 'Verify your email before booking');
    return eligibility;
  }

  private async replay(ownerId: Types.ObjectId, key: string, requestFingerprint: string, now: Date): Promise<FlightBookingView | null> {
    const existing: FlightBookingRecord | null = await this.bookings.findOne({ ownerId, clientRequestKey: key }).lean<FlightBookingRecord>().exec();
    if (!existing) return null;
    if (existing.requestFingerprint !== requestFingerprint) throw new ApiException(409, 'IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was already used for a different booking request');
    await this.expireOverdueHolds({ bookingId: existing._id }, now);
    return this.presenter.view(await this.loadBooking(existing._id), now);
  }

  private async loadBooking(bookingId: Types.ObjectId): Promise<FlightBookingRecord> {
    const booking: FlightBookingRecord | null = await this.bookings.findById(bookingId).lean<FlightBookingRecord>().exec();
    if (!booking) throw new Error(`Flight booking ${bookingId.toHexString()} disappeared`);
    return booking;
  }

  /** FLT-12/19: price every leg from current facts; round trips must fly the reverse route after the outbound lands. */
  private async quote(selection: FlightSelectionDto, now: Date): Promise<SelectionQuote> {
    const segments: SegmentQuote[] = [];
    for (const choice of selection.segments) segments.push(await this.quoteSegment(choice, selection.passengers, now));
    const [outbound, inbound] = segments;
    if (outbound === undefined) throw new ApiException(400, 'SEGMENT_REQUIRED', 'Select at least one flight');
    if (inbound !== undefined) {
      assertRoundTripShape(
        { flightId: outbound.flight._id.toHexString(), departureAirportCode: outbound.flight.departureAirportCode, arrivalAirportCode: outbound.flight.arrivalAirportCode, departureAt: outbound.flight.departureAt, arrivalAt: outbound.flight.arrivalAt },
        { flightId: inbound.flight._id.toHexString(), departureAirportCode: inbound.flight.departureAirportCode, arrivalAirportCode: inbound.flight.arrivalAirportCode, departureAt: inbound.flight.departureAt, arrivalAt: inbound.flight.arrivalAt },
      );
    }
    const cancellationPolicy: AirlineRecord['cancellationPolicy'] = outbound.airline.cancellationPolicy;
    if (cancellationPolicy === null) throw new ApiException(409, 'PROVIDER_NOT_BOOKABLE', 'The airline has no cancellation policy');
    const totalUsdMinor: number = segments.reduce((sum: number, segment: SegmentQuote): number => sum + segment.totalUsdMinor, 0);
    if (!Number.isSafeInteger(totalUsdMinor)) throw new ApiException(400, 'AMOUNT_TOO_LARGE', 'The booking amount is too large');
    return { segments, totalUsdMinor, cancellationPolicy, fingerprint: selectionFingerprint(selection, segments, cancellationPolicy.version, totalUsdMinor) };
  }

  private async quoteSegment(choice: SegmentSelectionDto, passengers: readonly PassengerDto[], now: Date): Promise<SegmentQuote> {
    const flight: FlightRecord | null = await this.flights.findById(choice.flightId).lean<FlightRecord>().exec();
    if (!flight) throw new ApiException(404, 'NOT_FOUND', 'Flight not found');
    const airline: AirlineRecord | null = await this.airlines.findById(flight.airlineId).lean<AirlineRecord>().exec();
    if (!airline) throw new ApiException(404, 'NOT_FOUND', 'Flight not found');
    const airlineView: AirlineView = await this.airlineViews.view(airline);
    if (flight.status !== 'Scheduled' || flight.departureAt.getTime() <= now.getTime() || !airlineView.bookable || airline.extraBaggagePolicy === null) throw new ApiException(409, 'FLIGHT_NOT_BOOKABLE', 'This flight can no longer be booked');
    const cabin: CabinRecord | undefined = flight.cabins.find((candidate: CabinRecord): boolean => candidate.cabinClass === choice.cabinClass);
    if (cabin === undefined) throw new ApiException(404, 'NOT_FOUND', 'Cabin not found on this flight');
    const categories: PassengerCategory[] = passengers.map((passenger: PassengerDto): PassengerCategory => passengerCategory(passenger.birthDate, flight.departureLocalDate));
    assertPassengerMix(categories);
    const baggage: SegmentBaggageTerms & { readonly version: number } = {
      version: airline.extraBaggagePolicy.version, freeBagCount: cabin.freeBagCount, maxBagWeightKg: cabin.maxBagWeightKg,
      extraBagUnitPriceUsdMinor: airline.extraBaggagePolicy.extraBagUnitPriceUsdMinor, maxExtraBagCount: airline.extraBaggagePolicy.maxExtraBagCount,
    };
    const charges: PassengerChargeQuote[] = passengers.map((passenger: PassengerDto, index: number): PassengerChargeQuote => passengerCharge(index, categories[index] as PassengerCategory, passenger, cabin.fareUsdMinor, baggage));
    const seatCount: number = charges.reduce((sum: number, charge: PassengerChargeQuote): number => sum + charge.seatCount, 0);
    const overdue: OverdueHeldSeats = await readOverdueHeldSeats(this.bookings, [flight._id], now);
    if (availableSeats(flight._id.toHexString(), cabin, overdue) < seatCount) throw new ApiException(409, 'INSUFFICIENT_SEATS', `Not enough ${cabin.cabinClass} seats left on flight ${flight.flightNumber}`);
    const departure: AirportFacts = await airportOrBadRequest(this.reference, flight.departureAirportCode);
    const arrival: AirportFacts = await airportOrBadRequest(this.reference, flight.arrivalAirportCode);
    const totalUsdMinor: number = charges.reduce((sum: number, charge: PassengerChargeQuote): number => sum + charge.totalUsdMinor, 0);
    return { flight, airline, airlineView, cabin, departure, arrival, overdue, charges, seatCount, totalUsdMinor, baggage };
  }

  /**
   * One transaction attempt: account guard, airline guards, conditional seat claims on every leg, then the booking itself.
   * `attemptAt` is read when this attempt starts; it sets the hold clock and the departure recheck.
   */
  private async claimAndCreate(ownerId: Types.ObjectId, accountEpoch: number, selection: FlightSelectionDto, quote: SelectionQuote, key: string, requestFingerprint: string, attemptAt: Date, scope: TransactionScope): Promise<Types.ObjectId> {
    const session: ClientSession = transactionSession(this.connection, scope);
    await this.accounts.guardNewBookingEligibility(ownerId.toHexString(), accountEpoch, scope);
    const createdAtEpochSeconds: number = Math.floor(attemptAt.getTime() / 1000);
    const passengerIds: Types.ObjectId[] = selection.passengers.map((): Types.ObjectId => new Types.ObjectId());
    const claims: StoredClaim[] = [];
    const memberships: StoredMembership[] = [];
    const segments: StoredSegment[] = [];
    for (const segment of quote.segments) {
      await this.guardAirline(segment, session);
      const revision: number = await this.claimSeats(segment, attemptAt, session);
      claims.push({ flightId: segment.flight._id, cabinClass: segment.cabin.cabinClass, seatCount: segment.seatCount, disposition: 'Held', releasedAt: null, consumedAt: null });
      memberships.push({ flightId: segment.flight._id, heldFromRevision: revision, heldUntilRevision: null, confirmedFromRevision: null, confirmedUntilRevision: null });
      segments.push({
        flightId: segment.flight._id, airlineId: segment.airline._id, airlineEligibilityEpoch: segment.airline.eligibilityEpoch,
        flightEligibilityEpoch: segment.flight.eligibilityEpoch, flightRevision: revision, cabinClass: segment.cabin.cabinClass,
        flightNumber: segment.flight.flightNumber, departureAirportCode: segment.flight.departureAirportCode, arrivalAirportCode: segment.flight.arrivalAirportCode,
        selectedDepartureAt: segment.flight.departureAt, selectedArrivalAt: segment.flight.arrivalAt, cabinFareUsdMinor: segment.cabin.fareUsdMinor, priceVersion: segment.cabin.priceVersion,
        passengerCharges: segment.charges.map((charge: PassengerChargeQuote) => {
          const passenger: PassengerDto = selection.passengers[charge.passengerIndex] as PassengerDto;
          return {
            passengerId: passengerIds[charge.passengerIndex] as Types.ObjectId, category: charge.category, occupiesSeat: charge.seatCount === 1,
            fareUsdMinor: charge.fareUsdMinor, extraBagWeightsKg: Array.from({ length: passenger.extraBags }, (): number => passenger.bagWeightKg), extraBaggageUsdMinor: charge.baggageUsdMinor,
          };
        }),
        seatCount: segment.seatCount, totalUsdMinor: segment.totalUsdMinor,
        baggagePolicy: { version: segment.baggage.version, freeBagCount: segment.baggage.freeBagCount, maxBagWeightKg: segment.baggage.maxBagWeightKg, extraBagUnitPriceUsdMinor: segment.baggage.extraBagUnitPriceUsdMinor, maxExtraBagCount: segment.baggage.maxExtraBagCount },
      });
    }
    const bookingId: Types.ObjectId = new Types.ObjectId();
    await this.bookings.create([{
      _id: bookingId, holdCreatedAtEpochSeconds: createdAtEpochSeconds, holdExpiresAtEpochSeconds: createdAtEpochSeconds + holdSeconds,
      ownerEligibilityEpoch: accountEpoch, invalidation: null, inventoryReleasedAt: null, flightMemberships: memberships, inventoryClaims: claims,
      ownerId, status: 'PendingPayment', segments,
      passengers: selection.passengers.map((passenger: PassengerDto, index: number) => ({ passengerId: passengerIds[index] as Types.ObjectId, fullName: passenger.fullName.trim(), dateOfBirth: passenger.birthDate, passportOrIdNumber: passenger.documentNumber.trim() })),
      totalUsdMinor: quote.totalUsdMinor, policySnapshot: { version: quote.cancellationPolicy.version, tiers: quote.cancellationPolicy.tiers },
      holdExpiresAt: new Date((createdAtEpochSeconds + holdSeconds) * 1000), clientRequestKey: key, requestFingerprint, revision: 0,
    }], { session });
    return bookingId;
  }

  /** FLT-01/22: the airline must still be active at the eligibility epoch and policy versions that were priced. */
  private async guardAirline(segment: SegmentQuote, session: ClientSession): Promise<void> {
    const guarded = await this.airlines.updateOne({
      _id: segment.airline._id, status: 'Active', eligibilityEpoch: segment.airline.eligibilityEpoch,
      'extraBaggagePolicy.version': segment.baggage.version, 'cancellationPolicy.version': segment.airline.cancellationPolicy?.version,
    }, { $inc: { revision: 1 } }, { session }).exec();
    if (guarded.matchedCount !== 1) throw new ApiException(409, 'PROVIDER_CHANGED', 'The airline changed while the seats were being held; review the new summary');
  }

  /**
   * FLT-22: claim seats only if the cabin still has exactly the counters, price and schedule that were checked.
   * A concurrent claim changes the counters: usually the loser gets a write conflict, is retried by the transaction and then sees the real
   * availability. If its snapshot already shows the new counters, the explicit filter below no longer matches and it returns 409 instead.
   */
  private async claimSeats(segment: SegmentQuote, attemptAt: Date, session: ClientSession): Promise<number> {
    const current: FlightRecord | null = await this.flights.findById(segment.flight._id).session(session).lean<FlightRecord>().exec();
    const cabin: CabinRecord | undefined = current?.cabins.find((candidate: CabinRecord): boolean => candidate.cabinClass === segment.cabin.cabinClass);
    if (current !== null && current.departureAt.getTime() <= attemptAt.getTime()) throw new ApiException(409, 'FLIGHT_NOT_BOOKABLE', 'This flight has departed and can no longer be booked');
    if (!current || cabin === undefined || current.status !== 'Scheduled' || current.eligibilityEpoch !== segment.flight.eligibilityEpoch
      || current.departureAt.getTime() !== segment.flight.departureAt.getTime() || current.arrivalAt.getTime() !== segment.flight.arrivalAt.getTime() || cabin.priceVersion !== segment.cabin.priceVersion) {
      throw new ApiException(409, 'STALE_PREVIEW', 'The flight changed while the seats were being held; review the new summary');
    }
    if (cabin.capacity - cabin.heldSeats - cabin.bookedSeats < segment.seatCount) throw new ApiException(409, 'INSUFFICIENT_SEATS', `Not enough ${cabin.cabinClass} seats left on flight ${current.flightNumber}`);
    const updated: Pick<FlightRecord, 'revision'> | null = await this.flights.findOneAndUpdate(
      { _id: current._id, revision: current.revision, cabins: { $elemMatch: { cabinClass: cabin.cabinClass, heldSeats: cabin.heldSeats, bookedSeats: cabin.bookedSeats, capacity: cabin.capacity } } },
      { $inc: { 'cabins.$[cabin].heldSeats': segment.seatCount, revision: 1 } },
      { arrayFilters: [{ 'cabin.cabinClass': cabin.cabinClass }], session, returnDocument: 'after', projection: { revision: 1 } },
    ).lean<Pick<FlightRecord, 'revision'>>().exec();
    if (!updated) throw new ApiException(409, 'STATE_CONFLICT', 'The flight changed while the seats were being held; retry');
    return updated.revision;
  }
}
