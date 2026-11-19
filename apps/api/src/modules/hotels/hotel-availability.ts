/**
 * Pure hotel availability rules (HTL-04/05/06/08/11/12/15). Dates are local calendar dates written as
 * `YYYY-MM-DD`, so plain string comparison orders them correctly. Every interval is half-open:
 * `[startDate, endDate)` includes the start night and excludes the end date (the checkout day).
 */

/** A half-open local-date interval. */
export interface DateRange {
  readonly startDate: string;
  readonly endDate: string;
}

/** HTL-08: calendar states shown to the assigned moderator. */
export type CalendarStatus = 'Available' | 'Booked' | 'Blocked' | 'Held' | 'Unavailable';

/** One room-night claim that currently occupies inventory. */
export interface NightClaim {
  readonly stayDate: string;
  readonly state: 'Held' | 'Booked';
  readonly holdExpiresAt: Date | null;
}

/** Everything needed to decide whether one room can be sold for a stay. */
export interface RoomCalendarFacts {
  readonly active: boolean;
  readonly bookableRanges: readonly DateRange[];
  readonly blockedRanges: readonly DateRange[];
  readonly claims: readonly NightClaim[];
}

/** A room that is free for a whole stay, with the facts search and selection need. */
export interface FreeRoom {
  readonly roomId: string;
  readonly maxOccupancy: number;
  readonly nightlyPriceUsdMinor: number;
}

const MILLISECONDS_PER_DAY: number = 86_400_000;

/** True when `value` is a real calendar date in strict `YYYY-MM-DD` form (rejects 2026-02-30). */
export function isLocalDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed: number = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value;
}

/** Number of nights in a half-open stay; the caller has already checked that checkout is later. */
export function nightCount(range: DateRange): number {
  return (Date.parse(`${range.endDate}T00:00:00Z`) - Date.parse(`${range.startDate}T00:00:00Z`)) / MILLISECONDS_PER_DAY;
}

/** The local date `offset` days after `date`. */
export function addDays(date: string, offset: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + offset * MILLISECONDS_PER_DAY).toISOString().slice(0, 10);
}

/** HTL-11: today's calendar date in an IANA zone, used to reject stays that start in the past. */
export function localToday(timeZone: string, now: Date): string {
  const parts: Intl.DateTimeFormatPart[] = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const part = (type: 'year' | 'month' | 'day'): string => parts.find((item: Intl.DateTimeFormatPart): boolean => item.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

/** Half-open overlap: two ranges share at least one night. Touching ranges (end = next start) do not overlap. */
export function rangesOverlap(left: DateRange, right: DateRange): boolean {
  return left.startDate < right.endDate && right.startDate < left.endDate;
}

/** True when `date` is one of the nights of `range`. */
export function rangeContains(range: DateRange, date: string): boolean {
  return range.startDate <= date && date < range.endDate;
}

/** HTL-04: true when any two ranges in the list share a night. */
export function hasInternalOverlap(ranges: readonly DateRange[]): boolean {
  const sorted: DateRange[] = [...ranges].sort(compareRanges);
  return sorted.some((range: DateRange, index: number): boolean => index > 0 && rangesOverlap(sorted[index - 1] as DateRange, range));
}

/** Stable start-then-end ordering for ranges. */
export function compareRanges(left: DateRange, right: DateRange): number {
  return left.startDate === right.startDate ? left.endDate.localeCompare(right.endDate) : left.startDate.localeCompare(right.startDate);
}

/** True when the union of `ranges` covers every night of `stay` (adjacent ranges join seamlessly). */
export function rangesCover(ranges: readonly DateRange[], stay: DateRange): boolean {
  let coveredUntil: string = stay.startDate;
  for (const range of [...ranges].sort(compareRanges)) {
    if (range.startDate > coveredUntil) break;
    if (range.endDate > coveredUntil) coveredUntil = range.endDate;
    if (coveredUntil >= stay.endDate) return true;
  }
  return coveredUntil >= stay.endDate;
}

/** A claim occupies its night when it is Booked, or Held with an unexpired deadline. */
export function claimOccupies(claim: NightClaim, now: Date): boolean {
  return claim.state === 'Booked' || (claim.holdExpiresAt !== null && claim.holdExpiresAt.getTime() > now.getTime());
}

/** HTL-11/15: a room can be sold for a stay only if it is active, bookable every night, unblocked and unclaimed. */
export function isRoomFreeForStay(room: RoomCalendarFacts, stay: DateRange, now: Date): boolean {
  return room.active
    && rangesCover(room.bookableRanges, stay)
    && !room.blockedRanges.some((blocked: DateRange): boolean => rangesOverlap(blocked, stay))
    && !room.claims.some((claim: NightClaim): boolean => rangeContains(stay, claim.stayDate) && claimOccupies(claim, now));
}

/** Sum of the `count` largest capacities in `capacities`. */
function largestCapacity(capacities: readonly number[], count: number): number {
  return [...capacities].sort((left: number, right: number): number => right - left).slice(0, count)
    .reduce((sum: number, capacity: number): number => sum + capacity, 0);
}

/**
 * HTL-12: a room qualifies when it can be part of a feasible selection: it plus the `roomCount - 1` largest
 * other free rooms hold all `guests`. (If any feasible selection contains the room, this one does.)
 */
export function canJoinFeasibleSelection(room: FreeRoom, freeRooms: readonly FreeRoom[], roomCount: number, guests: number): boolean {
  if (freeRooms.length < roomCount) return false;
  const others: number[] = freeRooms.filter((other: FreeRoom): boolean => other.roomId !== room.roomId).map((other: FreeRoom): number => other.maxOccupancy);
  return room.maxOccupancy + largestCapacity(others, roomCount - 1) >= guests;
}

/**
 * HTL-12: the nightly price of the cheapest room that can belong to a feasible `roomCount`-room selection for
 * `guests`, or null when the hotel cannot hold the party. A cheap room that no feasible selection can use
 * (for example a single room when four guests need one room) never sets the price.
 */
export function cheapestQualifyingNightlyPrice(freeRooms: readonly FreeRoom[], roomCount: number, guests: number): number | null {
  return freeRooms
    .filter((room: FreeRoom): boolean => canJoinFeasibleSelection(room, freeRooms, roomCount, guests))
    .reduce((cheapest: number | null, room: FreeRoom): number | null =>
      cheapest === null || room.nightlyPriceUsdMinor < cheapest ? room.nightlyPriceUsdMinor : cheapest, null);
}

/**
 * HTL-08: the status of one room on one date. Precedence: a real claim wins (Booked, then a live hold),
 * then an explicit block, then bookability. An expired hold that was not yet released is not shown as Held.
 */
export function calendarStatus(room: RoomCalendarFacts, date: string, now: Date): CalendarStatus {
  const claim: NightClaim | undefined = room.claims.find((item: NightClaim): boolean => item.stayDate === date && claimOccupies(item, now));
  if (claim !== undefined) return claim.state === 'Booked' ? 'Booked' : 'Held';
  if (room.blockedRanges.some((blocked: DateRange): boolean => rangeContains(blocked, date))) return 'Blocked';
  if (room.active && room.bookableRanges.some((range: DateRange): boolean => rangeContains(range, date))) return 'Available';
  return 'Unavailable';
}
