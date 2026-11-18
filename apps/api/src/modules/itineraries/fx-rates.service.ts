import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, Types, type QueryFilter } from 'mongoose';
import { runDatabaseTransaction, TransactionScope, transactionSession } from '../../database/transaction';
import { ApiException } from '../../platform/http';
import { RetryPolicy, runWithBoundedRetry } from '../../platform/provider-retry';
import type { Actor } from '../accounts/actor';
import { ReferenceService, type ReferencePage } from '../reference/reference.service';
import { decimalToPlainString, parseDecimal, type ExactDecimal } from './budget-math';
import { FX_RATES_PROVIDER, FxProviderError, type FxRatesProvider, type ProviderRates } from './fx-rates.provider';
import { completeSupportedRates, fxClaimId, maximumDailyRefreshClaims, nextRefreshAttemptAt, refreshLeaseMilliseconds, utcDay, type RateCompleteness } from './fx-refresh';
import { assertTraveller, isDuplicateKey } from './itinerary-access';
import type { ExchangeRateSnapshotRecord, FxRefreshClaimRecord } from './persistence/itinerary.records';

export const FX_CLOCK: unique symbol = Symbol('FX_CLOCK');
export const FX_PROVIDER_RETRY_POLICY: unique symbol = Symbol('FX_PROVIDER_RETRY_POLICY');

/** The server clock for UTC days, leases and retry times; tests supply a controllable one. */
export interface FxClock {
  now(): Date;
}

/** ITN-18: the contract FxRates. */
export interface FxRatesView {
  readonly baseCurrency: 'USD';
  readonly rates: readonly { readonly currency: string; readonly rate: string }[];
  readonly rateDate: string;
  readonly cacheDay: string;
  readonly usingCachedRates: boolean;
}

/** ITN-18: rates of a stored snapshot as exact decimals, whether Mongoose returned a Map or a plain object. */
export function snapshotRates(snapshot: ExchangeRateSnapshotRecord): ReadonlyMap<string, ExactDecimal> {
  const entries: [string, Types.Decimal128][] = snapshot.rates instanceof Map ? [...snapshot.rates.entries()] : Object.entries(snapshot.rates);
  return new Map(entries.map(([code, rate]: [string, Types.Decimal128]): [string, ExactDecimal] => [code, parseDecimal(decimalToPlainString(rate.toString()))]));
}

function requiredRates(supported: readonly string[]): Record<string, { $exists: true }> {
  const required: Record<string, { $exists: true }> = {};
  for (const code of supported) {
    if (!/^[A-Z]{3}$/.test(code)) throw new Error('Supported currency identifiers must use three uppercase letters');
    required[`rates.${code}`] = { $exists: true };
  }
  return required;
}

function errorCode(error: unknown): string {
  return error instanceof FxProviderError ? error.code : 'unexpected_error';
}

/**
 * ITN-18: daily shared exchange-rate refresh and cached-rate reads. The first conversion or rate read of each UTC day
 * tries to take that day's shared claim; only the claim holder calls the provider, and it publishes a snapshot only
 * when every supported currency is present and its lease is still its own. Everyone else, and every failure, is served
 * the newest complete stored snapshot with its rate date; with none, the request fails visibly with 503.
 */
@Injectable()
export class FxRatesService {
  private readonly logger: Logger = new Logger('FxRatesService');

  constructor(
    @InjectModel('ExchangeRateSnapshot') private readonly snapshots: Model<ExchangeRateSnapshotRecord>,
    @InjectModel('FxRefreshClaim') private readonly claims: Model<FxRefreshClaimRecord>,
    @InjectConnection() private readonly connection: Connection,
    private readonly reference: ReferenceService,
    @Inject(FX_RATES_PROVIDER) private readonly provider: FxRatesProvider,
    @Inject(FX_CLOCK) private readonly clock: FxClock,
    @Inject(FX_PROVIDER_RETRY_POLICY) private readonly retryPolicy: RetryPolicy,
  ) {}

