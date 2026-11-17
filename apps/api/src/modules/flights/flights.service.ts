import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { ApiException } from '../../platform/http';
import { Actor, assertAirlineScope } from '../accounts/actor';
import type { AirportFacts } from '../reference/contracts';
import { ReferenceService } from '../reference/reference.service';
import { AirlineRecord, AirlineView, toAirlineView } from './airlines.service';
import type { FlightCabinClass } from './contracts';
import { CabinInputDto, CabinPatchDto, FlightCreateDto } from './flight-catalog.dto';
import { assertCabinValues, isCabinClass, normalizeFlightNumber } from './flight-catalog.rules';
import { LocalFlightTimeView, resolveLocalFlightTime, utcToLocalFlightTime } from './flights.time';

type FlightStatus = 'Scheduled' | 'Cancelled' | 'Departed';
interface CabinRecord {
  readonly cabinClass: FlightCabinClass; readonly capacity: number; readonly heldSeats: number; readonly bookedSeats: number;
  readonly fareUsdMinor: number; readonly freeBagCount: number; readonly maxBagWeightKg: number; readonly priceVersion: number;
}
interface FlightRecord {
  readonly _id: Types.ObjectId; readonly airlineId: Types.ObjectId; readonly flightNumber: string;
  readonly departureAirportCode: string; readonly arrivalAirportCode: string;
  readonly departureAt: Date; readonly arrivalAt: Date; readonly departureLocalDate: string;
  readonly status: FlightStatus; readonly cabins: readonly CabinRecord[];
  readonly eligibilityEpoch: number; readonly eligibilityChangedAt: Date; readonly revision: number;
}
export interface AirportView { readonly id: string; readonly name: string; readonly cityId: string; readonly countryCode: string; readonly timeZone: string }
export interface CabinView {
  readonly cabinClass: FlightCabinClass; readonly capacity: number; readonly availableSeats: number;
  readonly fareUsdMinor: number; readonly freeBagCount: number; readonly maxBagWeightKg: number;
}
export interface FlightView {
  readonly id: string; readonly airline: AirlineView; readonly flightNumber: string;
  readonly departureAirport: AirportView; readonly arrivalAirport: AirportView;
  readonly departureAt: string; readonly arrivalAt: string;
  readonly departureLocal: LocalFlightTimeView; readonly arrivalLocal: LocalFlightTimeView;
  readonly durationMinutes: number; readonly status: FlightStatus;
  readonly cabins: readonly CabinView[]; readonly cancellationPolicy: AirlineView['cancellationPolicy'];
}

function toAirportView(facts: AirportFacts): AirportView {
  return { id: facts.airportCode, name: facts.name, cityId: facts.cityId, countryCode: facts.countryCode, timeZone: facts.timeZone };
}

/** FLT-17: seats shown here use the stored counters; reconciliation of expired holds is a separate step. */
function toCabinView(cabin: CabinRecord): CabinView {
  return {
    cabinClass: cabin.cabinClass, capacity: cabin.capacity, availableSeats: Math.max(0, cabin.capacity - cabin.heldSeats - cabin.bookedSeats),
    fareUsdMinor: cabin.fareUsdMinor, freeBagCount: cabin.freeBagCount, maxBagWeightKg: cabin.maxBagWeightKg,
  };
}

/** FLT-03/GEN-06: flights are shown in UTC and in each airport's own local time. */
function toFlightView(flight: FlightRecord, airline: AirlineView, departure: AirportFacts, arrival: AirportFacts): FlightView {
  return {
    id: flight._id.toHexString(), airline, flightNumber: flight.flightNumber,
    departureAirport: toAirportView(departure), arrivalAirport: toAirportView(arrival),
    departureAt: flight.departureAt.toISOString(), arrivalAt: flight.arrivalAt.toISOString(),
    departureLocal: utcToLocalFlightTime(flight.departureAt, departure.timeZone), arrivalLocal: utcToLocalFlightTime(flight.arrivalAt, arrival.timeZone),
    durationMinutes: Math.round((flight.arrivalAt.getTime() - flight.departureAt.getTime()) / 60_000), status: flight.status,
    cabins: flight.cabins.map(toCabinView), cancellationPolicy: airline.cancellationPolicy,
  };
}

/** FLT-30: only Scheduled flights that have not yet departed can be edited. */
function assertEditable(flight: FlightRecord): void {
  if (flight.status !== 'Scheduled' || flight.departureAt.getTime() <= Date.now()) throw new ApiException(409, 'FLIGHT_NOT_EDITABLE', 'Only Scheduled flights that have not departed can be edited');
}

@Injectable()
export class FlightsService {
  constructor(
    @InjectModel('Flight') private readonly flights: Model<FlightRecord>,
    @InjectModel('Airline') private readonly airlines: Model<AirlineRecord>,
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
    const departure: AirportFacts = await this.airportOrBadRequest(departureCode);
    const arrival: AirportFacts = await this.airportOrBadRequest(arrivalCode);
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
    return toFlightView(record, toAirlineView(airline), departure, arrival);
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

  /** FLT-02/03: only reference airports are accepted; unknown codes are a client error. */
  private async airportOrBadRequest(code: string): Promise<AirportFacts> {
    try { return await this.reference.airportFacts(code, null); }
    catch (error: unknown) {
      if (error instanceof ApiException && error.getStatus() === 404) throw new ApiException(400, 'UNKNOWN_AIRPORT', `Unknown airport: ${code}`);
      throw error;
    }
  }

  private async view(flight: FlightRecord): Promise<FlightView> {
    const airline: AirlineRecord | null = await this.airlines.findById(flight.airlineId).lean<AirlineRecord>().exec();
    if (!airline) throw new ApiException(404, 'NOT_FOUND', 'Airline not found');
    const departure: AirportFacts = await this.reference.airportFacts(flight.departureAirportCode, null);
    const arrival: AirportFacts = await this.reference.airportFacts(flight.arrivalAirportCode, null);
    return toFlightView(flight, toAirlineView(airline), departure, arrival);
  }

  /** Conditional write on the revision read: a concurrent edit gives a conflict instead of a silent overwrite. */
  private async commitCabins(flight: FlightRecord, cabins: readonly CabinRecord[]): Promise<void> {
    const result = await this.flights.updateOne({ _id: flight._id, revision: flight.revision }, { $set: { cabins }, $inc: { revision: 1 } }).exec();
    if (result.matchedCount !== 1) throw new ApiException(409, 'STATE_CONFLICT', 'The flight changed while it was being edited; reload and retry');
  }
}