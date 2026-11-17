import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { ApiException } from '../../platform/http';
import { Actor, assertAirlineScope } from '../accounts/actor';
import type { AirportFacts } from '../reference/contracts';
import { ReferenceService } from '../reference/reference.service';
import { AirlineRecord, toAirlineView } from './airlines.service';
import { CabinInputDto, CabinPatchDto, FlightCreateDto } from './flight-catalog.dto';
import { assertCabinValues, isCabinClass, normalizeFlightNumber } from './flight-catalog.rules';
import type { FlightBookingRecord } from './flight-booking.records';
import { readOverdueHeldSeats } from './flight-inventory';
import { airportOrBadRequest, CabinRecord, FlightRecord, FlightView, OverdueHeldSeats, toFlightView } from './flight-views';
import { resolveLocalFlightTime } from './flights.time';

/** FLT-30: only Scheduled flights that have not yet departed can be edited. */
function assertEditable(flight: FlightRecord): void {
  if (flight.status !== 'Scheduled' || flight.departureAt.getTime() <= Date.now()) throw new ApiException(409, 'FLIGHT_NOT_EDITABLE', 'Only Scheduled flights that have not departed can be edited');
}

@Injectable()
export class FlightsService {
  constructor(
    @InjectModel('Flight') private readonly flights: Model<FlightRecord>,
    @InjectModel('Airline') private readonly airlines: Model<AirlineRecord>,
    @InjectModel('FlightBooking') private readonly bookings: Model<FlightBookingRecord>,
    private readonly reference: ReferenceService,
  ) {}

  /** FLT-03: the assigned airline moderator schedules a flight; local airport times are stored as UTC. */
  async createFlight(actor: Actor, input: FlightCreateDto): Promise<FlightView> {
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
    if (departureAt.getTime() <= Date.now()) throw new ApiException(400, 'DEPARTURE_IN_PAST', 'Departure must be in the future');
    const departureLocalDate: string = input.departureLocal.date;
    if (await this.flights.exists({ airlineId: airline._id, flightNumber, departureLocalDate })) throw new ApiException(409, 'DUPLICATE_FLIGHT', `Flight ${flightNumber} already exists for ${departureLocalDate}`);
    const record: FlightRecord = {
      _id: new Types.ObjectId(), airlineId: airline._id, flightNumber, departureAirportCode: departureCode, arrivalAirportCode: arrivalCode,
      departureAt, arrivalAt, departureLocalDate, status: 'Scheduled', cabins: [], eligibilityEpoch: 0, eligibilityChangedAt: new Date(), revision: 0,
    };
    await this.flights.create(record);
    return toFlightView(record, record.cabins, toAirlineView(airline), departure, arrival, new Map<string, number>(), new Date());
  }

  /** FLT-04: add one of the four cabin classes to an editable flight. */
  async addCabin(actor: Actor, flightId: string, input: CabinInputDto): Promise<FlightView> {
    assertCabinValues({ capacity: input.capacity, fareUsdMinor: input.fareUsdMinor, freeBagCount: input.freeBagCount, maxBagWeightKg: input.maxBagWeightKg });
    const flight: FlightRecord = await this.loadOwnedFlight(actor, flightId);
    assertEditable(flight);
    if (flight.cabins.some((cabin: CabinRecord): boolean => cabin.cabinClass === input.cabinClass)) throw new ApiException(409, 'DUPLICATE_CABIN', `${input.cabinClass} already exists on this flight`);
    const cabin: CabinRecord = { cabinClass: input.cabinClass, capacity: input.capacity, heldSeats: 0, bookedSeats: 0, fareUsdMinor: input.fareUsdMinor, freeBagCount: input.freeBagCount, maxBagWeightKg: input.maxBagWeightKg, priceVersion: 1 };
    const cabins: CabinRecord[] = [...flight.cabins, cabin];
    await this.commitCabins(flight, cabins);
    return this.view({ ...flight, cabins, revision: flight.revision + 1 });
  }

  /** FLT-04/05: edit capacity, fare or baggage terms; capacity cannot drop below seats already held or booked. */
  async updateCabin(actor: Actor, flightId: string, cabinClass: string, input: CabinPatchDto): Promise<FlightView> {
    if (!isCabinClass(cabinClass)) throw new ApiException(404, 'NOT_FOUND', 'Cabin not found');
    if (input.capacity === undefined && input.fareUsdMinor === undefined && input.freeBagCount === undefined && input.maxBagWeightKg === undefined) throw new ApiException(400, 'EMPTY_PATCH', 'Provide at least one field to change');
    assertCabinValues({ capacity: input.capacity, fareUsdMinor: input.fareUsdMinor, freeBagCount: input.freeBagCount, maxBagWeightKg: input.maxBagWeightKg });
    const flight: FlightRecord = await this.loadOwnedFlight(actor, flightId);
    assertEditable(flight);
    const existing: CabinRecord | undefined = flight.cabins.find((cabin: CabinRecord): boolean => cabin.cabinClass === cabinClass);
    if (!existing) throw new ApiException(404, 'NOT_FOUND', 'Cabin not found');
    if (input.capacity !== undefined && input.capacity < existing.heldSeats + existing.bookedSeats) throw new ApiException(409, 'CAPACITY_BELOW_COMMITTED_SEATS', 'Capacity cannot be lower than the seats already held or booked');
    const fareUsdMinor: number = input.fareUsdMinor ?? existing.fareUsdMinor;
    const freeBagCount: number = input.freeBagCount ?? existing.freeBagCount;
    const maxBagWeightKg: number = input.maxBagWeightKg ?? existing.maxBagWeightKg;
    const termsChanged: boolean = fareUsdMinor !== existing.fareUsdMinor || freeBagCount !== existing.freeBagCount || maxBagWeightKg !== existing.maxBagWeightKg;
    const updated: CabinRecord = { ...existing, capacity: input.capacity ?? existing.capacity, fareUsdMinor, freeBagCount, maxBagWeightKg, priceVersion: termsChanged ? existing.priceVersion + 1 : existing.priceVersion };
    const cabins: CabinRecord[] = flight.cabins.map((cabin: CabinRecord): CabinRecord => cabin.cabinClass === cabinClass ? updated : cabin);
    await this.commitCabins(flight, cabins);
    return this.view({ ...flight, cabins, revision: flight.revision + 1 });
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
    return toFlightView(flight, flight.cabins, toAirlineView(airline), departure, arrival, overdue, new Date());
  }

  /** Conditional write on the revision read: a concurrent edit gives a conflict instead of a silent overwrite. */
  private async commitCabins(flight: FlightRecord, cabins: readonly CabinRecord[]): Promise<void> {
    const result = await this.flights.updateOne({ _id: flight._id, revision: flight.revision }, { $set: { cabins }, $inc: { revision: 1 } }).exec();
    if (result.matchedCount !== 1) throw new ApiException(409, 'STATE_CONFLICT', 'The flight changed while it was being edited; reload and retry');
  }
}