  /** ITN-18: GET /api/fx/rates — the current complete supported-currency rates with their date and cache flag. */
  async currentRates(actor: Actor): Promise<FxRatesView> {
    assertTraveller(actor);
    const supported: readonly string[] = await this.supportedCurrencyCodes();
    await this.refreshTodayIfDue(supported);
    const snapshot: ExchangeRateSnapshotRecord = await this.newestCompleteSnapshot(supported, null);
    const stored: ReadonlyMap<string, Types.Decimal128> = snapshot.rates instanceof Map ? snapshot.rates : new Map(Object.entries(snapshot.rates));
    return {
      baseCurrency: 'USD',
      // A complete snapshot has every supported currency, so this lists exactly the supported set.
      rates: [...supported].sort().map((currency: string): { currency: string; rate: string } => ({ currency, rate: String(stored.get(currency)) })),
      rateDate: snapshot.rateDate.toISOString(), cacheDay: snapshot.cacheDay, usingCachedRates: this.isCached(snapshot),
    };
  }

  /** GEN-12: every supported currency; a complete snapshot must have a rate for each of them. */
  async supportedCurrencyCodes(): Promise<readonly string[]> {
    const codes: string[] = [];
    for (let page: number = 1; ; page += 1) {
      const result: ReferencePage = await this.reference.list('currencies', page);
      codes.push(...result.items.map((item): string => item.id));
      if (result.items.length === 0 || codes.length >= result.total) return codes;
    }
  }

  /** ITN-18: true when the snapshot is not from the current UTC day, so the caller is shown cached rates. */
  isCached(snapshot: ExchangeRateSnapshotRecord): boolean {
    return snapshot.cacheDay !== utcDay(this.clock.now());
  }

  /** ITN-18: the newest stored USD snapshot with a rate for every supported currency; partial snapshots are never mixed. */
  async newestCompleteSnapshot(supported: readonly string[], session: ClientSession | null): Promise<ExchangeRateSnapshotRecord> {
    const complete: ExchangeRateSnapshotRecord | null = await this.snapshots.findOne({ baseCurrency: 'USD', ...requiredRates(supported) }).sort({ fetchedAt: -1, _id: -1 }).session(session).lean<ExchangeRateSnapshotRecord>().exec();
    if (complete === null) throw new ApiException(503, 'FX_RATES_UNAVAILABLE', 'No complete exchange-rate snapshot is available; budget totals cannot be converted yet');
    return complete;
  }

  /**
   * ITN-18: make sure today's refresh has been attempted. Returns without calling the provider when today's snapshot
   * exists, another instance holds a live claim, the 15-minute (or Retry-After) wait has not passed, or today's three
   * claims are used up. Provider failures are recorded on the claim and logged, never thrown: callers fall back to cache.
   */
  async refreshTodayIfDue(supported: readonly string[]): Promise<void> {
    const now: Date = this.clock.now();
    const day: string = utcDay(now);
    const today: ExchangeRateSnapshotRecord | null = await this.snapshots.findOne({ baseCurrency: 'USD', cacheDay: day }).lean<ExchangeRateSnapshotRecord>().exec();
    if (today !== null && supported.every((code: string): boolean => snapshotRates(today).has(code))) return;
    const incompleteId: Types.ObjectId | null = today?._id ?? null;
    const leaseToken: string = randomUUID();
    if (!(await this.acquireClaim(day, now, leaseToken, incompleteId))) return;
    await this.refreshUnderClaim(day, leaseToken, supported, incompleteId);
  }

  /** Take today's claim: create it, or take it over when it is due again; at most three claims per day. */
  private async acquireClaim(day: string, now: Date, leaseToken: string, incompleteId: Types.ObjectId | null): Promise<boolean> {
    const _id: string = fxClaimId(day);
    const leaseUntil: Date = new Date(now.getTime() + refreshLeaseMilliseconds);
    try {
      await this.claims.create({ _id, state: 'Refreshing', leaseToken, leaseUntil, attemptCount: 1 });
      return true;
    } catch (error: unknown) {
      if (!isDuplicateKey(error)) throw error;
    }
    const eligible: QueryFilter<FxRefreshClaimRecord>[] = [{ state: 'Ready' }, { state: 'Failed', nextAttemptAt: { $lte: now } }, { state: 'Refreshing', leaseUntil: { $lte: now } }];
    if (incompleteId !== null) eligible.push({ state: 'Succeeded', snapshotId: incompleteId });
    const taken: FxRefreshClaimRecord | null = await this.claims.findOneAndUpdate(
      {
        _id, attemptCount: { $lt: maximumDailyRefreshClaims },
        $or: eligible,
      },
      { $set: { state: 'Refreshing', leaseToken, leaseUntil }, $inc: { attemptCount: 1 }, $unset: { nextAttemptAt: '' } },
      { returnDocument: 'after' },
    ).lean<FxRefreshClaimRecord>().exec();
    return taken !== null;
  }

