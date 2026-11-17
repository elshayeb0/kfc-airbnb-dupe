import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { ApiException } from '../../platform/http';
import type { Actor } from '../accounts/actor';
import type { AirportFacts } from '../reference/contracts';
import { ReferenceService } from '../reference/reference.service';
import { AirlineRecord, AirlineView, toAirlineView } from './airlines.service';
import { qualifiesAdultSeatPrice } from './contracts';
import type { FlightBookingRecord } from './flight-booking.records';
import { readOverdueHeldSeats } from './flight-inventory';
import { assertSearchCriteria, FlightSearchCriteria, PageSlice, RankedFlight, returnLegCriteria, sortAndPage } from './flight-search.rules';
import { airportOrBadRequest, availableSeats, CabinRecord, durationMinutes, FlightRecord, FlightView, OverdueHeldSeats, toFlightView } from './flight-views';

export interface FlightSearchResultView { readonly outbound: PageSlice<FlightView>; readonly return: PageSlice<FlightView> | null }

interface LegMatch { readonly flight: FlightRecord; readonly airline: AirlineView; readonly cabins: readonly CabinRecord[]; readonly ranked: RankedFlight }

/** ACC-11: true only for the active assigned moderator of this airline (same rule as assertAirlineScope, as a boolean). */
function isAssignedAirlineModerator(actor: Actor | null, airlineId: string): boolean {
  return actor !== null && actor.status === 'Active' && !actor.mustChangePassword && actor.role === 'AirlineModerator'
    && actor.moderatorAssignment?.kind === 'Airline' && actor.moderatorAssignment.providerId === airlineId;
}

/** FLT-11/17: a flight the public can book now: Scheduled, not departed, and run by an active, fully configured airline. */
function isPubliclyBookable(flight: FlightRecord, airline: AirlineView, now: Date): boolean {
  return flight.status === 'Scheduled' && flight.departureAt.getTime() > now.getTime() && airline.bookable;
}

/**
 * FLT-11/12/15: cabins that fit the search: optional cabin class, enough seats for every passenger,
 * and an adult fare inside the inclusive price range.
 */
function matchingCabins(flight: FlightRecord, airline: AirlineView, criteria: FlightSearchCriteria, overdue: OverdueHeldSeats, now: Date): CabinRecord[] {
  const flightId: string = flight._id.toHexString();
  return flight.cabins.filter((cabin: CabinRecord): boolean => {
    const seats: number = availableSeats(flightId, cabin, overdue);
    return (criteria.cabinClass === null || cabin.cabinClass === criteria.cabinClass) && seats >= criteria.passengerCount
      && qualifiesAdultSeatPrice({
        scheduled: flight.status === 'Scheduled', providerActive: airline.status === 'Active', policiesReady: airline.bookable,
        departureEpochSeconds: Math.floor(flight.departureAt.getTime() / 1000), availableSeatCount: seats, adultFareUsdMinor: cabin.fareUsdMinor,
      }, Math.floor(now.getTime() / 1000), criteria.minPriceUsdMinor, criteria.maxPriceUsdMinor);
  });
}

@Injectable()
export class FlightSearchService {
  constructor(
    @InjectModel('Flight') private readonly flights: Model<FlightRecord>,
    @InjectModel('Airline') private readonly airlines: Model<AirlineRecord>,
    @InjectModel('FlightBooking') private readonly bookings: Model<FlightBookingRecord>,
    private readonly reference: ReferenceService,
  ) {}

  /**
   * FLT-11/12/15: one-way or round-trip search. Each leg is filtered, sorted and paged on its own;
   * the listed price is the adult fare of the cheapest matching cabin. Exact passenger and baggage charges belong to preview/hold.
   */
  async search(criteria: FlightSearchCriteria, now: Date): Promise<FlightSearchResultView> {
    assertSearchCriteria(criteria);
    const departure: AirportFacts = await airportOrBadRequest(this.reference, criteria.departureAirportCode);
    const arrival: AirportFacts = await airportOrBadRequest(this.reference, criteria.arrivalAirportCode);
    const outbound: PageSlice<FlightView> = await this.searchLeg(criteria, departure, arrival, now);
    const inbound: PageSlice<FlightView> | null = criteria.returnDate === null ? null : await this.searchLeg(returnLegCriteria(criteria, criteria.returnDate), arrival, departure, now);
    return { outbound, return: inbound };
  }

