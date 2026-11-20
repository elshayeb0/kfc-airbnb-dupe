import { ApiException } from '../../platform/http';
import type { FlightCabinClass } from './contracts';

export const flightSorts = ['PriceAsc', 'PriceDesc', 'DurationAsc', 'DepartureAsc'] as const;
export type FlightSort = typeof flightSorts[number];
export const flightPageSize: number = 10;

/**
 * FLT-11/12/15: normalized search criteria; optional filters are explicit nulls.
 * A leg may depart from or arrive at several airports (ITN-26: any airport of a city); they are searched and paged together.
 */
export interface FlightSearchCriteria {
  readonly departureAirportCodes: readonly string[]; readonly arrivalAirportCodes: readonly string[];
  readonly departureDate: string; readonly returnDate: string | null; readonly passengerCount: number;
  readonly cabinClass: FlightCabinClass | null;
  readonly minPriceUsdMinor: number | null; readonly maxPriceUsdMinor: number | null;
  readonly sort: FlightSort; readonly page: number;
}

/** One flight that matched, with the values the sort needs. */
export interface RankedFlight {
  readonly flightId: string; readonly priceUsdMinor: number; readonly durationMinutes: number; readonly departureEpochMs: number;
}
export interface PageSlice<T> { readonly items: readonly T[]; readonly page: number; readonly pageSize: number; readonly total: number }

/** GEN-06/FLT-11: a local calendar date must be real (2030-02-30 is rejected). */
export function assertLocalDate(value: string, field: string): void {
  const match: RegExpMatchArray | null = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const valid: boolean = match !== null && new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))).toISOString().slice(0, 10) === value;
  if (!valid) throw new ApiException(400, 'INVALID_LOCAL_DATE', `${field} must be a real calendar date (YYYY-MM-DD)`);
}

/** FLT-11/12/15: cross-field rules for every caller, not only the HTTP query DTO. */
export function assertSearchCriteria(criteria: FlightSearchCriteria): void {
  assertLocalDate(criteria.departureDate, 'departureDate');
  if (criteria.returnDate !== null) {
    assertLocalDate(criteria.returnDate, 'returnDate');
    if (criteria.returnDate < criteria.departureDate) throw new ApiException(400, 'INVALID_RETURN_DATE', 'Return date cannot be before the departure date');
  }
  for (const [codes, field] of [[criteria.departureAirportCodes, 'Departure'], [criteria.arrivalAirportCodes, 'Arrival']] as const) {
    if (codes.length === 0) throw new ApiException(400, 'AIRPORT_REQUIRED', `${field} airport is required`);
    if (new Set(codes).size !== codes.length) throw new ApiException(400, 'DUPLICATE_AIRPORT', `${field} airports must not repeat`);
  }
  if (criteria.departureAirportCodes.some((code: string): boolean => criteria.arrivalAirportCodes.includes(code))) throw new ApiException(400, 'SAME_AIRPORTS', 'Departure and arrival airports must differ');
  if (!Number.isSafeInteger(criteria.passengerCount) || criteria.passengerCount < 1) throw new ApiException(400, 'INVALID_PASSENGER_COUNT', 'Passenger count must be a whole number of at least 1');
  if (!Number.isSafeInteger(criteria.page) || criteria.page < 1) throw new ApiException(400, 'INVALID_PAGE', 'Page must be a whole number of at least 1');
  if (criteria.minPriceUsdMinor !== null && criteria.maxPriceUsdMinor !== null && criteria.minPriceUsdMinor > criteria.maxPriceUsdMinor) {
    throw new ApiException(400, 'INVALID_PRICE_RANGE', 'Minimum price cannot be greater than maximum price');
  }
}

/** FLT-12: the return leg searches the reverse route on the return date with the same filters. */
export function returnLegCriteria(criteria: FlightSearchCriteria, returnDate: string): FlightSearchCriteria {
  return { ...criteria, departureAirportCodes: criteria.arrivalAirportCodes, arrivalAirportCodes: criteria.departureAirportCodes, departureDate: returnDate, returnDate: null };
}

function compareRanked(sort: FlightSort): (left: RankedFlight, right: RankedFlight) => number {
  const primary = (left: RankedFlight, right: RankedFlight): number => {
    if (sort === 'PriceAsc') return left.priceUsdMinor - right.priceUsdMinor;
    if (sort === 'PriceDesc') return right.priceUsdMinor - left.priceUsdMinor;
    if (sort === 'DurationAsc') return left.durationMinutes - right.durationMinutes;
    return 0;
  };
  // Ties break by departure then id, so a page is stable between requests.
  return (left: RankedFlight, right: RankedFlight): number => primary(left, right)
    || left.departureEpochMs - right.departureEpochMs
    || (left.flightId < right.flightId ? -1 : left.flightId > right.flightId ? 1 : 0);
}

/** FLT-15/GEN-05: stable sort, then a page of 10 with the total before paging. */
export function sortAndPage(ranked: readonly RankedFlight[], sort: FlightSort, page: number): PageSlice<RankedFlight> {
  const sorted: RankedFlight[] = [...ranked].sort(compareRanked(sort));
  const start: number = (page - 1) * flightPageSize;
  return { items: sorted.slice(start, start + flightPageSize), page, pageSize: flightPageSize, total: sorted.length };
}
