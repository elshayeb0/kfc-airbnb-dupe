import { PLATFORM_CURRENCY } from '../../platform/money';
import { ActivityImageCloner } from '../shared/activity-image-cloner';
import { MediaAttachmentReader } from '../shared/media-attachment.reader';
import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, Types, type QueryFilter } from 'mongoose';
import { runDatabaseTransaction, TransactionScope, transactionSession } from '../../database/transaction';
import { ApiException } from '../../platform/http';
import type { Actor } from '../accounts/actor';
import { AccountsService } from '../accounts/accounts.service';
import type { PublicAuthorSummary } from '../accounts/contracts';
import { ReferenceService, type ReferenceKind, type ReferencePage } from '../reference/reference.service';
import { activityViews, type ActivityView } from './activities.service';
import { isPublicAuthor, toAuthorView } from './author-directory';
import { BudgetSummaryService, noLinkedBookings, type BudgetSummaryView } from './budget-summary.service';
import { childCreationFingerprint, decideChildCreation, type ChildCreationDecision } from './child-creation';
import { cloneAttributionForSource, type CloneAttribution } from './contracts';
import type { PublicSearchQueryDto } from './public-itineraries.dto';
import { assertPublicListPage, type PublicAuthorItineraries } from './public-author-itineraries';
import { ItinerariesService } from './itineraries.service';
import { assertTraveller, childPageSize, isDuplicateKey, normalizeIdempotencyKey, type ChildPage } from './itinerary-access';
import { creationRecordExpiry } from './itinerary-rules';
import { itineraryPageSize, type AuthorView, type ItineraryPageView, type ItineraryView } from './itinerary-view';
import type { ActivityRecord, BudgetRecord, ChildCreationRecordRecord, ItineraryDayRecord, ItineraryRecord, TransportRecord } from './persistence/itinerary.records';

/** ITN-20/21: only Public, Visible itineraries are ever shown or cloned; an active author is checked separately. */
const publicFilter = { visibility: 'Public', moderationState: 'Visible' } as const;

const notFound = (): ApiException => new ApiException(404, 'NOT_FOUND', 'Itinerary not found');

/** ITN-21: literal (not pattern) text matching; every regular-expression character is escaped. */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** ITN-21: a public itinerary together with its author's public view. */
interface ReadablePublic {
  readonly record: ItineraryRecord;
  readonly owner: AuthorView;
}

/** ITN-21: the activity content a clone copies; identity, parent links, timestamps and image associations are new. */
function activityContent(record: ActivityRecord): Record<string, unknown> {
  return {
    name: record.name, description: record.description,
    ...(record.time === undefined ? {} : { time: record.time }),
    ...(record.cost === undefined ? {} : { cost: { amount: record.cost.amount, currency: record.cost.currency } }),
    ...(record.attractionId === undefined ? {} : { attractionId: record.attractionId }),
  };
}

/** ITN-21: the budget entry content a clone copies, original amount and currency unchanged. */
function budgetContent(record: BudgetRecord): Record<string, unknown> {
  return { category: record.category, amount: record.amount, currency: record.currency, ...(record.description === undefined ? {} : { description: record.description }) };
}

/** ITN-21: the transport cost content a clone copies, original amount and currency unchanged. */
function transportContent(record: TransportRecord): Record<string, unknown> {
  return { mode: record.mode, fromCityId: record.fromCityId, toCityId: record.toCityId, amount: record.amount, currency: record.currency };
}

/**
 * ITN-20/21: public search, the public read-only view (days, activities and budget), coherent private cloning with
 * root and immediate-source credit, and the caller's own clone history. A public itinerary is readable only while it
 * is Public, Visible and its author is not deactivated, rechecked on every read and clone.
 */
@Injectable()
export class PublicItinerariesService implements PublicAuthorItineraries {
  constructor(
    private readonly media: MediaAttachmentReader,
    private readonly imageCloner: ActivityImageCloner,
    @InjectModel('Itinerary') private readonly itineraries: Model<ItineraryRecord>,
    @InjectModel('Activity') private readonly activities: Model<ActivityRecord>,
    @InjectModel('BudgetEntry') private readonly budgets: Model<BudgetRecord>,
    @InjectModel('TransportCost') private readonly transports: Model<TransportRecord>,
    @InjectModel('ItineraryChildCreationRecord') private readonly creationRecords: Model<ChildCreationRecordRecord>,
    @InjectConnection() private readonly connection: Connection,
    private readonly reference: ReferenceService,
    private readonly accounts: AccountsService,
    private readonly views: ItinerariesService,
    private readonly summaries: BudgetSummaryService,
  ) {}

