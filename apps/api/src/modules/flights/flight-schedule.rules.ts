import { ApiException } from '../../platform/http';
import { passengerCategory } from './flight-booking.rules';
import type { FlightBookingRecord, StoredPassenger, StoredSegment } from './flight-booking.records';

export interface ProposedSchedule { readonly flightId: string; readonly departureAt: Date; readonly arrivalAt: Date; readonly departureLocalDate: string }
/** Current times of the other leg of a round trip, keyed by flight id. */
export type OtherLegTimes = ReadonlyMap<string, { readonly departureAt: Date; readonly arrivalAt: Date }>;

/**
 * FLT-05/12: a schedule edit must keep every existing booking valid, including Cancelled and Expired history:
 * each passenger keeps the type priced for that leg, and a round trip still returns after the outbound lands.
 */
export function assertScheduleCompatible(bookings: readonly FlightBookingRecord[], proposed: ProposedSchedule, otherLegs: OtherLegTimes): void {
  for (const booking of bookings) {
    const index: number = booking.segments.findIndex((segment: StoredSegment): boolean => segment.flightId.toHexString() === proposed.flightId);
    const segment: StoredSegment | undefined = booking.segments[index];
    if (segment === undefined) continue;
    for (const charge of segment.passengerCharges) {
      const passenger: StoredPassenger | undefined = booking.passengers.find((candidate: StoredPassenger): boolean => candidate.passengerId.equals(charge.passengerId));
      if (passenger === undefined) throw new Error(`Booking ${booking._id.toHexString()} has a charge without a passenger`);
      if (passengerCategory(passenger.dateOfBirth, proposed.departureLocalDate) !== charge.category) {
        throw new ApiException(409, 'SCHEDULE_CHANGES_PASSENGER_TYPE', 'The new departure date would change the passenger type of an existing booking');
      }
    }
    const other: StoredSegment | undefined = booking.segments[index === 0 ? 1 : 0];
    if (other === undefined) continue;
    const otherTimes = otherLegs.get(other.flightId.toHexString());
    if (otherTimes === undefined) throw new Error(`Other leg ${other.flightId.toHexString()} of booking ${booking._id.toHexString()} is missing`);
    const ordered: boolean = index === 0 ? proposed.arrivalAt.getTime() < otherTimes.departureAt.getTime() : proposed.departureAt.getTime() > otherTimes.arrivalAt.getTime();
    if (!ordered) throw new ApiException(409, 'SCHEDULE_BREAKS_ROUND_TRIP', 'The new times would put a booked return flight before the outbound arrival');
  }
}
