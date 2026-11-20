import { ApiException } from '../../platform/http';

/** FLT-28 (proposed default for review): seats can be chosen or changed until one hour before the flight's current departure. */
export const SEAT_SELECTION_CUTOFF_MS: number = 60 * 60 * 1000;
export const maximumSeatRow: number = 999;
export const maximumSeatLetters: number = 10;

/** FLT-28: a cabin's seat grid, rows `firstRow`..`lastRow` × seat `letters`; seat numbers look like `12C`. */
export interface SeatLayout {
  readonly firstRow: number;
  readonly lastRow: number;
  readonly letters: readonly string[];
}

const seatNumberPattern: RegExp = /^([1-9]\d{0,2})([A-Z])$/;

/** FLT-28: number of seats the layout defines. */
export function layoutSeatCount(layout: SeatLayout): number {
  return (layout.lastRow - layout.firstRow + 1) * layout.letters.length;
}

/** FLT-28: well-formed rows and distinct single A-Z letters, with at least one seat per sellable place in the cabin. */
export function assertSeatLayout(layout: SeatLayout, capacity: number): void {
  const rowsValid: boolean = Number.isSafeInteger(layout.firstRow) && Number.isSafeInteger(layout.lastRow)
    && layout.firstRow >= 1 && layout.lastRow <= maximumSeatRow && layout.firstRow <= layout.lastRow;
  const lettersValid: boolean = layout.letters.length >= 1 && layout.letters.length <= maximumSeatLetters
    && layout.letters.every((letter: string): boolean => /^[A-Z]$/.test(letter)) && new Set(layout.letters).size === layout.letters.length;
  if (!rowsValid || !lettersValid) throw new ApiException(400, 'INVALID_SEAT_LAYOUT', `Seat rows must be 1-${maximumSeatRow} with firstRow <= lastRow, and letters 1-${maximumSeatLetters} distinct A-Z characters`);
  if (layoutSeatCount(layout) < capacity) throw new ApiException(400, 'SEAT_LAYOUT_TOO_SMALL', 'The seat layout must have at least as many seats as the cabin capacity');
}

/** FLT-28: true when `seatNumber` (for example `12C`) is a seat of the layout. */
export function isSeatInLayout(seatNumber: string, layout: SeatLayout): boolean {
  const match: RegExpExecArray | null = seatNumberPattern.exec(seatNumber);
  if (match === null) return false;
  const row: number = Number(match[1]);
  return row >= layout.firstRow && row <= layout.lastRow && layout.letters.includes(match[2] as string);
}

/** FLT-28: seat choice is open strictly before the cut-off ahead of the flight's current departure. */
export function isSeatSelectionOpen(departureAt: Date, now: Date): boolean {
  return departureAt.getTime() - now.getTime() > SEAT_SELECTION_CUTOFF_MS;
}
