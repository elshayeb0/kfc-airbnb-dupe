import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import { runDatabaseTransaction, TransactionScope, transactionSession } from '../../database/transaction';
import { ApiException } from '../../platform/http';
import type { Actor } from '../accounts/actor';
import { AccountsService } from '../accounts/accounts.service';
import { ReferenceService } from '../reference/reference.service';
import { assertModerationAdministrator, ModerationTarget, TargetEvidence } from '../shared/moderation-target';
import { readAuthorDirectory, type AuthorDirectory } from './author-directory';
import { assertTraveller, isDuplicateKey, normalizeIdempotencyKey } from './itinerary-access';
import type { CreateDayDto, CreateItineraryDto, ItineraryVisibility, ReorderDaysDto, UpdateDayDto, UpdateItineraryDto } from './itineraries.dto';
import { countriesRemovedWhileInUse, creationRecordExpiry, decideItineraryCreation, isExactDayPermutation, itineraryCreationFingerprint, type CreationDecision, type ItineraryCreationInput, applyDayChanges, type DayChanges, dayCreationFingerprint, decideDayCreation, type DayCreationInput, type DayCreationDecision } from './itinerary-rules';
import { attributionAuthorIds, groupActivityIds, itineraryPageSize, toItineraryView, type ActivityDayLink, type ActivityIdsByDay, type AuthorView, type ItineraryPageView, type ItineraryView, toSingleDayView, type DayView } from './itinerary-view';
import type { CreationRecordRecord, ItineraryChildRecord, ItineraryRecord, ItineraryDayRecord, DayCreationRecordRecord } from './persistence/itinerary.records';
import { maximumItineraryDays } from './persistence/itineraries.schemas';

/** The owner-editable itinerary fields; only the supplied ones are written. */
interface ItineraryChanges {
  title?: string;
  countryCodes?: string[];
  startDate?: string;
  visibility?: ItineraryVisibility;
}

export const ITINERARY_MODERATION_TARGET: unique symbol = Symbol('ITINERARY_MODERATION_TARGET');

@Injectable()
export class ItinerariesService implements ModerationTarget {
  constructor(
    @InjectModel('Itinerary') private readonly itineraries: Model<ItineraryRecord>,
    @InjectModel('ItineraryCreationRecord') private readonly creationRecords: Model<CreationRecordRecord>,
    @InjectModel('ItineraryDayCreationRecord') private readonly dayCreationRecords: Model<DayCreationRecordRecord>,
    @InjectModel('Activity') private readonly activities: Model<ItineraryChildRecord>,
    @InjectModel('BudgetEntry') private readonly budgetEntries: Model<ItineraryChildRecord>,
    @InjectModel('TransportCost') private readonly transportCosts: Model<ItineraryChildRecord>,
    @InjectModel('ItineraryBookingLink') private readonly bookingLinks: Model<ItineraryChildRecord>,
    @InjectConnection() private readonly connection: Connection,
    private readonly reference: ReferenceService,
    private readonly accounts: AccountsService,
  ) {}

  /**
   * ITN-01: create an owner-private itinerary exactly once per owner and Idempotency-Key.
   * A concurrent identical request can lose the unique-index race; it then reruns once and returns the winner's itinerary.
   */
  async create(actor: Actor, idempotencyKey: string, input: CreateItineraryDto): Promise<ItineraryView> {
    assertTraveller(actor);
    const key: string = normalizeIdempotencyKey(idempotencyKey);
    const normalized: ItineraryCreationInput = { title: input.title.trim(), countryCodes: [...input.countryCodes], startDate: input.startDate };
    await this.assertKnownCountries(normalized.countryCodes);
    try {
      return await this.createOnce(actor, key, normalized);
    } catch (error: unknown) {
      if (!isDuplicateKey(error)) throw error;
      return this.createOnce(actor, key, normalized);
    }
  }

