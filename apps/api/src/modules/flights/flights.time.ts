import { ApiException } from '../../platform/http';

export interface LocalFlightTimeInput { readonly date: string; readonly time: string; readonly utcOffset: string | null }
export interface ResolvedInstant { readonly instant: Date; readonly offsetMinutes: number }
export interface LocalFlightTimeView { readonly date: string; readonly time: string; readonly utcOffset: string }
interface LocalParts { readonly year: number; readonly month: number; readonly day: number; readonly hour: number; readonly minute: number }

const minuteMs: number = 60_000;
const dayMs: number = 86_400_000;

function pad2(value: number): string { return String(value).padStart(2, '0'); }

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch (error: unknown) {
    if (error instanceof RangeError) throw new ApiException(422, 'INVALID_TIME_ZONE', `Unknown time zone: ${timeZone}`);
    throw error;
  }
}

function localPartsAt(formatter: Intl.DateTimeFormat, instant: Date): LocalParts {
  const parts: Intl.DateTimeFormatPart[] = formatter.formatToParts(instant);
  const read = (type: Intl.DateTimeFormatPartTypes): number => {
    const part: Intl.DateTimeFormatPart | undefined = parts.find((candidate: Intl.DateTimeFormatPart): boolean => candidate.type === type);
    if (!part) throw new Error(`Missing ${type} in formatted date`);
    return Number(part.value);
  };
  return { year: read('year'), month: read('month'), day: read('day'), hour: read('hour'), minute: read('minute') };
}

function offsetMinutesAt(formatter: Intl.DateTimeFormat, instant: Date): number {
  const local: LocalParts = localPartsAt(formatter, instant);
  return Math.round((Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, 0) - instant.getTime()) / minuteMs);
}

function parseLocalAsUtcMs(date: string, time: string): number {
  const dateMatch: RegExpMatchArray | null = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const timeMatch: RegExpMatchArray | null = /^(\d{2}):(\d{2})$/.exec(time);
  if (!dateMatch || !timeMatch) throw new ApiException(400, 'INVALID_LOCAL_TIME', 'Local date must be YYYY-MM-DD and local time must be HH:mm');
  const [year, month, day, hour, minute] = [dateMatch[1], dateMatch[2], dateMatch[3], timeMatch[1], timeMatch[2]].map(Number) as [number, number, number, number, number];
  const value: Date = new Date(Date.UTC(year, month - 1, day, hour, minute, 0));
  if (value.getUTCFullYear() !== year || value.getUTCMonth() !== month - 1 || value.getUTCDate() !== day || hour > 23 || minute > 59) throw new ApiException(400, 'INVALID_LOCAL_TIME', `${date} ${time} is not a real calendar date and time`);
  return value.getTime();
}

function parseOffset(text: string): number {
  const match: RegExpMatchArray | null = /^([+-])(\d{2}):(\d{2})$/.exec(text);
  if (!match) throw new ApiException(400, 'INVALID_UTC_OFFSET', 'UTC offset must look like +02:00');
  const hours: number = Number(match[2]);
  const minutes: number = Number(match[3]);
  if (hours > 23 || minutes > 59) throw new ApiException(400, 'INVALID_UTC_OFFSET', 'UTC offset is out of range');
  return (match[1] === '-' ? -1 : 1) * (hours * 60 + minutes);
}

function formatOffset(offsetMinutes: number): string {
  const absolute: number = Math.abs(offsetMinutes);
  return `${offsetMinutes < 0 ? '-' : '+'}${pad2(Math.floor(absolute / 60))}:${pad2(absolute % 60)}`;
}

/**
 * FLT-03/GEN-06: convert an airport-local date and time into a UTC instant.
 * A time inside a daylight-saving gap does not exist and is rejected; a repeated time needs an explicit matching UTC offset.
 */
export function resolveLocalFlightTime(input: LocalFlightTimeInput, timeZone: string): ResolvedInstant {
  const formatter: Intl.DateTimeFormat = formatterFor(timeZone);
  const guess: number = parseLocalAsUtcMs(input.date, input.time);
  const offsets: number[] = [...new Set([offsetMinutesAt(formatter, new Date(guess - dayMs)), offsetMinutesAt(formatter, new Date(guess + dayMs))])];
  const candidates: ResolvedInstant[] = offsets
    .map((offsetMinutes: number): ResolvedInstant => ({ instant: new Date(guess - offsetMinutes * minuteMs), offsetMinutes }))
    .filter((candidate: ResolvedInstant): boolean => offsetMinutesAt(formatter, candidate.instant) === candidate.offsetMinutes);
  const [first, second] = candidates;
  if (first === undefined) throw new ApiException(400, 'NONEXISTENT_LOCAL_TIME', `${input.date} ${input.time} does not exist in ${timeZone} (daylight-saving gap)`);
  if (input.utcOffset === null) {
    if (second !== undefined) throw new ApiException(400, 'AMBIGUOUS_LOCAL_TIME', `${input.date} ${input.time} occurs twice in ${timeZone}; supply the intended utcOffset`);
    return first;
  }
  const requested: number = parseOffset(input.utcOffset);
  const match: ResolvedInstant | undefined = candidates.find((candidate: ResolvedInstant): boolean => candidate.offsetMinutes === requested);
  if (!match) throw new ApiException(400, 'UTC_OFFSET_MISMATCH', `UTC offset ${input.utcOffset} does not match ${input.date} ${input.time} in ${timeZone}`);
  return match;
}

/** GEN-06: show a stored UTC instant in the airport's own local time, with its UTC offset. */
export function utcToLocalFlightTime(instant: Date, timeZone: string): LocalFlightTimeView {
  const formatter: Intl.DateTimeFormat = formatterFor(timeZone);
  const whole: Date = new Date(Math.floor(instant.getTime() / minuteMs) * minuteMs);
  const local: LocalParts = localPartsAt(formatter, whole);
  return { date: `${String(local.year).padStart(4, '0')}-${pad2(local.month)}-${pad2(local.day)}`, time: `${pad2(local.hour)}:${pad2(local.minute)}`, utcOffset: formatOffset(offsetMinutesAt(formatter, whole)) };
}