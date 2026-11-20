import { ApiException } from '../../platform/http';
import type { FlightCabinClass } from './contracts';

export const cabinClasses: readonly FlightCabinClass[] = ['Economy', 'PremiumEconomy', 'Business', 'First'];

/** FLT-04: narrows a path segment to one of the four stable cabin keys. */
export function isCabinClass(value: string): value is FlightCabinClass {
  return (cabinClasses as readonly string[]).includes(value);
}

/** FLT-03: flight numbers are compared case-insensitively and without spaces. */
export function normalizeFlightNumber(value: string): string {
  const normalized: string = value.replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z0-9]{2,10}$/.test(normalized)) throw new ApiException(400, 'INVALID_FLIGHT_NUMBER', 'Flight number must be 2-10 letters or digits');
  return normalized;
}

export interface CabinValueInput {
  readonly capacity: number | undefined;
  readonly fareUsdMinor: number | undefined;
  readonly freeBagCount: number | undefined;
  readonly maxBagWeightKg: number | undefined;
}

/** FLT-04: whole seats, whole USD cents, whole bags and a positive finite weight, for every caller. */
export function assertCabinValues(values: CabinValueInput): void {
  if (values.capacity !== undefined && (!Number.isSafeInteger(values.capacity) || values.capacity < 1)) throw new ApiException(400, 'INVALID_CABIN_CAPACITY', 'Cabin capacity must be a whole number of at least 1');
  if (values.fareUsdMinor !== undefined && (!Number.isSafeInteger(values.fareUsdMinor) || values.fareUsdMinor < 1)) throw new ApiException(400, 'INVALID_CABIN_FARE', 'Cabin fare must be a positive whole number of USD cents');
  if (values.freeBagCount !== undefined && (!Number.isSafeInteger(values.freeBagCount) || values.freeBagCount < 0)) throw new ApiException(400, 'INVALID_FREE_BAGS', 'Free bag count must be a non-negative whole number');
  if (values.maxBagWeightKg !== undefined && (!Number.isFinite(values.maxBagWeightKg) || values.maxBagWeightKg <= 0)) throw new ApiException(400, 'INVALID_BAG_WEIGHT', 'Maximum bag weight must be a positive number of kilograms');
}