import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import { ApiException } from '../../platform/http';
import type { Actor } from '../accounts/actor';
import type { FlightCabinClass } from './contracts';
import type { FlightBookingRecord, StoredPassenger, StoredPassengerCharge, StoredSegment } from './flight-booking.records';
import { FlightBookingPresenter, FlightBookingView } from './flight-booking.presenter';
import { FlightRequestKeys, flightRequestFingerprint } from './flight-request-keys';
import { isSeatInLayout, isSeatSelectionOpen, SeatLayout } from './flight-seat.rules';
import type { CabinRecord, FlightRecord } from './flight-views';

/** FLT-28: the traveler and seat a request asks for; indexes refer to the booking's segments and passengers. */
export interface SeatChoice {
  readonly segmentIndex: number;
  readonly passengerIndex: number;
  readonly seatNumber: string;
}

/** FLT-28: a stored seat assignment. */
export interface SeatAssignmentRecord {
  readonly _id: Types.ObjectId; readonly flightId: Types.ObjectId; readonly cabinClass: FlightCabinClass; readonly seatCode: string;
  readonly bookingId: Types.ObjectId; readonly passengerId: Types.ObjectId; readonly ownerId: Types.ObjectId;
}

function isSeatCollision(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000
    && 'keyPattern' in error && typeof error.keyPattern === 'object' && error.keyPattern !== null && 'seatCode' in error.keyPattern;
}

/**
 * FLT-28 seat choice (bonus). The booking owner picks or changes one seat per traveler per segment of a
 * Confirmed booking, free of charge, until the cut-off before the flight's current departure. Uniqueness is enforced by
 * the seat-assignment indexes inside one transaction, so of two concurrent picks of one seat exactly one commits.
 */
@Injectable()
export class FlightSeatsService {
  constructor(
    @InjectModel('FlightBooking') private readonly bookings: Model<FlightBookingRecord>,
    @InjectModel('Flight') private readonly flights: Model<FlightRecord>,
    @InjectModel('FlightSeatAssignment') private readonly seats: Model<SeatAssignmentRecord>,
    private readonly requestKeys: FlightRequestKeys,
    private readonly presenter: FlightBookingPresenter,
  ) {}

  /** FLT-28: choose or change a seat; the same Idempotency-Key and input replay the current booking, other input is 409. */
  async chooseSeat(actor: Actor, bookingId: string, choice: SeatChoice, requestKey: string, now: Date): Promise<FlightBookingView> {
    if (actor.role !== 'RegisteredUser' || actor.status !== 'Active' || actor.mustChangePassword) throw new ApiException(403, 'ROLE_FORBIDDEN', 'Only active registered travelers can choose seats');
    if (!Types.ObjectId.isValid(bookingId)) throw new ApiException(404, 'NOT_FOUND', 'Flight booking not found');
    const owned: FlightBookingRecord | null = await this.bookings.findOne({ _id: new Types.ObjectId(bookingId), ownerId: new Types.ObjectId(actor.id) }).lean<FlightBookingRecord>().exec();
    if (!owned) throw new ApiException(404, 'NOT_FOUND', 'Flight booking not found');
    const fingerprint: string = flightRequestFingerprint('ChooseSeat', { bookingId: owned._id.toHexString(), segmentIndex: choice.segmentIndex, passengerIndex: choice.passengerIndex, seatNumber: choice.seatNumber });
    try {
      return await this.requestKeys.run(
        { actorId: actor.id, operation: 'ChooseSeat', requestKey, requestFingerprint: fingerprint },
        async (session: ClientSession): Promise<Types.ObjectId> => { await this.assign(owned._id, choice, now, session); return owned._id; },
        async (resultId: Types.ObjectId): Promise<FlightBookingView> => this.presenter.view(await this.load(resultId), now),
      );
    } catch (error: unknown) {
      if (isSeatCollision(error)) throw new ApiException(409, 'SEAT_TAKEN', 'This seat was just taken; choose another seat');
      throw error;
    }
  }

  /** FLT-28: releases the booking's seats on the given flights (a cancelled booking's legs still to fly), in the caller's transaction. */
  async releaseForBooking(bookingId: Types.ObjectId, flightIds: readonly Types.ObjectId[], session: ClientSession): Promise<void> {
    if (flightIds.length === 0) return;
    await this.seats.deleteMany({ bookingId, flightId: { $in: [...flightIds] } }).session(session).exec();
  }

  /** FLT-28: releases every seat on a cancelled flight, in the caller's transaction. */
  async releaseForFlight(flightId: Types.ObjectId, session: ClientSession): Promise<void> {
    await this.seats.deleteMany({ flightId }).session(session).exec();
  }

