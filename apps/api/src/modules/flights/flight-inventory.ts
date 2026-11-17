import { Model, Types } from 'mongoose';
import type { FlightCabinClass } from './contracts';
import { OverdueHeldSeats, overdueHoldKey } from './flight-views';

interface HeldClaimRecord {
  readonly flightId: Types.ObjectId; readonly cabinClass: FlightCabinClass; readonly seatCount: number;
  readonly disposition: 'Held' | 'Booked' | 'Released' | 'Consumed';
}
/** The part of a flight booking that availability reads need. */
export interface BookingClaimRecord { readonly _id: Types.ObjectId; readonly inventoryClaims: readonly HeldClaimRecord[] }

/**
 * FLT-11/17: seats still marked Held by PendingPayment bookings whose hold deadline is at or before `now`.
 * The hold confirms only strictly before its deadline, so these seats are already claimable again.
 */
export async function readOverdueHeldSeats(bookings: Model<BookingClaimRecord>, flightIds: readonly Types.ObjectId[], now: Date): Promise<OverdueHeldSeats> {
  if (flightIds.length === 0) return new Map<string, number>();
  const overdue: BookingClaimRecord[] = await bookings.find(
    { status: 'PendingPayment', holdExpiresAt: { $lte: now }, inventoryClaims: { $elemMatch: { flightId: { $in: flightIds }, disposition: 'Held' } } },
    { inventoryClaims: 1 },
  ).lean<BookingClaimRecord[]>().exec();
  const wanted: Set<string> = new Set<string>(flightIds.map((id: Types.ObjectId): string => id.toHexString()));
  const totals: Map<string, number> = new Map<string, number>();
  for (const claim of overdue.flatMap((booking: BookingClaimRecord): readonly HeldClaimRecord[] => booking.inventoryClaims)) {
    const flightId: string = claim.flightId.toHexString();
    if (claim.disposition !== 'Held' || !wanted.has(flightId)) continue;
    const key: string = overdueHoldKey(flightId, claim.cabinClass);
    totals.set(key, (totals.get(key) ?? 0) + claim.seatCount);
  }
  return totals;
}
