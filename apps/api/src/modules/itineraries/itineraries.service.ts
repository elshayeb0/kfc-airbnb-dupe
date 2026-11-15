import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Model, Types } from 'mongoose';
import { runDatabaseTransaction, TransactionScope, transactionSession } from '../../database/transaction';
import { ApiException } from '../../platform/http';
import type { Actor } from '../accounts/actor';
import { ReferenceService } from '../reference/reference.service';
import type { CreateItineraryDto } from './itineraries.dto';
import { creationRecordExpiry, decideItineraryCreation, itineraryCreationFingerprint, type CreationDecision, type ItineraryCreationInput } from './itinerary-rules';
import { itineraryPageSize, toItineraryView, type AuthorView, type ItineraryPageView, type ItineraryView } from './itinerary-view';import type { CreationRecordRecord, ItineraryRecord } from './persistence/itinerary.records';

/** ITN-01/GEN-13: only an active registered traveller owns itineraries; an administrator role grants nothing here. */
function assertTraveller(actor: Actor): void {
  if (actor.role !== 'RegisteredUser' || actor.status !== 'Active' || actor.mustChangePassword) {
    throw new ApiException(403, 'ROLE_FORBIDDEN', 'Only a registered traveller can manage itineraries');
  }
}

/** ITN-01: the contract allows an Idempotency-Key of 1 to 128 characters after trimming. */
function normalizeIdempotencyKey(value: string): string {
  const key: string = value.trim();
  if (key.length < 1 || key.length > 128) {
    throw new BadRequestException({ message: 'Request validation failed', fieldErrors: [{ field: 'Idempotency-Key', code: 'length', message: 'Idempotency-Key must be 1 to 128 characters' }] });
  }
  return key;
}

function isDuplicateKey(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
}

@Injectable()
export class ItinerariesService {
  constructor(
    @InjectModel('Itinerary') private readonly itineraries: Model<ItineraryRecord>,
    @InjectModel('ItineraryCreationRecord') private readonly creationRecords: Model<CreationRecordRecord>,
    @InjectConnection() private readonly connection: Connection,
    private readonly reference: ReferenceService,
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
        return toItineraryView(current, { id: actor.id, name: actor.name });
      }
      // 'Create': a record that is still stored here has expired, so it is replaced.
      if (record !== null) await this.creationRecords.deleteOne({ _id: record._id }).session(session).exec();
      const created = await new this.itineraries({
        ownerId, title: input.title, countryCodes: [...input.countryCodes], startDate: input.startDate, days: [],
        visibility: 'Private', moderationState: 'Visible', cloneAttribution: null, revision: 0,
      }).save({ session });
      await new this.creationRecords({ ownerId, idempotencyKey: key, fingerprint, itineraryId: created._id, expiresAt: creationRecordExpiry(now) }).save({ session });
      return toItineraryView(created.toObject<ItineraryRecord>(), { id: actor.id, name: actor.name });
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
    return { items: records.map((record: ItineraryRecord): ItineraryView => toItineraryView(record, owner)), page, pageSize: itineraryPageSize, total };
  }

  /** ITN-03: open one itinerary; another user's itinerary is indistinguishable from a missing one. */
  async get(actor: Actor, itineraryId: string): Promise<ItineraryView> {
    assertTraveller(actor);
    const record: ItineraryRecord | null = await this.itineraries.findOne({ _id: new Types.ObjectId(itineraryId), ownerId: new Types.ObjectId(actor.id) }).lean<ItineraryRecord>().exec();
    if (record === null) throw new ApiException(404, 'NOT_FOUND', 'Itinerary not found');
    return toItineraryView(record, { id: actor.id, name: actor.name });
  }
}