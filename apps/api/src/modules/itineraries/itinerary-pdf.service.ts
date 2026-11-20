import { Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import { runDatabaseTransaction, TransactionScope, transactionSession } from '../../database/transaction';
import type { Actor } from '../accounts/actor';
import type { CityFacts, CountryFacts } from '../reference/contracts';
import { ReferenceService } from '../reference/reference.service';
import { decimalToPlainString } from './budget-math';
import { BookingLinksService, type BookingLinkView } from './booking-links.service';
import { BudgetSummaryService, type BudgetSummaryView, type SummaryBasis } from './budget-summary.service';
import { assertTraveller, readOwnedParent } from './itinerary-access';
import { itineraryPdfLines, textPdfDocument, type PdfActivity, type PdfDay } from './itinerary-pdf';
import { deriveDayDate } from './itinerary-rules';
import type { ActivityRecord, BudgetRecord, ItineraryChildRecord, ItineraryDayRecord, ItineraryRecord, TransportRecord } from './persistence/itinerary.records';

/** ITN-28: an original amount as entered, for example "10.5 EUR". */
function originalAmount(amount: { toString(): string }, currency: string): string {
  return `${decimalToPlainString(amount.toString())} ${currency}`;
}

/** ITN-28: timed activities first in time order, then untimed ones; creation order breaks ties. */
function byTimeThenCreation(left: ActivityRecord, right: ActivityRecord): number {
  if (left.time !== undefined && right.time !== undefined && left.time !== right.time) return left.time < right.time ? -1 : 1;
  if ((left.time === undefined) !== (right.time === undefined)) return left.time === undefined ? 1 : -1;
  return left._id.toHexString() < right._id.toHexString() ? -1 : 1;
}

function bookingLine(link: BookingLinkView): string {
  const reference: string = link.bookingReference ?? link.bookingId;
  return `${link.bookingKind} ${reference} (${link.bookingStatus}) ${link.amount} ${link.currency}${link.countsInBudget ? '' : ' - not counted in the budget'}`;
}

/**
 * ITN-28 (bonus, proposed design): an owner-only printable PDF of one private itinerary. The itinerary, its days,
 * activities, budget entries, transport costs, linked bookings and the converted budget summary are all read in one
 * snapshot transaction, so the document is coherent. Another user's itinerary, public or not, is concealed as 404.
 */
@Injectable()
export class ItineraryPdfService {
  constructor(
    @InjectModel('Itinerary') private readonly itineraries: Model<ItineraryRecord>,
    @InjectModel('Activity') private readonly activities: Model<ActivityRecord>,
    @InjectModel('BudgetEntry') private readonly budgets: Model<BudgetRecord>,
    @InjectModel('TransportCost') private readonly transports: Model<TransportRecord>,
    @InjectConnection() private readonly connection: Connection,
    private readonly reference: ReferenceService,
    private readonly summaries: BudgetSummaryService,
    private readonly links: BookingLinksService,
  ) {}

  /** ITN-28: the owner's itinerary as a PDF; without exchange rates it fails visibly (503) like the budget summary. */
  async render(actor: Actor, itineraryId: string): Promise<Buffer> {
    assertTraveller(actor);
    const ownerId: Types.ObjectId = new Types.ObjectId(actor.id);
    const id: Types.ObjectId = new Types.ObjectId(itineraryId);
    const basis: SummaryBasis = await this.summaries.prepare(actor.preferredCurrency);
    return runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<Buffer> => {
      const session: ClientSession = transactionSession(this.connection, scope);
      const parent: ItineraryRecord = await readOwnedParent(this.itineraries, ownerId, id, null, session);
      const summary: BudgetSummaryView = await this.summaries.summarizeIn(basis, parent, this.summaries.ownerBookingEntries, scope);
      const activities: ActivityRecord[] = await this.activities.find({ itineraryId: id }).session(session).lean<ActivityRecord[]>().exec();
      const budgets: BudgetRecord[] = await this.budgets.find({ itineraryId: id }).sort({ _id: 1 }).session(session).lean<BudgetRecord[]>().exec();
      const transports: TransportRecord[] = await this.transports.find({ itineraryId: id }).sort({ _id: 1 }).session(session).lean<TransportRecord[]>().exec();
      const links: BookingLinkView[] = await this.links.allLinks(id, scope);
      const cityNames: ReadonlyMap<string, string> = await this.cityNames(parent, transports, scope);
      const countryNames: string[] = [];
      for (const code of parent.countryCodes) {
        const country: CountryFacts = await this.reference.countryFacts(code, scope);
        countryNames.push(country.name);
      }
      const cityName = (cityId: string): string => cityNames.get(cityId) ?? cityId;
      const days: PdfDay[] = parent.days.map((day: ItineraryDayRecord, index: number): PdfDay => {
        const ofDay = (child: ItineraryChildRecord): boolean => child.dayId.equals(day._id);
        return {
          number: index + 1, date: deriveDayDate(parent.startDate, index + 1), cityName: cityName(day.cityId), notes: day.notes === undefined || day.notes === '' ? null : day.notes,
          activities: activities.filter(ofDay).sort(byTimeThenCreation).map((activity: ActivityRecord): PdfActivity => ({
            time: activity.time ?? null, name: activity.name, description: activity.description, cost: activity.cost === undefined ? null : originalAmount(activity.cost.amount, activity.cost.currency),
          })),
          budgets: budgets.filter(ofDay).map((budget: BudgetRecord): string => `${budget.category} ${originalAmount(budget.amount, budget.currency)}${budget.description === undefined ? '' : ` - ${budget.description}`}`),
          transports: transports.filter(ofDay).map((transport: TransportRecord): string => `${transport.mode} from ${cityName(transport.fromCityId)} to ${cityName(transport.toCityId)} ${originalAmount(transport.amount, transport.currency)}`),
          bookings: links.filter((link: BookingLinkView): boolean => link.dayId === day._id.toHexString()).map(bookingLine),
        };
      });
      return textPdfDocument(itineraryPdfLines({ title: parent.title, countryNames, startDate: parent.startDate, days, summary }));
    });
  }

  /** Reference names of every city printed (days and transport ends), read once each. */
  private async cityNames(parent: ItineraryRecord, transports: readonly TransportRecord[], scope: TransactionScope): Promise<ReadonlyMap<string, string>> {
    const cityIds: ReadonlySet<string> = new Set([...parent.days.map((day: ItineraryDayRecord): string => day.cityId), ...transports.flatMap((transport: TransportRecord): string[] => [transport.fromCityId, transport.toCityId])]);
    const names: Map<string, string> = new Map();
    for (const cityId of cityIds) {
      const facts: CityFacts = await this.reference.cityFacts(cityId, scope);
      names.set(cityId, facts.name);
    }
    return names;
  }
}
