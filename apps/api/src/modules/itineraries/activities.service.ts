import { MediaAttachmentReader } from '../shared/media-attachment.reader';
import type { MediaAttachmentRead } from '../shared/shared.contracts';
import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import { runDatabaseTransaction, TransactionScope, transactionSession } from '../../database/transaction';
import { ApiException } from '../../platform/http';
import type { Actor } from '../accounts/actor';
import { ReferenceService } from '../reference/reference.service';
import type { CostDto, CreateActivityDto, UpdateActivityDto } from './activities.dto';
import { decimalToPlainString } from './budget-math';
import { childCreationFingerprint, decideChildCreation, type ChildCreationDecision } from './child-creation';
import { assertDeletionConfirmed, assertTraveller, childPageSize, guardOwnedParent, isDuplicateKey, normalizeIdempotencyKey, readOwnedParent, type ChildPage } from './itinerary-access';
import { creationRecordExpiry } from './itinerary-rules';
import type { ActivityRecord, ChildCreationRecordRecord, ItineraryDayRecord, ItineraryRecord } from './persistence/itinerary.records';

/** ITN-10: the owner's representation of one activity. Images come from the shared media capability (SHR-MEDIA). */
export interface ActivityView {
  readonly id: string;
  readonly itineraryId: string;
  readonly dayId: string;
  readonly name: string;
  readonly description: string;
  readonly time: string | null;
  readonly cost: { readonly amount: string; readonly currency: string } | null;
  readonly attractionId: string | null;
  readonly images: readonly MediaAttachmentRead[];
}

/** ITN-10: maps a stored activity to its response; absent optional fields answer null as the contract requires. */
function toActivityView(record: ActivityRecord, images: readonly MediaAttachmentRead[]): ActivityView {
  return {
    id: record._id.toHexString(), itineraryId: record.itineraryId.toHexString(), dayId: record.dayId.toHexString(),
    name: record.name, description: record.description, time: record.time ?? null,
    cost: record.cost === undefined ? null : { amount: decimalToPlainString(record.cost.amount.toString()), currency: record.cost.currency },
    attractionId: record.attractionId ?? null, images,
  };
}

export async function activityViews(media: MediaAttachmentReader, records: readonly ActivityRecord[], scope: TransactionScope | null): Promise<ActivityView[]> {
  const images = await media.read('Activity', records.map(record => ({ id: record._id, assetIds: record.imageAssetIds })), scope);
  return records.map(record => toActivityView(record, images.get(record._id.toHexString()) ?? []));
}

/** The validated, normalized fields of a new activity. */
interface ActivityInput {
  readonly name: string;
  readonly description: string;
  readonly time: string | null;
  readonly cost: { readonly amount: string; readonly currency: string } | null;
  readonly attractionId: string | null;
}

const notFound = (): ApiException => new ApiException(404, 'NOT_FOUND', 'Activity not found');

@Injectable()
export class ActivitiesService {
  constructor(
    @InjectModel('Itinerary') private readonly itineraries: Model<ItineraryRecord>,
    @InjectModel('Activity') private readonly activities: Model<ActivityRecord>,
    @InjectModel('ItineraryChildCreationRecord') private readonly creationRecords: Model<ChildCreationRecordRecord>,
    @InjectConnection() private readonly connection: Connection,
    private readonly reference: ReferenceService,
    private readonly media: MediaAttachmentReader,
  ) {}

  /**
   * ITN-10: add an activity to a day of an own itinerary exactly once per owner and Idempotency-Key.
   * A concurrent identical request can lose the unique-index race; it then reruns once and returns the winner's activity.
   */
  async add(actor: Actor, itineraryId: string, dayId: string, idempotencyKey: string, input: CreateActivityDto): Promise<ActivityView> {
    assertTraveller(actor);
    const key: string = normalizeIdempotencyKey(idempotencyKey);
    const normalized: ActivityInput = {
      name: input.name, description: input.description, time: input.time ?? null,
      cost: input.cost === undefined || input.cost === null ? null : { amount: input.cost.amount, currency: input.cost.currency },
      attractionId: input.attractionId ?? null,
    };
    await this.assertKnownReferences(normalized.cost, normalized.attractionId);
    const ids = { itineraryId: new Types.ObjectId(itineraryId), dayId: new Types.ObjectId(dayId) };
    try {
      return await this.addOnce(actor, key, ids, normalized);
    } catch (error: unknown) {
      if (!isDuplicateKey(error)) throw error;
      return this.addOnce(actor, key, ids, normalized);
    }
  }

