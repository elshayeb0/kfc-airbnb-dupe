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
import type { FlightClock } from './flight-clock';
import { moveSeats } from './flight-inventory';
import type { FlightModificationRecord, ModificationApplicationEvidence } from './flight-modification.records';
import { FlightSeatsService } from './flight-seats.service';
import type { CabinRecord, FlightRecord } from './flight-views';
import { FLIGHT_REFUND_OPERATIONS, FlightRefundOperations } from './settlement-contracts';

function conflict(message: string): never {
  throw new ApiException(409, 'MODIFICATION_NOT_APPLICABLE', message);
}
function leg(flight: FlightRecord): LegShape {
  return { flightId: flight._id.toHexString(), departureAirportCode: flight.departureAirportCode,
    arrivalAirportCode: flight.arrivalAirportCode, departureAt: flight.departureAt, arrivalAt: flight.arrivalAt };
}

/**
 * Internal-only equal-fare settlement foundation. Do not expose to HTTP or invoke
 * in live workflows until notification, historical provider attribution and
 * full payment-aware settlement are integrated. No provider calls or refund writes.
 */
@Injectable()
export class FlightModificationSettlementService {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel('FlightModification') private readonly modifications: Model<FlightModificationRecord>,
    @InjectModel('FlightBooking') private readonly bookings: Model<FlightBookingRecord>,
    @InjectModel('Flight') private readonly flights: Model<FlightRecord>,
    @InjectModel('Airline') private readonly airlines: Model<AirlineRecord>,
    private readonly accounts: AccountsService,
    private readonly seats: FlightSeatsService,
    @Inject(FLIGHT_REFUND_OPERATIONS) private readonly payments: FlightRefundOperations,
  ) {}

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
      // Deliberate internal scope: preserve the existing payment, provider and accepted cancellation policy.
      // Higher/lower fare and cross-provider cases must use the future financial integration.
      if (journal.originalTotalUsdMinor !== journal.replacementTotalUsdMinor ||
          !journal.original.airlineId.equals(journal.replacement.airlineId) ||
          fingerprintOf(journal.originalPolicy) !== fingerprintOf(journal.replacementPolicy)) conflict('This replacement requires the full financial settlement integration');
      const booking: FlightBookingRecord | null = await this.bookings.findById(journal.bookingId).session(session).lean<FlightBookingRecord>().exec();
      if (!booking || !booking.ownerId.equals(journal.ownerId) || booking.status !== 'Confirmed' || booking.revision !== journal.sourceBookingRevision + 1 ||
          booking.invalidation !== null || booking.inventoryReleasedAt !== null || booking.totalUsdMinor !== journal.originalTotalUsdMinor ||
          fingerprintOf(booking.policySnapshot) !== fingerprintOf(journal.originalPolicy) || !booking.reference || !booking.policyAcceptedAt) conflict('Original booking changed');
      const original: StoredSegment | undefined = booking.segments[journal.segmentIndex];
      if (!original || !original.flightId.equals(journal.original.flightId) || original.cabinClass !== journal.original.cabinClass ||
          original.seatCount !== journal.original.seatCount || original.totalUsdMinor !== journal.original.totalUsdMinor ||
          booking.segments.some((segment: StoredSegment): boolean => segment.flightId.equals(journal.replacement.flightId))) conflict('Original segment changed');
      const claim: StoredClaim | undefined = booking.inventoryClaims.find((item: StoredClaim): boolean => item.flightId.equals(original.flightId));
      const membership: StoredMembership | undefined = booking.flightMemberships.find((item: StoredMembership): boolean => item.flightId.equals(original.flightId));
      if (!claim || claim.disposition !== 'Booked' || claim.cabinClass !== original.cabinClass || claim.seatCount !== original.seatCount ||
          !membership || membership.confirmedFromRevision === null || membership.confirmedUntilRevision !== null) conflict('Original inventory evidence changed');
      const paid: SucceededBookingPayment | null = await this.payments.findSucceededBookingPayment({ bookingKind: 'Flight', bookingId: booking._id.toHexString() }, scope);
      if (!paid || paid.payerId !== actor.id || paid.currency !== 'USD' || paid.amountUsdMinor !== booking.totalUsdMinor) conflict('Original verified payment could not be reconciled');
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
      const application: ModificationApplicationEvidence = { appliedAt: now, priorBookingRevision: booking.revision, originalMembership: { ...membership, confirmedUntilRevision: oldRevision }, replacementConfirmedRevision: newRevision };
      const changed = await this.bookings.updateOne({ _id: booking._id, revision: booking.revision, status: 'Confirmed' }, {
        $set: { segments, inventoryClaims: claims, flightMemberships: memberships }, $inc: { revision: 1 },
      }, { session, runValidators: true }).exec();
      if (changed.matchedCount !== 1) conflict('Original booking changed');
      const applied: FlightModificationRecord | null = await this.modifications.findOneAndUpdate({ _id: journal._id, revision: journal.revision, status: 'Held' }, {
        $set: { status: 'Applied', application }, $inc: { revision: 1 },
      }, { session, returnDocument: 'after', runValidators: true }).lean<FlightModificationRecord>().exec();
      if (!applied) conflict('Replacement journal changed');
      return applied;
    });
  }
}
