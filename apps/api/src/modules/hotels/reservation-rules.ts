/**
 * Pure hotel reservation lifecycle rules (HTL-20/21/22/23). Callers pass the clock and every fact explicitly.
 */

export type BookingStatus = 'PendingPayment' | 'Confirmed' | 'Completed' | 'Expired' | 'Cancelled';
export type BookingGroup = 'Upcoming' | 'Past' | 'Cancelled' | 'PendingPayment' | 'Expired';

/** The lifecycle facts needed to decide what a reservation currently is. */
export interface LifecycleFacts {
  readonly status: BookingStatus;
  readonly holdExpiresAt: Date;
  readonly effectiveCompletionAt: Date;
}

/** One accepted cancellation tier (days before the local check-in date, percentage refunded). */
export interface AcceptedTier {
  readonly daysBefore: number;
  readonly refundPercentage: number;
}

const MILLISECONDS_PER_DAY: number = 86_400_000;

/**
 * HTL-18/20/23 "reconciled" status: a hold past its fixed deadline is Expired and a Confirmed stay past its
 * accepted local checkout instant is Completed, even before a background job has stored the change.
 */
export function effectiveStatus(booking: LifecycleFacts, now: Date): BookingStatus {
  if (booking.status === 'PendingPayment' && booking.holdExpiresAt.getTime() <= now.getTime()) return 'Expired';
  if (booking.status === 'Confirmed' && booking.effectiveCompletionAt.getTime() <= now.getTime()) return 'Completed';
  return booking.status;
}

/** HTL-20: Upcoming (Confirmed, including an ongoing stay), Past (Completed), Cancelled, PendingPayment, Expired. */
export function bookingGroup(status: BookingStatus): BookingGroup {
  if (status === 'Confirmed') return 'Upcoming';
  if (status === 'Completed') return 'Past';
  return status;
}

/**
 * MongoDB filter for one group, using the same reconciliation as `effectiveStatus` so stored-but-stale states
 * land in the right group.
 */
export function groupFilter(group: BookingGroup, now: Date): Record<string, unknown> {
  if (group === 'Upcoming') return { status: 'Confirmed', effectiveCompletionAt: { $gt: now } };
  if (group === 'Past') return { $or: [{ status: 'Completed' }, { status: 'Confirmed', effectiveCompletionAt: { $lte: now } }] };
  if (group === 'PendingPayment') return { status: 'PendingPayment', holdExpiresAt: { $gt: now } };
  if (group === 'Expired') return { $or: [{ status: 'Expired' }, { status: 'PendingPayment', holdExpiresAt: { $lte: now } }] };
  return { status: 'Cancelled' };
}

/** Whole calendar days from local date `from` to local date `to` (both YYYY-MM-DD). */
export function calendarDaysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / MILLISECONDS_PER_DAY);
}

/** HTL-10/21 (same rule as FLT-09): the tier with the highest threshold not above the days left; none means 0%. */
export function selectRefundPercentage(tiers: readonly AcceptedTier[], daysBeforeCheckIn: number): number {
  const applicable: AcceptedTier[] = tiers.filter((tier: AcceptedTier): boolean => tier.daysBefore <= daysBeforeCheckIn);
  if (applicable.length === 0) return 0;
  return applicable.reduce((best: AcceptedTier, tier: AcceptedTier): AcceptedTier => tier.daysBefore > best.daysBefore ? tier : best).refundPercentage;
}

/**
 * HTL-21/PAY-03: refund of the full accepted total for a tier percentage, rounded half-up to whole cents
 * (BACKEND money rule); 100% returns the exact total. Integer arithmetic on basis points avoids float error.
 */
export function refundUsdMinor(totalUsdMinor: number, refundPercentage: number): number {
  const basisPoints: bigint = BigInt(Math.round(refundPercentage * 100));
  return Number((BigInt(totalUsdMinor) * basisPoints + 5_000n) / 10_000n);
}