  private addOnce(actor: Actor, key: string, ids: { itineraryId: Types.ObjectId; dayId: Types.ObjectId }, input: ActivityInput): Promise<ActivityView> {
    const ownerId: Types.ObjectId = new Types.ObjectId(actor.id);
    const fingerprint: string = childCreationFingerprint('Activity', {
      itineraryId: ids.itineraryId.toHexString(), dayId: ids.dayId.toHexString(), name: input.name, description: input.description,
      time: input.time, costAmount: input.cost?.amount ?? null, costCurrency: input.cost?.currency ?? null, attractionId: input.attractionId,
    });
    return runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<ActivityView> => {
      const session: ClientSession = transactionSession(this.connection, scope);
      const now: Date = new Date();
      await readOwnedParent(this.itineraries, ownerId, ids.itineraryId, ids.dayId, session);
      const record: ChildCreationRecordRecord | null = await this.creationRecords.findOne({ ownerId, kind: 'Activity', idempotencyKey: key }).session(session).lean<ChildCreationRecordRecord>().exec();
      const existing: ActivityRecord | null = record === null ? null
        : await this.activities.findOne({ _id: record.childId, itineraryId: ids.itineraryId }).session(session).lean<ActivityRecord>().exec();
      const decision: ChildCreationDecision = decideChildCreation(
        record === null ? null : { fingerprint: record.fingerprint, expiresAt: record.expiresAt, childId: record.childId.toHexString() },
        fingerprint, existing !== null, now,
      );
      if (decision.kind === 'Conflict') throw new ApiException(409, 'STATE_CONFLICT', 'This Idempotency-Key was already used with different activity details');
      if (decision.kind === 'Gone') throw new ApiException(410, 'GONE', 'The activity created with this Idempotency-Key was deleted');
      if (decision.kind === 'ReturnExisting') {
        if (existing === null) throw new ApiException(410, 'GONE', 'The activity created with this Idempotency-Key was deleted');
        return toActivityView(existing, await this.media.readOne('Activity', { id: existing._id, assetIds: existing.imageAssetIds }, scope));
      }
      // 'Create': a record that is still stored here has expired, so it is replaced.
      const parent: ItineraryRecord = await guardOwnedParent(this.itineraries, ownerId, ids.itineraryId, ids.dayId, session);
      await this.assertAttractionInDayCity(input.attractionId, dayCity(parent, ids.dayId), scope);
      if (record !== null) await this.creationRecords.deleteOne({ _id: record._id }).session(session).exec();
      const created = await new this.activities({
        itineraryId: ids.itineraryId, dayId: ids.dayId, name: input.name, description: input.description,
        ...(input.time === null ? {} : { time: input.time }),
        ...(input.cost === null ? {} : { cost: { amount: Types.Decimal128.fromString(input.cost.amount), currency: input.cost.currency } }),
        ...(input.attractionId === null ? {} : { attractionId: input.attractionId }),
        imageAssetIds: [],
      }).save({ session });
      await new this.creationRecords({ ownerId, kind: 'Activity', idempotencyKey: key, fingerprint, itineraryId: ids.itineraryId, childId: created._id, expiresAt: creationRecordExpiry(now) }).save({ session });
      return toActivityView(created.toObject<ActivityRecord>(), []);
    });
  }

  /** ITN-10/GEN-05: the activities of one day of an own itinerary, oldest first, ten per page; totals never depend on paging. */
  async list(actor: Actor, itineraryId: string, dayId: string, page: number): Promise<ChildPage<ActivityView>> {
    assertTraveller(actor);
    const ids = { itineraryId: new Types.ObjectId(itineraryId), dayId: new Types.ObjectId(dayId) };
    await readOwnedParent(this.itineraries, new Types.ObjectId(actor.id), ids.itineraryId, ids.dayId, null);
    const [records, total] = await Promise.all([
      this.activities.find(ids).sort({ _id: 1 }).skip((page - 1) * childPageSize).limit(childPageSize).lean<ActivityRecord[]>().exec(),
      this.activities.countDocuments(ids).exec(),
    ]);
    return { items: await activityViews(this.media, records, null), page, pageSize: childPageSize, total };
  }

  /**
   * ITN-10: edit an activity of an own itinerary. Omitted fields stay; explicit null clears time, cost or attraction.
   * Another user's activity is indistinguishable from a missing one.
   */
  async update(actor: Actor, activityId: string, input: UpdateActivityDto): Promise<ActivityView> {
    assertTraveller(actor);
    if (Object.values(input).every((value: unknown): boolean => value === undefined)) {
      throw new BadRequestException({ message: 'Request validation failed', fieldErrors: [{ field: 'body', code: 'minProperties', message: 'Supply at least one of name, description, time, cost or attractionId' }] });
    }
    await this.assertKnownReferences(input.cost ?? null, input.attractionId ?? null);
    const id: Types.ObjectId = new Types.ObjectId(activityId);
    const ownerId: Types.ObjectId = new Types.ObjectId(actor.id);
    return runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<ActivityView> => {
      const session: ClientSession = transactionSession(this.connection, scope);
      const current: ActivityRecord | null = await this.activities.findOne({ _id: id }).session(session).lean<ActivityRecord>().exec();
      if (current === null) throw notFound();
      const parent: ItineraryRecord = await this.guardActivityParent(ownerId, current, session);
      if (typeof input.attractionId === 'string') await this.assertAttractionInDayCity(input.attractionId, dayCity(parent, current.dayId), scope);
      const set: Record<string, unknown> = {
        ...(input.name === undefined ? {} : { name: input.name }),
        ...(input.description === undefined ? {} : { description: input.description }),
        ...(typeof input.time === 'string' ? { time: input.time } : {}),
        ...(input.cost === undefined || input.cost === null ? {} : { cost: { amount: Types.Decimal128.fromString(input.cost.amount), currency: input.cost.currency } }),
        ...(typeof input.attractionId === 'string' ? { attractionId: input.attractionId } : {}),
      };
      const unset: Record<string, ''> = {
        ...(input.time === null ? { time: '' } : {}),
        ...(input.cost === null ? { cost: '' } : {}),
        ...(input.attractionId === null ? { attractionId: '' } : {}),
      };
      const updated: ActivityRecord | null = await this.activities.findOneAndUpdate(
        { _id: id, itineraryId: current.itineraryId, dayId: current.dayId },
        { ...(Object.keys(set).length === 0 ? {} : { $set: set }), ...(Object.keys(unset).length === 0 ? {} : { $unset: unset }) },
        { session, returnDocument: 'after', runValidators: true },
      ).lean<ActivityRecord>().exec();
      if (updated === null) throw notFound();
      return toActivityView(updated, await this.media.readOne('Activity', { id: updated._id, assetIds: updated.imageAssetIds }, scope));
    });
  }

  /**
   * ITN-10: delete an activity of an own itinerary after explicit confirmation; budget totals stop counting its cost.
   * Confirmation is enforced here for every caller, not only by the HTTP body validation.
   */
  async remove(actor: Actor, activityId: string, confirmation: { readonly confirmed: boolean }): Promise<void> {
    assertTraveller(actor);
    assertDeletionConfirmed(confirmation, 'an activity');
    const id: Types.ObjectId = new Types.ObjectId(activityId);
    const ownerId: Types.ObjectId = new Types.ObjectId(actor.id);
    await runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<void> => {
      const session: ClientSession = transactionSession(this.connection, scope);
      const current: ActivityRecord | null = await this.activities.findOne({ _id: id }).session(session).lean<ActivityRecord>().exec();
      if (current === null) throw notFound();
      await this.guardActivityParent(ownerId, current, session);
      const deleted = await this.activities.deleteOne({ _id: id }).session(session).exec();
      if (deleted.deletedCount !== 1) throw notFound();
    });
  }

  /** The parent guard, reporting another user's activity exactly like a missing one. */
  private async guardActivityParent(ownerId: Types.ObjectId, activity: ActivityRecord, session: ClientSession): Promise<ItineraryRecord> {
    try {
      return await guardOwnedParent(this.itineraries, ownerId, activity.itineraryId, activity.dayId, session);
    } catch (error: unknown) {
      if (error instanceof ApiException && error.getStatus() === 404) throw notFound();
      throw error;
    }
  }

  /** ITN-10/GEN-12: a cost currency must be supported and an attraction must exist; submitted values are not echoed back. */
  private async assertKnownReferences(cost: CostDto | null, attractionId: string | null): Promise<void> {
    const fieldErrors: { field: string; code: string; message: string }[] = [];
    if (cost !== null) {
      try {
        await this.reference.supportedCurrencyFacts(cost.currency, null);
      } catch (error: unknown) {
        if (!(error instanceof ApiException) || error.getStatus() !== 404) throw error;
        fieldErrors.push({ field: 'cost.currency', code: 'unsupportedCurrency', message: 'The currency is not in the supported currency list' });
      }
    }
    if (attractionId !== null) {
      try {
        await this.reference.attractionFacts(attractionId, null);
      } catch (error: unknown) {
        if (!(error instanceof ApiException) || error.getStatus() !== 404) throw error;
        fieldErrors.push({ field: 'attractionId', code: 'unknownAttraction', message: 'The attraction is not in the reference list' });
      }
    }
    if (fieldErrors.length > 0) throw new BadRequestException({ message: 'Request validation failed', fieldErrors });
  }

  /** ITN-10 (BACKEND rule): an attraction used by an activity must be in the city of the activity's day. */
  private async assertAttractionInDayCity(attractionId: string | null, cityId: string, scope: TransactionScope): Promise<void> {
    if (attractionId === null) return;
    if ((await this.reference.attractionFacts(attractionId, scope)).cityId !== cityId) {
      throw new BadRequestException({ message: 'Request validation failed', fieldErrors: [{ field: 'attractionId', code: 'attractionCity', message: 'The attraction must be in the city of the activity\'s day' }] });
    }
  }
}

/** The city of a day the parent guard has already proven to exist. */
function dayCity(parent: ItineraryRecord, dayId: Types.ObjectId): string {
  const day: ItineraryDayRecord | undefined = parent.days.find((candidate: ItineraryDayRecord): boolean => candidate._id.equals(dayId));
  if (day === undefined) throw new ApiException(404, 'NOT_FOUND', 'Day not found');
  return day.cityId;
}
