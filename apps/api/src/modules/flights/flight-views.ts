import { Types } from 'mongoose';
import { ApiException } from '../../platform/http';
import type { AirportFacts } from '../reference/contracts';
import { ReferenceService } from '../reference/reference.service';
import type { AirlineView } from './airlines.service';
import type { FlightCabinClass } from './contracts';
import { LocalFlightTimeView, utcToLocalFlightTime } from './flights.time';
import type { SeatLayout } from './flight-seat.rules';

export type FlightStatus = 'Scheduled' | 'Cancelled' | 'Departed';
export interface CabinRecord {
  readonly cabinClass: FlightCabinClass; readonly capacity: number; readonly heldSeats: number; readonly bookedSeats: number;
  readonly fareUsdMinor: number; readonly freeBagCount: number; readonly maxBagWeightKg: number; readonly priceVersion: number;
  /** FLT-28: absent until the airline moderator sets the cabin's seat grid. */
  readonly seatLayout?: SeatLayout;
}
export interface FlightRecord {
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
  readonly seatLayout: SeatLayout | null;
}
export interface FlightView {
  readonly id: string; readonly airline: AirlineView; readonly flightNumber: string;
  readonly departureAirport: AirportView; readonly arrivalAirport: AirportView;
  readonly departureAt: string; readonly arrivalAt: string;
  readonly departureLocal: LocalFlightTimeView; readonly arrivalLocal: LocalFlightTimeView;
  readonly durationMinutes: number; readonly status: FlightStatus;
  readonly cabins: readonly CabinView[]; readonly cancellationPolicy: AirlineView['cancellationPolicy'];
}
/** Seats of overdue holds per flight cabin, keyed by `overdueHoldKey`. */
export type OverdueHeldSeats = ReadonlyMap<string, number>;

/** FLT-11/17: key of one flight cabin in an `OverdueHeldSeats` map. */
export function overdueHoldKey(flightId: string, cabinClass: FlightCabinClass): string {
  return `${flightId}:${cabinClass}`;
}

/**
 * FLT-11/17: seats a traveler can still claim. Held seats whose hold deadline has passed are not counted,
 * even before the expiry operation releases them; the stored counters are not changed by this read.
 */
export function availableSeats(flightId: string, cabin: CabinRecord, overdue: OverdueHeldSeats): number {
  const overdueSeats: number = Math.min(cabin.heldSeats, overdue.get(overdueHoldKey(flightId, cabin.cabinClass)) ?? 0);
  return Math.max(0, cabin.capacity - cabin.bookedSeats - (cabin.heldSeats - overdueSeats));
}

function toAirportView(facts: AirportFacts): AirportView {
  return { id: facts.airportCode, name: facts.name, cityId: facts.cityId, countryCode: facts.countryCode, timeZone: facts.timeZone };
}

function toCabinView(flightId: string, cabin: CabinRecord, overdue: OverdueHeldSeats): CabinView {
  return {
    cabinClass: cabin.cabinClass, capacity: cabin.capacity, availableSeats: availableSeats(flightId, cabin, overdue),
    fareUsdMinor: cabin.fareUsdMinor, freeBagCount: cabin.freeBagCount, maxBagWeightKg: cabin.maxBagWeightKg,
    seatLayout: cabin.seatLayout ? { firstRow: cabin.seatLayout.firstRow, lastRow: cabin.seatLayout.lastRow, letters: [...cabin.seatLayout.letters] } : null,
  };
}

/** FLT-30: a Scheduled flight whose departure instant has passed is Departed, even before a status job records it. */
export function effectiveFlightStatus(flight: Pick<FlightRecord, 'status' | 'departureAt'>, now: Date): FlightStatus {
  return flight.status === 'Scheduled' && flight.departureAt.getTime() <= now.getTime() ? 'Departed' : flight.status;
}

/** FLT-03/17/GEN-06: flights are shown in UTC and in each airport's own local time, with the listed cabins only. */
export function toFlightView(flight: FlightRecord, cabins: readonly CabinRecord[], airline: AirlineView, departure: AirportFacts, arrival: AirportFacts, overdue: OverdueHeldSeats, now: Date): FlightView {
  const flightId: string = flight._id.toHexString();
  return {
    id: flightId, airline, flightNumber: flight.flightNumber,
    departureAirport: toAirportView(departure), arrivalAirport: toAirportView(arrival),
    departureAt: flight.departureAt.toISOString(), arrivalAt: flight.arrivalAt.toISOString(),
    departureLocal: utcToLocalFlightTime(flight.departureAt, departure.timeZone), arrivalLocal: utcToLocalFlightTime(flight.arrivalAt, arrival.timeZone),
    durationMinutes: durationMinutes(flight), status: effectiveFlightStatus(flight, now),
    cabins: cabins.map((cabin: CabinRecord): CabinView => toCabinView(flightId, cabin, overdue)), cancellationPolicy: airline.cancellationPolicy,
  };
}

/** FLT-15/17: duration is compared in UTC, so time-zone differences never distort it. */
export function durationMinutes(flight: Pick<FlightRecord, 'departureAt' | 'arrivalAt'>): number {
  return Math.round((flight.arrivalAt.getTime() - flight.departureAt.getTime()) / 60_000);
}

/** FLT-02/03/11: only reference airports are accepted; unknown codes are a client error. */
export async function airportOrBadRequest(reference: ReferenceService, code: string): Promise<AirportFacts> {
  try { return await reference.airportFacts(code, null); }
  catch (error: unknown) {
    if (error instanceof ApiException && error.getStatus() === 404) throw new ApiException(400, 'UNKNOWN_AIRPORT', `Unknown airport: ${code}`);
    throw error;
  }
}
