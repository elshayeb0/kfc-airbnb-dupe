import { ClientSession, Model, Types } from 'mongoose';
import type { FlightCabinClass } from './contracts';
import { FlightBookingRecord, releaseHeldClaims, StoredClaim, StoredMembership } from './flight-booking.records';
import { FlightRecord, OverdueHeldSeats, overdueHoldKey } from './flight-views';


/**
 * FLT-11/17: seats still marked Held by PendingPayment bookings whose hold deadline is at or before `now`.
 * The hold confirms only strictly before its deadline, so these seats are already claimable again.
 */
export async function readOverdueHeldSeats(bookings: Model<FlightBookingRecord>, flightIds: readonly Types.ObjectId[], now: Date): Promise<OverdueHeldSeats> {
  if (flightIds.length === 0) return new Map<string, number>();
  const overdue: Pick<FlightBookingRecord, 'inventoryClaims'>[] = await bookings.find(
    { status: 'PendingPayment', holdExpiresAt: { $lte: now }, inventoryClaims: { $elemMatch: { flightId: { $in: flightIds }, disposition: 'Held' } } },
    { inventoryClaims: 1 },
  ).lean<Pick<FlightBookingRecord, 'inventoryClaims'>[]>().exec();
  const wanted: Set<string> = new Set<string>(flightIds.map((id: Types.ObjectId): string => id.toHexString()));
  const totals: Map<string, number> = new Map<string, number>();
  for (const claim of overdue.flatMap((booking: Pick<FlightBookingRecord, 'inventoryClaims'>): readonly StoredClaim[] => booking.inventoryClaims)) {
    const flightId: string = claim.flightId.toHexString();
    if (claim.disposition !== 'Held' || !wanted.has(flightId)) continue;
    const key: string = overdueHoldKey(flightId, claim.cabinClass);
    totals.set(key, (totals.get(key) ?? 0) + claim.seatCount);
  }
  return totals;
}

/** FLT-22/23/26/06: a seat move the stored counters cannot cover; an inventory integrity failure, never a retryable conflict. */
export class SeatCounterIntegrityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SeatCounterIntegrityError';
  }
}

/** A change to one cabin's counters; negative values release seats. */
export interface SeatMove { readonly flightId: Types.ObjectId; readonly cabinClass: FlightCabinClass; readonly heldDelta: number; readonly bookedDelta: number }

/**
 * FLT-22/23/26/06: move seats of one flight cabin inside the caller's transaction and return the new flight revision.
 * The filter refuses a move that would make a counter negative, so a double release fails visibly instead of corrupting inventory.
 */
export async function moveSeats(flights: Model<FlightRecord>, move: SeatMove, session: ClientSession): Promise<number> {
  const updated: Pick<FlightRecord, 'revision'> | null = await flights.findOneAndUpdate(
    { _id: move.flightId, cabins: { $elemMatch: { cabinClass: move.cabinClass, heldSeats: { $gte: Math.max(0, -move.heldDelta) }, bookedSeats: { $gte: Math.max(0, -move.bookedDelta) } } } },
    { $inc: { 'cabins.$[cabin].heldSeats': move.heldDelta, 'cabins.$[cabin].bookedSeats': move.bookedDelta, revision: 1 } },
    { arrayFilters: [{ 'cabin.cabinClass': move.cabinClass }], session, returnDocument: 'after', projection: { revision: 1 } },
  ).lean<Pick<FlightRecord, 'revision'>>().exec();
  if (!updated) throw new SeatCounterIntegrityError(`Seat counters of flight ${move.flightId.toHexString()} ${move.cabinClass} do not cover the requested move`);
  return updated.revision;
}

/** FLT-06/22, ACC-12/15/16: release the entire pending flight itinerary inside the caller's transaction. */
export async function releaseFlightHoldClaims(
  flights: Model<FlightRecord>, booking: FlightBookingRecord, at: Date, session: ClientSession,
): Promise<{ readonly claims: StoredClaim[]; readonly memberships: StoredMembership[] }> {
  const revisions: Map<string, number> = new Map<string, number>();
  for (const claim of booking.inventoryClaims) {
    if (claim.disposition !== 'Held') continue;
    revisions.set(claim.flightId.toHexString(), await moveSeats(flights, {
      flightId: claim.flightId, cabinClass: claim.cabinClass, heldDelta: -claim.seatCount, bookedDelta: 0,
    }, session));
  }
  return releaseHeldClaims(booking, revisions, at);
}
