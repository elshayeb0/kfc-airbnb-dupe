import { maximumItineraryDays } from './persistence/itineraries.schemas';

const millisecondsPerDay: number = 24 * 60 * 60 * 1000;

/**
 * ITN-05/ITN-08: a day's calendar date derives from the itinerary start date and its 1-based position.
 * Dates are calendar values, so the arithmetic runs in UTC and never depends on the server time zone.
 */
export function deriveDayDate(startDate: string, position: number): string {
  if (!Number.isInteger(position) || position < 1 || position > maximumItineraryDays) {
    throw new RangeError(`Day position must be an integer from 1 to ${maximumItineraryDays}`);
  }
  const start: Date = new Date(`${startDate}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || Number.isNaN(start.getTime()) || start.toISOString().slice(0, 10) !== startDate) {
    throw new RangeError('Start date must be a valid YYYY-MM-DD calendar date');
  }
  return new Date(start.getTime() + (position - 1) * millisecondsPerDay).toISOString().slice(0, 10);
}


/**
 * ITN-08: a reorder request must list every current day ID exactly once, in any order.
 * Unknown, missing and repeated IDs all make the request invalid.
 */
export function isExactDayPermutation(currentDayIds: readonly string[], requestedDayIds: readonly string[]): boolean {
  const requested: ReadonlySet<string> = new Set(requestedDayIds);
  return requested.size === requestedDayIds.length
    && requestedDayIds.length === currentDayIds.length
    && currentDayIds.every((dayId: string): boolean => requested.has(dayId));
}

/**
 * ITN-01/ITN-05 (C-05): a country cannot be removed while a day's city still belongs to it.
 * Receives the country of each day's city and returns the sorted, de-duplicated countries that would be orphaned.
 */
export function countriesRemovedWhileInUse(nextCountryCodes: readonly string[], dayCityCountryCodes: readonly string[]): readonly string[] {
  const selected: ReadonlySet<string> = new Set(nextCountryCodes);
  return [...new Set(dayCityCountryCodes)].filter((countryCode: string): boolean => !selected.has(countryCode)).sort();
}