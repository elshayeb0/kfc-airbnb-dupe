import type { Types } from 'mongoose';
import type { AuthorDirectory } from './author-directory';
import { deriveDayDate } from './itinerary-rules';
import type { CloneAttributionRecord, ItineraryDayRecord, ItineraryRecord } from './persistence/itinerary.records';

export interface AuthorView {
  readonly id: string | null;
  readonly name: string;
}

/** ITN-21: root creator and immediate source of a clone, with their current public names. */
export interface CloneAttributionView {
  readonly originalItineraryId: string;
  readonly originalAuthor: AuthorView;
  readonly sourceItineraryId: string;
  readonly sourceAuthor: AuthorView;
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
  readonly cloneAttribution: CloneAttributionView | null;
  readonly updatedAt: string;
}

/** ITN-10: activity IDs of each day, keyed by the day ID in hexadecimal, oldest activity first. */
export type ActivityIdsByDay = ReadonlyMap<string, readonly string[]>;

/** The stored link of one activity to its day, as read for building day views. */
export interface ActivityDayLink {
  readonly _id: Types.ObjectId;
  readonly dayId: Types.ObjectId;
}

/** ITN-10: group activity links (already sorted oldest first) by their day. */
export function groupActivityIds(links: readonly ActivityDayLink[]): ActivityIdsByDay {
  const grouped: Map<string, string[]> = new Map();
  for (const link of links) {
    const dayId: string = link.dayId.toHexString();
    grouped.set(dayId, [...(grouped.get(dayId) ?? []), link._id.toHexString()]);
  }
  return grouped;
}

/** ITN-05/08: number and date derive from the start date and the day's place in the ordered list. */
function toDayView(day: ItineraryDayRecord, startDate: string, index: number, activityIds: ActivityIdsByDay): DayView {
  const position: number = index + 1;
  const id: string = day._id.toHexString();
  return {
    id, position, date: deriveDayDate(startDate, position), cityId: day.cityId,
    ...(day.notes === undefined ? {} : { notes: day.notes }),
    activities: [...(activityIds.get(id) ?? [])],
  };
}

/** ITN-21: the account IDs whose names a view of these itineraries needs for clone attribution. */
export function attributionAuthorIds(records: readonly ItineraryRecord[]): string[] {
  return records.flatMap((record: ItineraryRecord): string[] => (record.cloneAttribution === null ? []
    : [record.cloneAttribution.originalAuthorId.toHexString(), record.cloneAttribution.sourceAuthorId.toHexString()]));
}

function authorFrom(authors: AuthorDirectory, accountId: Types.ObjectId): AuthorView {
  const author: AuthorView | undefined = authors.get(accountId.toHexString());
  if (author === undefined) throw new Error(`Author ${accountId.toHexString()} was not loaded for clone attribution`);
  return author;
}

function toAttributionView(attribution: CloneAttributionRecord, authors: AuthorDirectory): CloneAttributionView {
  return {
    originalItineraryId: attribution.originalItineraryId.toHexString(), originalAuthor: authorFrom(authors, attribution.originalAuthorId),
    sourceItineraryId: attribution.sourceItineraryId.toHexString(), sourceAuthor: authorFrom(authors, attribution.sourceAuthorId),
  };
}

/** ITN-01/03/21: the representation of an itinerary, with each day's activity IDs and any clone attribution. */
export function toItineraryView(record: ItineraryRecord, owner: AuthorView, activityIds: ActivityIdsByDay, authors: AuthorDirectory): ItineraryView {
  return {
    id: record._id.toHexString(), owner, title: record.title, countryCodes: [...record.countryCodes], startDate: record.startDate,
    days: record.days.map((day: ItineraryDayRecord, index: number): DayView => toDayView(day, record.startDate, index, activityIds)),
    visibility: record.visibility, moderationState: record.moderationState,
    cloneAttribution: record.cloneAttribution === null ? null : toAttributionView(record.cloneAttribution, authors),
    updatedAt: record.updatedAt.toISOString(),
  };
}

/** ITN-05: the representation of one day of an itinerary, or null when the itinerary has no such day. */
export function toSingleDayView(record: ItineraryRecord, dayId: Types.ObjectId, activityIds: ActivityIdsByDay): DayView | null {
  const index: number = record.days.findIndex((day: ItineraryDayRecord): boolean => day._id.equals(dayId));
  const day: ItineraryDayRecord | undefined = record.days[index];
  return day === undefined ? null : toDayView(day, record.startDate, index, activityIds);
}

/** ITN-03: the contract fixes the list page size at ten. */
export const itineraryPageSize: number = 10;

export interface ItineraryPageView {
  readonly items: readonly ItineraryView[];
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
}