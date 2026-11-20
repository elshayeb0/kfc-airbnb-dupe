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
import { FlightBookingPresenter, FlightBookingView, SegmentQuoteView } from './flight-booking.presenter';
import type { FlightClock } from './flight-clock';
import { FlightBookingRecord, releaseHeldClaims, StoredClaim, StoredMembership, StoredSegment } from './flight-booking.records';
import { assertPassengerMix, assertSelectionShape, assertRoundTripShape, fingerprintOf, passengerCategory, PassengerCategory, passengerCharge, PassengerChargeQuote, SegmentBaggageTerms } from './flight-booking.rules';
import { moveSeats, readOverdueHeldSeats } from './flight-inventory';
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
    const revisions: Map<string, number> = new Map<string, number>();
    for (const claim of booking.inventoryClaims.filter((candidate: StoredClaim): boolean => candidate.disposition === 'Held')) {
      revisions.set(claim.flightId.toHexString(), await moveSeats(this.flights, { flightId: claim.flightId, cabinClass: claim.cabinClass, heldDelta: -claim.seatCount, bookedDelta: 0 }, session));
    }
    const released = releaseHeldClaims(booking, revisions, now);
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
    await this.accounts.guardBookingEligibility(ownerId.toHexString(), accountEpoch, scope);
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