  /** FLT-17: the public sees only bookable flights; the assigned moderator sees their own flight in any state. */
  async readDetail(actor: Actor | null, flightId: string, now: Date): Promise<FlightView> {
    if (!Types.ObjectId.isValid(flightId)) throw new ApiException(404, 'NOT_FOUND', 'Flight not found');
    const flight: FlightRecord | null = await this.flights.findById(flightId).lean<FlightRecord>().exec();
    if (!flight) throw new ApiException(404, 'NOT_FOUND', 'Flight not found');
    const airlineRecord: AirlineRecord | null = await this.airlines.findById(flight.airlineId).lean<AirlineRecord>().exec();
    if (!airlineRecord) throw new ApiException(404, 'NOT_FOUND', 'Flight not found');
    const airline: AirlineView = toAirlineView(airlineRecord);
    if (!isAssignedAirlineModerator(actor, airline.id) && !isPubliclyBookable(flight, airline, now)) throw new ApiException(404, 'NOT_FOUND', 'Flight not found');
    const departure: AirportFacts = await this.reference.airportFacts(flight.departureAirportCode, null);
    const arrival: AirportFacts = await this.reference.airportFacts(flight.arrivalAirportCode, null);
    const overdue: OverdueHeldSeats = await readOverdueHeldSeats(this.bookings, [flight._id], now);
    return toFlightView(flight, flight.cabins, airline, departure, arrival, overdue, now);
  }

  /** Candidates come from the route/date/status index; eligibility, seats and price are then checked per cabin. */
  private async searchLeg(criteria: FlightSearchCriteria, departure: AirportFacts, arrival: AirportFacts, now: Date): Promise<PageSlice<FlightView>> {
    const candidates: FlightRecord[] = await this.flights.find({
      departureAirportCode: departure.airportCode, arrivalAirportCode: arrival.airportCode, departureLocalDate: criteria.departureDate,
      status: 'Scheduled', departureAt: { $gt: now },
    }).lean<FlightRecord[]>().exec();
    const airlineIds: Types.ObjectId[] = [...new Set(candidates.map((flight: FlightRecord): string => flight.airlineId.toHexString()))].map((id: string): Types.ObjectId => new Types.ObjectId(id));
    const airlineRecords: AirlineRecord[] = airlineIds.length === 0 ? [] : await this.airlines.find({ _id: { $in: airlineIds } }).lean<AirlineRecord[]>().exec();
    const airlines: ReadonlyMap<string, AirlineView> = new Map(airlineRecords.map((record: AirlineRecord): [string, AirlineView] => [record._id.toHexString(), toAirlineView(record)]));
    const overdue: OverdueHeldSeats = await readOverdueHeldSeats(this.bookings, candidates.map((flight: FlightRecord): Types.ObjectId => flight._id), now);
    const matches: LegMatch[] = candidates.flatMap((flight: FlightRecord): LegMatch[] => {
      const airline: AirlineView | undefined = airlines.get(flight.airlineId.toHexString());
      if (airline === undefined || !isPubliclyBookable(flight, airline, now)) return [];
      const cabins: CabinRecord[] = matchingCabins(flight, airline, criteria, overdue, now);
      if (cabins.length === 0) return [];
      const priceUsdMinor: number = Math.min(...cabins.map((cabin: CabinRecord): number => cabin.fareUsdMinor));
      return [{ flight, airline, cabins, ranked: { flightId: flight._id.toHexString(), priceUsdMinor, durationMinutes: durationMinutes(flight), departureEpochMs: flight.departureAt.getTime() } }];
    });
    const byId: ReadonlyMap<string, LegMatch> = new Map(matches.map((match: LegMatch): [string, LegMatch] => [match.ranked.flightId, match]));
    const page: PageSlice<RankedFlight> = sortAndPage(matches.map((match: LegMatch): RankedFlight => match.ranked), criteria.sort, criteria.page);
    const items: FlightView[] = page.items.map((ranked: RankedFlight): FlightView => {
      const match: LegMatch | undefined = byId.get(ranked.flightId);
      if (match === undefined) throw new Error(`Ranked flight ${ranked.flightId} has no match`);
      return toFlightView(match.flight, match.cabins, match.airline, departure, arrival, overdue, now);
    });
    return { items, page: page.page, pageSize: page.pageSize, total: page.total };
  }
}
