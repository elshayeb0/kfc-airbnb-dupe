/** ITN-14: the contract Decimal shape — a nonnegative plain decimal with no sign, exponent or leading zeros. */
export const decimalPattern: RegExp = /^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/;

/** Decimal128 keeps 34 significant digits exactly; a longer amount could not be stored without rounding. */
export const maximumDecimalDigits: number = 34;

/** ITN-14: true when the string is a contract Decimal that MongoDB can store exactly. */
export function isStorableDecimal(value: string): boolean {
  return decimalPattern.test(value) && value.replace('.', '').length <= maximumDecimalDigits;
}

/** An exact nonnegative decimal: value = digits / 10^scale. */
export interface ExactDecimal {
  readonly digits: bigint;
  readonly scale: number;
}

/** ITN-14: parse a contract Decimal string exactly; no binary floating point is involved. */
export function parseDecimal(value: string): ExactDecimal {
  if (!decimalPattern.test(value)) throw new RangeError(`Not a nonnegative decimal string: ${value}`);
  const point: number = value.indexOf('.');
  return { digits: BigInt(value.replace('.', '')), scale: point === -1 ? 0 : value.length - point - 1 };
}

/**
 * ITN-14/ITN-18: convert one amount to the target currency and round half-up to the target's minor unit.
 * Rates are units of each currency per one USD. The result is computed as an exact fraction and rounded once.
 */
export function convertToMinorUnits(amount: ExactDecimal, sourceRate: ExactDecimal, targetRate: ExactDecimal, targetFractionDigits: number): bigint {
  if (sourceRate.digits === 0n || targetRate.digits === 0n) throw new RangeError('Exchange rates must be positive');
  const ten = (power: number): bigint => 10n ** BigInt(power);
  const numerator: bigint = amount.digits * targetRate.digits * ten(sourceRate.scale) * ten(targetFractionDigits);
  const denominator: bigint = ten(amount.scale) * ten(targetRate.scale) * sourceRate.digits;
  return (2n * numerator + denominator) / (2n * denominator);
}

/** ITN-14: render minor units as a contract Decimal string with exactly the currency's fraction digits. */
export function formatMinorUnits(units: bigint, fractionDigits: number): string {
  if (units < 0n) throw new RangeError('Budget totals are never negative');
  if (fractionDigits === 0) return units.toString();
  const text: string = units.toString().padStart(fractionDigits + 1, '0');
  return `${text.slice(0, -fractionDigits)}.${text.slice(-fractionDigits)}`;
}
