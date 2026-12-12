export const EVALUATION_TIME_ZONE = 'Africa/Cairo' as const;

/** Calendar arithmetic for D; UTC here represents a date label, never an airport-local midnight instant. */
export function evaluationDate(date: string, offsetDays: number): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isSafeInteger(offsetDays)) throw new RangeError('Evaluation date requires YYYY-MM-DD and a whole day offset');
  const instant: Date = new Date(date + 'T00:00:00.000Z');
  if (!Number.isFinite(instant.getTime()) || instant.toISOString().slice(0, 10) !== date) throw new RangeError('Evaluation date is not a real calendar date');
  instant.setUTCDate(instant.getUTCDate() + offsetDays);
  const result: string = instant.toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(result)) throw new RangeError('Evaluation date exceeds the supported calendar range');
  return result;
}
