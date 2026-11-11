import type { TransactionScope } from '../../database/transaction';
export type FlightCabinClass = 'Economy' | 'PremiumEconomy' | 'Business' | 'First';
export type FlightBookingStatus = 'PendingPayment' | 'Confirmed' | 'Completed' | 'Expired' | 'Cancelled';
export interface AirlinePolicyConfiguration {
  readonly extraBaggagePolicy: { readonly version: number } | null;
  readonly cancellationPolicy: { readonly version: number } | null;
}
export interface AirlineReadiness {
  readonly ready: boolean;
  readonly missingPolicies: readonly ('ExtraBaggagePolicy' | 'CancellationPolicy')[];
}
export interface FlightBookingFacts {
  readonly bookingId: string;
  readonly ownerId: string;
  readonly reference: string | null;
  readonly status: FlightBookingStatus;
  readonly totalUsdMinor: number;
  readonly holdExpiresAtEpochSeconds: number;
  readonly invalidated: boolean;
  readonly finalCompletionAt: string;
}
export interface FlightMembership {
  readonly flightId: string;
  readonly heldFromRevision: number;
  readonly heldUntilRevision: number | null;
  readonly confirmedFromRevision: number | null;
  readonly confirmedUntilRevision: number | null;
}
export interface FlightBookingReadOperations {
  readPaymentBookingFacts(bookingId: string, scope: TransactionScope): Promise<FlightBookingFacts>;
  hasIncompleteConfirmedBooking(ownerId: string, nowIso: string): Promise<boolean>;
}
/** FLT-01/03/19: missing provider configuration is explicit and never replaced by invented policy. */
export function airlineReadiness(configuration: AirlinePolicyConfiguration): AirlineReadiness {
  const missingPolicies: ('ExtraBaggagePolicy' | 'CancellationPolicy')[] = [
    ...(configuration.extraBaggagePolicy === null ? ['ExtraBaggagePolicy' as const] : []),
    ...(configuration.cancellationPolicy === null ? ['CancellationPolicy' as const] : []),
  ];
  return { ready: missingPolicies.length === 0, missingPolicies };
}
/** FLT-06/09: source events use the flight revision at commit, even after membership is later closed. */
export function heldMembershipIncludesRevision(membership: FlightMembership, sourceRevision: number): boolean {
  return sourceRevision >= membership.heldFromRevision && (membership.heldUntilRevision === null || sourceRevision < membership.heldUntilRevision);
}
/** FLT-06/09: confirmed membership is a separate half-open interval; consumed outbound history is retained. */
export function confirmedMembershipIncludesRevision(membership: FlightMembership, sourceRevision: number): boolean {
  return membership.confirmedFromRevision !== null && sourceRevision >= membership.confirmedFromRevision
    && (membership.confirmedUntilRevision === null || sourceRevision < membership.confirmedUntilRevision);
}
export interface AdultSeatPriceCandidate {
  readonly scheduled: boolean;
  readonly providerActive: boolean;
  readonly policiesReady: boolean;
  readonly departureEpochSeconds: number;
  readonly availableSeatCount: number;
  readonly adultFareUsdMinor: number;
}
/** FLT-15: search qualifies adult-seat fare per leg; exact passenger and baggage charges belong to preview/hold. */
export function qualifiesAdultSeatPrice(candidate: AdultSeatPriceCandidate, nowEpochSeconds: number, minimumUsdMinor: number | null, maximumUsdMinor: number | null): boolean {
  return candidate.scheduled && candidate.providerActive && candidate.policiesReady && candidate.departureEpochSeconds > nowEpochSeconds
    && candidate.availableSeatCount > 0 && Number.isSafeInteger(candidate.adultFareUsdMinor) && candidate.adultFareUsdMinor > 0
    && (minimumUsdMinor === null || candidate.adultFareUsdMinor >= minimumUsdMinor)
    && (maximumUsdMinor === null || candidate.adultFareUsdMinor <= maximumUsdMinor);
}
/** FLT-06: provider cancellation refunds the whole paid booking even if the outbound segment was consumed. */
export function providerCancelledFlightRefundUsdMinor(originalPaidUsdMinor: number): number {
  if (!Number.isSafeInteger(originalPaidUsdMinor) || originalPaidUsdMinor <= 0) throw new RangeError('Original paid flight amount must be a positive safe integer in USD minor units.');
  return originalPaidUsdMinor;
}