  private async refreshUnderClaim(day: string, leaseToken: string, supported: readonly string[], incompleteId: Types.ObjectId | null): Promise<void> {
    const claimId: string = fxClaimId(day);
    let answer: ProviderRates;
    try {
      answer = await runWithBoundedRetry(
        (): Promise<ProviderRates> => this.provider.latestUsdRates(supported),
        (error: unknown): boolean => error instanceof FxProviderError && error.recoverable,
        (error: unknown): number | null => (error instanceof FxProviderError ? error.retryAfterMilliseconds : null),
        this.retryPolicy,
        (attempt: number, error: unknown, waitMilliseconds: number): void => {
          this.logger.warn(JSON.stringify({ event: 'fx_refresh_retry', claimId, attempt, code: errorCode(error), waitMilliseconds }));
        },
      );
    } catch (error: unknown) {
      await this.recordFailure(claimId, leaseToken, errorCode(error), error instanceof FxProviderError ? error.retryAfterMilliseconds : null);
      if (!(error instanceof FxProviderError)) throw error;
      return;
    }
    const completeness: RateCompleteness = completeSupportedRates(answer, supported);
    if (completeness.kind === 'Incomplete') {
      await this.recordFailure(claimId, leaseToken, 'incomplete_rates', null);
      return;
    }
    await this.publish(day, leaseToken, answer.rateDate, completeness.rates, incompleteId);
  }

  /** Publish only while the lease is still ours, in one transaction with marking the claim Succeeded. */
  private async publish(day: string, leaseToken: string, rateDate: Date, rates: ReadonlyMap<string, string>, incompleteId: Types.ObjectId | null): Promise<void> {
    const now: Date = this.clock.now();
    await runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<void> => {
      const session: ClientSession = transactionSession(this.connection, scope);
      const snapshotId: Types.ObjectId = new Types.ObjectId();
      const fenced: FxRefreshClaimRecord | null = await this.claims.findOneAndUpdate(
        { _id: fxClaimId(day), state: 'Refreshing', leaseToken, leaseUntil: { $gt: now } },
        { $set: { state: 'Succeeded', snapshotId }, $unset: { leaseToken: '', leaseUntil: '', nextAttemptAt: '', lastErrorCode: '' } },
        { session, returnDocument: 'after' },
      ).lean<FxRefreshClaimRecord>().exec();
      if (fenced === null) {
        this.logger.warn(JSON.stringify({ event: 'fx_refresh_lease_lost', claimId: fxClaimId(day) }));
        return;
      }
      if (incompleteId !== null) await this.snapshots.deleteOne({ _id: incompleteId, baseCurrency: 'USD', cacheDay: day }).session(session).exec();
      await new this.snapshots({
        _id: snapshotId, baseCurrency: 'USD', cacheDay: day, rateDate, fetchedAt: now, provider: 'FXRatesAPI',
        rates: new Map([...rates.entries()].map(([code, rate]: [string, string]): [string, Types.Decimal128] => [code, Types.Decimal128.fromString(rate)])),
      }).save({ session });
    });
  }

  /** Record a failed claim with the next allowed attempt; only the current lease holder may do so. */
  private async recordFailure(claimId: string, leaseToken: string, code: string, retryAfterMilliseconds: number | null): Promise<void> {
    const nextAttemptAt: Date = nextRefreshAttemptAt(this.clock.now(), retryAfterMilliseconds);
    await this.claims.updateOne(
      { _id: claimId, state: 'Refreshing', leaseToken },
      { $set: { state: 'Failed', nextAttemptAt, lastErrorCode: code }, $unset: { leaseToken: '', leaseUntil: '' } },
    ).exec();
    this.logger.warn(JSON.stringify({ event: 'fx_refresh_failed', claimId, code, nextAttemptAt: nextAttemptAt.toISOString() }));
  }
}
