import { Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import { runDatabaseTransaction, TransactionScope, transactionSession } from '../../database/transaction';
import { ApiException } from '../../platform/http';
import type { Actor } from '../accounts/actor';
import type { SupportedCurrencyFacts } from '../reference/contracts';
import { ReferenceService } from '../reference/reference.service';
import { convertToMinorUnits, decimalToPlainString, parseDecimal, type ExactDecimal } from './budget-math';
import { FxRatesService, snapshotRates } from './fx-rates.service';
import { summarizeBudget, type BudgetBreakdown, type ConvertedEntry, type SummaryCategory, type SummaryDay } from './budget-summary';
import { BookingLinksService } from './booking-links.service';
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
export interface OriginalEntry {
  readonly dayId: string;
  readonly category: SummaryCategory;
  readonly amount: string;
  readonly currency: string;
}

/**
 * ITN-27: the original amounts of an itinerary's linked bookings that count in its budget, read inside the summary's
 * transaction. The owner's summary passes the booking links; public readers pass `noLinkedBookings`, so a public view
 * never reveals that a booking exists.
 */
export type LinkedBookingEntries = (itineraryId: Types.ObjectId, scope: TransactionScope) => Promise<readonly OriginalEntry[]>;

/** ITN-21/27: public summaries never include linked bookings. */
export const noLinkedBookings: LinkedBookingEntries = async (): Promise<readonly OriginalEntry[]> => [];

/** ITN-14/18: the target currency and supported currencies, resolved (and today's rates refreshed if due) before the snapshot transaction. */
export interface SummaryBasis {
  readonly target: SupportedCurrencyFacts;
  readonly supported: readonly string[];
}

@Injectable()
export class BudgetSummaryService {
  constructor(
    @InjectModel('Itinerary') private readonly itineraries: Model<ItineraryRecord>,
    @InjectModel('Activity') private readonly activities: Model<ActivityRecord>,
    @InjectModel('BudgetEntry') private readonly budgets: Model<BudgetRecord>,
    @InjectModel('TransportCost') private readonly transports: Model<TransportRecord>,
    @InjectConnection() private readonly connection: Connection,
    private readonly reference: ReferenceService,
    private readonly fx: FxRatesService,
    private readonly links: BookingLinksService,
  ) {}

  /**
   * ITN-09/ITN-14 (rate source ITN-18): the owner's budget in their preferred currency. Budget entries, activity costs
   * (as Activities) and transport costs (as IntercityTransport) are each counted exactly once, independent of any paging.
   * Each entry is converted exactly with the newest complete stored rate snapshot, rounded half-up to the target minor
   * unit, and only then summed. The first conversion of a UTC day may refresh the rates first (ITN-18); a failed or
   * concurrent refresh falls back to the last complete snapshot, and with none the request fails visibly with 503.
   */
  async summary(actor: Actor, itineraryId: string): Promise<BudgetSummaryView> {
    assertTraveller(actor);
    const ownerId: Types.ObjectId = new Types.ObjectId(actor.id);
    const id: Types.ObjectId = new Types.ObjectId(itineraryId);
    return this.summarize(actor.preferredCurrency, id, (session: ClientSession): Promise<ItineraryRecord> => readOwnedParent(this.itineraries, ownerId, id, null, session), this.ownerBookingEntries);
  }

  /** ITN-27: the owner's linked bookings that count in the budget. */
  readonly ownerBookingEntries: LinkedBookingEntries = (itineraryId: Types.ObjectId, scope: TransactionScope): Promise<readonly OriginalEntry[]> => this.links.budgetEntries(itineraryId, scope);

  /**
   * ITN-09/14/21: the shared summary core. `readParent` loads the itinerary inside the snapshot transaction and enforces
   * who may read it (the owner, or anyone for a public eligible itinerary); `currencyCode` is the target currency and
   * `linked` supplies the linked bookings that count (ITN-27).
   */
  async summarize(currencyCode: string, id: Types.ObjectId, readParent: (session: ClientSession) => Promise<ItineraryRecord>, linked: LinkedBookingEntries): Promise<BudgetSummaryView> {
    const basis: SummaryBasis = await this.prepare(currencyCode);
    return runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<BudgetSummaryView> => {
      const parent: ItineraryRecord = await readParent(transactionSession(this.connection, scope));
      if (!parent._id.equals(id)) throw new Error('The summary parent does not match the requested itinerary');
      return this.summarizeIn(basis, parent, linked, scope);
    });
  }

  /** ITN-14/18: resolve the target currency and refresh today's rates if due; this happens outside any transaction. */
  async prepare(currencyCode: string): Promise<SummaryBasis> {
    const target: SupportedCurrencyFacts = await this.targetCurrency(currencyCode);
    const supported: readonly string[] = await this.fx.supportedCurrencyCodes();
    await this.fx.refreshTodayIfDue(supported);
    return { target, supported };
  }

  /**
   * ITN-14/27/28: the summary of an already loaded itinerary inside the caller's snapshot transaction, so an export can
   * print the summary together with the itinerary content it read in that same transaction.
   */
  async summarizeIn(basis: SummaryBasis, parent: ItineraryRecord, linked: LinkedBookingEntries, scope: TransactionScope): Promise<BudgetSummaryView> {
    const target: SupportedCurrencyFacts = basis.target;
    const session: ClientSession = transactionSession(this.connection, scope);
    const snapshot: ExchangeRateSnapshotRecord = await this.fx.newestCompleteSnapshot(basis.supported, session);
    const rates: ReadonlyMap<string, ExactDecimal> = snapshotRates(snapshot);
    // One transaction session runs one operation at a time, so the stored entries and the linked bookings are read in turn.
    const stored: OriginalEntry[] = await this.originalEntries(parent._id, session);
    const entries: readonly OriginalEntry[] = [...stored, ...await linked(parent._id, scope)];
    const converted: ConvertedEntry[] = entries.map((entry: OriginalEntry): ConvertedEntry => ({
      dayId: entry.dayId, category: entry.category,
      minorUnits: convertToMinorUnits(parseDecimal(decimalToPlainString(entry.amount)), this.rate(rates, entry.currency), this.rate(rates, target.currencyCode), target.fractionDigits),
    }));
    const days: SummaryDay[] = parent.days.map((day: ItineraryDayRecord, index: number): SummaryDay => ({ id: day._id.toHexString(), cityId: day.cityId, date: deriveDayDate(parent.startDate, index + 1) }));
    return {
      currency: target.currencyCode, rateDate: snapshot.rateDate.toISOString(),
      usingCachedRates: this.fx.isCached(snapshot),
      ...summarizeBudget(days, converted, target.fractionDigits),
    };
  }

  private async targetCurrency(currencyCode: string): Promise<SupportedCurrencyFacts> {
    try {
      return await this.reference.supportedCurrencyFacts(currencyCode, null);
    } catch (error: unknown) {
      if (error instanceof ApiException && error.getStatus() === 404) throw new ApiException(409, 'STATE_CONFLICT', 'Your preferred currency is not supported; choose a supported currency in your profile');
      throw error;
    }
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
