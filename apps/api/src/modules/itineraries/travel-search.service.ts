import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { ApiException } from '../../platform/http';
import type { Actor } from '../accounts/actor';
import { ReferenceService, type ReferencePage } from '../reference/reference.service';
import { assertTraveller, readOwnedParent } from './itinerary-access';
import { deriveDayDate } from './itinerary-rules';
import type { ItineraryDayRecord, ItineraryRecord } from './persistence/itinerary.records';
import type { ItineraryFlightQueryDto, ItineraryHotelQueryDto } from './travel-search.dto';
import type { FlightSearchResultView } from '../flights/flight-search.service';
import type { HotelPage } from '../hotels/hotels.dto';
import { ITINERARY_FLIGHT_SEARCH, ITINERARY_HOTEL_SEARCH, type ItineraryFlightSearch, type ItineraryHotelSearch } from './travel-search.ports';
import { cityGroupStay, tripDates, type CityGroupStay, type DatedDay, type TripDates } from './travel-search.rules';

function validationFailed(field: string, code: string, message: string): BadRequestException {
  return new BadRequestException({ message: 'Request validation failed', fieldErrors: [{ field, code, message }] });
}

/**
 * ITN-25/26: hotel and flight searches started from an own itinerary. Itineraries only derives the inputs (city-group
 * stay dates, first-day city airports, default travel dates) and passes them to the owning Hotels or Flights search,
 * returning its result unchanged.
 */
@Injectable()
export class TravelSearchService {
  constructor(
    @InjectModel('Itinerary') private readonly itineraries: Model<ItineraryRecord>,
    private readonly reference: ReferenceService,
    @Inject(ITINERARY_HOTEL_SEARCH) private readonly hotels: ItineraryHotelSearch,
    @Inject(ITINERARY_FLIGHT_SEARCH) private readonly flights: ItineraryFlightSearch,
  ) {}

  /** ITN-25: hotels for the city group that starts at the chosen day; check-in that day, check-out the day after its last day. */
  async hotelsForGroup(actor: Actor, itineraryId: string, query: ItineraryHotelQueryDto): Promise<HotelPage> {
    assertTraveller(actor);
    const parent: ItineraryRecord = await readOwnedParent(this.itineraries, new Types.ObjectId(actor.id), new Types.ObjectId(itineraryId), null, null);
    const stay: CityGroupStay = cityGroupStay(datedDays(parent), query.groupFirstDayId);
    if (stay.kind === 'UnknownDay') throw validationFailed('groupFirstDayId', 'unknownDay', 'The day is not part of this itinerary');
    if (stay.kind === 'NotGroupStart') throw validationFailed('groupFirstDayId', 'notGroupStart', 'Choose the first day of a group of consecutive days in one city');
    return this.hotels.searchStays({
      cityId: stay.cityId, checkInDate: stay.checkInDate, checkOutDate: stay.checkOutDate,
      guests: query.guests, rooms: query.rooms ?? 1, page: query.page ?? 1,
    });
  }

  /** ITN-26: flights from the chosen origin airport to the other eligible airports in the itinerary's first-day city. */
  async flightsToStart(actor: Actor, itineraryId: string, query: ItineraryFlightQueryDto): Promise<FlightSearchResultView> {
    assertTraveller(actor);
    const parent: ItineraryRecord = await readOwnedParent(this.itineraries, new Types.ObjectId(actor.id), new Types.ObjectId(itineraryId), null, null);
    const days: DatedDay[] = datedDays(parent);
    const first: DatedDay | undefined = days[0];
    const last: DatedDay | undefined = days[days.length - 1];
    if (first === undefined || last === undefined) throw new ApiException(409, 'STATE_CONFLICT', 'Add a day to the itinerary before searching flights to its first city');
    try {
      await this.reference.airportFacts(query.originAirportCode, null);
    } catch (error: unknown) {
      if (!(error instanceof ApiException) || error.getStatus() !== 404) throw error;
      throw validationFailed('originAirportCode', 'unknownAirport', 'The airport is not in the reference list');
    }
    const cityAirports: string[] = await this.airportsInCity(first.cityId);
    if (cityAirports.length === 0) throw new ApiException(409, 'STATE_CONFLICT', 'The city of the first day has no airport in the reference list');
    const destinations: string[] = cityAirports.filter((code: string): boolean => code !== query.originAirportCode);
    if (destinations.length === 0) throw new ApiException(400, 'SAME_AIRPORTS', 'Choose an origin other than the only airport in the first-day city');
    const dates: TripDates = tripDates(query.trip, parent.startDate, last.date, query.outboundDate ?? null, query.returnDate ?? null);
    if (dates.kind === 'Invalid') throw validationFailed(dates.field, dates.code, dates.message);
    return this.flights.searchFlights({
      originAirportCode: query.originAirportCode, destinationAirportCodes: destinations,
      outboundDate: dates.outboundDate, returnDate: dates.returnDate,
      passengerCount: query.passengerCount, cabinClass: query.cabinClass ?? null, page: query.page ?? 1,
    });
  }

  /** GEN-12: the reference airports of one city, sorted by code. */
  private async airportsInCity(cityId: string): Promise<string[]> {
    const codes: string[] = [];
    for (let page: number = 1; ; page += 1) {
      const result: ReferencePage = await this.reference.list('airports', page);
      codes.push(...result.items.filter((item): boolean => item.cityId === cityId).map((item): string => item.id));
      if (result.items.length === 0 || page * 10 >= result.total) return codes.sort();
    }
  }
}

/** The itinerary's days in order with their derived dates. */
function datedDays(parent: ItineraryRecord): DatedDay[] {
  return parent.days.map((day: ItineraryDayRecord, index: number): DatedDay => ({ id: day._id.toHexString(), cityId: day.cityId, date: deriveDayDate(parent.startDate, index + 1) }));
}
