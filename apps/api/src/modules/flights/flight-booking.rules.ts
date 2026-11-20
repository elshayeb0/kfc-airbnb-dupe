import { createHash } from 'node:crypto';
import { ApiException } from '../../platform/http';
import { policyRefundUsdMinor } from '../payments/settlement-rules';
import { assertLocalDate } from './flight-search.rules';
import { isSupportedRefundPercentage } from './flights.rules';

export type PassengerCategory = 'Adult' | 'Child' | 'Infant';

export interface PassengerInput {
  readonly fullName: string; readonly birthDate: string; readonly documentNumber: string;
  readonly extraBags: number; readonly bagWeightKg: number;
}
export interface SegmentBaggageTerms {
  readonly freeBagCount: number; readonly maxBagWeightKg: number;
  readonly extraBagUnitPriceUsdMinor: number; readonly maxExtraBagCount: number;
}
export interface PassengerChargeQuote {
  readonly passengerIndex: number; readonly category: PassengerCategory; readonly seatCount: 0 | 1;
  readonly fareUsdMinor: number; readonly baggageUsdMinor: number; readonly totalUsdMinor: number;
}
export interface StoredTierRule { readonly daysBeforeDeparture: number; readonly refundPercentage: number }
/** FLT-26/PAY-03: the quoted refund and the policy basis Payments records with it. */
export interface RefundQuote { readonly refundUsdMinor: number; readonly tierDays: number | null; readonly refundPercentage: number; readonly completeDays: number; readonly eligibleUntil: Date }

const dayMs: number = 86_400_000;

/** Whole years between a birth date and a travel date, both local calendar dates (YYYY-MM-DD). */
function completedYears(birthDate: string, onDate: string): number {
  const [birthYear, birthMonth, birthDay] = birthDate.split('-').map(Number) as [number, number, number];
  const [year, month, day] = onDate.split('-').map(Number) as [number, number, number];
  const hadBirthday: boolean = month > birthMonth || (month === birthMonth && day >= birthDay);
  return year - birthYear - (hadBirthday ? 0 : 1);
}

/** FLT-12/19: the passenger type comes from the date of birth on the segment's local departure date. */
export function passengerCategory(birthDate: string, departureLocalDate: string): PassengerCategory {
  assertLocalDate(birthDate, 'birthDate');
  if (birthDate > departureLocalDate) throw new ApiException(400, 'BIRTH_DATE_AFTER_TRAVEL', 'A passenger cannot be born after the departure date');
  const age: number = completedYears(birthDate, departureLocalDate);
  return age >= 12 ? 'Adult' : age >= 2 ? 'Child' : 'Infant';
}

/** FLT-19/21/22: the selection must carry one or two segments and at least one passenger, for every caller. */
export function assertSelectionShape(selection: { readonly segments: readonly unknown[]; readonly passengers: readonly unknown[] } | null | undefined): void {
  if (selection === null || selection === undefined || typeof selection !== 'object') throw new ApiException(400, 'SELECTION_REQUIRED', 'selection is required');
  if (!Array.isArray(selection.segments) || selection.segments.length < 1 || selection.segments.length > 2) throw new ApiException(400, 'INVALID_SEGMENTS', 'selection.segments must contain one or two flights');
  if (!Array.isArray(selection.passengers) || selection.passengers.length < 1) throw new ApiException(400, 'PASSENGER_REQUIRED', 'selection.passengers must contain at least one passenger');
}

/** FLT-12: every booking needs an adult, and no more infants than adults (each infant sits with an adult). */
export function assertPassengerMix(categories: readonly PassengerCategory[]): void {
  const adults: number = categories.filter((category: PassengerCategory): boolean => category === 'Adult').length;
  const infants: number = categories.filter((category: PassengerCategory): boolean => category === 'Infant').length;
  if (adults === 0) throw new ApiException(400, 'ADULT_REQUIRED', 'Each booking needs at least one adult passenger (12 or older)');
  if (infants > adults) throw new ApiException(400, 'TOO_MANY_INFANTS', 'A booking cannot have more infants than adults');
}

/** FLT-12: infants pay 10% of the cabin fare, rounded half-up to whole cents. */
export function infantFareUsdMinor(cabinFareUsdMinor: number): number {
  return Math.floor((cabinFareUsdMinor + 5) / 10);
}

/** FLT-08/19: extra bags stay within the airline's maximum count and the cabin's per-bag weight limit. */
export function assertExtraBaggage(passenger: PassengerInput, terms: SegmentBaggageTerms): void {
  if (!Number.isSafeInteger(passenger.extraBags) || passenger.extraBags < 0) throw new ApiException(400, 'INVALID_EXTRA_BAGS', 'Extra bags must be a non-negative whole number');
  if (passenger.extraBags > terms.maxExtraBagCount) throw new ApiException(400, 'TOO_MANY_EXTRA_BAGS', `At most ${terms.maxExtraBagCount} extra bags are allowed per passenger`);
  if (passenger.extraBags > 0 && (!Number.isFinite(passenger.bagWeightKg) || passenger.bagWeightKg <= 0 || passenger.bagWeightKg > terms.maxBagWeightKg)) {
    throw new ApiException(400, 'INVALID_BAG_WEIGHT', `Each extra bag must weigh more than 0 and at most ${terms.maxBagWeightKg} kg`);
  }
}

