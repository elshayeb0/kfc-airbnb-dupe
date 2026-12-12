import { PLATFORM_CURRENCY } from '../../platform/money';
import { Inject, Injectable } from '@nestjs/common';
import { ApiException } from '../../platform/http';
import type { Actor } from '../accounts/actor';
import type { PaymentSetup } from '../payments/payment.contracts';
import type { FlightModificationRecord } from './flight-modification.records';
import type { StoredSegment } from './flight-booking.records';
import type { FlightModificationAvailabilityDto, FlightModificationReserveDto, FlightModificationConfirmDto, FlightModificationSegmentDto, FlightModificationViewDto } from './flight-modification.dto';
import { FlightHoldsService } from './flight-holds.service';
import { FlightModificationSettlementService } from './flight-modification-settlement.service';
import { FlightBookingReadsService } from './flight-booking-reads.service';
import type { FlightBookingView } from './flight-booking.presenter';
import { systemFlightClock } from './flight-clock';
import { toTierViews } from './flights.rules';

export const FLIGHT_MODIFICATION_API_ENABLED: unique symbol = Symbol('FLIGHT_MODIFICATION_API_ENABLED');
export const FLIGHT_MODIFICATION_PAYMENT_SUBMISSION: unique symbol = Symbol('FLIGHT_MODIFICATION_PAYMENT_SUBMISSION');
export interface ModificationPaymentSubmission {
  submit(paymentId: string, ownerId: string, correlationId: string): Promise<PaymentSetup>;
}
@Injectable()
export class UnavailableModificationSubmission implements ModificationPaymentSubmission {
  submit(): Promise<PaymentSetup> {
    return Promise.reject(new ApiException(503, 'MODIFICATION_SETTLEMENT_UNAVAILABLE', 'Modification payment submission is unavailable'));
  }
}

function segmentView(segment: StoredSegment): FlightModificationSegmentDto {
  return { flightId: segment.flightId.toHexString(), flightNumber: segment.flightNumber,
    departureAirportCode: segment.departureAirportCode, arrivalAirportCode: segment.arrivalAirportCode,
    departureAt: segment.selectedDepartureAt.toISOString(), arrivalAt: segment.selectedArrivalAt.toISOString(),
    cabinClass: segment.cabinClass, seatCount: segment.seatCount };
}
function view(journal: FlightModificationRecord): FlightModificationViewDto {
  const policy = journal.segmentIndex === 0 ? journal.replacementPolicy : journal.originalPolicy;
  return {
    id: journal._id.toHexString(), bookingId: journal.bookingId.toHexString(), segmentIndex: journal.segmentIndex,
    originalFlightId: journal.original.flightId.toHexString(), replacementFlightId: journal.replacement.flightId.toHexString(),
    original: segmentView(journal.original), replacement: segmentView(journal.replacement),
    originalTotalMinor: journal.originalTotalMinor, replacementTotalMinor: journal.replacementTotalMinor,
    differenceMinor: journal.replacementTotalMinor - journal.originalTotalMinor, currency: PLATFORM_CURRENCY,
    status: journal.status, deadline: journal.deadline.toISOString(), releaseReason: journal.releaseReason,
    quoteFingerprint: journal.quoteFingerprint, replacementCancellationPolicy: { version: policy.version, tiers: toTierViews(policy.tiers) },
    paymentId: journal.paymentAcceptance?.paymentId.toHexString() ?? null, appliedAt: journal.application?.appliedAt.toISOString() ?? null,
  };
}

/** Orchestration only: all money, claims and eligibility come from owning services. */
@Injectable()
export class FlightModificationApiService {
  constructor(
    private readonly holds: FlightHoldsService,
    private readonly settlement: FlightModificationSettlementService,
    private readonly reads: FlightBookingReadsService,
    @Inject(FLIGHT_MODIFICATION_API_ENABLED) private readonly enabled: boolean,
    @Inject(FLIGHT_MODIFICATION_PAYMENT_SUBMISSION) private readonly submission: ModificationPaymentSubmission,
  ) {}
  private requireEnabled(): void {
    if (!this.enabled) throw new ApiException(503, 'MODIFICATION_SETTLEMENT_UNAVAILABLE', 'Flight modification is not enabled for this deployment');
  }
  async availability(actor: Actor, bookingId: string): Promise<FlightModificationAvailabilityDto> {
    const journal = await this.settlement.readActiveOwnModification(actor, bookingId, this.enabled);
    return { enabled: this.enabled, active: journal ? view(journal) : null };
  }
  async reserve(actor: Actor, bookingId: string, input: FlightModificationReserveDto, requestKey: string): Promise<FlightModificationViewDto> {
    this.requireEnabled();
    return view(await this.holds.reserveModification(actor, bookingId, { segmentIndex: input.segmentIndex, replacementFlightId: input.replacementFlightId },
      input.quoteFingerprint, requestKey, systemFlightClock));
  }
  async read(actor: Actor, bookingId: string, modificationId: string): Promise<FlightModificationViewDto> {
    this.requireEnabled();
    return view(await this.settlement.readOwnModification(actor, bookingId, modificationId));
  }
  async confirm(actor: Actor, bookingId: string, input: FlightModificationConfirmDto): Promise<FlightBookingView> {
    this.requireEnabled();
    const journal: FlightModificationRecord = await this.settlement.readOwnModification(actor, bookingId, input.modificationId);
    if (input.confirmed !== true || journal.quoteFingerprint !== input.quoteFingerprint) throw new ApiException(409, 'MODIFICATION_NOT_APPLICABLE', 'Review and confirm the reserved quote');
    if (journal.status !== 'Applied') {
      const delta: number = journal.replacementTotalMinor - journal.originalTotalMinor;
      if (delta > 0) await this.settlement.prepareHigherFare(actor, input.modificationId, input.quoteFingerprint, true, systemFlightClock);
      else if (delta < 0) await this.settlement.applyLowerFare(actor, input.modificationId, input.quoteFingerprint, true, systemFlightClock);
      else await this.settlement.applyEqualFare(actor, input.modificationId, input.quoteFingerprint, true, systemFlightClock);
    }
    // Higher fare returns the unchanged booking until verified payment applies
    // the replacement. The journal resource reports the pending payment identity.
    return this.reads.readOne(actor, bookingId, systemFlightClock.now());
  }
  async payment(actor: Actor, bookingId: string, modificationId: string, correlationId: string): Promise<PaymentSetup> {
    this.requireEnabled();
    const journal = await this.settlement.readOwnModification(actor, bookingId, modificationId);
    if (journal.status !== 'Held' || !journal.paymentAcceptance || systemFlightClock.now() >= journal.deadline) throw new ApiException(409, 'MODIFICATION_NOT_APPLICABLE', 'Accept an active higher-fare modification before payment');
    return this.submission.submit(journal.paymentAcceptance.paymentId.toHexString(), actor.id, correlationId);
  }
}
