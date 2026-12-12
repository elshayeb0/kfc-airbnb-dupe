import { PLATFORM_CURRENCY } from '../../platform/money';
import { createHash } from 'node:crypto';
import { ApiException } from '../../platform/http';

/**
 * Pure hotel reservation rules (HTL-16/18). Nothing here touches the database or the clock;
 * callers pass every fact in explicitly so the same rules apply to HTTP, jobs and tests.
 */

/** HTL-16: guests the traveller assigns to one selected room. */
export interface RoomGuests {
  readonly roomId: string;
  readonly adultCount: number;
  readonly childrenAges: readonly number[];
}

/** HTL-16: the traveller's whole selection (one hotel, one date range, one or more rooms). */
export interface HotelSelection {
  readonly hotelId: string;
  readonly checkInDate: string;
  readonly checkOutDate: string;
  readonly rooms: readonly RoomGuests[];
}

/** Current price facts of one room at preview/hold time. */
export interface RoomPriceFacts {
  readonly roomId: string;
  readonly roomNumber: string;
  readonly type: string;
  readonly bedCount: number;
  readonly maxOccupancy: number;
  readonly nightlyPriceMinor: number;
  readonly priceVersion: number;
}

/** Hotel policy facts captured in the preview and the accepted snapshot. */
export interface PolicyFacts {
  readonly version: number;
  readonly timeZone: string;
  readonly checkInTime: string;
  readonly checkOutTime: string;
  readonly tiers: readonly { readonly daysBefore: number; readonly refundPercentage: number }[];
}

/** HTL-16: one priced room of a quote. */
export interface RoomQuoteFacts {
  readonly room: RoomPriceFacts;
  readonly adultCount: number;
  readonly childrenAges: readonly number[];
  readonly nightCount: number;
  readonly stayTotalMinor: number;
}

/** HTL-16: a complete, non-reserving quote. */
export interface QuoteFacts {
  readonly rooms: readonly RoomQuoteFacts[];
  readonly totalMinor: number;
}

/** HTL-18: a hold lasts exactly ten minutes, counted in whole UTC seconds. */
export const HOLD_SECONDS: number = 600;

/**
 * HTL-16: one reservation needs distinct rooms, at least one adult in total and no room above its
 * maximum occupancy (adults plus children). Children are ages 0-17; that is validated at the boundary too.
 */
export function assertGuestRules(selection: HotelSelection, rooms: ReadonlyMap<string, RoomPriceFacts>): void {
  const roomIds: string[] = selection.rooms.map((room: RoomGuests): string => room.roomId);
  if (new Set(roomIds).size !== roomIds.length) throw new ApiException(400, 'HOTEL_ROOM_SELECTED_TWICE', 'Each room can be selected only once per reservation');
  const adults: number = selection.rooms.reduce((sum: number, room: RoomGuests): number => sum + room.adultCount, 0);
  if (adults < 1) throw new ApiException(400, 'HOTEL_ADULT_REQUIRED', 'A reservation needs at least one adult');
  for (const selected of selection.rooms) {
    if (selected.childrenAges.some((age: number): boolean => !Number.isInteger(age) || age < 0 || age > 17)) {
      throw new ApiException(400, 'HOTEL_CHILD_AGE_INVALID', 'Children ages must be whole numbers from 0 to 17');
    }
    const room: RoomPriceFacts | undefined = rooms.get(selected.roomId);
    if (room === undefined) throw new ApiException(404, 'HOTEL_ROOM_NOT_FOUND', `Room ${selected.roomId} not found in this hotel`);
    const guests: number = selected.adultCount + selected.childrenAges.length;
    if (guests > room.maxOccupancy) {
      throw new ApiException(400, 'HOTEL_ROOM_OVER_CAPACITY', `Room ${room.roomNumber} holds at most ${room.maxOccupancy} guests, ${guests} assigned`);
    }
  }
}

/**
 * HTL-16: total = sum over rooms of nights x that room's current nightly price, never rounded. Each room's stay
 * total uses the same exact rule as the free-room search (`exactStayTotalMinor`, HTL-15): beyond the safe
 * integer range it is 400 HOTEL_STAY_TOTAL_TOO_LARGE. A multi-room sum beyond the range is 400
 * HOTEL_TOTAL_TOO_LARGE; floating-point addition of safe totals is monotonic, so that one check on the sum is exact.
 */
