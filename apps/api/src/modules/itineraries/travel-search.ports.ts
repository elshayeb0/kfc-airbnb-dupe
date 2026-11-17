import { ApiException } from '../../platform/http';

/**
 * ITN-25/26: the narrow Hotels and Flights search operations Itineraries needs. These are PROPOSALS awaiting the
 * owners (HTL-CATALOG #5 / PR #35, FLT-CATALOG #4): Itineraries only derives the inputs from an itinerary and passes
 * the owner's result through unchanged; availability, prices and policies stay in the owning domains.
 */
export const ITINERARY_HOTEL_SEARCH: unique symbol = Symbol('ITINERARY_HOTEL_SEARCH');
export const ITINERARY_FLIGHT_SEARCH: unique symbol = Symbol('ITINERARY_FLIGHT_SEARCH');

/** One result item exactly as the owning domain returns it; Itineraries never reads or changes its fields. */
export type OwnerSearchItem = Readonly<Record<string, unknown>>;

/** The ten-per-page shape both owners' searches already return. */
export interface OwnerSearchPage {
  readonly items: readonly OwnerSearchItem[];
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
}

/** ITN-25: available stays for one city and date range, reusing the Hotels search (HTL-11). */
export interface HotelStaySearchRequest {
  readonly cityId: string;
  readonly checkInDate: string;
  readonly checkOutDate: string;
  readonly guests: number;
  readonly rooms: number;
  readonly page: number;
}

export interface ItineraryHotelSearch {
  searchStays(request: HotelStaySearchRequest): Promise<OwnerSearchPage>;
}

export const cabinClasses = ['Economy', 'PremiumEconomy', 'Business', 'First'] as const;
export type CabinClass = typeof cabinClasses[number];

/** ITN-26: one-way or round-trip flights to any of the destination airports, reusing the Flights search (FLT-11/12). */
export interface FlightTripSearchRequest {
  readonly originAirportCode: string;
  readonly destinationAirportCodes: readonly string[];
  readonly outboundDate: string;
  readonly returnDate: string | null;
  readonly passengerCount: number;
  readonly cabinClass: CabinClass | null;
  readonly page: number;
}

/** The outbound page and, for a round trip, the return page, as the Flights search returns them. */
export interface OwnerFlightSearchResult {
  readonly outbound: OwnerSearchPage;
  readonly return: OwnerSearchPage | null;
}

export interface ItineraryFlightSearch {
  searchFlights(request: FlightTripSearchRequest): Promise<OwnerFlightSearchResult>;
}

/** Used until Hotels exports its search: fails visibly instead of inventing results. */
export class UnavailableHotelSearch implements ItineraryHotelSearch {
  searchStays(): Promise<OwnerSearchPage> {
    return Promise.reject(new ApiException(503, 'HOTEL_SEARCH_UNAVAILABLE', 'Hotel search is not available to itineraries yet'));
  }
}

/** Used until Flights exports its search: fails visibly instead of inventing results. */
export class UnavailableFlightSearch implements ItineraryFlightSearch {
  searchFlights(): Promise<OwnerFlightSearchResult> {
    return Promise.reject(new ApiException(503, 'FLIGHT_SEARCH_UNAVAILABLE', 'Flight search is not available to itineraries yet'));
  }
}