/** FLT-12/19: one passenger's charge on one segment. Adults and children pay the fare and take a seat; infants do not take a seat. */
export function passengerCharge(passengerIndex: number, category: PassengerCategory, passenger: PassengerInput, cabinFareUsdMinor: number, terms: SegmentBaggageTerms): PassengerChargeQuote {
  assertExtraBaggage(passenger, terms);
  const fareUsdMinor: number = category === 'Infant' ? infantFareUsdMinor(cabinFareUsdMinor) : cabinFareUsdMinor;
  const baggageUsdMinor: number = passenger.extraBags * terms.extraBagUnitPriceUsdMinor;
  const totalUsdMinor: number = fareUsdMinor + baggageUsdMinor;
  if (!Number.isSafeInteger(totalUsdMinor)) throw new ApiException(400, 'AMOUNT_TOO_LARGE', 'The booking amount is too large');
  return { passengerIndex, category, seatCount: category === 'Infant' ? 0 : 1, fareUsdMinor, baggageUsdMinor, totalUsdMinor };
}

export interface LegShape { readonly flightId: string; readonly departureAirportCode: string; readonly arrivalAirportCode: string; readonly departureAt: Date; readonly arrivalAt: Date }

/** FLT-12: a round trip returns on the reverse route and leaves only after the outbound flight has landed. */
export function assertRoundTripShape(outbound: LegShape, inbound: LegShape): void {
  if (outbound.flightId === inbound.flightId) throw new ApiException(400, 'DUPLICATE_SEGMENT', 'A round trip needs two different flights');
  if (inbound.departureAirportCode !== outbound.arrivalAirportCode || inbound.arrivalAirportCode !== outbound.departureAirportCode) {
    throw new ApiException(400, 'NOT_A_ROUND_TRIP', 'The return flight must fly the outbound route in reverse');
  }
  if (inbound.departureAt.getTime() <= outbound.arrivalAt.getTime()) throw new ApiException(400, 'RETURN_BEFORE_OUTBOUND_ARRIVAL', 'The return flight must depart after the outbound flight arrives');
}

/** Stable JSON: object keys are sorted so equal values always give the same text. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (value !== null && typeof value === 'object') {
    const entries: [string, unknown][] = Object.entries(value as Record<string, unknown>).sort(([left]: [string, unknown], [right]: [string, unknown]): number => (left < right ? -1 : left > right ? 1 : 0));
    return `{${entries.map(([key, item]: [string, unknown]): string => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** FLT-21/22/26: a fingerprint of the facts a traveler accepted; any change to them gives a different value. */
export function fingerprintOf(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}

/**
 * FLT-09/26: refund for a cancellation at `now`. Only completed 24-hour periods before the outbound departure count;
 * the highest tier whose threshold is not above that count applies, and no tier gives zero. The amount comes from
 * Payments' pure basis-point calculation (half-up to whole cents), the same one it re-checks the refund request with.
 */
export function cancellationRefund(totalUsdMinor: number, tiers: readonly StoredTierRule[], departureAt: Date, now: Date): RefundQuote {
  const remainingMs: number = departureAt.getTime() - now.getTime();
  if (remainingMs <= 0) throw new ApiException(409, 'CANCELLATION_AFTER_DEPARTURE', 'A booking cannot be cancelled once the outbound flight has departed');
  const completeDays: number = Math.floor(remainingMs / dayMs);
  const tier: StoredTierRule | undefined = [...tiers]
    .filter((candidate: StoredTierRule): boolean => candidate.daysBeforeDeparture <= completeDays)
    .sort((left: StoredTierRule, right: StoredTierRule): number => right.daysBeforeDeparture - left.daysBeforeDeparture)[0];
  if (tier === undefined) return { refundUsdMinor: 0, tierDays: null, refundPercentage: 0, completeDays, eligibleUntil: departureAt };
  if (!isSupportedRefundPercentage(tier.refundPercentage)) throw new ApiException(409, 'UNSUPPORTED_REFUND_PERCENTAGE', 'The accepted cancellation tier has more than two decimal places; an administrator must correct the stored policy');
  return { refundUsdMinor: policyRefundUsdMinor(totalUsdMinor, tier.refundPercentage), tierDays: tier.daysBeforeDeparture, refundPercentage: tier.refundPercentage, completeDays, eligibleUntil: new Date(departureAt.getTime() - tier.daysBeforeDeparture * dayMs) };
}

/** CSV cell for spreadsheets: always quoted, and a leading formula character is neutralised. */
export function csvCell(value: string): string {
  const safe: string = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}