  /** FLT-28: a new layout must keep every seat already assigned in that cabin. */
  async assertLayoutKeepsAssignments(flightId: Types.ObjectId, cabinClass: FlightCabinClass, layout: SeatLayout): Promise<void> {
    const assigned: Pick<SeatAssignmentRecord, 'seatCode'>[] = await this.seats.find({ flightId, cabinClass }, { seatCode: 1 }).lean<Pick<SeatAssignmentRecord, 'seatCode'>[]>().exec();
    if (assigned.some((seat: Pick<SeatAssignmentRecord, 'seatCode'>): boolean => !isSeatInLayout(seat.seatCode, layout))) {
      throw new ApiException(409, 'SEAT_LAYOUT_CONFLICT', 'The new seat layout would remove seats that travelers have already chosen');
    }
  }

  /** The checks and the write run in one transaction, against the booking and flight as stored in it. */
  private async assign(bookingId: Types.ObjectId, choice: SeatChoice, now: Date, session: ClientSession): Promise<void> {
    const booking: FlightBookingRecord | null = await this.bookings.findById(bookingId).session(session).lean<FlightBookingRecord>().exec();
    if (!booking) throw new ApiException(404, 'NOT_FOUND', 'Flight booking not found');
    if (booking.status !== 'Confirmed') throw new ApiException(409, 'BOOKING_NOT_CONFIRMED', 'Seats can be chosen only for a Confirmed booking');
    const segment: StoredSegment | undefined = booking.segments[choice.segmentIndex];
    const passenger: StoredPassenger | undefined = booking.passengers[choice.passengerIndex];
    if (!segment || !passenger) throw new ApiException(400, 'INVALID_SEAT_TARGET', 'segmentIndex or passengerIndex does not match this booking');
    const charge: StoredPassengerCharge | undefined = segment.passengerCharges.find((candidate: StoredPassengerCharge): boolean => candidate.passengerId.equals(passenger.passengerId));
    if (!charge?.occupiesSeat) throw new ApiException(409, 'SEAT_NOT_APPLICABLE', 'This traveler does not occupy a seat');
    const flight: FlightRecord | null = await this.flights.findById(segment.flightId).session(session).lean<FlightRecord>().exec();
    if (!flight || flight.status !== 'Scheduled' || !isSeatSelectionOpen(flight.departureAt, now)) throw new ApiException(409, 'SEAT_SELECTION_CLOSED', 'Seat choice closes one hour before departure');
    const cabin: CabinRecord | undefined = flight.cabins.find((candidate: CabinRecord): boolean => candidate.cabinClass === segment.cabinClass);
    if (!cabin?.seatLayout) throw new ApiException(409, 'SEAT_MAP_UNAVAILABLE', 'This cabin does not offer seat choice yet');
    if (!isSeatInLayout(choice.seatNumber, cabin.seatLayout)) throw new ApiException(400, 'INVALID_SEAT', `Seat ${choice.seatNumber} does not exist in this cabin`);

    // Parent writes coordinate first-time choices with cancellation, schedule changes and cabin layout edits.
    const flightGuard: { readonly matchedCount: number } = await this.flights.updateOne(
      { _id: flight._id, revision: flight.revision, status: 'Scheduled' }, { $inc: { revision: 1 } }, { session, timestamps: false },
    ).exec();
    if (flightGuard.matchedCount !== 1) throw new ApiException(409, 'STATE_CONFLICT', 'The flight changed while choosing a seat; reload and retry');
    const bookingGuard: { readonly matchedCount: number } = await this.bookings.updateOne(
      { _id: booking._id, revision: booking.revision, status: 'Confirmed' }, { $inc: { revision: 1 } }, { session, timestamps: false },
    ).exec();
    if (bookingGuard.matchedCount !== 1) throw new ApiException(409, 'STATE_CONFLICT', 'The booking changed while choosing a seat; reload and retry');

    const current: SeatAssignmentRecord | null = await this.seats.findOne({ bookingId, flightId: segment.flightId, passengerId: passenger.passengerId }).session(session).lean<SeatAssignmentRecord>().exec();
    if (current?.seatCode === choice.seatNumber) return;
    const taken: SeatAssignmentRecord | null = await this.seats.findOne({ flightId: segment.flightId, cabinClass: segment.cabinClass, seatCode: choice.seatNumber }).session(session).lean<SeatAssignmentRecord>().exec();
    if (taken) throw new ApiException(409, 'SEAT_TAKEN', 'This seat is already taken; choose another seat');
    if (current) await this.seats.deleteOne({ _id: current._id }).session(session).exec();
    await this.seats.create([{
      flightId: segment.flightId, cabinClass: segment.cabinClass, seatCode: choice.seatNumber, bookingId, passengerId: passenger.passengerId, ownerId: booking.ownerId,
    }], { session });
  }

  private async load(bookingId: Types.ObjectId): Promise<FlightBookingRecord> {
    const booking: FlightBookingRecord | null = await this.bookings.findById(bookingId).lean<FlightBookingRecord>().exec();
    if (!booking) throw new ApiException(404, 'NOT_FOUND', 'Flight booking not found');
    return booking;
  }
}