  /**
   * ITN-21: search public itineraries for guests and travellers. The keyword is a case-insensitive literal match on
   * the title and on the names or codes of the selected countries and of the day cities; duration is inclusive.
   * Every filter, including the active-author rule, applies before the page of ten is taken.
   */
  async search(query: PublicSearchQueryDto): Promise<ItineraryPageView> {
    const page: number = query.page ?? 1;
    if (query.minDays !== undefined && query.maxDays !== undefined && query.minDays > query.maxDays) {
      throw new BadRequestException({ message: 'Request validation failed', fieldErrors: [{ field: 'minDays', code: 'range', message: 'minDays must not be greater than maxDays' }] });
    }
    const conditions: Record<string, unknown>[] = [{ ...publicFilter }];
    if (query.minDays !== undefined) conditions.push({ $expr: { $gte: [{ $size: '$days' }, query.minDays] } });
    if (query.maxDays !== undefined) conditions.push({ $expr: { $lte: [{ $size: '$days' }, query.maxDays] } });
    if (query.countryCode !== undefined) {
      await this.assertKnownReference(() => this.reference.countryFacts(query.countryCode ?? '', null), 'countryCode', 'unknownCountry');
      conditions.push({ countryCodes: query.countryCode });
    }
    if (query.cityId !== undefined) {
      await this.assertKnownReference(() => this.reference.cityFacts(query.cityId ?? '', null), 'cityId', 'unknownCity');
      conditions.push({ 'days.cityId': query.cityId });
    }
    if (query.keyword !== undefined) {
      const [countryCodes, cityIds] = [await this.referenceIdsMatching('countries', query.keyword), await this.referenceIdsMatching('cities', query.keyword)];
      conditions.push({ $or: [{ title: new RegExp(escapeRegExp(query.keyword), 'i') }, { countryCodes: { $in: countryCodes } }, { 'days.cityId': { $in: cityIds } }] });
    }
    const distinctOwners: unknown[] = await this.itineraries.distinct('ownerId', { $and: conditions }).exec();
    const candidateOwners: Types.ObjectId[] = distinctOwners.filter((value: unknown): value is Types.ObjectId => value instanceof Types.ObjectId);
    const authors: readonly PublicAuthorSummary[] = await this.accounts.readPublicAuthors(candidateOwners.map((id: Types.ObjectId): string => id.toHexString()));
    const active: readonly PublicAuthorSummary[] = authors.filter(isPublicAuthor);
    const filter: QueryFilter<ItineraryRecord> = { $and: [...conditions, { ownerId: { $in: active.map((author: PublicAuthorSummary): Types.ObjectId => new Types.ObjectId(author.accountId)) } }] };
    const owners: ReadonlyMap<string, AuthorView> = new Map(active.map((author: PublicAuthorSummary): [string, AuthorView] => [author.accountId, toAuthorView(author)]));
    return this.pageOf(filter, page, (record: ItineraryRecord): AuthorView => this.ownerOf(owners, record));
  }

  /**
   * BLG-12/ITN-21: one author's Public, Visible itineraries for the public author page, newest first, ten per page.
   * Exported to other domains as PublicAuthorItineraries. Accounts rejects an invalid (400) or unknown (404) author;
   * a deactivated author lists nothing, and suspension alone keeps public itineraries visible.
   */
  async listPublicByAuthor(authorId: string, page: number): Promise<ItineraryPageView> {
    assertPublicListPage(page);
    const [summary] = await this.accounts.readPublicAuthors([authorId]);
    if (summary === undefined || !isPublicAuthor(summary)) return { items: [], page, pageSize: itineraryPageSize, total: 0 };
    const owner: AuthorView = toAuthorView(summary);
    return this.pageOf({ ...publicFilter, ownerId: new Types.ObjectId(summary.accountId) }, page, (): AuthorView => owner);
  }

