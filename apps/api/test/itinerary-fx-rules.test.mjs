import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readConfig } from '../dist/platform/config.js';
import { FxProviderError, parseLatestResponse, parseRetryAfter } from '../dist/modules/itineraries/fx-rates.provider.js';
import { completeSupportedRates, fxClaimId, maximumDailyRefreshClaims, nextRefreshAttemptAt, utcDay } from '../dist/modules/itineraries/fx-refresh.js';

const base = { NODE_ENV: 'development', API_PORT: '4000', API_ORIGIN: 'http://localhost:4000', WEB_ORIGIN: 'http://localhost:3000', DATABASE_ENABLED: 'false' };
const answer = (rates, currency = 'USD') => ({ base: currency, rateDate: new Date('2030-01-01T00:00:00Z'), rates: new Map(Object.entries(rates)) });

test('ITN-18: FX_RATES_API_KEY is optional, trimmed and never accepts spaces', () => {
  assert.equal(readConfig(base).fxRatesApiKey, null);
  assert.equal(readConfig({ ...base, FX_RATES_API_KEY: '   ' }).fxRatesApiKey, null);
  assert.equal(readConfig({ ...base, FX_RATES_API_KEY: ' fxr_test_key_0001 ' }).fxRatesApiKey, 'fxr_test_key_0001');
  assert.throws(() => readConfig({ ...base, FX_RATES_API_KEY: 'two words here' }), /FX_RATES_API_KEY/);
  assert.throws(() => readConfig({ ...base, FX_RATES_API_KEY: 'short' }), /FX_RATES_API_KEY/);
});

test('ITN-18: claims are keyed by UTC day and retried 15 minutes later or after Retry-After, three per day', () => {
  assert.equal(utcDay(new Date('2030-01-01T23:59:59.999Z')), '2030-01-01');
  assert.equal(utcDay(new Date('2030-01-02T00:00:00Z')), '2030-01-02');
  assert.equal(fxClaimId('2030-01-01'), 'FXRatesAPI:USD:2030-01-01');
  const now = new Date('2030-01-01T10:00:00Z');
  assert.equal(nextRefreshAttemptAt(now, null).toISOString(), '2030-01-01T10:15:00.000Z');
  assert.equal(nextRefreshAttemptAt(now, 60_000).toISOString(), '2030-01-01T10:15:00.000Z');
  assert.equal(nextRefreshAttemptAt(now, 3_600_000).toISOString(), '2030-01-01T11:00:00.000Z');
  assert.equal(maximumDailyRefreshClaims, 3);
});

test('ITN-18: only a USD answer with a positive rate for every supported currency is complete', () => {
  assert.deepEqual(completeSupportedRates(answer({ EUR: '0.9', EGP: '48.5' }), ['USD', 'EUR', 'EGP']), { kind: 'Complete', rates: new Map([['EGP', '48.5'], ['EUR', '0.9'], ['USD', '1']]) });
  assert.deepEqual(completeSupportedRates(answer({ EUR: '0.9' }), ['USD', 'EUR', 'EGP']), { kind: 'Incomplete', missing: ['EGP'] });
  assert.deepEqual(completeSupportedRates(answer({ EUR: '0', EGP: '48.5' }), ['USD', 'EUR', 'EGP']), { kind: 'Incomplete', missing: ['EUR'] });
  assert.deepEqual(completeSupportedRates(answer({ USD: '1.1', EGP: '53' }, 'EUR'), ['EGP', 'USD']), { kind: 'Incomplete', missing: ['EGP', 'USD'] });
});

test('ITN-18: the documented latest response parses exactly; failures and odd numbers are rejected', () => {
  const parsed = parseLatestResponse({ success: true, date: '2030-01-01T11:51:00.000Z', base: 'USD', rates: { EUR: 0.9215, EGP: 48.5, JPY: 151, TINY: 1, BAD: 1e-7, NEG: -1 } });
  assert.equal(parsed.rateDate.toISOString(), '2030-01-01T11:51:00.000Z');
  assert.deepEqual([...parsed.rates.entries()], [['EUR', '0.9215'], ['EGP', '48.5'], ['JPY', '151']]);
  for (const payload of [null, { success: false }, { success: true, base: 'USD', rates: {} }, { success: true, base: 'USD', date: 'nope', rates: {} }]) {
    assert.throws(() => parseLatestResponse(payload), error => error instanceof FxProviderError && !error.recoverable);
  }
  assert.equal(parseRetryAfter('120', 0), 120_000);
  assert.equal(parseRetryAfter('Thu, 01 Jan 1970 00:01:00 GMT', 0), 60_000);
  assert.equal(parseRetryAfter('soon', 0), null);
  assert.equal(parseRetryAfter(null, 0), null);
});
