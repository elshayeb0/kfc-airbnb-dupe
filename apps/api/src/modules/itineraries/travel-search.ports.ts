import { Inject, Injectable, type DynamicModule, type Provider } from '@nestjs/common';
import { FlightSearchService, type FlightSearchResultView, type FlightTripSearchRequest } from '../flights/flight-search.service';
import { HOTEL_SEARCH_OPERATIONS, type HotelSearchOperations, type HotelStaySearch } from '../hotels/contracts';
import type { HotelPage } from '../hotels/hotels.dto';
import { ITINERARY_BOOKING_FACTS, OwnerBookingFacts } from './booking-links.ports';

/**
 * ITN-25/26: the narrow Hotels and Flights search operations Itineraries calls. Itineraries only derives the inputs
 * from an itinerary and returns the owner's result unchanged; availability, prices and policies stay in the owning
 * domains. The tokens let the derivation be tested against recording stand-ins as well as the real owners.
 */
export const ITINERARY_HOTEL_SEARCH: unique symbol = Symbol('ITINERARY_HOTEL_SEARCH');
export const ITINERARY_FLIGHT_SEARCH: unique symbol = Symbol('ITINERARY_FLIGHT_SEARCH');
export const TRAVEL_SEARCH_CLOCK: unique symbol = Symbol('TRAVEL_SEARCH_CLOCK');

/** ITN-25: available stays for one city and date range, exactly the Hotels search (HTL-11). */
export interface ItineraryHotelSearch {
  searchStays(request: HotelStaySearch): Promise<HotelPage>;
}

/** ITN-26: one-way or round-trip flights to any of the destination airports, exactly the Flights search (FLT-11/12). */
export interface ItineraryFlightSearch {
  searchFlights(request: FlightTripSearchRequest): Promise<FlightSearchResultView>;
}

/** The server clock the Hotels search needs to reject stays that start in the past. */
export interface TravelSearchClock {
  now(): Date;
}

/** ITN-25: the Hotels-owned search, called with the server clock passed explicitly. */
@Injectable()
export class HotelsStaySearch implements ItineraryHotelSearch {
  constructor(
    @Inject(HOTEL_SEARCH_OPERATIONS) private readonly hotels: HotelSearchOperations,
    @Inject(TRAVEL_SEARCH_CLOCK) private readonly clock: TravelSearchClock,
  ) {}

  searchStays(request: HotelStaySearch): Promise<HotelPage> {
    return this.hotels.searchStays(request, this.clock.now());
  }
}

/** ITN-26: the Flights-owned multi-airport search (it reads the server clock itself). */
@Injectable()
export class FlightsTripSearch implements ItineraryFlightSearch {
  constructor(private readonly flights: FlightSearchService) {}

  searchFlights(request: FlightTripSearchRequest): Promise<FlightSearchResultView> {
    return this.flights.searchFlights(request);
  }
}

/** The modules and providers that supply ITINERARY_HOTEL_SEARCH, ITINERARY_FLIGHT_SEARCH and ITINERARY_BOOKING_FACTS (ITN-27) to the Itineraries module. */
export interface TravelSearchWiring {
  readonly imports: readonly DynamicModule[];
  readonly providers: readonly Provider[];
}

/**
 * ITN-25/26/27: wire the owners' searches and booking-fact reads. `hotels` and `flights` must be the application's single HotelsModule and
 * FlightsModule registrations (Nest identifies dynamic modules by reference), so no second instance is built.
 */
export function ownerTravelSearch(hotels: DynamicModule, flights: DynamicModule, payments: DynamicModule, clock: TravelSearchClock): TravelSearchWiring {
  return {
    imports: [hotels, flights, payments],
    providers: [
      { provide: TRAVEL_SEARCH_CLOCK, useValue: clock },
      { provide: ITINERARY_HOTEL_SEARCH, useClass: HotelsStaySearch },
      { provide: ITINERARY_FLIGHT_SEARCH, useClass: FlightsTripSearch },
      { provide: ITINERARY_BOOKING_FACTS, useClass: OwnerBookingFacts },
    ],
  };
}