  /** ITN-21/BLG-12: one page of ten matching itineraries, newest first, each shown with its author's public view. */
  private async pageOf(filter: QueryFilter<ItineraryRecord>, page: number, ownerOf: (record: ItineraryRecord) => AuthorView): Promise<ItineraryPageView> {
    const [records, total] = await Promise.all([
      this.itineraries.find(filter).sort({ updatedAt: -1, _id: -1 }).skip((page - 1) * itineraryPageSize).limit(itineraryPageSize).lean<ItineraryRecord[]>().exec(),
      this.itineraries.countDocuments(filter).exec(),
    ]);
    const items: ItineraryView[] = [];
    for (const record of records) items.push(...(await this.views.present([record], ownerOf(record), null)));
    return { items, page, pageSize: itineraryPageSize, total };
  }

  /** ITN-21: the read-only public view of one itinerary; private, hidden or deactivated-author itineraries answer 404. */
  async detail(itineraryId: string): Promise<ItineraryView> {
    const readable: ReadablePublic = await this.readable(new Types.ObjectId(itineraryId));
    const [view] = await this.views.present([readable.record], readable.owner, null);
    if (view === undefined) throw notFound();
    return view;
  }

  /** ITN-21: the activities of one day of a public itinerary, ten per page, oldest first. */
  async publicActivities(itineraryId: string, dayId: string, page: number): Promise<ChildPage<ActivityView>> {
    const { record } = await this.readable(new Types.ObjectId(itineraryId));
    const day: Types.ObjectId = new Types.ObjectId(dayId);
    if (!record.days.some((candidate: ItineraryDayRecord): boolean => candidate._id.equals(day))) throw new ApiException(404, 'NOT_FOUND', 'Day not found');
    const filter = { itineraryId: record._id, dayId: day };
    const [records, total] = await Promise.all([
      this.activities.find(filter).sort({ _id: 1 }).skip((page - 1) * childPageSize).limit(childPageSize).lean<ActivityRecord[]>().exec(),
      this.activities.countDocuments(filter).exec(),
    ]);
    return { items: await activityViews(this.media, records, null), page, pageSize: childPageSize, total };
  }

  /** ITN-21: the public budget summary in the signed-in viewer's preferred currency, or EGP for a guest; linked bookings stay private (ITN-27). */
  async publicSummary(viewer: Actor | null, itineraryId: string): Promise<BudgetSummaryView> {
    const id: Types.ObjectId = new Types.ObjectId(itineraryId);
    await this.readable(id);
    return this.summaries.summarize(viewer?.preferredCurrency ?? PLATFORM_CURRENCY, id, async (session: ClientSession): Promise<ItineraryRecord> => {
      const record: ItineraryRecord | null = await this.itineraries.findOne({ _id: id, ...publicFilter }).session(session).lean<ItineraryRecord>().exec();
      if (record === null) throw notFound();
      return record;
    }, noLinkedBookings);
  }

  /** ITN-21: the caller's own clones whose immediate source is the given itinerary, most recently updated first. */
  async clones(actor: Actor, sourceItineraryId: string, page: number): Promise<ItineraryPageView> {
    assertTraveller(actor);
    const filter = { ownerId: new Types.ObjectId(actor.id), 'cloneAttribution.sourceItineraryId': new Types.ObjectId(sourceItineraryId) };
    const [records, total] = await Promise.all([
      this.itineraries.find(filter).sort({ updatedAt: -1, _id: -1 }).skip((page - 1) * itineraryPageSize).limit(itineraryPageSize).lean<ItineraryRecord[]>().exec(),
      this.itineraries.countDocuments(filter).exec(),
    ]);
    return { items: await this.views.present(records, { id: actor.id, name: actor.name }, null), page, pageSize: itineraryPageSize, total };
  }

  /**
   * ITN-21: clone a public itinerary into a new private one, exactly once per owner and Idempotency-Key. The source is
   * rechecked under a guard (Public, Visible, active author); its days, activities, budget entries and transport costs
   * are copied with new IDs in one transaction, and the clone credits the root creator and the immediate source.
   */
  async clone(actor: Actor, sourceItineraryId: string, idempotencyKey: string): Promise<ItineraryView> {
    assertTraveller(actor);
    const key: string = normalizeIdempotencyKey(idempotencyKey);
    const sourceId: Types.ObjectId = new Types.ObjectId(sourceItineraryId);
    try {
      return await this.cloneOnce(actor, key, sourceId);
    } catch (error: unknown) {
      if (!isDuplicateKey(error)) throw error;
      return this.cloneOnce(actor, key, sourceId);
    }
  }

