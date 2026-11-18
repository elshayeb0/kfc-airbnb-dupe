import { formatMinorUnits } from './budget-math';

/** ITN-14: the summary categories; activity costs count under Activities and transport costs under IntercityTransport. */
export const summaryCategories = ['Food', 'Accommodation', 'LocalTransport', 'Activities', 'IntercityTransport'] as const;
export type SummaryCategory = typeof summaryCategories[number];

/** One day of the itinerary in order, with its derived date. */
export interface SummaryDay {
  readonly id: string;
  readonly cityId: string;
  readonly date: string;
}

/** One budget entry, activity cost or transport cost, already converted and rounded half-up to target minor units. */
export interface ConvertedEntry {
  readonly dayId: string;
  readonly category: SummaryCategory;
  readonly minorUnits: bigint;
}

export interface CategoryTotalView {
  readonly category: SummaryCategory;
  readonly amount: string;
}

export interface DayTotalView {
  readonly dayId: string;
  readonly date: string;
  readonly categories: readonly CategoryTotalView[];
  readonly total: string;
}

export interface CityGroupView {
  readonly firstDayId: string;
  readonly lastDayId: string;
  readonly cityId: string;
  readonly dayCount: number;
  readonly checkInDate: string;
  readonly checkOutDate: string;
  readonly total: string;
}

export interface BudgetBreakdown {
  readonly categories: readonly CategoryTotalView[];
  readonly days: readonly DayTotalView[];
  readonly cityGroups: readonly CityGroupView[];
  readonly total: string;
}

const millisecondsPerDay: number = 24 * 60 * 60 * 1000;

/** ITN-09: the calendar date after the given one; a city group's check-out is the day after its last day. */
export function nextCalendarDate(date: string): string {
  return new Date(new Date(`${date}T00:00:00Z`).getTime() + millisecondsPerDay).toISOString().slice(0, 10);
}

function categoryTotals(entries: readonly ConvertedEntry[], fractionDigits: number): CategoryTotalView[] {
  return summaryCategories.map((category: SummaryCategory): CategoryTotalView => ({
    category,
    amount: formatMinorUnits(entries.filter((entry: ConvertedEntry): boolean => entry.category === category).reduce((sum: bigint, entry: ConvertedEntry): bigint => sum + entry.minorUnits, 0n), fractionDigits),
  }));
}

function sumOf(entries: readonly ConvertedEntry[]): bigint {
  return entries.reduce((sum: bigint, entry: ConvertedEntry): bigint => sum + entry.minorUnits, 0n);
}

/**
 * ITN-09/ITN-14: total every converted entry exactly once by category, by day, by consecutive same-city group and
 * overall. Every category is always listed, in a fixed order, so the shape never depends on the data. Entries are
 * already rounded per entry, so these sums are exact. An entry whose day is not in the itinerary is not counted.
 */
export function summarizeBudget(days: readonly SummaryDay[], entries: readonly ConvertedEntry[], fractionDigits: number): BudgetBreakdown {
  const dayIds: ReadonlySet<string> = new Set(days.map((day: SummaryDay): string => day.id));
  const counted: readonly ConvertedEntry[] = entries.filter((entry: ConvertedEntry): boolean => dayIds.has(entry.dayId));
  const entriesOf = (dayId: string): ConvertedEntry[] => counted.filter((entry: ConvertedEntry): boolean => entry.dayId === dayId);
  const dayTotals: DayTotalView[] = days.map((day: SummaryDay): DayTotalView => {
    const own: ConvertedEntry[] = entriesOf(day.id);
    return { dayId: day.id, date: day.date, categories: categoryTotals(own, fractionDigits), total: formatMinorUnits(sumOf(own), fractionDigits) };
  });
  const groups: SummaryDay[][] = [];
  for (const day of days) {
    const current: SummaryDay[] | undefined = groups[groups.length - 1];
    if (current !== undefined && current[current.length - 1]?.cityId === day.cityId) current.push(day);
    else groups.push([day]);
  }
  const cityGroups: CityGroupView[] = groups.flatMap((group: SummaryDay[]): CityGroupView[] => {
    const first: SummaryDay | undefined = group[0];
    const last: SummaryDay | undefined = group[group.length - 1];
    if (first === undefined || last === undefined) return [];
    const total: bigint = group.reduce((sum: bigint, day: SummaryDay): bigint => sum + sumOf(entriesOf(day.id)), 0n);
    return [{
      firstDayId: first.id, lastDayId: last.id, cityId: first.cityId, dayCount: group.length,
      checkInDate: first.date, checkOutDate: nextCalendarDate(last.date), total: formatMinorUnits(total, fractionDigits),
    }];
  });
  return { categories: categoryTotals(counted, fractionDigits), days: dayTotals, cityGroups, total: formatMinorUnits(sumOf(counted), fractionDigits) };
}
