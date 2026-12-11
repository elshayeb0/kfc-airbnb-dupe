import { Inject, Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import { runDatabaseTransaction, TransactionScope, transactionSession } from '../../database/transaction';
import { ApiException } from '../../platform/http';
import { Actor, assertAirlineScope } from '../accounts/actor';
import type { AirportFacts } from '../reference/contracts';
import { ReferenceService } from '../reference/reference.service';
import { AirlineRecord, AirlinesService } from './airlines.service';
import { CabinInputDto, CabinPatchDto, FlightCreateDto, FlightPatchDto } from './flight-catalog.dto';
import { assertCabinValues, isCabinClass, normalizeFlightNumber } from './flight-catalog.rules';
import type { FlightBookingRecord, StoredSegment } from './flight-booking.records';
import type { FlightClock } from './flight-clock';
import { FlightHoldsService } from './flight-holds.service';
import { FlightRequestKeys, flightRequestFingerprint } from './flight-request-keys';
import { assertSeatLayout, layoutSeatCount, SeatLayout } from './flight-seat.rules';
import { FlightSeatsService } from './flight-seats.service';
import { readOverdueHeldSeats } from './flight-inventory';
import { airportOrBadRequest, CabinRecord, FlightRecord, FlightView, OverdueHeldSeats, toFlightView } from './flight-views';
import { assertScheduleCompatible, OtherLegTimes } from './flight-schedule.rules';
import { resolveLocalFlightTime, utcToLocalFlightTime } from './flights.time';
import { FLIGHT_NOTIFICATION_WRITER, FlightNotificationWriter } from './settlement-contracts';

/** FLT-30: only Scheduled flights that have not yet departed can be edited. */
function assertEditable(flight: FlightRecord): void {
  if (flight.status !== 'Scheduled' || flight.departureAt.getTime() <= Date.now()) throw new ApiException(409, 'FLIGHT_NOT_EDITABLE', 'Only Scheduled flights that have not departed can be edited');
}

@Injectable()
export class FlightsService {
  constructor(
    private readonly airlineViews: AirlinesService,
    @InjectConnection() private readonly connection: Connection,
    @InjectModel('Flight') private readonly flights: Model<FlightRecord>,
    @InjectModel('Airline') private readonly airlines: Model<AirlineRecord>,
    @InjectModel('FlightBooking') private readonly bookings: Model<FlightBookingRecord>,
    private readonly reference: ReferenceService,
    private readonly holds: FlightHoldsService,
    private readonly requestKeys: FlightRequestKeys,
    private readonly seats: FlightSeatsService,
    @Inject(FLIGHT_NOTIFICATION_WRITER) private readonly notifications: FlightNotificationWriter,
  ) {}

  /**
   * FLT-03: the assigned airline moderator schedules a flight; local airport times are stored as UTC. The future-departure
   * rule is checked by the creating attempt, so a repeated request with the same key replays the created flight even after
   * its departure, through current authorization.
   */
  async createFlight(actor: Actor, input: FlightCreateDto, requestKey: string, clock: FlightClock): Promise<FlightView> {
    const airline: AirlineRecord = await this.loadModeratedAirline(actor);
    if (airline.status !== 'Active') throw new ApiException(409, 'PROVIDER_DEACTIVATED', 'A deactivated airline cannot schedule new flights');
    const flightNumber: string = normalizeFlightNumber(input.flightNumber);
    const departureCode: string = input.departureAirportCode.trim();
    const arrivalCode: string = input.arrivalAirportCode.trim();
    if (departureCode === arrivalCode) throw new ApiException(400, 'SAME_AIRPORTS', 'Departure and arrival airports must differ');
    const departure: AirportFacts = await airportOrBadRequest(this.reference, departureCode);
    const arrival: AirportFacts = await airportOrBadRequest(this.reference, arrivalCode);
    const departureAt: Date = resolveLocalFlightTime({ date: input.departureLocal.date, time: input.departureLocal.time, utcOffset: input.departureLocal.utcOffset ?? null }, departure.timeZone).instant;
    const arrivalAt: Date = resolveLocalFlightTime({ date: input.arrivalLocal.date, time: input.arrivalLocal.time, utcOffset: input.arrivalLocal.utcOffset ?? null }, arrival.timeZone).instant;
    if (arrivalAt.getTime() <= departureAt.getTime()) throw new ApiException(400, 'ARRIVAL_NOT_AFTER_DEPARTURE', 'Arrival must be after departure, compared in UTC');
    const departureLocalDate: string = input.departureLocal.date;
    const canonical = { flightNumber, departureAirportCode: departureCode, arrivalAirportCode: arrivalCode, departureAt: departureAt.toISOString(), arrivalAt: arrivalAt.toISOString() };
    return this.requestKeys.run(
      { actorId: actor.id, operation: 'CreateFlight', requestKey, requestFingerprint: flightRequestFingerprint('CreateFlight', canonical) },
      async (session: ClientSession): Promise<Types.ObjectId> => {
        if (departureAt.getTime() <= clock.now().getTime()) throw new ApiException(400, 'DEPARTURE_IN_PAST', 'Departure must be in the future');
        if (await this.flights.exists({ airlineId: airline._id, flightNumber, departureLocalDate }).session(session)) throw new ApiException(409, 'DUPLICATE_FLIGHT', `Flight ${flightNumber} already exists for ${departureLocalDate}`);
        const record: FlightRecord = {
          _id: new Types.ObjectId(), airlineId: airline._id, flightNumber, departureAirportCode: departureCode, arrivalAirportCode: arrivalCode,
          departureAt, arrivalAt, departureLocalDate, status: 'Scheduled', cabins: [], eligibilityEpoch: 0, eligibilityChangedAt: new Date(), revision: 0,
        };
        await this.flights.create([record], { session });
        return record._id;
      },
      async (createdId: Types.ObjectId): Promise<FlightView> => this.view(await this.loadOwnedFlight(actor, createdId.toHexString())),
    );
  }

  /** FLT-04/28: add one of the four cabin classes to an editable flight, optionally with its seat layout. */
  async addCabin(actor: Actor, flightId: string, input: CabinInputDto, requestKey: string): Promise<FlightView> {
    assertCabinValues({ capacity: input.capacity, fareUsdMinor: input.fareUsdMinor, freeBagCount: input.freeBagCount, maxBagWeightKg: input.maxBagWeightKg });
    const seatLayout: SeatLayout | undefined = input.seatLayout ? { firstRow: input.seatLayout.firstRow, lastRow: input.seatLayout.lastRow, letters: [...input.seatLayout.letters] } : undefined;
    if (seatLayout) assertSeatLayout(seatLayout, input.capacity);
    const owned: FlightRecord = await this.loadOwnedFlight(actor, flightId);
    const cabin: CabinRecord = { cabinClass: input.cabinClass, capacity: input.capacity, heldSeats: 0, bookedSeats: 0, fareUsdMinor: input.fareUsdMinor, freeBagCount: input.freeBagCount, maxBagWeightKg: input.maxBagWeightKg, priceVersion: 1, ...(seatLayout ? { seatLayout } : {}) };
    return this.requestKeys.run(
      { actorId: actor.id, operation: 'AddCabin', requestKey, requestFingerprint: flightRequestFingerprint('AddCabin', { flightId: owned._id.toHexString(), cabinClass: input.cabinClass, capacity: input.capacity, fareUsdMinor: input.fareUsdMinor, freeBagCount: input.freeBagCount, maxBagWeightKg: input.maxBagWeightKg, seatLayout: seatLayout ?? null }) },
      async (session: ClientSession): Promise<Types.ObjectId> => {
        const flight: FlightRecord | null = await this.flights.findById(owned._id).session(session).lean<FlightRecord>().exec();
        if (!flight) throw new ApiException(404, 'NOT_FOUND', 'Flight not found');
        assertEditable(flight);
        if (flight.cabins.some((existing: CabinRecord): boolean => existing.cabinClass === input.cabinClass)) throw new ApiException(409, 'DUPLICATE_CABIN', `${input.cabinClass} already exists on this flight`);
        await this.commitCabins(flight, [...flight.cabins, cabin], session);
        return flight._id;
      },
      async (resultId: Types.ObjectId): Promise<FlightView> => this.view(await this.loadOwnedFlight(actor, resultId.toHexString())),
    );
  }

  /**
   * FLT-04/05/28: edit capacity, fare, baggage terms or the seat layout. Capacity cannot drop below seats already held or
   * booked, nor grow beyond the layout's seats; a new layout must cover the capacity and keep every assigned seat.
   */
  async updateCabin(actor: Actor, flightId: string, cabinClass: string, input: CabinPatchDto): Promise<FlightView> {
    if (!isCabinClass(cabinClass)) throw new ApiException(404, 'NOT_FOUND', 'Cabin not found');
    if (input.capacity === undefined && input.fareUsdMinor === undefined && input.freeBagCount === undefined && input.maxBagWeightKg === undefined && input.seatLayout === undefined) throw new ApiException(400, 'EMPTY_PATCH', 'Provide at least one field to change');
    assertCabinValues({ capacity: input.capacity, fareUsdMinor: input.fareUsdMinor, freeBagCount: input.freeBagCount, maxBagWeightKg: input.maxBagWeightKg });
    const owned: FlightRecord = await this.loadOwnedFlight(actor, flightId);
    // Seats of overdue holds are released first, so capacity is compared with booked plus live held seats.
    await this.holds.expireOverdueHolds({ flightIds: [owned._id] }, new Date());
    const flight: FlightRecord = await this.loadOwnedFlight(actor, flightId);
    assertEditable(flight);
    const existing: CabinRecord | undefined = flight.cabins.find((cabin: CabinRecord): boolean => cabin.cabinClass === cabinClass);
    if (!existing) throw new ApiException(404, 'NOT_FOUND', 'Cabin not found');
    if (input.capacity !== undefined && input.capacity < existing.heldSeats + existing.bookedSeats) throw new ApiException(409, 'CAPACITY_BELOW_COMMITTED_SEATS', 'Capacity cannot be lower than the seats already held or booked');
    const capacity: number = input.capacity ?? existing.capacity;
    const requestedLayout: SeatLayout | undefined = input.seatLayout ? { firstRow: input.seatLayout.firstRow, lastRow: input.seatLayout.lastRow, letters: [...input.seatLayout.letters] } : undefined;
    if (requestedLayout) {
      assertSeatLayout(requestedLayout, capacity);
      await this.seats.assertLayoutKeepsAssignments(flight._id, existing.cabinClass, requestedLayout);
    } else if (existing.seatLayout && layoutSeatCount(existing.seatLayout) < capacity) {
      throw new ApiException(409, 'SEAT_LAYOUT_TOO_SMALL', 'Capacity cannot exceed the seats of the cabin layout; send a larger seatLayout with it');
    }
    const seatLayout: SeatLayout | undefined = requestedLayout ?? existing.seatLayout;
    const fareUsdMinor: number = input.fareUsdMinor ?? existing.fareUsdMinor;
    const freeBagCount: number = input.freeBagCount ?? existing.freeBagCount;
    const maxBagWeightKg: number = input.maxBagWeightKg ?? existing.maxBagWeightKg;
    const termsChanged: boolean = fareUsdMinor !== existing.fareUsdMinor || freeBagCount !== existing.freeBagCount || maxBagWeightKg !== existing.maxBagWeightKg;
    const updated: CabinRecord = { ...existing, capacity, fareUsdMinor, freeBagCount, maxBagWeightKg, priceVersion: termsChanged ? existing.priceVersion + 1 : existing.priceVersion, ...(seatLayout ? { seatLayout } : {}) };
    const cabins: CabinRecord[] = flight.cabins.map((cabin: CabinRecord): CabinRecord => cabin.cabinClass === cabinClass ? updated : cabin);
    await this.commitCabins(flight, cabins, null);
    return this.view({ ...flight, cabins, revision: flight.revision + 1 });
  }

  /**
   * FLT-05/30: the assigned moderator edits the times or airports of a Scheduled flight.
   * Airports lock once any booking exists; time changes must keep every existing booking valid (FLT-12 types and round-trip order).
   * A time change notifies every Confirmed traveler on the flight (GEN-01) in the same transaction; without the notice nothing is saved.
   */
  async updateSchedule(actor: Actor, flightId: string, input: FlightPatchDto, now: Date): Promise<FlightView> {
    if (input.departureLocal === undefined && input.arrivalLocal === undefined && input.departureAirportCode === undefined && input.arrivalAirportCode === undefined) throw new ApiException(400, 'EMPTY_PATCH', 'Provide at least one field to change');
    await this.loadOwnedFlight(actor, flightId);
    const updated: FlightRecord = await runDatabaseTransaction(this.connection, (scope: TransactionScope): Promise<FlightRecord> => this.commitSchedule(actor, flightId, input, now, scope));
    return this.view(updated);
  }

  /**
   * FLT-05/12: validate and write one schedule edit in a transaction. Every booked round trip's other leg is read here and
   * its revision is bumped only if its times are still the ones validated against, so two edits to opposite legs write the
   * same documents: one gets a write conflict, is retried, and is then checked against the other leg's committed times.
   */
  private async commitSchedule(actor: Actor, flightId: string, input: FlightPatchDto, now: Date, scope: TransactionScope): Promise<FlightRecord> {
    const session: ClientSession = transactionSession(this.connection, scope);
    const flight: FlightRecord | null = await this.flights.findById(flightId).session(session).lean<FlightRecord>().exec();
    if (!flight) throw new ApiException(404, 'NOT_FOUND', 'Flight not found');
    assertAirlineScope(actor, flight.airlineId.toHexString());
    assertEditable(flight);
    const departureCode: string = input.departureAirportCode?.trim() ?? flight.departureAirportCode;
    const arrivalCode: string = input.arrivalAirportCode?.trim() ?? flight.arrivalAirportCode;
    const bookings: FlightBookingRecord[] = await this.bookings.find({ 'segments.flightId': flight._id }).session(session).lean<FlightBookingRecord[]>().exec();
    const airportsChanged: boolean = departureCode !== flight.departureAirportCode || arrivalCode !== flight.arrivalAirportCode;
    if (airportsChanged && bookings.length > 0) throw new ApiException(409, 'AIRPORTS_LOCKED', 'Airports cannot change once the flight has any booking');
    if (departureCode === arrivalCode) throw new ApiException(400, 'SAME_AIRPORTS', 'Departure and arrival airports must differ');
    const departure: AirportFacts = await airportOrBadRequest(this.reference, departureCode);
    const arrival: AirportFacts = await airportOrBadRequest(this.reference, arrivalCode);
    const departureAt: Date = input.departureLocal === undefined ? flight.departureAt : resolveLocalFlightTime({ date: input.departureLocal.date, time: input.departureLocal.time, utcOffset: input.departureLocal.utcOffset ?? null }, departure.timeZone).instant;
    const arrivalAt: Date = input.arrivalLocal === undefined ? flight.arrivalAt : resolveLocalFlightTime({ date: input.arrivalLocal.date, time: input.arrivalLocal.time, utcOffset: input.arrivalLocal.utcOffset ?? null }, arrival.timeZone).instant;
    if (arrivalAt.getTime() <= departureAt.getTime()) throw new ApiException(400, 'ARRIVAL_NOT_AFTER_DEPARTURE', 'Arrival must be after departure, compared in UTC');
    if (departureAt.getTime() <= now.getTime()) throw new ApiException(400, 'DEPARTURE_IN_PAST', 'Departure must be in the future');
    const departureLocalDate: string = utcToLocalFlightTime(departureAt, departure.timeZone).date;
    if (departureLocalDate !== flight.departureLocalDate && await this.flights.exists({ airlineId: flight.airlineId, flightNumber: flight.flightNumber, departureLocalDate, _id: { $ne: flight._id } }).session(session)) {
      throw new ApiException(409, 'DUPLICATE_FLIGHT', `Flight ${flight.flightNumber} already exists for ${departureLocalDate}`);
    }
    const timeChanged: boolean = departureAt.getTime() !== flight.departureAt.getTime() || arrivalAt.getTime() !== flight.arrivalAt.getTime();
    if (timeChanged) {
      const otherLegs: OtherLegTimes = await this.otherLegTimes(bookings, flight._id, session);
      assertScheduleCompatible(bookings, { flightId: flight._id.toHexString(), departureAt, arrivalAt, departureLocalDate }, otherLegs);
      for (const [otherId, times] of otherLegs) {
        const guarded = await this.flights.updateOne({ _id: new Types.ObjectId(otherId), departureAt: times.departureAt, arrivalAt: times.arrivalAt }, { $inc: { revision: 1 } }, { session }).exec();
        if (guarded.matchedCount !== 1) throw new ApiException(409, 'STATE_CONFLICT', 'A booked return or outbound flight changed at the same time; reload and retry');
      }
    }
    const result = await this.flights.updateOne({ _id: flight._id, revision: flight.revision }, { $set: { departureAirportCode: departureCode, arrivalAirportCode: arrivalCode, departureAt, arrivalAt, departureLocalDate }, $inc: { revision: 1 } }, { session }).exec();
    if (result.matchedCount !== 1) throw new ApiException(409, 'STATE_CONFLICT', 'The flight changed while it was being edited; reload and retry');
    if (timeChanged || airportsChanged) await this.holds.invalidateUnpaidModifications({ flightId: flight._id }, now, scope);
    if (timeChanged) await this.notifyConfirmedTravelers(flight, bookings, departureAt, arrivalAt, scope);
    const current: FlightRecord | null = await this.flights.findById(flight._id).session(session).lean<FlightRecord>().exec();
    if (!current) throw new Error('Updated flight disappeared');
    return current;
  }

  /** FLT-05/GEN-01: one schedule-change notice per traveler with a Confirmed booking on this flight, identified by the new flight revision. */
  private async notifyConfirmedTravelers(flight: FlightRecord, bookings: readonly FlightBookingRecord[], departureAt: Date, arrivalAt: Date, scope: TransactionScope): Promise<void> {
    const owners: string[] = [...new Set(bookings.filter((booking: FlightBookingRecord): boolean => booking.status === 'Confirmed').map((booking: FlightBookingRecord): string => booking.ownerId.toHexString()))];
    for (const ownerId of owners) {
      await this.notifications.append({
        recipientId: ownerId, sourceEventId: `FlightScheduleChanged:${flight._id.toHexString()}:${flight.revision + 1}`, subjectKind: 'Flight', subjectId: flight._id.toHexString(),
        message: { kind: 'FlightScheduleChange', flightNumber: flight.flightNumber, departureAt, arrivalAt },
      }, scope);
    }
  }

  /** Current times of the other leg of every round-trip booking on this flight, read in the caller's transaction. */
  private async otherLegTimes(bookings: readonly FlightBookingRecord[], flightId: Types.ObjectId, session: ClientSession): Promise<OtherLegTimes> {
    const ids: Types.ObjectId[] = bookings.flatMap((booking: FlightBookingRecord): Types.ObjectId[] => booking.segments.map((segment: StoredSegment): Types.ObjectId => segment.flightId).filter((id: Types.ObjectId): boolean => !id.equals(flightId)));
    if (ids.length === 0) return new Map();
    const others: Pick<FlightRecord, '_id' | 'departureAt' | 'arrivalAt'>[] = await this.flights.find({ _id: { $in: ids } }, { departureAt: 1, arrivalAt: 1 }).session(session).lean<Pick<FlightRecord, '_id' | 'departureAt' | 'arrivalAt'>[]>().exec();
    return new Map(others.map((other: Pick<FlightRecord, '_id' | 'departureAt' | 'arrivalAt'>): [string, { departureAt: Date; arrivalAt: Date }] => [other._id.toHexString(), { departureAt: other.departureAt, arrivalAt: other.arrivalAt }]));
  }

  /** The moderator's airline comes from the account assignment, never from the request. */
  private async loadModeratedAirline(actor: Actor): Promise<AirlineRecord> {
    const assignment: Actor['moderatorAssignment'] = actor.moderatorAssignment;
    if (actor.role !== 'AirlineModerator' || assignment === null || assignment.kind !== 'Airline') throw new ApiException(403, 'PROVIDER_FORBIDDEN', 'This operation requires the assigned airline moderator');
    assertAirlineScope(actor, assignment.providerId);
    const airline: AirlineRecord | null = await this.airlines.findById(assignment.providerId).lean<AirlineRecord>().exec();
    if (!airline) throw new ApiException(404, 'NOT_FOUND', 'Airline not found');
    return airline;
  }

  private async loadOwnedFlight(actor: Actor, flightId: string): Promise<FlightRecord> {
    if (!Types.ObjectId.isValid(flightId)) throw new ApiException(404, 'NOT_FOUND', 'Flight not found');
    const flight: FlightRecord | null = await this.flights.findById(flightId).lean<FlightRecord>().exec();
    if (!flight) throw new ApiException(404, 'NOT_FOUND', 'Flight not found');
    assertAirlineScope(actor, flight.airlineId.toHexString());
    return flight;
  }

  private async view(flight: FlightRecord): Promise<FlightView> {
    const airline: AirlineRecord | null = await this.airlines.findById(flight.airlineId).lean<AirlineRecord>().exec();
    if (!airline) throw new ApiException(404, 'NOT_FOUND', 'Airline not found');
    const departure: AirportFacts = await this.reference.airportFacts(flight.departureAirportCode, null);
    const arrival: AirportFacts = await this.reference.airportFacts(flight.arrivalAirportCode, null);
    const overdue: OverdueHeldSeats = await readOverdueHeldSeats(this.bookings, [flight._id], new Date());
    return toFlightView(flight, flight.cabins, await this.airlineViews.view(airline), departure, arrival, overdue, new Date());
  }

  /** Conditional write on the revision read: a concurrent edit gives a conflict instead of a silent overwrite. */
  private async commitCabins(flight: FlightRecord, cabins: readonly CabinRecord[], session: ClientSession | null): Promise<void> {
    const result = await this.flights.updateOne({ _id: flight._id, revision: flight.revision }, { $set: { cabins }, $inc: { revision: 1 } }, session === null ? {} : { session }).exec();
    if (result.matchedCount !== 1) throw new ApiException(409, 'STATE_CONFLICT', 'The flight changed while it was being edited; reload and retry');
  }
}