  /** ITN-01/GEN-12: every selected country must exist in the shared reference list; submitted values are not echoed back. */
  private async assertKnownCountries(countryCodes: readonly string[]): Promise<void> {
    const fieldErrors: { field: string; code: string; message: string }[] = [];
    for (const [index, countryCode] of countryCodes.entries()) {
      try {
        await this.reference.countryFacts(countryCode, null);
      } catch (error: unknown) {
        if (!(error instanceof ApiException) || error.getStatus() !== 404) throw error;
        fieldErrors.push({ field: `countryCodes.${index}`, code: 'unknownCountry', message: 'The country is not in the supported reference list' });
      }
    }
    if (fieldErrors.length > 0) throw new BadRequestException({ message: 'Request validation failed', fieldErrors });
  }

  private createOnce(actor: Actor, key: string, input: ItineraryCreationInput): Promise<ItineraryView> {
    const ownerId: Types.ObjectId = new Types.ObjectId(actor.id);
    const fingerprint: string = itineraryCreationFingerprint(input);
    return runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<ItineraryView> => {
      const session = transactionSession(this.connection, scope);
      const now: Date = new Date();
      const record: CreationRecordRecord | null = await this.creationRecords.findOne({ ownerId, idempotencyKey: key }).session(session).lean<CreationRecordRecord>().exec();
      const current: ItineraryRecord | null = record === null ? null
        : await this.itineraries.findOne({ _id: record.itineraryId, ownerId }).session(session).lean<ItineraryRecord>().exec();
      const decision: CreationDecision = decideItineraryCreation(
        record === null ? null : { fingerprint: record.fingerprint, expiresAt: record.expiresAt, itineraryId: record.itineraryId.toHexString() },
        fingerprint, current !== null, now,
      );
      if (decision.kind === 'Conflict') throw new ApiException(409, 'STATE_CONFLICT', 'This Idempotency-Key was already used with different itinerary details');
      if (decision.kind === 'Gone') throw new ApiException(410, 'GONE', 'The itinerary created with this Idempotency-Key was deleted');
      if (decision.kind === 'ReturnExisting') {
        if (current === null) throw new ApiException(410, 'GONE', 'The itinerary created with this Idempotency-Key was deleted');
        return this.presentOne(current, { id: actor.id, name: actor.name }, session);
      }
      // 'Create': a record that is still stored here has expired, so it is replaced.
      if (record !== null) await this.creationRecords.deleteOne({ _id: record._id }).session(session).exec();
      const created = await new this.itineraries({
        ownerId, title: input.title, countryCodes: [...input.countryCodes], startDate: input.startDate, days: [],
        visibility: 'Private', moderationState: 'Visible', cloneAttribution: null, revision: 0,
      }).save({ session });
      await new this.creationRecords({ ownerId, idempotencyKey: key, fingerprint, itineraryId: created._id, expiresAt: creationRecordExpiry(now) }).save({ session });
      return this.presentOne(created.toObject<ItineraryRecord>(), { id: actor.id, name: actor.name }, session);
    });
  }

  /** ITN-03: the owner's own itineraries (any visibility or moderation state), most recently updated first, ten per page. */
  async list(actor: Actor, page: number): Promise<ItineraryPageView> {
    assertTraveller(actor);
    const ownerId: Types.ObjectId = new Types.ObjectId(actor.id);
    const [records, total] = await Promise.all([
      this.itineraries.find({ ownerId }).sort({ updatedAt: -1, _id: -1 }).skip((page - 1) * itineraryPageSize).limit(itineraryPageSize).lean<ItineraryRecord[]>().exec(),
      this.itineraries.countDocuments({ ownerId }).exec(),
    ]);
    const owner: AuthorView = { id: actor.id, name: actor.name };
    return { items: await this.present(records, owner, null), page, pageSize: itineraryPageSize, total };
  }

  /** ITN-03: open one itinerary; another user's itinerary is indistinguishable from a missing one. */
  async get(actor: Actor, itineraryId: string): Promise<ItineraryView> {
    assertTraveller(actor);
    const record: ItineraryRecord | null = await this.itineraries.findOne({ _id: new Types.ObjectId(itineraryId), ownerId: new Types.ObjectId(actor.id) }).lean<ItineraryRecord>().exec();
    if (record === null) throw new ApiException(404, 'NOT_FOUND', 'Itinerary not found');
    return this.presentOne(record, { id: actor.id, name: actor.name }, null);
  }

  /**
   * ITN-01/ITN-20 (C-05): edit title, countries, start date and visibility of an own itinerary.
   * A country that a day's city still belongs to cannot be removed, and editing never changes the moderation state.
   */
  async update(actor: Actor, itineraryId: string, input: UpdateItineraryDto): Promise<ItineraryView> {
    assertTraveller(actor);
    const changes: ItineraryChanges = {
      ...(input.title === undefined ? {} : { title: input.title.trim() }),
      ...(input.countryCodes === undefined ? {} : { countryCodes: [...input.countryCodes] }),
      ...(input.startDate === undefined ? {} : { startDate: input.startDate }),
      ...(input.visibility === undefined ? {} : { visibility: input.visibility }),
    };
    if (Object.keys(changes).length === 0) {
      throw new BadRequestException({ message: 'Request validation failed', fieldErrors: [{ field: 'body', code: 'minProperties', message: 'Supply at least one of title, countryCodes, startDate or visibility' }] });
    }
    if (changes.countryCodes !== undefined) await this.assertKnownCountries(changes.countryCodes);
    const id: Types.ObjectId = new Types.ObjectId(itineraryId);
    const ownerId: Types.ObjectId = new Types.ObjectId(actor.id);
    return runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<ItineraryView> => {
      const session = transactionSession(this.connection, scope);
      const current: ItineraryRecord | null = await this.itineraries.findOne({ _id: id, ownerId }).session(session).lean<ItineraryRecord>().exec();
      if (current === null) throw new ApiException(404, 'NOT_FOUND', 'Itinerary not found');
      if (changes.countryCodes !== undefined) await this.assertNoUsedCountryRemoved(current, changes.countryCodes, scope);
      const updated: ItineraryRecord | null = await this.itineraries.findOneAndUpdate(
        { _id: id, ownerId, revision: current.revision },
        { $set: changes, $inc: { revision: 1 } },
        { session, returnDocument: 'after', runValidators: true },
      ).lean<ItineraryRecord>().exec();
      if (updated === null) throw new ApiException(409, 'STATE_CONFLICT', 'The itinerary changed while it was being edited; retry the edit');
      return this.presentOne(updated, { id: actor.id, name: actor.name }, session);
    });
  }

  /** ITN-05 (C-05): the new country list must still cover the country of every day's city. */
  private async assertNoUsedCountryRemoved(current: ItineraryRecord, nextCountryCodes: readonly string[], scope: TransactionScope): Promise<void> {
    const cityIds: readonly string[] = [...new Set(current.days.map((day): string => day.cityId))];
    const dayCountryCodes: string[] = [];
    for (const cityId of cityIds) dayCountryCodes.push((await this.reference.cityFacts(cityId, scope)).countryCode);
    if (countriesRemovedWhileInUse(nextCountryCodes, dayCountryCodes).length > 0) {
      throw new ApiException(409, 'STATE_CONFLICT', 'A country cannot be removed while a day in this itinerary is in one of its cities');
    }
  }

  /**
   * ITN-01: delete an own itinerary together with its activities, budget entries and transport costs, all or nothing.
   * Explicit confirmation is enforced by the owning operation, including for non-HTTP callers.
   * The creation record is kept so a retry of the original request answers 410 instead of creating another itinerary.
   */
  async remove(
    actor: Actor,
    itineraryId: string,
    confirmation: { readonly confirmed: boolean },
  ): Promise<void> {
    assertTraveller(actor);

    if (confirmation?.confirmed !== true) {
      throw new BadRequestException({
        message: 'Request validation failed',
        fieldErrors: [{
          field: 'confirmed',
          code: 'required',
          message: 'Explicit confirmation is required to delete an itinerary',
        }],
      });
    }

    const id: Types.ObjectId = new Types.ObjectId(itineraryId);
    const ownerId: Types.ObjectId = new Types.ObjectId(actor.id);
    await runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<void> => {
      if (!(await this.deleteWithChildren({ _id: id, ownerId }, scope))) throw new ApiException(404, 'NOT_FOUND', 'Itinerary not found');
    });
  }

  /** GEN-09: report an own itinerary or a public itinerary that is still visible. */
  async requireReportable(actor: Actor, targetId: string, scope: TransactionScope): Promise<void> {
    assertTraveller(actor);
    const trip: ItineraryRecord | null = await this.itineraries.findOneAndUpdate(
      { _id: targetId, $or: [{ ownerId: actor.id }, { visibility: 'Public', moderationState: 'Visible' }] },
      { $inc: { revision: 1 } }, { session: transactionSession(this.connection, scope), timestamps: false },
    ).lean<ItineraryRecord>().exec();
    if (trip === null || (!trip.ownerId.equals(actor.id) && await this.accounts.guardPublicAuthor(trip.ownerId.toHexString(), scope) === null)) {
      throw new ApiException(404, 'NOT_FOUND', 'Itinerary not found');
    }
  }

  /** GEN-10: expose a title and state for moderation without giving access to the full private itinerary. */
  async readModerationEvidence(actor: Actor, targetId: string, scope: TransactionScope | null): Promise<TargetEvidence | null> {
    assertModerationAdministrator(actor);
    const trip: ItineraryRecord | null = await this.itineraries.findById(targetId)
      .session(scope === null ? null : transactionSession(this.connection, scope)).lean<ItineraryRecord>().exec();
    return trip === null ? null : {
      authorId: trip.ownerId.toHexString(), plainText: trip.title, moderationState: trip.moderationState,
      requiresReport: trip.visibility === 'Private' && trip.moderationState === 'Visible',
    };
  }

  /** GEN-10: hiding keeps the owner's copy while removing access through public itinerary routes. */
  async hideForModeration(actor: Actor, targetId: string, scope: TransactionScope): Promise<boolean> {
    assertModerationAdministrator(actor);
    const result = await this.itineraries.updateOne(
      { _id: targetId, moderationState: 'Visible' }, { $set: { moderationState: 'Hidden' }, $inc: { revision: 1 } },
      { session: transactionSession(this.connection, scope) },
    ).exec();
    return result.modifiedCount === 1;
  }

  /** GEN-10/ITN-01: moderation uses the same transactional cascade as owner deletion. */
  deleteForModeration(actor: Actor, targetId: string, _now: Date, scope: TransactionScope): Promise<boolean> {
    assertModerationAdministrator(actor);
    return this.deleteWithChildren({ _id: new Types.ObjectId(targetId) }, scope);
  }

  private async deleteWithChildren(filter: { readonly _id: Types.ObjectId; readonly ownerId?: Types.ObjectId }, scope: TransactionScope): Promise<boolean> {
    const session: ClientSession = transactionSession(this.connection, scope);
    const deleted = await this.itineraries.deleteOne(filter).session(session).exec();
    if (deleted.deletedCount !== 1) return false;
    await this.activities.deleteMany({ itineraryId: filter._id }).session(session).exec();
    await this.budgetEntries.deleteMany({ itineraryId: filter._id }).session(session).exec();
    await this.transportCosts.deleteMany({ itineraryId: filter._id }).session(session).exec();
    // ITN-27: only the links go; the linked bookings belong to Flights and Hotels and are never changed here.
    await this.bookingLinks.deleteMany({ itineraryId: filter._id }).session(session).exec();
    return true;
  }

  /**
   * ITN-08: reorder the days of an own itinerary. The request must list every current day ID exactly once.
   * Day IDs stay the same; numbers and dates follow from the new order. A concurrent change answers 409.
   */
  async reorderDays(actor: Actor, itineraryId: string, input: ReorderDaysDto): Promise<ItineraryView> {
    assertTraveller(actor);
    const id: Types.ObjectId = new Types.ObjectId(itineraryId);
    const ownerId: Types.ObjectId = new Types.ObjectId(actor.id);
    return runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<ItineraryView> => {
      const session = transactionSession(this.connection, scope);
      const current: ItineraryRecord | null = await this.itineraries.findOne({ _id: id, ownerId }).session(session).lean<ItineraryRecord>().exec();
      if (current === null) throw new ApiException(404, 'NOT_FOUND', 'Itinerary not found');
      const currentDayIds: string[] = current.days.map((day: ItineraryDayRecord): string => day._id.toHexString());
      if (!isExactDayPermutation(currentDayIds, input.dayIds)) {
        throw new BadRequestException({ message: 'Request validation failed', fieldErrors: [{ field: 'dayIds', code: 'notExactPermutation', message: 'List every current day of this itinerary exactly once' }] });
      }
      const daysById: ReadonlyMap<string, ItineraryDayRecord> = new Map(current.days.map((day: ItineraryDayRecord): [string, ItineraryDayRecord] => [day._id.toHexString(), day]));
      const reordered: ItineraryDayRecord[] = input.dayIds.flatMap((dayId: string): ItineraryDayRecord[] => {
        const day: ItineraryDayRecord | undefined = daysById.get(dayId);
        return day === undefined ? [] : [day];
      });
      const updated: ItineraryRecord | null = await this.itineraries.findOneAndUpdate(
        { _id: id, ownerId, revision: current.revision },
        { $set: { days: reordered }, $inc: { revision: 1 } },
        { session, returnDocument: 'after', runValidators: true },
      ).lean<ItineraryRecord>().exec();
      if (updated === null) throw new ApiException(409, 'STATE_CONFLICT', 'The itinerary changed while its days were being reordered; retry the request');
      return this.presentOne(updated, { id: actor.id, name: actor.name }, session);
    });
  }

  /**
   * ITN-07: delete one day of an own itinerary together with that day's activities, budget entries and transport costs.
   * The other days keep their IDs; their numbers and dates are derived again. Everything happens in one transaction,
   * and a concurrent change to the itinerary answers 409 instead of deleting from an out-of-date picture.
   * Explicit confirmation is enforced by the owning operation, including for non-HTTP callers.
   */
  async deleteDay(actor: Actor, itineraryId: string, dayId: string, confirmation: { readonly confirmed: boolean }): Promise<ItineraryView> {
    assertTraveller(actor);
    if (confirmation?.confirmed !== true) {
      throw new BadRequestException({
        message: 'Request validation failed',
        fieldErrors: [{ field: 'confirmed', code: 'required', message: 'Explicit confirmation is required to delete a day' }],
      });
    }
    const id: Types.ObjectId = new Types.ObjectId(itineraryId);
    const ownerId: Types.ObjectId = new Types.ObjectId(actor.id);
    const targetDayId: Types.ObjectId = new Types.ObjectId(dayId);
    return runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<ItineraryView> => {
      const session = transactionSession(this.connection, scope);
      const current: ItineraryRecord | null = await this.itineraries.findOne({ _id: id, ownerId }).session(session).lean<ItineraryRecord>().exec();
      if (current === null) throw new ApiException(404, 'NOT_FOUND', 'Itinerary not found');
      if (!current.days.some((day: ItineraryDayRecord): boolean => day._id.equals(targetDayId))) throw new ApiException(404, 'NOT_FOUND', 'Day not found');
      const remainingDays: ItineraryDayRecord[] = current.days.filter((day: ItineraryDayRecord): boolean => !day._id.equals(targetDayId));
      const updated: ItineraryRecord | null = await this.itineraries.findOneAndUpdate(
        { _id: id, ownerId, revision: current.revision },
        { $set: { days: remainingDays }, $inc: { revision: 1 } },
        { session, returnDocument: 'after', runValidators: true },
      ).lean<ItineraryRecord>().exec();
      if (updated === null) throw new ApiException(409, 'STATE_CONFLICT', 'The itinerary changed while the day was being deleted; retry the request');
      await this.activities.deleteMany({ itineraryId: id, dayId: targetDayId }).session(session).exec();
      await this.budgetEntries.deleteMany({ itineraryId: id, dayId: targetDayId }).session(session).exec();
      await this.transportCosts.deleteMany({ itineraryId: id, dayId: targetDayId }).session(session).exec();
      await this.bookingLinks.deleteMany({ itineraryId: id, dayId: targetDayId }).session(session).exec();
      return this.presentOne(updated, { id: actor.id, name: actor.name }, session);
    });
  }

    /**
   * ITN-05: add a day to the end of an own itinerary exactly once per owner and Idempotency-Key.
   * A concurrent identical request can lose the unique-index race; it then reruns once and returns the winner's day.
   */
  async addDay(actor: Actor, itineraryId: string, idempotencyKey: string, input: CreateDayDto): Promise<DayView> {
    assertTraveller(actor);
    const key: string = normalizeIdempotencyKey(idempotencyKey);
    const notes: string | undefined = input.notes === undefined || input.notes === '' ? undefined : input.notes;
    const normalized: DayCreationInput = {
      itineraryId: new Types.ObjectId(itineraryId).toHexString(),
      cityId: input.cityId,
      ...(notes === undefined ? {} : { notes }),
    };
    try {
      return await this.addDayOnce(actor, key, normalized);
    } catch (error: unknown) {
      if (!isDuplicateKey(error)) throw error;
      return this.addDayOnce(actor, key, normalized);
    }
  }

  private addDayOnce(actor: Actor, key: string, input: DayCreationInput): Promise<DayView> {
    const ownerId: Types.ObjectId = new Types.ObjectId(actor.id);
    const id: Types.ObjectId = new Types.ObjectId(input.itineraryId);
    const fingerprint: string = dayCreationFingerprint(input);
    return runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<DayView> => {
      const session = transactionSession(this.connection, scope);
      const now: Date = new Date();
      const current: ItineraryRecord | null = await this.itineraries.findOne({ _id: id, ownerId }).session(session).lean<ItineraryRecord>().exec();
      if (current === null) throw new ApiException(404, 'NOT_FOUND', 'Itinerary not found');
      const record: DayCreationRecordRecord | null = await this.dayCreationRecords.findOne({ ownerId, idempotencyKey: key }).session(session).lean<DayCreationRecordRecord>().exec();
      const dayExists: boolean = record !== null && current.days.some((day: ItineraryDayRecord): boolean => day._id.equals(record.dayId));
      const decision: DayCreationDecision = decideDayCreation(
        record === null ? null : { fingerprint: record.fingerprint, expiresAt: record.expiresAt, dayId: record.dayId.toHexString() },
        fingerprint, dayExists, now,
      );
      if (decision.kind === 'Conflict') throw new ApiException(409, 'STATE_CONFLICT', 'This Idempotency-Key was already used with different day details');
      if (decision.kind === 'Gone') throw new ApiException(410, 'GONE', 'The day created with this Idempotency-Key was deleted');
      if (decision.kind === 'ReturnExisting') {
        const existing: DayView | null = toSingleDayView(current, new Types.ObjectId(decision.dayId), await this.activityIdsOf([current._id], session));
        if (existing === null) throw new ApiException(410, 'GONE', 'The day created with this Idempotency-Key was deleted');
        return existing;
      }
      // 'Create': a record that is still stored here has expired, so it is replaced.
      await this.assertCityInSelectedCountries(input.cityId, current.countryCodes, scope);
      if (current.days.length >= maximumItineraryDays) {
        throw new ApiException(409, 'STATE_CONFLICT', `An itinerary can have at most ${maximumItineraryDays} days`);
      }
      if (record !== null) await this.dayCreationRecords.deleteOne({ _id: record._id }).session(session).exec();
      const dayId: Types.ObjectId = new Types.ObjectId();
      const day: ItineraryDayRecord = { _id: dayId, cityId: input.cityId, ...(input.notes === undefined ? {} : { notes: input.notes }) };
      const updated: ItineraryRecord | null = await this.itineraries.findOneAndUpdate(
        { _id: id, ownerId, revision: current.revision },
        { $set: { days: [...current.days, day] }, $inc: { revision: 1 } },
        { session, returnDocument: 'after', runValidators: true },
      ).lean<ItineraryRecord>().exec();
      if (updated === null) throw new ApiException(409, 'STATE_CONFLICT', 'The itinerary changed while the day was being added; retry the request');
      await new this.dayCreationRecords({ ownerId, idempotencyKey: key, fingerprint, itineraryId: id, dayId, expiresAt: creationRecordExpiry(now) }).save({ session });
      const created: DayView | null = toSingleDayView(updated, dayId, new Map());
      if (created === null) throw new ApiException(404, 'NOT_FOUND', 'Day not found');
      return created;
    });
  }

  /**
   * ITN-05 (C-05): edit the city and notes of one day of an own itinerary.
   * The city must exist and belong to a selected country. The day keeps its ID; its number and date stay derived.
   * Empty notes clear them, omitted fields stay unchanged, and a concurrent change to the itinerary answers 409.
   */
  async updateDay(actor: Actor, itineraryId: string, dayId: string, input: UpdateDayDto): Promise<DayView> {
    assertTraveller(actor);
    const changes: DayChanges = {
      ...(input.cityId === undefined ? {} : { cityId: input.cityId }),
      ...(input.notes === undefined ? {} : { notes: input.notes }),
    };
    if (Object.keys(changes).length === 0) {
      throw new BadRequestException({ message: 'Request validation failed', fieldErrors: [{ field: 'body', code: 'minProperties', message: 'Supply at least one of cityId or notes' }] });
    }
    const id: Types.ObjectId = new Types.ObjectId(itineraryId);
    const targetDayId: Types.ObjectId = new Types.ObjectId(dayId);
    const ownerId: Types.ObjectId = new Types.ObjectId(actor.id);
    return runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<DayView> => {
      const session = transactionSession(this.connection, scope);
      const current: ItineraryRecord | null = await this.itineraries.findOne({ _id: id, ownerId }).session(session).lean<ItineraryRecord>().exec();
      if (current === null) throw new ApiException(404, 'NOT_FOUND', 'Itinerary not found');
      if (!current.days.some((day: ItineraryDayRecord): boolean => day._id.equals(targetDayId))) throw new ApiException(404, 'NOT_FOUND', 'Day not found');
      if (changes.cityId !== undefined) {
        await this.assertCityInSelectedCountries(changes.cityId, current.countryCodes, scope);
        await this.assertNoAttractionLeftBehind(id, targetDayId, changes.cityId, session, scope);
      }
      const nextDays: ItineraryDayRecord[] = current.days.map((day: ItineraryDayRecord): ItineraryDayRecord => (day._id.equals(targetDayId) ? applyDayChanges(day, changes) : day));
      const updated: ItineraryRecord | null = await this.itineraries.findOneAndUpdate(
        { _id: id, ownerId, revision: current.revision },
        { $set: { days: nextDays }, $inc: { revision: 1 } },
        { session, returnDocument: 'after', runValidators: true },
      ).lean<ItineraryRecord>().exec();
      if (updated === null) throw new ApiException(409, 'STATE_CONFLICT', 'The itinerary changed while the day was being edited; retry the edit');
      const view: DayView | null = toSingleDayView(updated, targetDayId, await this.activityIdsOf([updated._id], session));
      if (view === null) throw new ApiException(404, 'NOT_FOUND', 'Day not found');
      return view;
    });
  }

  /**
   * ITN-10 (BACKEND rule): an activity's attraction must agree with its day's city, so a day cannot move to another city
   * while one of its activities still names an attraction elsewhere. Activity writes bump the itinerary revision, so a
   * concurrent activity change makes the revision-guarded day edit answer 409 instead of slipping past this check.
   */
  private async assertNoAttractionLeftBehind(itineraryId: Types.ObjectId, dayId: Types.ObjectId, nextCityId: string, session: ClientSession, scope: TransactionScope): Promise<void> {
    const stored: unknown[] = await this.activities.distinct('attractionId', { itineraryId, dayId, attractionId: { $type: 'string' } }).session(session).exec();
    const attractionIds: string[] = stored.filter((value: unknown): value is string => typeof value === 'string');
    for (const attractionId of attractionIds) {
      if ((await this.reference.attractionFacts(attractionId, scope)).cityId !== nextCityId) {
        throw new ApiException(409, 'STATE_CONFLICT', 'The day\'s city cannot change while one of its activities names an attraction in another city');
      }
    }
  }

  /** ITN-03/10/21: views of the given itineraries with their activity IDs and clone-attribution author names. */
  async present(records: readonly ItineraryRecord[], owner: AuthorView, session: ClientSession | null): Promise<ItineraryView[]> {
    const activityIds: ActivityIdsByDay = await this.activityIdsOf(records.map((record: ItineraryRecord): Types.ObjectId => record._id), session);
    const authors: AuthorDirectory = await readAuthorDirectory(this.accounts, attributionAuthorIds(records));
    return records.map((record: ItineraryRecord): ItineraryView => toItineraryView(record, owner, activityIds, authors));
  }

  private async presentOne(record: ItineraryRecord, owner: AuthorView, session: ClientSession | null): Promise<ItineraryView> {
    const [view] = await this.present([record], owner, session);
    if (view === undefined) throw new Error('A view was expected for the itinerary');
    return view;
  }

  /** ITN-10: activity IDs of the given itineraries grouped by day, oldest first, read in the caller's transaction when given. */
  private async activityIdsOf(itineraryIds: readonly Types.ObjectId[], session: ClientSession | null): Promise<ActivityIdsByDay> {
    if (itineraryIds.length === 0) return new Map();
    const links: ActivityDayLink[] = await this.activities.find({ itineraryId: { $in: [...itineraryIds] } }).select({ _id: 1, dayId: 1 }).sort({ _id: 1 }).session(session).lean<ActivityDayLink[]>().exec();
    return groupActivityIds(links);
  }

  /** ITN-05 (C-05): a day city must exist in the shared reference list and belong to one of the itinerary's selected countries. */
  private async assertCityInSelectedCountries(cityId: string, selectedCountryCodes: readonly string[], scope: TransactionScope): Promise<void> {
    let countryCode: string;
    try {
      countryCode = (await this.reference.cityFacts(cityId, scope)).countryCode;
    } catch (error: unknown) {
      if (!(error instanceof ApiException) || error.getStatus() !== 404) throw error;
      throw new BadRequestException({ message: 'Request validation failed', fieldErrors: [{ field: 'cityId', code: 'unknownCity', message: 'The city is not in the supported reference list' }] });
    }
    if (!selectedCountryCodes.includes(countryCode)) {
      throw new BadRequestException({ message: 'Request validation failed', fieldErrors: [{ field: 'cityId', code: 'cityOutsideSelectedCountries', message: 'The city does not belong to a country selected for this itinerary' }] });
    }
  }
}
