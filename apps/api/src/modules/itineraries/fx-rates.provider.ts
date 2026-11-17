/** FXRatesAPI latest-rates endpoint host (fxratesapi.com/docs/endpoints/latest-exchange-rates). */
export const FX_RATES_API_BASE_URL: string = 'https://api.fxratesapi.com';

export const FX_RATES_PROVIDER: unique symbol = Symbol('FX_RATES_PROVIDER');

/** ITN-18: one provider answer in USD base; rates are decimal strings exactly as the provider's numbers render. */
export interface ProviderRates {
  readonly base: string;
  readonly rateDate: Date;
  readonly rates: ReadonlyMap<string, string>;
}

/** ITN-18: the only operation Itineraries needs from an exchange-rate provider. */
export interface FxRatesProvider {
  latestUsdRates(currencies: readonly string[]): Promise<ProviderRates>;
}

/**
 * A provider failure with a safe identifier code only; the API key and the provider's body are never kept.
 * `recoverable` marks failures a bounded retry may repeat (network, timeout, 5xx, 429).
 */
export class FxProviderError extends Error {
  constructor(readonly code: string, readonly recoverable: boolean, readonly retryAfterMilliseconds: number | null) {
    super(`Exchange-rate provider failed: ${code}`);
    this.name = 'FxProviderError';
  }
}

export interface FxRatesApiOptions {
  /** Server-only key, sent as a Bearer header so it never appears in a URL or log. */
  readonly apiKey: string;
  /** `FX_RATES_API_BASE_URL` in the application; a local fake server in tests. */
  readonly baseUrl: string;
  readonly timeoutMilliseconds: number;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Retry-After as delta-seconds or an HTTP date; malformed values are ignored. */
export function parseRetryAfter(header: string | null, nowEpochMilliseconds: number): number | null {
  if (header === null) return null;
  const value: string = header.trim();
  if (/^\d{1,7}$/.test(value)) return Number(value) * 1000;
  const date: number = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - nowEpochMilliseconds) : null;
}

/** A JSON number rendered as a plain decimal string; exponent forms are rejected rather than reinterpreted. */
function rateText(value: unknown): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  const text: string = String(value);
  return /^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(text) ? text : null;
}

/** ITN-18: parse the documented `latest` response; anything unexpected is a non-recoverable provider error. */
export function parseLatestResponse(payload: unknown): ProviderRates {
  if (!isRecord(payload) || payload['success'] !== true) throw new FxProviderError('unsuccessful_response', false, null);
  const base: unknown = payload['base'];
  const date: unknown = payload['date'];
  const rates: unknown = payload['rates'];
  if (typeof base !== 'string' || typeof date !== 'string' || !isRecord(rates)) throw new FxProviderError('malformed_response', false, null);
  const rateDate: Date = new Date(date);
  if (Number.isNaN(rateDate.getTime())) throw new FxProviderError('malformed_response', false, null);
  const parsed: Map<string, string> = new Map();
  for (const [code, value] of Object.entries(rates)) {
    const text: string | null = rateText(value);
    if (/^[A-Z]{3}$/.test(code) && text !== null) parsed.set(code, text);
  }
  return { base, rateDate, rates: parsed };
}

/** ITN-18: fetch-based FXRatesAPI client. One call per invocation; the caller owns retries and the daily claim. */
export class FxRatesApiProvider implements FxRatesProvider {
  constructor(private readonly options: FxRatesApiOptions) {}

  async latestUsdRates(currencies: readonly string[]): Promise<ProviderRates> {
    const url: URL = new URL('/latest', this.options.baseUrl);
    url.searchParams.set('base', 'USD');
    url.searchParams.set('currencies', [...currencies].sort().join(','));
    let response: Response;
    try {
      response = await fetch(url, {
        headers: { Authorization: `Bearer ${this.options.apiKey}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(this.options.timeoutMilliseconds),
      });
    } catch (error: unknown) {
      const timedOut: boolean = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
      throw new FxProviderError(timedOut ? 'timeout' : 'network_error', true, null);
    }
    if (!response.ok) {
      const recoverable: boolean = response.status >= 500 || response.status === 429;
      throw new FxProviderError(`http_${response.status}`, recoverable, parseRetryAfter(response.headers.get('retry-after'), Date.now()));
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new FxProviderError('malformed_response', false, null);
    }
    return parseLatestResponse(payload);
  }
}

/** ITN-18: used when FX_RATES_API_KEY is absent; every refresh fails visibly and cached rates (or 503) are served. */
export class UnconfiguredFxRatesProvider implements FxRatesProvider {
  latestUsdRates(): Promise<ProviderRates> {
    return Promise.reject(new FxProviderError('provider_not_configured', false, null));
  }
}
