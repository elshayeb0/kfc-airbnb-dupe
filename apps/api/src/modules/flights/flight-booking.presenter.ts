import { Inject, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { AccountsService } from '../accounts/accounts.service';
import type { PublicAuthorSummary } from '../accounts/contracts';
import type { AirportFacts } from '../reference/contracts';
import { ReferenceService } from '../reference/reference.service';
import { AirlineRecord, AirlineView, AirlinesService } from './airlines.service';
import type { FlightBookingStatus, FlightCabinClass } from './contracts';
import type { PassengerCategory } from './flight-booking.rules';
import { FlightBookingRecord, StoredPassenger, StoredPassengerCharge, StoredSegment } from './flight-booking.records';
import { CabinRecord, FlightRecord, FlightView, toFlightView } from './flight-views';
import type { BookingRefundSummary, RefundStatusRead } from '../payments/payment.contracts';
import { FLIGHT_REFUND_OPERATIONS, FlightRefundOperations } from './settlement-contracts';

export interface PassengerChargeView {
  readonly passengerIndex: number; readonly category: PassengerCategory; readonly seatCount: number;
  readonly fareUsdMinor: number; readonly baggageUsdMinor: number; readonly totalUsdMinor: number;
}
export interface SegmentBaggagePolicyView { readonly version: number; readonly extraBagUnitPriceUsdMinor: number; readonly maxExtraBagCount: number }
export interface SegmentQuoteView {
  readonly flight: FlightView; readonly cabinClass: FlightCabinClass; readonly charges: readonly PassengerChargeView[];
  readonly seatCount: number; readonly totalUsdMinor: number; readonly baggagePolicy: SegmentBaggagePolicyView;
}
/** FLT-28: a traveler's chosen seat on one segment of the booking. */
export interface PassengerSeatView { readonly segmentIndex: number; readonly seatNumber: string }
export interface PassengerView {
  readonly fullName: string; readonly birthDate: string; readonly documentNumber: string; readonly extraBags: number; readonly bagWeightKg: number;
  readonly seats: readonly PassengerSeatView[];
}
interface StoredSeat { readonly flightId: Types.ObjectId; readonly passengerId: Types.ObjectId; readonly seatCode: string }
export interface BookingSummaryView {
  readonly id: string; readonly kind: 'Flight'; readonly reference: string | null; readonly owner: { readonly id: string | null; readonly name: string };
  readonly providerName: string; readonly travelStartDate: string; readonly travelEndDate: string;
  readonly totalUsdMinor: number; readonly currency: 'USD'; readonly status: FlightBookingStatus;
  readonly holdExpiresAt: string | null; readonly invalidationReason: string | null; readonly refund: RefundView | null;
  readonly refundSummary?: Omit<BookingRefundSummary, 'updatedAt'> & { readonly updatedAt: string };
}
/** PAY-03: the catalog `Refund` shape on a booking; status comes from Payments' verified provider state. */
export interface RefundView {
  readonly id: string; readonly bookingKind: 'Flight'; readonly bookingId: string; readonly amountUsdMinor: number; readonly currency: 'USD';
  readonly status: 'Pending' | 'Refunded' | 'Failed'; readonly updatedAt: string;
}
export type FlightBookingSummaryRecord = Pick<FlightBookingRecord,
  '_id' | 'ownerId' | 'reference' | 'status' | 'totalUsdMinor' | 'holdExpiresAt' | 'invalidation' | 'cancellation'>;
export interface FlightBookingView {
  readonly summary: BookingSummaryView; readonly segments: readonly SegmentQuoteView[]; readonly passengers: readonly PassengerView[];
  readonly policyAcceptedAt: string | null; readonly cancellation: { readonly cause: 'User' | 'Provider'; readonly refundUsdMinor: number | null; readonly occurredAt: string } | null;
}
export interface BookingPageView { readonly items: readonly FlightBookingView[]; readonly page: number; readonly pageSize: number; readonly total: number }

function chargeView(charge: StoredPassengerCharge, passengerIndex: number): PassengerChargeView {
  return {
    passengerIndex, category: charge.category, seatCount: charge.occupiesSeat ? 1 : 0, fareUsdMinor: charge.fareUsdMinor,
    baggageUsdMinor: charge.extraBaggageUsdMinor, totalUsdMinor: charge.fareUsdMinor + charge.extraBaggageUsdMinor,
  };
}

/** Passenger extra bags were captured identically on every segment, so the first segment describes them. */
function passengerView(passenger: StoredPassenger, firstSegment: StoredSegment, seats: readonly PassengerSeatView[]): PassengerView {
  const charge: StoredPassengerCharge | undefined = firstSegment.passengerCharges.find((candidate: StoredPassengerCharge): boolean => candidate.passengerId.equals(passenger.passengerId));
  if (charge === undefined) throw new Error(`Passenger ${passenger.passengerId.toHexString()} has no captured charge`);
  return { fullName: passenger.fullName, birthDate: passenger.dateOfBirth, documentNumber: passenger.passportOrIdNumber, extraBags: charge.extraBagWeightsKg.length, bagWeightKg: charge.extraBagWeightsKg[0] ?? 0, seats };
}

/** FLT-29: airline staff see only the last four characters of passport or ID numbers. */
export function maskDocumentNumbers(view: FlightBookingView): FlightBookingView {
  return { ...view, passengers: view.passengers.map((passenger: PassengerView): PassengerView => ({ ...passenger, documentNumber: `****${passenger.documentNumber.slice(-4)}` })) };
}

/** FLT-21/25: builds the booking contract from captured prices plus the flight's current operational schedule. */
@Injectable()
export class FlightBookingPresenter {
  constructor(
    private readonly airlineViews: AirlinesService,
    @InjectModel('Flight') private readonly flights: Model<FlightRecord>,
    @InjectModel('Airline') private readonly airlines: Model<AirlineRecord>,
    private readonly reference: ReferenceService,
    private readonly accounts: AccountsService,
    @Inject(FLIGHT_REFUND_OPERATIONS) private readonly refunds: FlightRefundOperations,
    @InjectModel('FlightSeatAssignment') private readonly seatAssignments: Model<StoredSeat>,
  ) {}

  async view(booking: FlightBookingRecord, now: Date): Promise<FlightBookingView> {
    return this.render(booking, now, 'Visible');
  }

  /** FLT-25/29: airline moderators cannot retrieve refund details. */
  async viewForAirlineModerator(booking: FlightBookingRecord, now: Date): Promise<FlightBookingView> {
    return maskDocumentNumbers(await this.render(booking, now, 'Hidden'));
  }

  private async render(booking: FlightBookingRecord, now: Date, refundVisibility: 'Visible' | 'Hidden'): Promise<FlightBookingView> {
    const [first] = booking.segments;
    if (first === undefined) throw new Error(`Flight booking ${booking._id.toHexString()} has no segments`);
    const segments: SegmentQuoteView[] = [];
    for (const segment of booking.segments) segments.push(await this.segmentView(segment, now));
    const [owner]: readonly PublicAuthorSummary[] = await this.accounts.readPublicAuthors([booking.ownerId.toHexString()]);
    if (owner === undefined) throw new Error(`Owner of flight booking ${booking._id.toHexString()} is missing`);
    const firstFlight: FlightView = (segments[0] as SegmentQuoteView).flight;
    const lastFlight: FlightView = (segments[segments.length - 1] as SegmentQuoteView).flight;
    return {
      summary: await this.summary(booking, owner, firstFlight.airline.name, firstFlight.departureLocal.date, lastFlight.arrivalLocal.date, refundVisibility),
      segments,
      passengers: await this.passengersWithSeats(booking, first),
      policyAcceptedAt: booking.policyAcceptedAt?.toISOString() ?? null,
      cancellation: booking.cancellation ? { cause: booking.cancellation.cause, refundUsdMinor: refundVisibility === 'Visible' ? booking.cancellation.refundUsdMinor : null, occurredAt: booking.cancellation.occurredAt.toISOString() } : null,
    };
  }

  /** FLT-28: each traveler's chosen seats, ordered by segment. */
  private async passengersWithSeats(booking: FlightBookingRecord, first: StoredSegment): Promise<PassengerView[]> {
    const stored: StoredSeat[] = await this.seatAssignments.find({ bookingId: booking._id }, { flightId: 1, passengerId: 1, seatCode: 1 }).lean<StoredSeat[]>().exec();
    return booking.passengers.map((passenger: StoredPassenger): PassengerView => {
      const seats: PassengerSeatView[] = booking.segments.flatMap((segment: StoredSegment, segmentIndex: number): PassengerSeatView[] => stored
        .filter((seat: StoredSeat): boolean => seat.flightId.equals(segment.flightId) && seat.passengerId.equals(passenger.passengerId))
        .map((seat: StoredSeat): PassengerSeatView => ({ segmentIndex, seatNumber: seat.seatCode })));
      return passengerView(passenger, first, seats);
    });
  }

  /** FLT-25/ACC-17: use one summary projection for booking details and the admin list. */
  async summary(
    booking: FlightBookingSummaryRecord, owner: PublicAuthorSummary, providerName: string,
    travelStartDate: string, travelEndDate: string, refundVisibility: 'Visible' | 'Hidden',
  ): Promise<BookingSummaryView> {
    const refundSummary: BookingRefundSummary | null = refundVisibility === 'Visible' && this.refunds.readBookingRefundSummary
      ? await this.refunds.readBookingRefundSummary({ actorId: booking.ownerId.toHexString(), bookingKind: 'Flight', bookingId: booking._id.toHexString() }) : null;
    return {
      id: booking._id.toHexString(), kind: 'Flight', reference: booking.reference ?? null,
      owner: { id: owner.publicProfileVisible ? owner.accountId : null, name: owner.displayName },
      providerName, travelStartDate, travelEndDate,
      totalUsdMinor: booking.totalUsdMinor, currency: 'USD', status: booking.status,
      holdExpiresAt: booking.status === 'PendingPayment' ? booking.holdExpiresAt.toISOString() : null,
      invalidationReason: booking.invalidation?.reason ?? null, refund: refundVisibility === 'Visible' ? await this.refundOf(booking) : null,
      ...(refundSummary ? { refundSummary: { ...refundSummary, updatedAt: refundSummary.updatedAt.toISOString() } } : {}),
    };
  }

  /**
   * PAY-03/FLT-25: show cancellation and compensation refunds only after Flights authorizes the viewer.
   */
  private async refundOf(booking: FlightBookingSummaryRecord): Promise<RefundView | null> {
    if (!(booking.cancellation?.refundUsdMinor || booking.invalidation || booking.status === 'Expired')) return null;
    const refund: RefundStatusRead | null = await this.refunds.readRefund({ actorId: booking.ownerId.toHexString(), bookingKind: 'Flight', bookingId: booking._id.toHexString() });
    return refund === null ? null : { ...refund, bookingKind: 'Flight', updatedAt: refund.updatedAt.toISOString() };
  }

  /** Captured charges with the current flight; the flight shows only the booked cabin. Availability is not relevant to a booking. */
  private async segmentView(segment: StoredSegment, now: Date): Promise<SegmentQuoteView> {
    const flight: FlightRecord | null = await this.flights.findById(segment.flightId).lean<FlightRecord>().exec();
    const airline: AirlineRecord | null = await this.airlines.findById(segment.airlineId).lean<AirlineRecord>().exec();
    if (!flight || !airline) throw new Error(`Booked flight ${segment.flightId.toHexString()} or its airline is missing`);
    const airlineView: AirlineView = await this.airlineViews.view(airline);
    const departure: AirportFacts = await this.reference.airportFacts(flight.departureAirportCode, null);
    const arrival: AirportFacts = await this.reference.airportFacts(flight.arrivalAirportCode, null);
    const cabins: CabinRecord[] = flight.cabins.filter((cabin: CabinRecord): boolean => cabin.cabinClass === segment.cabinClass);
    return {
      flight: toFlightView(flight, cabins, airlineView, departure, arrival, new Map<string, number>(), now), cabinClass: segment.cabinClass,
      charges: segment.passengerCharges.map(chargeView), seatCount: segment.seatCount, totalUsdMinor: segment.totalUsdMinor,
      baggagePolicy: { version: segment.baggagePolicy.version, extraBagUnitPriceUsdMinor: segment.baggagePolicy.extraBagUnitPriceUsdMinor, maxExtraBagCount: segment.baggagePolicy.maxExtraBagCount },
    };
  }
}
