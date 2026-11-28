import type { SummaryCategory } from './budget-summary';

/** ITN-27: the booking kinds that can be linked to an itinerary day. */
export const linkedBookingKinds = ['Flight', 'Hotel'] as const;
export type LinkedBookingKind = typeof linkedBookingKinds[number];

/** The owner-reported booking statuses (Flights and Hotels use the same set). */
export type LinkedBookingStatus = 'PendingPayment' | 'Confirmed' | 'Completed' | 'Expired' | 'Cancelled';

/**
 * ITN-27: only Confirmed or Completed bookings can be newly linked. Existing links remain after cancellation;
 * bookingBudgetMinor determines their retained cost using successful refunds from Payments.
 */
export function bookingCountsInBudget(status: LinkedBookingStatus): boolean {
  return status === 'Confirmed' || status === 'Completed';
}

/** ITN-27: a hotel stay counts as Accommodation and a flight as IntercityTransport, the existing summary categories. */
export function linkedBookingCategory(kind: LinkedBookingKind): SummaryCategory {
  return kind === 'Hotel' ? 'Accommodation' : 'IntercityTransport';
}

/** ITN-27: an owner's whole-cent USD total as an exact decimal string with two fraction digits, for example 8010 -> "80.10". */
export function usdMinorToDecimal(totalUsdMinor: number): string {
  if (!Number.isSafeInteger(totalUsdMinor) || totalUsdMinor < 0) throw new Error(`Invalid USD minor amount ${totalUsdMinor}`);
  const digits: string = String(totalUsdMinor).padStart(3, '0');
  return `${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

/** ITN-27: cancelled bookings retain their actual cost until Payments confirms a refund; other unpaid states count zero. */
export function bookingBudgetMinor(status: LinkedBookingStatus, totalUsdMinor: number, refundedUsdMinor: number): number {
  if (!Number.isSafeInteger(refundedUsdMinor) || refundedUsdMinor < 0 || refundedUsdMinor > totalUsdMinor) throw new Error('Booking refunds must be whole USD cents within the booking total');
  return status === 'Cancelled' ? totalUsdMinor - refundedUsdMinor : bookingCountsInBudget(status) ? totalUsdMinor : 0;
}
