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

/** ITN-14: expand a stored Decimal128 string into the plain decimal required by the API contract. */
export function decimalToPlainString(value: string): string {
  const match: RegExpMatchArray | null = value.match(/^(\d+)(?:\.(\d+))?(?:E([+-]?\d+))?$/i);
  if (match === null) throw new RangeError(`Not a nonnegative stored decimal: ${value}`);
  const integer: string = match[1]!;
  const fraction: string = match[2] ?? '';
  const exponent: number = Number(match[3] ?? '0');
  const digits: string = integer + fraction;
  const point: number = integer.length + exponent;
  if (point <= 0) return `0.${'0'.repeat(-point)}${digits}`;
  if (point >= digits.length) return digits + '0'.repeat(point - digits.length);
  return `${digits.slice(0, point)}.${digits.slice(point)}`;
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
