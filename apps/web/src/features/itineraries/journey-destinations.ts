import type { Day } from '../../lib/planner-api';

import { cityCenter, type Coordinates } from '../../components/aero-destinations';

export { cityCenter, destinationProfile } from '../../components/aero-destinations';
export type { Coordinates, DestinationProfile, JourneyTheme } from '../../components/aero-destinations';

export interface AtlasCity {
  id: string;
  name: string;
  center: Coordinates | null;
  days: number[];
}

export function atlasCities(days: readonly Day[], name: (id: string) => string): AtlasCity[] {
  const ids = new Set(days.map(day => day.cityId));
  return Array.from(ids, (id): AtlasCity => ({
    id,
    name: name(id),
    center: cityCenter(id),
    days: days.filter(day => day.cityId === id).map(day => day.position),
  }));
}

export function journeyDate(date: string, options: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat('en-GB', { ...options, timeZone: 'UTC' }).format(new Date(date + 'T00:00:00Z'));
}

function monthDay(date: string): string {
  return journeyDate(date, { day: 'numeric', month: 'short' });
}

export function journeyRange(start: string, end: string): string {
  const last = journeyDate(end, { day: 'numeric', month: 'short', year: 'numeric' });
  if (start === end) return last;
  if (start.slice(0, 7) === end.slice(0, 7)) return journeyDate(start, { day: 'numeric' }) + '–' + last;
  if (start.slice(0, 4) === end.slice(0, 4)) return monthDay(start) + ' – ' + last;
  return journeyDate(start, { day: 'numeric', month: 'short', year: 'numeric' }) + ' – ' + last;
}

/** Consecutive known cities are schematic connections. Repeated cities share a marker. */
export function atlasRoute(days: readonly Day[]): Array<readonly [Coordinates, Coordinates]> {
  return days.flatMap((day, index): Array<readonly [Coordinates, Coordinates]> => {
    const previous = days[index - 1];
    if (!previous || previous.cityId === day.cityId) return [];
    const from = cityCenter(previous.cityId);
    const to = cityCenter(day.cityId);
    return from && to ? [[from, to]] : [];
  });
}
