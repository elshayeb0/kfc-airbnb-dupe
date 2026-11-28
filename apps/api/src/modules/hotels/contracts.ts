import type { TransactionScope } from '../../database/transaction';
import type { HotelPage } from './hotels.dto';

/** HTL-11: a stay search requested by another domain (ITN-25 itinerary days). Checkout is excluded. */
export interface HotelStaySearch {
  readonly cityId: string;
  readonly checkInDate: string;
  readonly checkOutDate: string;
  readonly guests: number;
  readonly rooms: number;
  readonly page: number;
}
/**
 * HTL-11/ITN-25: the only hotel search operation other domains may call. It applies every hotel
 * availability, price and past-date rule and returns the same ten-per-page HotelPage as GET /hotels/search.
 */
export interface HotelSearchOperations {
  searchStays(request: HotelStaySearch, now: Date): Promise<HotelPage>;
}
/** Injection token other modules use; they depend on HotelSearchOperations, never on HotelsService. */
export const HOTEL_SEARCH_OPERATIONS: unique symbol = Symbol('HOTEL_SEARCH_OPERATIONS');
/** HTL-02/BON-02: the public identity of a hotel another domain may show: its id and current name only. */
export interface PublicHotelSummary {
  readonly hotelId: string;
  readonly name: string;
}
/** HTL-02/BON-02: at most this many ids per call, so one read stays one bounded `$in` query. */
export const MAX_PUBLIC_HOTEL_SUMMARY_IDS: number = 500;
/**
 * HTL-02/BON-02: the only hotel read Favourites may call. It answers the hotels that are publicly readable now
 * (status Active, the same rule as public GET /hotels/:id) and silently omits deactivated or unknown ones, so a caller
 * cannot learn why a hotel is missing. It never exposes hotel persistence.
 */
export interface PublicHotelSummaries {
  readPublicHotelSummaries(hotelIds: readonly string[]): Promise<readonly PublicHotelSummary[]>;
}
export const PUBLIC_HOTEL_SUMMARIES: unique symbol = Symbol('PUBLIC_HOTEL_SUMMARIES');
export interface HotelPolicyConfiguration {
  readonly checkInTime: string | null;
  readonly checkOutTime: string | null;
  readonly cancellationPolicy: { readonly version: number } | null;
}
export interface HotelReadiness {
  readonly ready: boolean;
  readonly missingPolicies: readonly ('CheckInTime' | 'CheckOutTime' | 'CancellationPolicy')[];
}
export interface HotelBookingFacts {
  readonly bookingId: string;
  readonly ownerId: string;
  readonly hotelId: string;
  readonly reference: string | null;
  readonly status: 'PendingPayment' | 'Confirmed' | 'Completed' | 'Expired' | 'Cancelled';
  readonly totalUsdMinor: number;
  readonly holdExpiresAtEpochSeconds: number;
  readonly invalidated: boolean;
  readonly finalCompletionAt: string;
}
export interface HotelBookingReadOperations {
  readPaymentBookingFacts(bookingId: string, scope: TransactionScope): Promise<HotelBookingFacts>;
  hasIncompleteConfirmedBooking(ownerId: string, nowIso: string): Promise<boolean>;
}
export interface HotelCalendarEntry {
  readonly roomId: string;
  readonly stayDate: string;
  readonly state: 'Available' | 'Held' | 'Booked' | 'Blocked' | 'Unavailable';
  readonly bookingReference: string | null;
}
/** HTL-01/11/18: administrators may create unconfigured profiles; readiness requires moderator policy configuration. */
export function hotelReadiness(configuration: HotelPolicyConfiguration): HotelReadiness {
  const missingPolicies: ('CheckInTime' | 'CheckOutTime' | 'CancellationPolicy')[] = [
    ...(configuration.checkInTime === null ? ['CheckInTime' as const] : []),
    ...(configuration.checkOutTime === null ? ['CheckOutTime' as const] : []),
    ...(configuration.cancellationPolicy === null ? ['CancellationPolicy' as const] : []),
  ];
  return { ready: missingPolicies.length === 0, missingPolicies };
}
