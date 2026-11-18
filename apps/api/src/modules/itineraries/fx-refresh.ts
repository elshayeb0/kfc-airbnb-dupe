import type { ProviderRates } from './fx-rates.provider';

/** ITN-18 (Ziad, 17 Nov 2026): at most three refresh claims per UTC day across all instances, the first attempt included. */
export const maximumDailyRefreshClaims: number = 3;

/** ITN-18 (Ziad): after a failed refresh the next claim is allowed 15 minutes later, or later if Retry-After says so. */
export const refreshRetryDelayMilliseconds: number = 15 * 60 * 1000;

/** How long a claim holder may work before another instance may take the claim over; longer than the bounded provider retry. */
export const refreshLeaseMilliseconds: number = 2 * 60 * 1000;

/** ITN-18: the UTC calendar day of an instant; the daily claim and the snapshot are keyed by it. */
export function utcDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/** ITN-18: the shared claim ID for one provider, base currency and UTC day, as the fxRefreshClaims schema requires. */
export function fxClaimId(day: string): string {
  return `FXRatesAPI:USD:${day}`;
}

/** ITN-18: when the next refresh claim may start after a failure. */
export function nextRefreshAttemptAt(now: Date, retryAfterMilliseconds: number | null): Date {
  return new Date(now.getTime() + Math.max(refreshRetryDelayMilliseconds, retryAfterMilliseconds ?? 0));
}

export type RateCompleteness =
  | { readonly kind: 'Complete'; readonly rates: ReadonlyMap<string, string> }
  | { readonly kind: 'Incomplete'; readonly missing: readonly string[] };

/**
 * ITN-18: a snapshot is published only when the provider answered in USD and gave a positive rate for every supported
 * currency; partial rates are never stored or mixed. USD is 1 by definition in a USD-based answer.
 */
export function completeSupportedRates(answer: ProviderRates, supportedCurrencies: readonly string[]): RateCompleteness {
  if (answer.base !== 'USD') return { kind: 'Incomplete', missing: [...supportedCurrencies].sort() };
  const rates: Map<string, string> = new Map();
  const missing: string[] = [];
  for (const code of [...supportedCurrencies].sort()) {
    const rate: string | undefined = code === 'USD' ? '1' : answer.rates.get(code);
    if (rate === undefined || /^0(?:\.0*)?$/.test(rate)) missing.push(code);
    else rates.set(code, rate);
  }
  return missing.length === 0 ? { kind: 'Complete', rates } : { kind: 'Incomplete', missing };
}
