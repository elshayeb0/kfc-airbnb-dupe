import { createHash } from 'node:crypto';
import { maximumItineraryDays } from './persistence/itineraries.schemas';
import type { ItineraryDayRecord } from './persistence/itinerary.records';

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

/** ITN-05: the editable fields of a day. An omitted field stays as it is; empty notes clear the stored notes. */
export interface DayChanges {
  readonly cityId?: string;
  readonly notes?: string;
}

/** ITN-05: returns the day with the changes applied without modifying the input; cleared notes are removed, never stored empty. */
export function applyDayChanges(day: ItineraryDayRecord, changes: DayChanges): ItineraryDayRecord {
  const notes: string | undefined = changes.notes === undefined ? day.notes : changes.notes;
  return { _id: day._id, cityId: changes.cityId ?? day.cityId, ...(notes === undefined || notes === '' ? {} : { notes }) };
}

/**
 * ITN-01/ITN-05 (C-05): a country cannot be removed while a day's city still belongs to it.
 * Receives the country of each day's city and returns the sorted, de-duplicated countries that would be orphaned.
 */
export function countriesRemovedWhileInUse(nextCountryCodes: readonly string[], dayCityCountryCodes: readonly string[]): readonly string[] {
  const selected: ReadonlySet<string> = new Set(nextCountryCodes);
  return [...new Set(dayCityCountryCodes)].filter((countryCode: string): boolean => !selected.has(countryCode)).sort();
}


/** ITN-01: how long an idempotency record guarantees deduplication. */
export const creationRecordRetentionDays: number = 30;

/** ITN-01: the validated, normalized fields that identify one itinerary-creation request. */
export interface ItineraryCreationInput {
  readonly title: string;
  readonly countryCodes: readonly string[];
  readonly startDate: string;
}

/** The stored facts of a previous creation attempt; no response body is retained. */
export interface CreationRecordFacts {
  readonly fingerprint: string;
  readonly expiresAt: Date;
  readonly itineraryId: string;
}

export type CreationDecision =
  | { readonly kind: 'Create' }
  | { readonly kind: 'ReturnExisting'; readonly itineraryId: string }
  | { readonly kind: 'Conflict' }
  | { readonly kind: 'Gone' };

/**
 * ITN-01: deterministic fingerprint of the normalized creation input, so a retry with the same
 * Idempotency-Key can be told apart from a changed request. The title is trimmed and country order is not significant.
 */
export function itineraryCreationFingerprint(input: ItineraryCreationInput): string {
  const canonical: string = JSON.stringify({
    title: input.title.trim(),
    countryCodes: [...input.countryCodes].sort(),
    startDate: input.startDate,
  });
  return createHash('sha256').update(canonical).digest('hex');
}

/** ITN-01: expiry derives from the server-selected creation instant; the client never supplies a clock. */
export function creationRecordExpiry(createdAt: Date): Date {
  return new Date(createdAt.getTime() + creationRecordRetentionDays * millisecondsPerDay);
}

/**
 * ITN-01: decide what a POST /api/itineraries retry does.
 * No record, or an expired one, means a new creation (the expired record must be replaced).
 * A changed fingerprint is a conflict even if the itinerary was deleted.
 * The same fingerprint returns the existing itinerary, or Gone once it has been deleted.
 */
export function decideItineraryCreation(record: CreationRecordFacts | null, fingerprint: string, itineraryExists: boolean, now: Date): CreationDecision {
  if (record === null || record.expiresAt.getTime() <= now.getTime()) return { kind: 'Create' };
  if (record.fingerprint !== fingerprint) return { kind: 'Conflict' };
  return itineraryExists ? { kind: 'ReturnExisting', itineraryId: record.itineraryId } : { kind: 'Gone' };
}


/** ITN-05: the validated, normalized fields that identify one add-day request. Empty notes are the same as no notes. */
export interface DayCreationInput {
  readonly itineraryId: string;
  readonly cityId: string;
  readonly notes?: string;
}

/** The stored facts of a previous add-day attempt; no response body is retained. */
export interface DayCreationRecordFacts {
  readonly fingerprint: string;
  readonly expiresAt: Date;
  readonly dayId: string;
}

export type DayCreationDecision =
  | { readonly kind: 'Create' }
  | { readonly kind: 'ReturnExisting'; readonly dayId: string }
  | { readonly kind: 'Conflict' }
  | { readonly kind: 'Gone' };

/**
 * ITN-05: deterministic fingerprint of one add-day request. It includes the itinerary, so the same key used on
 * another itinerary is a changed request. Notes are compared as stored: trimmed, and absent when empty.
 */
export function dayCreationFingerprint(input: DayCreationInput): string {
  const canonical: string = JSON.stringify({ itineraryId: input.itineraryId, cityId: input.cityId, notes: input.notes ?? '' });
  return createHash('sha256').update(canonical).digest('hex');
}

/**
 * ITN-05: decide what a POST /api/itineraries/:id/days retry does.
 * No record, or an expired one, means a new day (the expired record must be replaced).
 * A changed fingerprint is a conflict even if the day was deleted.
 * The same fingerprint returns the existing day, or Gone once it has been deleted.
 */
export function decideDayCreation(record: DayCreationRecordFacts | null, fingerprint: string, dayExists: boolean, now: Date): DayCreationDecision {
  if (record === null || record.expiresAt.getTime() <= now.getTime()) return { kind: 'Create' };
  if (record.fingerprint !== fingerprint) return { kind: 'Conflict' };
  return dayExists ? { kind: 'ReturnExisting', dayId: record.dayId } : { kind: 'Gone' };
}