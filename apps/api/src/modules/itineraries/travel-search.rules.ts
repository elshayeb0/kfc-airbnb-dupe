import { nextCalendarDate } from './budget-summary';

/** One day of an itinerary in order, with its derived date. */
export interface DatedDay {
  readonly id: string;
  readonly cityId: string;
  readonly date: string;
}

export type CityGroupStay =
  | { readonly kind: 'Stay'; readonly cityId: string; readonly checkInDate: string; readonly checkOutDate: string }
  | { readonly kind: 'UnknownDay' }
  | { readonly kind: 'NotGroupStart' };

/**
 * ITN-25 (with ITN-09 grouping): the stay for the city group that starts at the given day. Check-in is that day's
 * date and check-out is the day after the group's last day. The day must open a run of consecutive same-city days.
 */
export function cityGroupStay(days: readonly DatedDay[], groupFirstDayId: string): CityGroupStay {
  const start: number = days.findIndex((day: DatedDay): boolean => day.id === groupFirstDayId);
  const first: DatedDay | undefined = days[start];
  if (first === undefined) return { kind: 'UnknownDay' };
  if (days[start - 1]?.cityId === first.cityId) return { kind: 'NotGroupStart' };
  let last: DatedDay = first;
  for (const day of days.slice(start + 1)) {
    if (day.cityId !== first.cityId) break;
    last = day;
  }
  return { kind: 'Stay', cityId: first.cityId, checkInDate: first.date, checkOutDate: nextCalendarDate(last.date) };
}

export type TripKind = 'OneWay' | 'RoundTrip';

export type TripDates =
  | { readonly kind: 'Dates'; readonly outboundDate: string; readonly returnDate: string | null }
  | { readonly kind: 'Invalid'; readonly field: 'returnDate' | 'outboundDate'; readonly code: string; readonly message: string };

/**
 * ITN-26: the outbound date defaults to the itinerary start date and, for a round trip, the return date defaults to the
 * last day's date. A one-way trip takes no return date, and a return may not be before the outbound date.
 */
export function tripDates(trip: TripKind, startDate: string, lastDayDate: string, outboundDate: string | null, returnDate: string | null): TripDates {
  const outbound: string = outboundDate ?? startDate;
  if (trip === 'OneWay') {
    return returnDate === null ? { kind: 'Dates', outboundDate: outbound, returnDate: null }
      : { kind: 'Invalid', field: 'returnDate', code: 'oneWayReturn', message: 'A one-way search takes no return date' };
  }
  const inbound: string = returnDate ?? lastDayDate;
  return inbound < outbound
    ? { kind: 'Invalid', field: 'returnDate', code: 'returnBeforeOutbound', message: 'The return date must not be before the outbound date' }
    : { kind: 'Dates', outboundDate: outbound, returnDate: inbound };
}
