import type { TransactionScope } from '../../database/transaction';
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