  private async cloneOnce(actor: Actor, key: string, sourceId: Types.ObjectId): Promise<ItineraryView> {
    const ownerId: Types.ObjectId = new Types.ObjectId(actor.id);
    const fingerprint: string = childCreationFingerprint('Clone', { sourceItineraryId: sourceId.toHexString() });
    const owner: AuthorView = { id: actor.id, name: actor.name };
    const clone: ItineraryRecord = await runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<ItineraryRecord> => {
      const session: ClientSession = transactionSession(this.connection, scope);
      const now: Date = new Date();
      const record: ChildCreationRecordRecord | null = await this.creationRecords.findOne({ ownerId, kind: 'Clone', idempotencyKey: key }).session(session).lean<ChildCreationRecordRecord>().exec();
      const existing: ItineraryRecord | null = record === null ? null : await this.itineraries.findOne({ _id: record.childId, ownerId }).session(session).lean<ItineraryRecord>().exec();
      const decision: ChildCreationDecision = decideChildCreation(
        record === null ? null : { fingerprint: record.fingerprint, expiresAt: record.expiresAt, childId: record.childId.toHexString() },
        fingerprint, existing !== null, now,
      );
      if (decision.kind === 'Conflict') throw new ApiException(409, 'STATE_CONFLICT', 'This Idempotency-Key was already used to clone a different itinerary');
      if (decision.kind === 'Gone' || (decision.kind === 'ReturnExisting' && existing === null)) throw new ApiException(410, 'GONE', 'The clone created with this Idempotency-Key was deleted');
      if (decision.kind === 'ReturnExisting' && existing !== null) return existing;
      // 'Create': the clone guard. It increments the source revision (without touching its updatedAt) so a concurrent
      // privacy, moderation or content change collides with this transaction instead of producing a mixed clone.
      const source: ItineraryRecord | null = await this.itineraries.findOneAndUpdate(
        { _id: sourceId, ...publicFilter }, { $inc: { revision: 1 } }, { session, returnDocument: 'after', timestamps: false },
      ).lean<ItineraryRecord>().exec();
      if (source === null) throw notFound();
      // ACC-12/16: the author guard writes the account revision in this transaction, so a concurrent deactivation
      // conflicts; a retry rechecks and a deactivated author is concealed like a missing itinerary. Suspended stays public.
      const author: PublicAuthorSummary | null = await this.accounts.guardPublicAuthor(source.ownerId.toHexString(), scope);
      if (author === null) throw notFound();
      if (record !== null) await this.creationRecords.deleteOne({ _id: record._id }).session(session).exec();
      const created: ItineraryRecord = await this.copy(source, ownerId, author.displayName, scope);
      await new this.creationRecords({ ownerId, kind: 'Clone', idempotencyKey: key, fingerprint, itineraryId: created._id, childId: created._id, expiresAt: creationRecordExpiry(now) }).save({ session });
      return created;
    });
    return this.firstView(await this.views.present([clone], owner, null));
  }

  /** Copy a source itinerary and all of its children with new identities into a private itinerary of the new owner. */
  private async copy(source: ItineraryRecord, ownerId: Types.ObjectId, sourceAuthorName: string, scope: TransactionScope): Promise<ItineraryRecord> {
    const session: ClientSession = transactionSession(this.connection, scope);
    const dayIds: ReadonlyMap<string, Types.ObjectId> = new Map(source.days.map((day: ItineraryDayRecord): [string, Types.ObjectId] => [day._id.toHexString(), new Types.ObjectId()]));
    const newDay = (dayId: Types.ObjectId): Types.ObjectId => {
      const mapped: Types.ObjectId | undefined = dayIds.get(dayId.toHexString());
      if (mapped === undefined) throw new ApiException(409, 'STATE_CONFLICT', 'The source itinerary changed while it was being cloned; retry the request');
      return mapped;
    };
    const prior: CloneAttribution | null = source.cloneAttribution === null ? null : {
      originalItineraryId: source.cloneAttribution.originalItineraryId.toHexString(), originalAuthorId: source.cloneAttribution.originalAuthorId.toHexString(),
      sourceItineraryId: source.cloneAttribution.sourceItineraryId.toHexString(), authorName: source.cloneAttribution.authorName,
    };
    const attribution: CloneAttribution = cloneAttributionForSource(source._id.toHexString(), source.ownerId.toHexString(), sourceAuthorName, prior);
    const [created] = await this.itineraries.insertMany([{
      ownerId, title: source.title, countryCodes: [...source.countryCodes], startDate: source.startDate,
      days: source.days.map((day: ItineraryDayRecord): ItineraryDayRecord => ({ ...day, _id: newDay(day._id) })),
      visibility: 'Private', moderationState: 'Visible', revision: 0,
      cloneAttribution: {
        originalItineraryId: new Types.ObjectId(attribution.originalItineraryId), originalAuthorId: new Types.ObjectId(attribution.originalAuthorId),
        sourceItineraryId: source._id, sourceAuthorId: source.ownerId, authorName: attribution.authorName,
      },
    }], { session });
    if (created === undefined) throw new Error('The clone was not created');
    const activities: ActivityRecord[] = await this.activities.find({ itineraryId: source._id }).session(session).lean<ActivityRecord[]>().exec();
    const budgets: BudgetRecord[] = await this.budgets.find({ itineraryId: source._id }).session(session).lean<BudgetRecord[]>().exec();
    const transports: TransportRecord[] = await this.transports.find({ itineraryId: source._id }).session(session).lean<TransportRecord[]>().exec();
    const parentLinks = (dayId: Types.ObjectId): Record<string, unknown> => ({ itineraryId: created._id, dayId: newDay(dayId) });
    const activityCopies: Record<string, unknown>[] = [];
    for (const activity of activities) {
      const id: Types.ObjectId = new Types.ObjectId();
      const imageAssetIds: Types.ObjectId[] = await this.imageCloner.copy({ id: activity._id, assetIds: activity.imageAssetIds }, id, ownerId, scope);
      activityCopies.push({ _id: id, ...activityContent(activity), ...parentLinks(activity.dayId), imageAssetIds });
    }
    if (activityCopies.length > 0) await this.activities.insertMany(activityCopies, { session });
    if (budgets.length > 0) await this.budgets.insertMany(budgets.map((record: BudgetRecord): Record<string, unknown> => ({ ...budgetContent(record), ...parentLinks(record.dayId) })), { session });
    if (transports.length > 0) await this.transports.insertMany(transports.map((record: TransportRecord): Record<string, unknown> => ({ ...transportContent(record), ...parentLinks(record.dayId) })), { session });
    return created.toObject<ItineraryRecord>();
  }

  /** ITN-20/21: a public, visible itinerary whose author is not deactivated; anything else is indistinguishable from missing. */
  private async readable(id: Types.ObjectId): Promise<ReadablePublic> {
    const record: ItineraryRecord | null = await this.itineraries.findOne({ _id: id, ...publicFilter }).lean<ItineraryRecord>().exec();
    if (record === null) throw notFound();
    const [author] = await this.accounts.readPublicAuthors([record.ownerId.toHexString()]);
    if (author === undefined || !isPublicAuthor(author)) throw notFound();
    return { record, owner: toAuthorView(author) };
  }

  private ownerOf(owners: ReadonlyMap<string, AuthorView>, record: ItineraryRecord): AuthorView {
    const owner: AuthorView | undefined = owners.get(record.ownerId.toHexString());
    if (owner === undefined) throw new Error('A public itinerary was returned without its active author');
    return owner;
  }

  private firstView(views: readonly ItineraryView[]): ItineraryView {
    const [view] = views;
    if (view === undefined) throw new Error('A view was expected for the clone');
    return view;
  }

  private async assertKnownReference(read: () => Promise<unknown>, field: string, code: string): Promise<void> {
    try {
      await read();
    } catch (error: unknown) {
      if (!(error instanceof ApiException) || error.getStatus() !== 404) throw error;
      throw new BadRequestException({ message: 'Request validation failed', fieldErrors: [{ field, code, message: 'The value is not in the supported reference list' }] });
    }
  }

  /** ITN-21: IDs of the reference countries or cities whose code or name contains the keyword, case-insensitively. */
  private async referenceIdsMatching(kind: ReferenceKind, keyword: string): Promise<string[]> {
    const needle: string = keyword.normalize('NFC').toLowerCase();
    const matches: string[] = [];
    for (let page: number = 1; ; page += 1) {
      const result: ReferencePage = await this.reference.list(kind, page);
      for (const item of result.items) {
        if (item.id.toLowerCase().includes(needle) || item.name.normalize('NFC').toLowerCase().includes(needle)) matches.push(item.id);
      }
      if (result.items.length === 0 || page * 10 >= result.total) return matches;
    }
  }
}
