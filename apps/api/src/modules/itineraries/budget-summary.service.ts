import { Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import { runDatabaseTransaction, TransactionScope, transactionSession } from '../../database/transaction';
import { ApiException } from '../../platform/http';
import type { Actor } from '../accounts/actor';
import type { SupportedCurrencyFacts } from '../reference/contracts';
import { ReferenceService, type ReferencePage } from '../reference/reference.service';
import { convertToMinorUnits, parseDecimal, type ExactDecimal } from './budget-math';
import { summarizeBudget, type BudgetBreakdown, type ConvertedEntry, type SummaryCategory, type SummaryDay } from './budget-summary';
import { assertTraveller, readOwnedParent } from './itinerary-access';
import { deriveDayDate } from './itinerary-rules';
import type { ActivityRecord, BudgetRecord, ExchangeRateSnapshotRecord, ItineraryDayRecord, ItineraryRecord, TransportRecord } from './persistence/itinerary.records';

/** ITN-14/ITN-18: the contract BudgetSummary. */
export interface BudgetSummaryView extends BudgetBreakdown {
  readonly currency: string;
  readonly rateDate: string;
  readonly usingCachedRates: boolean;
}

/** One original amount before conversion. */
interface OriginalEntry {
  readonly dayId: string;
  readonly category: SummaryCategory;
  readonly amount: string;
  readonly currency: string;
}

/** How many recent snapshots are inspected for the newest complete one. */
const snapshotSearchLimit: number = 31;

function ratesOf(snapshot: ExchangeRateSnapshotRecord): ReadonlyMap<string, ExactDecimal> {
  const entries: [string, Types.Decimal128][] = snapshot.rates instanceof Map ? [...snapshot.rates.entries()] : Object.entries(snapshot.rates);
  return new Map(entries.map(([code, rate]: [string, Types.Decimal128]): [string, ExactDecimal] => [code, parseDecimal(rate.toString())]));
}

@Injectable()
export class BudgetSummaryService {
  constructor(
    @InjectModel('Itinerary') private readonly itineraries: Model<ItineraryRecord>,
    @InjectModel('Activity') private readonly activities: Model<ActivityRecord>,
    @InjectModel('BudgetEntry') private readonly budgets: Model<BudgetRecord>,
    @InjectModel('TransportCost') private readonly transports: Model<TransportRecord>,
    @InjectModel('ExchangeRateSnapshot') private readonly snapshots: Model<ExchangeRateSnapshotRecord>,
    @InjectConnection() private readonly connection: Connection,
    private readonly reference: ReferenceService,
  ) {}

  /**
   * ITN-09/ITN-14 (rate source ITN-18): the owner's budget in their preferred currency. Budget entries, activity costs
   * (as Activities) and transport costs (as IntercityTransport) are each counted exactly once, independent of any paging.
   * Each entry is converted exactly with the newest complete stored rate snapshot, rounded half-up to the target minor
   * unit, and only then summed. With no complete snapshot the request fails visibly; no rate is ever invented.
   * Refreshing snapshots from the provider is ITN-FX (issue 17).
   */
  async summary(actor: Actor, itineraryId: string): Promise<BudgetSummaryView> {
    assertTraveller(actor);
    const target: SupportedCurrencyFacts = await this.targetCurrency(actor.preferredCurrency);
    const supported: readonly string[] = await this.supportedCurrencyCodes();
    const id: Types.ObjectId = new Types.ObjectId(itineraryId);
    const ownerId: Types.ObjectId = new Types.ObjectId(actor.id);
    return runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<BudgetSummaryView> => {
      const session: ClientSession = transactionSession(this.connection, scope);
      const parent: ItineraryRecord = await readOwnedParent(this.itineraries, ownerId, id, null, session);
      const snapshot: ExchangeRateSnapshotRecord = await this.newestCompleteSnapshot(supported, session);
      const rates: ReadonlyMap<string, ExactDecimal> = ratesOf(snapshot);
      const entries: OriginalEntry[] = await this.originalEntries(id, session);
      const converted: ConvertedEntry[] = entries.map((entry: OriginalEntry): ConvertedEntry => ({
        dayId: entry.dayId, category: entry.category,
        minorUnits: convertToMinorUnits(parseDecimal(entry.amount), this.rate(rates, entry.currency), this.rate(rates, target.currencyCode), target.fractionDigits),
      }));
      const days: SummaryDay[] = parent.days.map((day: ItineraryDayRecord, index: number): SummaryDay => ({ id: day._id.toHexString(), cityId: day.cityId, date: deriveDayDate(parent.startDate, index + 1) }));
      return {
        currency: target.currencyCode, rateDate: snapshot.rateDate.toISOString(),
        usingCachedRates: snapshot.cacheDay !== new Date().toISOString().slice(0, 10),
        ...summarizeBudget(days, converted, target.fractionDigits),
      };
    });
  }

  private async targetCurrency(currencyCode: string): Promise<SupportedCurrencyFacts> {
    try {
      return await this.reference.supportedCurrencyFacts(currencyCode, null);
    } catch (error: unknown) {
      if (error instanceof ApiException && error.getStatus() === 404) throw new ApiException(409, 'STATE_CONFLICT', 'Your preferred currency is not supported; choose a supported currency in your profile');
      throw error;
    }
  }

  /** GEN-12: every supported currency; a complete snapshot must have a rate for each of them. */
  private async supportedCurrencyCodes(): Promise<readonly string[]> {
    const codes: string[] = [];
    for (let page: number = 1; ; page += 1) {
      const result: ReferencePage = await this.reference.list('currencies', page);
      codes.push(...result.items.map((item): string => item.id));
      if (result.items.length === 0 || codes.length >= result.total) return codes;
    }
  }

  /** ITN-18: the newest stored USD snapshot that has a rate for every supported currency; partial snapshots are never mixed. */
  private async newestCompleteSnapshot(supported: readonly string[], session: ClientSession): Promise<ExchangeRateSnapshotRecord> {
    const recent: ExchangeRateSnapshotRecord[] = await this.snapshots.find({ baseCurrency: 'USD' }).sort({ fetchedAt: -1, _id: -1 }).limit(snapshotSearchLimit).session(session).lean<ExchangeRateSnapshotRecord[]>().exec();
    const complete: ExchangeRateSnapshotRecord | undefined = recent.find((snapshot: ExchangeRateSnapshotRecord): boolean => {
      const rates: ReadonlyMap<string, ExactDecimal> = ratesOf(snapshot);
      return supported.every((code: string): boolean => rates.has(code));
    });
    if (complete === undefined) throw new ApiException(503, 'FX_RATES_UNAVAILABLE', 'No complete exchange-rate snapshot is available; budget totals cannot be converted yet');
    return complete;
  }

  private rate(rates: ReadonlyMap<string, ExactDecimal>, currency: string): ExactDecimal {
    const rate: ExactDecimal | undefined = rates.get(currency);
    if (rate === undefined) throw new ApiException(503, 'FX_RATES_UNAVAILABLE', `No exchange rate is available for ${currency}`);
    return rate;
  }

  /** ITN-14: every original amount of the itinerary, read in full (never paged) inside the same snapshot. */
  private async originalEntries(itineraryId: Types.ObjectId, session: ClientSession): Promise<OriginalEntry[]> {
    // One transaction session runs one operation at a time, so these reads are sequential.
    const activities: ActivityRecord[] = await this.activities.find({ itineraryId, cost: { $exists: true } }).session(session).lean<ActivityRecord[]>().exec();
    const budgets: BudgetRecord[] = await this.budgets.find({ itineraryId }).session(session).lean<BudgetRecord[]>().exec();
    const transports: TransportRecord[] = await this.transports.find({ itineraryId }).session(session).lean<TransportRecord[]>().exec();
    return [
      ...activities.flatMap((activity: ActivityRecord): OriginalEntry[] => (activity.cost === undefined ? [] : [{ dayId: activity.dayId.toHexString(), category: 'Activities', amount: activity.cost.amount.toString(), currency: activity.cost.currency }])),
      ...budgets.map((budget: BudgetRecord): OriginalEntry => ({ dayId: budget.dayId.toHexString(), category: budget.category, amount: budget.amount.toString(), currency: budget.currency })),
      ...transports.map((transport: TransportRecord): OriginalEntry => ({ dayId: transport.dayId.toHexString(), category: 'IntercityTransport', amount: transport.amount.toString(), currency: transport.currency })),
    ];
  }
}
