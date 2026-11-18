import type { Types } from 'mongoose';
import { deriveDayDate } from './itinerary-rules';
import type { ItineraryDayRecord, ItineraryRecord } from './persistence/itinerary.records';

export interface AuthorView {
  readonly id: string | null;
  readonly name: string;
}

export interface DayView {
  readonly id: string;
  readonly position: number;
  readonly date: string;
  readonly cityId: string;
  readonly notes?: string;
  readonly activities: readonly string[];
}

export interface ItineraryView {
  readonly id: string;
  readonly owner: AuthorView;
  readonly title: string;
  readonly countryCodes: readonly string[];
  readonly startDate: string;
  readonly days: readonly DayView[];
  readonly visibility: 'Private' | 'Public';
  readonly moderationState: 'Visible' | 'Hidden';
  readonly cloneAttribution: null;
  readonly updatedAt: string;
}

/** ITN-05/08: number and date derive from the start date and the day's place in the ordered list. */
function toDayView(day: ItineraryDayRecord, startDate: string, index: number): DayView {
  const position: number = index + 1;
  return {
    id: day._id.toHexString(), position, date: deriveDayDate(startDate, position), cityId: day.cityId,
    ...(day.notes === undefined ? {} : { notes: day.notes }),
    activities: [],
  };
}

/** ITN-01/03: the owner's representation of an itinerary. Activity IDs are filled in by the activities slice. */
export function toItineraryView(record: ItineraryRecord, owner: AuthorView): ItineraryView {
  if (record.cloneAttribution !== null) throw new Error('Clone attribution responses are delivered with ITN-25/26 (issue 18)');
  return {
    id: record._id.toHexString(), owner, title: record.title, countryCodes: [...record.countryCodes], startDate: record.startDate,
    days: record.days.map((day: ItineraryDayRecord, index: number): DayView => toDayView(day, record.startDate, index)),
    visibility: record.visibility, moderationState: record.moderationState, cloneAttribution: null,
    updatedAt: record.updatedAt.toISOString(),
  };
}

/** ITN-05: the representation of one day of an itinerary, or null when the itinerary has no such day. */
export function toSingleDayView(record: ItineraryRecord, dayId: Types.ObjectId): DayView | null {
  const index: number = record.days.findIndex((day: ItineraryDayRecord): boolean => day._id.equals(dayId));
  const day: ItineraryDayRecord | undefined = record.days[index];
  return day === undefined ? null : toDayView(day, record.startDate, index);
}

/** ITN-03: the contract fixes the list page size at ten. */
export const itineraryPageSize: number = 10;

export interface ItineraryPageView {
  readonly items: readonly ItineraryView[];
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
}