import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { ApiException } from '../../platform/http';
import { Actor, assertAirlineScope } from '../accounts/actor';
import type { FlightBookingStatus } from './contracts';
import type { BookingGroup, ProviderBookingStatus } from './flight-booking.dto';
import { BookingPageView, FlightBookingPresenter, FlightBookingView, maskDocumentNumbers, PassengerChargeView, PassengerView, SegmentQuoteView } from './flight-booking.presenter';
import type { FlightBookingRecord, StoredSegment } from './flight-booking.records';
import { csvCell } from './flight-booking.rules';
import { FlightHoldsService } from './flight-holds.service';
import { FlightLifecycleService } from './flight-lifecycle.service';
import { flightPageSize } from './flight-search.rules';
import type { FlightRecord } from './flight-views';
import { textPdf } from './text-pdf';

/** FLT-25: each group maps to the stored lifecycle state after deadlines and completion are reconciled. */
const groupStatuses: Readonly<Record<BookingGroup, readonly FlightBookingStatus[]>> = {
  Upcoming: ['Confirmed'], Past: ['Completed'], Cancelled: ['Cancelled'], PendingPayment: ['PendingPayment'], Expired: ['Expired'],
};
/** FLT-29: airlines see bookings that were confirmed (Completed trips were Confirmed) and cancelled ones, never holds. */
const providerStatuses: Readonly<Record<ProviderBookingStatus, readonly FlightBookingStatus[]>> = { Confirmed: ['Confirmed', 'Completed'], Cancelled: ['Cancelled'] };

function money(usdMinor: number): string {
  return `USD ${Math.floor(usdMinor / 100)}.${String(usdMinor % 100).padStart(2, '0')}`;
}

/** FLT-23: ticket text from captured passenger and price facts plus the current operational schedule. */
function ticketLines(view: FlightBookingView): string[] {
  return [
    'E-TICKET', `Booking reference: ${view.summary.reference ?? ''}`, `Status: ${view.summary.status}`, `Booked by: ${view.summary.owner.name}`, '',
    ...view.segments.flatMap((segment: SegmentQuoteView, index: number): string[] => [
      `${view.segments.length === 2 ? (index === 0 ? 'Outbound' : 'Return') : 'Flight'}: ${segment.flight.airline.name} ${segment.flight.flightNumber} (${segment.cabinClass})`,
      `  From ${segment.flight.departureAirport.name} (${segment.flight.departureAirport.id}) ${segment.flight.departureLocal.date} ${segment.flight.departureLocal.time} ${segment.flight.departureLocal.utcOffset}`,
      `  To ${segment.flight.arrivalAirport.name} (${segment.flight.arrivalAirport.id}) ${segment.flight.arrivalLocal.date} ${segment.flight.arrivalLocal.time} ${segment.flight.arrivalLocal.utcOffset}`,
      `  Duration ${Math.floor(segment.flight.durationMinutes / 60)}h ${segment.flight.durationMinutes % 60}m`, '',
    ]),
    'Passengers:',
    ...view.passengers.map((passenger: PassengerView, index: number): string => {
      const charge: PassengerChargeView | undefined = view.segments[0]?.charges.find((candidate: PassengerChargeView): boolean => candidate.passengerIndex === index);
      return `  ${passenger.fullName} - ${charge?.category ?? ''} - extra bags: ${passenger.extraBags}`;
    }),
    '', `Total paid: ${money(view.summary.totalUsdMinor)}`,
  ];
}

@Injectable()
export class FlightBookingReadsService {
  constructor(
    @InjectModel('Flight') private readonly flights: Model<FlightRecord>,
    @InjectModel('FlightBooking') private readonly bookings: Model<FlightBookingRecord>,
    private readonly holds: FlightHoldsService,
    private readonly lifecycle: FlightLifecycleService,
    private readonly presenter: FlightBookingPresenter,
  ) {}

  /** FLT-25: the owner's bookings, one group or all, newest first, page of 10; deadlines and completion are reconciled first. */
  async listOwn(actor: Actor, group: BookingGroup | null, page: number, now: Date): Promise<BookingPageView> {
    const ownerId: Types.ObjectId = new Types.ObjectId(actor.id);
    await this.holds.expireOverdueHolds({ ownerId }, now);
    await this.lifecycle.completeFinishedBookings({ ownerId }, now);
    const filter: Record<string, unknown> = group === null ? { ownerId } : { ownerId, status: { $in: groupStatuses[group] } };
    return this.page(filter, page, now, (booking: FlightBookingRecord, pageNow: Date): Promise<FlightBookingView> => this.presenter.view(booking, pageNow));
  }


  /** FLT-25: full details for the owner, an administrator or the moderator of an airline on the booking; others get 404. */
  async readOne(actor: Actor, bookingId: string, now: Date): Promise<FlightBookingView> {
    const booking: FlightBookingRecord = await this.reconciled(bookingId, now);

    // Authorize before presentation, which may perform a Payments refund lookup.
    if (booking.ownerId.toHexString() === actor.id) return this.presenter.view(booking, now);

    const administrator: boolean = actor.role === 'Administrator' && actor.status === 'Active' && !actor.mustChangePassword;
    const airlineModerator: boolean = booking.segments.some((segment: StoredSegment): boolean => actor.role === 'AirlineModerator' && actor.status === 'Active'
      && actor.moderatorAssignment?.kind === 'Airline' && actor.moderatorAssignment.providerId === segment.airlineId.toHexString());

    if (!administrator && !airlineModerator) throw new ApiException(404, 'NOT_FOUND', 'Flight booking not found');

    if (administrator) return maskDocumentNumbers(await this.presenter.view(booking, now));

    // Airline moderators receive redacted refunds without a Payments lookup.
    return this.presenter.viewForAirlineModerator(booking, now);
  }