export function quoteSelection(selection: HotelSelection, rooms: ReadonlyMap<string, RoomPriceFacts>, nights: number): QuoteFacts {
  const quoted: RoomQuoteFacts[] = selection.rooms.map((selected: RoomGuests): RoomQuoteFacts => {
    const room: RoomPriceFacts = rooms.get(selected.roomId) as RoomPriceFacts;
    const exactStayTotal: bigint = BigInt(room.nightlyPriceMinor) * BigInt(nights);
    if (exactStayTotal > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new ApiException(400, 'HOTEL_STAY_TOTAL_TOO_LARGE',
        `The ${nights}-night total for room ${room.roomNumber} exceeds the largest exact EGP cent amount (${Number.MAX_SAFE_INTEGER}); select a shorter stay`);
    }
    return { room, adultCount: selected.adultCount, childrenAges: [...selected.childrenAges], nightCount: nights, stayTotalMinor: Number(exactStayTotal) };
  });
  const totalMinor: number = quoted.reduce((sum: number, room: RoomQuoteFacts): number => sum + room.stayTotalMinor, 0);
  if (!Number.isSafeInteger(totalMinor)) {
    throw new ApiException(400, 'HOTEL_TOTAL_TOO_LARGE',
      `The reservation total exceeds the largest exact EGP cent amount (${Number.MAX_SAFE_INTEGER}); select fewer rooms or a shorter stay`);
  }
  return { rooms: quoted, totalMinor };
}

/** Deterministic JSON: object keys sorted at every level, so equal facts always hash the same. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries: [string, unknown][] = Object.entries(value).sort(([left]: [string, unknown], [right]: [string, unknown]): number => left.localeCompare(right));
    return `{${entries.map(([key, item]: [string, unknown]): string => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/**
 * HTL-16/PAY-02: fingerprint of everything the traveller agreed to in the preview: the selection, each room's
 * displayed details (number, type, beds), price/version/capacity, and the policy version and terms. The hold
 * recomputes it from current facts; any difference means the preview is stale. It is never stored: a hold stores
 * only its request fingerprint, so changing what is fingerprinted cannot affect existing reservations or replays.
 */
export function previewFingerprint(selection: HotelSelection, quote: QuoteFacts, policies: PolicyFacts): string {
  return sha256(canonicalJson({
    currency: PLATFORM_CURRENCY, hotelId: selection.hotelId, checkInDate: selection.checkInDate, checkOutDate: selection.checkOutDate,
    rooms: quote.rooms.map((room: RoomQuoteFacts) => ({
      roomId: room.room.roomId, roomNumber: room.room.roomNumber, type: room.room.type, bedCount: room.room.bedCount,
      adultCount: room.adultCount, childrenAges: room.childrenAges, maxOccupancy: room.room.maxOccupancy,
      nightlyPriceMinor: room.room.nightlyPriceMinor, priceVersion: room.room.priceVersion,
    })),
    totalMinor: quote.totalMinor, policies,
  }));
}

/** HTL-18 idempotency: fingerprint of the exact hold request, so a reused key with other input is detected. */
export function holdRequestFingerprint(selection: HotelSelection, expectedPreviewFingerprint: string): string {
  return sha256(canonicalJson({ selection, expectedPreviewFingerprint }));
}

/** Offset of `timeZone` from UTC at `instant`, in milliseconds (positive east of Greenwich). */
function zoneOffsetMilliseconds(timeZone: string, instant: number): number {
  const parts: Intl.DateTimeFormatPart[] = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(instant));
  const value = (type: Intl.DateTimeFormatPartTypes): number => Number(parts.find((part: Intl.DateTimeFormatPart): boolean => part.type === type)?.value);
  const asUtc: number = Date.UTC(value('year'), value('month') - 1, value('day'), value('hour'), value('minute'), value('second'));
  return asUtc - Math.floor(instant / 1000) * 1000;
}

/**
 * HTL-18/20: the UTC instant of a local wall-clock time (`HH:mm` on `YYYY-MM-DD`) in an IANA zone.
 * The offset is re-read at the candidate instant so daylight-saving changes are respected. A time that
 * does not exist locally (skipped by a spring-forward change) resolves to the shifted instant.
 */
export function localTimeToInstant(date: string, time: string, timeZone: string): Date {
  const [year, month, day]: number[] = date.split('-').map(Number) as number[];
  const [hour, minute]: number[] = time.split(':').map(Number) as number[];
  const wallClock: number = Date.UTC(year as number, (month as number) - 1, day as number, hour as number, minute as number);
  const firstGuess: number = wallClock - zoneOffsetMilliseconds(timeZone, wallClock);
  return new Date(wallClock - zoneOffsetMilliseconds(timeZone, firstGuess));
}
