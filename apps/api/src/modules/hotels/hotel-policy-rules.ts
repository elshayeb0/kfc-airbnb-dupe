/** HTL-10/PAY-03: percentages use whole basis points without rounding the submitted value. */
export function isSupportedRefundPercentage(value: unknown): value is number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100) return false;
  return /^(?:0|[1-9][0-9]?|100)(?:\.[0-9]{1,2})?$/.test(String(value));
}