  /** FLT-23: the owner's PDF e-ticket, available once the booking is Confirmed (or Completed). */
  async eTicket(actor: Actor, bookingId: string, now: Date): Promise<Buffer> {
    const booking: FlightBookingRecord = await this.reconciled(bookingId, now);
    if (booking.ownerId.toHexString() !== actor.id) throw new ApiException(404, 'NOT_FOUND', 'Flight booking not found');
    if (booking.status !== 'Confirmed' && booking.status !== 'Completed') throw new ApiException(409, 'TICKET_NOT_AVAILABLE', 'An e-ticket is available only for a confirmed booking');
    return textPdf(ticketLines(await this.presenter.view(booking, now)));
  }

  /** FLT-29: the assigned moderator's bookings on one flight; passport numbers are masked. */
  async providerBookings(actor: Actor, flightId: string, status: ProviderBookingStatus | null, page: number, now: Date): Promise<BookingPageView> {
    const flight: FlightRecord = await this.ownedFlight(actor, flightId);
    const statuses: readonly FlightBookingStatus[] = status === null ? [...providerStatuses.Confirmed, ...providerStatuses.Cancelled] : providerStatuses[status];
    return this.page({ 'segments.flightId': flight._id, status: { $in: statuses } }, page, now, (booking: FlightBookingRecord, pageNow: Date): Promise<FlightBookingView> => this.presenter.viewForAirlineModerator(booking, pageNow));
  }

  /** FLT-29: passenger list CSV for one flight; every cell is quoted and formula characters are neutralised. No document numbers. */
  async passengerCsv(actor: Actor, flightId: string): Promise<string> {
    const flight: FlightRecord = await this.ownedFlight(actor, flightId);
    const bookings: FlightBookingRecord[] = await this.bookings.find({ 'segments.flightId': flight._id, status: { $in: ['Confirmed', 'Completed', 'Cancelled'] } }).sort({ createdAt: 1, _id: 1 }).lean<FlightBookingRecord[]>().exec();
    const rows: string[][] = [['Reference', 'Status', 'Cabin', 'Passenger', 'Type', 'Seat', 'Extra bags']];
    for (const booking of bookings) {
      const segment: StoredSegment | undefined = booking.segments.find((candidate: StoredSegment): boolean => candidate.flightId.equals(flight._id));
      if (segment === undefined) continue;
      for (const charge of segment.passengerCharges) {
        const passenger = booking.passengers.find((candidate): boolean => candidate.passengerId.equals(charge.passengerId));
        rows.push([booking.reference ?? '', booking.status, segment.cabinClass, passenger?.fullName ?? '', charge.category, charge.occupiesSeat ? 'Yes' : 'No', String(charge.extraBagWeightsKg.length)]);
      }
    }
    return `${rows.map((row: string[]): string => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
  }

  private async page(filter: Record<string, unknown>, page: number, now: Date, present: (booking: FlightBookingRecord, at: Date) => Promise<FlightBookingView>): Promise<BookingPageView> {
    const total: number = await this.bookings.countDocuments(filter).exec();
    const records: FlightBookingRecord[] = await this.bookings.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * flightPageSize).limit(flightPageSize).lean<FlightBookingRecord[]>().exec();
    const items: FlightBookingView[] = [];
    for (const record of records) items.push(await present(record, now));
    return { items, page, pageSize: flightPageSize, total };
  }

  private async reconciled(bookingId: string, now: Date): Promise<FlightBookingRecord> {
    if (!Types.ObjectId.isValid(bookingId)) throw new ApiException(404, 'NOT_FOUND', 'Flight booking not found');
    const id: Types.ObjectId = new Types.ObjectId(bookingId);
    if (!await this.bookings.exists({ _id: id })) throw new ApiException(404, 'NOT_FOUND', 'Flight booking not found');
    await this.holds.expireOverdueHolds({ bookingId: id }, now);
    await this.lifecycle.completeFinishedBookings({ bookingId: id }, now);
    const booking: FlightBookingRecord | null = await this.bookings.findById(id).lean<FlightBookingRecord>().exec();
    if (!booking) throw new ApiException(404, 'NOT_FOUND', 'Flight booking not found');
    return booking;
  }

  private async ownedFlight(actor: Actor, flightId: string): Promise<FlightRecord> {
    if (!Types.ObjectId.isValid(flightId)) throw new ApiException(404, 'NOT_FOUND', 'Flight not found');
    const flight: FlightRecord | null = await this.flights.findById(flightId).lean<FlightRecord>().exec();
    if (!flight) throw new ApiException(404, 'NOT_FOUND', 'Flight not found');
    assertAirlineScope(actor, flight.airlineId.toHexString());
    return flight;
  }
}
