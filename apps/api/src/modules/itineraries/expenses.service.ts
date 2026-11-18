import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import { runDatabaseTransaction, TransactionScope, transactionSession } from '../../database/transaction';
import { ApiException } from '../../platform/http';
import type { Actor } from '../accounts/actor';
import { ReferenceService } from '../reference/reference.service';
import { decimalToPlainString } from './budget-math';
import { childCreationFingerprint, decideChildCreation, type ChildCreationDecision, type ItineraryChildKind } from './child-creation';
import { maximumBudgetDescriptionLength, type CreateBudgetDto, type CreateTransportDto, type UpdateBudgetDto, type UpdateTransportDto } from './expenses.dto';
import { assertDeletionConfirmed, assertTraveller, childPageSize, guardOwnedParent, isDuplicateKey, normalizeIdempotencyKey, readOwnedParent, type ChildPage } from './itinerary-access';
import { creationRecordExpiry } from './itinerary-rules';
import type { BudgetCategory, BudgetRecord, ChildCreationRecordRecord, ItineraryChildRecord, ItineraryRecord, TransportRecord } from './persistence/itinerary.records';

type FieldError = { field: string; code: string; message: string };

/** ITN-14: the owner's representation of one budget entry, with its original amount and currency. */
export interface BudgetView {
  readonly id: string;
  readonly itineraryId: string;
  readonly dayId: string;
  readonly category: BudgetCategory;
  readonly amount: string;
  readonly currency: string;
  readonly description?: string;
}

/** ITN-16: the owner's representation of one intercity transport cost, with its original amount and currency. */
export interface TransportView {
  readonly id: string;
  readonly itineraryId: string;
  readonly dayId: string;
  readonly mode: string;
  readonly fromCityId: string;
  readonly toCityId: string;
  readonly amount: string;
  readonly currency: string;
}

export function toBudgetView(record: BudgetRecord): BudgetView {
  return {
    id: record._id.toHexString(), itineraryId: record.itineraryId.toHexString(), dayId: record.dayId.toHexString(),
    category: record.category, amount: decimalToPlainString(record.amount.toString()), currency: record.currency,
    ...(record.description === undefined ? {} : { description: record.description }),
  };
}

export function toTransportView(record: TransportRecord): TransportView {
  return {
    id: record._id.toHexString(), itineraryId: record.itineraryId.toHexString(), dayId: record.dayId.toHexString(),
    mode: record.mode, fromCityId: record.fromCityId, toCityId: record.toCityId, amount: decimalToPlainString(record.amount.toString()), currency: record.currency,
  };
}

function validationFailed(fieldErrors: readonly FieldError[]): BadRequestException {
  return new BadRequestException({ message: 'Request validation failed', fieldErrors });
}

/** ITN-14/16: the day a changed child belongs to, and the fields to set and to remove. */
interface ChildChange {
  readonly dayId: Types.ObjectId;
  readonly set: Record<string, unknown>;
  readonly unset: Record<string, ''>;
}

/** What a creation needs once the parent is known: the day to guard and the document to insert. */
interface PreparedChild {
  readonly dayId: Types.ObjectId;
  readonly document: Record<string, unknown>;
}

/** The parts of one exactly-once child creation that differ between budget entries and transport costs. */
interface ChildCreation {
  readonly kind: ItineraryChildKind;
  readonly itineraryId: Types.ObjectId;
  readonly fingerprint: string;
  readonly prepare: (parent: ItineraryRecord) => PreparedChild;
}

/**
 * ITN-14/16: shared persistence steps for budget entries and transport costs, used by composition (each service owns
 * one store). Each method enforces ownership itself; another user's record is always indistinguishable from a missing one.
 */
class ChildStore<Stored extends ItineraryChildRecord> {
  constructor(
    private readonly connection: Connection,
    private readonly itineraries: Model<ItineraryRecord>,
    private readonly creationRecords: Model<ChildCreationRecordRecord>,
    private readonly children: Model<Stored>,
    private readonly reference: ReferenceService,
    private readonly label: string,
  ) {}

  notFound(): ApiException {
    return new ApiException(404, 'NOT_FOUND', `${this.label} not found`);
  }

  /** ITN-14/16: create one child exactly once per owner, kind and Idempotency-Key; a lost unique-index race reruns once. */
  async createOnce(actor: Actor, idempotencyKey: string, creation: ChildCreation): Promise<Stored> {
    const key: string = normalizeIdempotencyKey(idempotencyKey);
    try {
      return await this.createInTransaction(actor, key, creation);
    } catch (error: unknown) {
      if (!isDuplicateKey(error)) throw error;
      return this.createInTransaction(actor, key, creation);
    }
  }

  private createInTransaction(actor: Actor, key: string, creation: ChildCreation): Promise<Stored> {
    const ownerId: Types.ObjectId = new Types.ObjectId(actor.id);
    return runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<Stored> => {
      const session: ClientSession = transactionSession(this.connection, scope);
      const now: Date = new Date();
      const parent: ItineraryRecord = await readOwnedParent(this.itineraries, ownerId, creation.itineraryId, null, session);
      const record: ChildCreationRecordRecord | null = await this.creationRecords.findOne({ ownerId, kind: creation.kind, idempotencyKey: key }).session(session).lean<ChildCreationRecordRecord>().exec();
      const existing: Stored | null = record === null ? null
        : await this.children.findOne({ _id: record.childId, itineraryId: creation.itineraryId }).session(session).lean<Stored>().exec();
      const decision: ChildCreationDecision = decideChildCreation(
        record === null ? null : { fingerprint: record.fingerprint, expiresAt: record.expiresAt, childId: record.childId.toHexString() },
        creation.fingerprint, existing !== null, now,
      );
      if (decision.kind === 'Conflict') throw new ApiException(409, 'STATE_CONFLICT', `This Idempotency-Key was already used with different ${this.label.toLowerCase()} details`);
      if (decision.kind === 'Gone') throw new ApiException(410, 'GONE', `The ${this.label.toLowerCase()} created with this Idempotency-Key was deleted`);
      if (decision.kind === 'ReturnExisting') {
        if (existing === null) throw new ApiException(410, 'GONE', `The ${this.label.toLowerCase()} created with this Idempotency-Key was deleted`);
        return existing;
      }
      // 'Create': a record that is still stored here has expired, so it is replaced.
      const prepared: PreparedChild = creation.prepare(parent);
      await guardOwnedParent(this.itineraries, ownerId, creation.itineraryId, prepared.dayId, session);
      if (record !== null) await this.creationRecords.deleteOne({ _id: record._id }).session(session).exec();
      const created = await new this.children({ itineraryId: creation.itineraryId, dayId: prepared.dayId, ...prepared.document }).save({ session });
      await new this.creationRecords({ ownerId, kind: creation.kind, idempotencyKey: key, fingerprint: creation.fingerprint, itineraryId: creation.itineraryId, childId: created._id, expiresAt: creationRecordExpiry(now) }).save({ session });
      return created.toObject<Stored>();
    });
  }

  /** GEN-05: a page of ten children of an owned itinerary (optionally one day), oldest first; totals never depend on it. */
  async page(actor: Actor, itineraryId: string, dayId: string | null, page: number): Promise<{ records: Stored[]; total: number }> {
    const ownerId: Types.ObjectId = new Types.ObjectId(actor.id);
    const parentId: Types.ObjectId = new Types.ObjectId(itineraryId);
    const day: Types.ObjectId | null = dayId === null ? null : new Types.ObjectId(dayId);
    await readOwnedParent(this.itineraries, ownerId, parentId, day, null);
    const filter = day === null ? { itineraryId: parentId } : { itineraryId: parentId, dayId: day };
    const [records, total] = await Promise.all([
      this.children.find(filter).sort({ _id: 1 }).skip((page - 1) * childPageSize).limit(childPageSize).lean<Stored[]>().exec(),
      this.children.countDocuments(filter).exec(),
    ]);
    return { records, total };
  }

  /**
   * ITN-14/16: change one owned child under the parent guard. `plan` sees the current record and parent and returns
   * the fields to set and unset; it may validate against the parent, for example a new day.
   */
  edit(actor: Actor, childId: string, plan: (current: Stored, parent: ItineraryRecord) => ChildChange): Promise<Stored> {
    const id: Types.ObjectId = new Types.ObjectId(childId);
    const ownerId: Types.ObjectId = new Types.ObjectId(actor.id);
    return runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<Stored> => {
      const session: ClientSession = transactionSession(this.connection, scope);
      const current: Stored | null = await this.children.findOne({ _id: id }).session(session).lean<Stored>().exec();
      if (current === null) throw this.notFound();
      const parent: ItineraryRecord = await this.readParentAsChild(ownerId, current, session);
      const change: ChildChange = plan(current, parent);
      await this.guardParentAsChild(ownerId, current.itineraryId, change.dayId, session);
      if (!change.dayId.equals(current.dayId)) await this.guardParentAsChild(ownerId, current.itineraryId, current.dayId, session);
      const updated: Stored | null = await this.children.findOneAndUpdate(
        { _id: id, itineraryId: current.itineraryId, dayId: current.dayId },
        { ...(Object.keys(change.set).length === 0 ? {} : { $set: change.set }), ...(Object.keys(change.unset).length === 0 ? {} : { $unset: change.unset }) },
        { session, returnDocument: 'after', runValidators: true },
      ).lean<Stored>().exec();
      if (updated === null) throw this.notFound();
      return updated;
    });
  }

  /** ITN-14/16: delete one owned child after confirmation, under the parent guard. */
  async delete(actor: Actor, childId: string): Promise<void> {
    const id: Types.ObjectId = new Types.ObjectId(childId);
    const ownerId: Types.ObjectId = new Types.ObjectId(actor.id);
    await runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<void> => {
      const session: ClientSession = transactionSession(this.connection, scope);
      const current: Stored | null = await this.children.findOne({ _id: id }).session(session).lean<Stored>().exec();
      if (current === null) throw this.notFound();
      await this.guardParentAsChild(ownerId, current.itineraryId, current.dayId, session);
      const deleted = await this.children.deleteOne({ _id: id }).session(session).exec();
      if (deleted.deletedCount !== 1) throw this.notFound();
    });
  }

  private async readParentAsChild(ownerId: Types.ObjectId, current: Stored, session: ClientSession): Promise<ItineraryRecord> {
    try {
      return await readOwnedParent(this.itineraries, ownerId, current.itineraryId, current.dayId, session);
    } catch (error: unknown) {
      if (error instanceof ApiException && error.getStatus() === 404) throw this.notFound();
      throw error;
    }
  }

  private async guardParentAsChild(ownerId: Types.ObjectId, itineraryId: Types.ObjectId, dayId: Types.ObjectId, session: ClientSession): Promise<void> {
    try {
      await guardOwnedParent(this.itineraries, ownerId, itineraryId, dayId, session);
    } catch (error: unknown) {
      if (error instanceof ApiException && error.getStatus() === 404) throw this.notFound();
      throw error;
    }
  }

  /** GEN-12, ITN-14/16: the currency must be in the supported list; the submitted value is not echoed back. */
  async currencyError(currency: string | undefined, field: string): Promise<FieldError[]> {
    if (currency === undefined) return [];
    try {
      await this.reference.supportedCurrencyFacts(currency, null);
      return [];
    } catch (error: unknown) {
      if (!(error instanceof ApiException) || error.getStatus() !== 404) throw error;
      return [{ field, code: 'unsupportedCurrency', message: 'The currency is not in the supported currency list' }];
    }
  }

  /** GEN-12, ITN-16: a city must exist in the reference list. */
  async cityError(cityId: string | undefined, field: string): Promise<FieldError[]> {
    if (cityId === undefined) return [];
    try {
      await this.reference.cityFacts(cityId, null);
      return [];
    } catch (error: unknown) {
      if (!(error instanceof ApiException) || error.getStatus() !== 404) throw error;
      return [{ field, code: 'unknownCity', message: 'The city is not in the supported reference list' }];
    }
  }
}

function assertSomeField(input: object, names: string): void {
  if (Object.values(input).every((value: unknown): boolean => value === undefined)) {
    throw validationFailed([{ field: 'body', code: 'minProperties', message: `Supply at least one of ${names}` }]);
  }
}

/** ITN-14: enforce the approved description limit for HTTP and non-HTTP callers. */
function normalizedBudgetDescription(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw validationFailed([{ field: 'description', code: 'type', message: 'Description must be text' }]);
  const description: string = value.trim();
  if (description.length > maximumBudgetDescriptionLength) throw validationFailed([{ field: 'description', code: 'maxLength', message: 'Description must be at most 1000 characters' }]);
  return description;
}

function hasDay(parent: ItineraryRecord, dayId: Types.ObjectId): boolean {
  return parent.days.some((day): boolean => day._id.equals(dayId));
}

@Injectable()
export class BudgetsService {
  private readonly store: ChildStore<BudgetRecord>;

  constructor(
    @InjectConnection() connection: Connection,
    @InjectModel('Itinerary') itineraries: Model<ItineraryRecord>,
    @InjectModel('ItineraryChildCreationRecord') creationRecords: Model<ChildCreationRecordRecord>,
    @InjectModel('BudgetEntry') budgets: Model<BudgetRecord>,
    reference: ReferenceService,
  ) {
    this.store = new ChildStore(connection, itineraries, creationRecords, budgets, reference, 'Budget entry');
  }

  /** ITN-14: add a nonnegative budget entry in a supported currency to a day of an own itinerary, exactly once per key. */
  async add(actor: Actor, itineraryId: string, dayId: string, idempotencyKey: string, input: CreateBudgetDto): Promise<BudgetView> {
    assertTraveller(actor);
    const normalized: string | undefined = normalizedBudgetDescription(input.description);
    const description: string | undefined = normalized === '' ? undefined : normalized;
    const errors: FieldError[] = await this.store.currencyError(input.currency, 'currency');
    if (errors.length > 0) throw validationFailed(errors);
    const day: Types.ObjectId = new Types.ObjectId(dayId);
    const created: BudgetRecord = await this.store.createOnce(actor, idempotencyKey, {
      kind: 'Budget', itineraryId: new Types.ObjectId(itineraryId),
      fingerprint: childCreationFingerprint('Budget', { itineraryId: new Types.ObjectId(itineraryId).toHexString(), dayId: day.toHexString(), category: input.category, amount: input.amount, currency: input.currency, description: description ?? null }),
      prepare: (parent: ItineraryRecord): PreparedChild => {
        if (!hasDay(parent, day)) throw new ApiException(404, 'NOT_FOUND', 'Day not found');
        return { dayId: day, document: { category: input.category, amount: Types.Decimal128.fromString(input.amount), currency: input.currency, ...(description === undefined ? {} : { description }) } };
      },
    });
    return toBudgetView(created);
  }

  /** ITN-14/GEN-05: the budget entries of one day, oldest first, ten per page. */
  async list(actor: Actor, itineraryId: string, dayId: string, page: number): Promise<ChildPage<BudgetView>> {
    assertTraveller(actor);
    const { records, total } = await this.store.page(actor, itineraryId, dayId, page);
    return { items: records.map(toBudgetView), page, pageSize: childPageSize, total };
  }

  /** ITN-14: edit a budget entry; omitted fields stay and an empty description clears it. */
  async update(actor: Actor, budgetId: string, input: UpdateBudgetDto): Promise<BudgetView> {
    assertTraveller(actor);
    assertSomeField(input, 'category, amount, currency or description');
    const description: string | undefined = normalizedBudgetDescription(input.description);
    const errors: FieldError[] = await this.store.currencyError(input.currency, 'currency');
    if (errors.length > 0) throw validationFailed(errors);
    const updated: BudgetRecord = await this.store.edit(actor, budgetId, (current: BudgetRecord): ChildChange => ({
      dayId: current.dayId,
      set: {
        ...(input.category === undefined ? {} : { category: input.category }),
        ...(input.amount === undefined ? {} : { amount: Types.Decimal128.fromString(input.amount) }),
        ...(input.currency === undefined ? {} : { currency: input.currency }),
        ...(description === undefined || description === '' ? {} : { description }),
      },
      unset: description === '' ? { description: '' } : {},
    }));
    return toBudgetView(updated);
  }

  /** ITN-14: delete a budget entry after explicit confirmation, enforced here for every caller; totals stop counting it at once. */
  async remove(actor: Actor, budgetId: string, confirmation: { readonly confirmed: boolean }): Promise<void> {
    assertTraveller(actor);
    assertDeletionConfirmed(confirmation, 'a budget entry');
    await this.store.delete(actor, budgetId);
  }
}

@Injectable()
export class TransportCostsService {
  private readonly store: ChildStore<TransportRecord>;

  constructor(
    @InjectConnection() connection: Connection,
    @InjectModel('Itinerary') itineraries: Model<ItineraryRecord>,
    @InjectModel('ItineraryChildCreationRecord') creationRecords: Model<ChildCreationRecordRecord>,
    @InjectModel('TransportCost') transports: Model<TransportRecord>,
    reference: ReferenceService,
  ) {
    this.store = new ChildStore(connection, itineraries, creationRecords, transports, reference, 'Transport cost');
  }

  /** ITN-16: add an intercity transport cost to a day of an own itinerary, exactly once per key. */
  async add(actor: Actor, itineraryId: string, idempotencyKey: string, input: CreateTransportDto): Promise<TransportView> {
    assertTraveller(actor);
    await this.assertReferences(input);
    const parentId: Types.ObjectId = new Types.ObjectId(itineraryId);
    const day: Types.ObjectId = new Types.ObjectId(input.dayId);
    const created: TransportRecord = await this.store.createOnce(actor, idempotencyKey, {
      kind: 'Transport', itineraryId: parentId,
      fingerprint: childCreationFingerprint('Transport', { itineraryId: parentId.toHexString(), dayId: day.toHexString(), mode: input.mode, fromCityId: input.fromCityId, toCityId: input.toCityId, amount: input.amount, currency: input.currency }),
      prepare: (parent: ItineraryRecord): PreparedChild => {
        if (!hasDay(parent, day)) throw validationFailed([{ field: 'dayId', code: 'unknownDay', message: 'The day is not part of this itinerary' }]);
        return { dayId: day, document: { mode: input.mode, fromCityId: input.fromCityId, toCityId: input.toCityId, amount: Types.Decimal128.fromString(input.amount), currency: input.currency } };
      },
    });
    return toTransportView(created);
  }

  /** ITN-16/GEN-05: the transport costs of an own itinerary, oldest first, ten per page. */
  async list(actor: Actor, itineraryId: string, page: number): Promise<ChildPage<TransportView>> {
    assertTraveller(actor);
    const { records, total } = await this.store.page(actor, itineraryId, null, page);
    return { items: records.map(toTransportView), page, pageSize: childPageSize, total };
  }

  /** ITN-16: edit a transport cost; a new day must belong to the same itinerary and new cities must exist. */
  async update(actor: Actor, transportId: string, input: UpdateTransportDto): Promise<TransportView> {
    assertTraveller(actor);
    assertSomeField(input, 'dayId, mode, fromCityId, toCityId, amount or currency');
    await this.assertReferences(input);
    const updated: TransportRecord = await this.store.edit(actor, transportId, (current: TransportRecord, parent: ItineraryRecord): ChildChange => {
      const dayId: Types.ObjectId = input.dayId === undefined ? current.dayId : new Types.ObjectId(input.dayId);
      if (!hasDay(parent, dayId)) throw validationFailed([{ field: 'dayId', code: 'unknownDay', message: 'The day is not part of this itinerary' }]);
      return {
        dayId,
        set: {
          ...(input.dayId === undefined ? {} : { dayId }),
          ...(input.mode === undefined ? {} : { mode: input.mode }),
          ...(input.fromCityId === undefined ? {} : { fromCityId: input.fromCityId }),
          ...(input.toCityId === undefined ? {} : { toCityId: input.toCityId }),
          ...(input.amount === undefined ? {} : { amount: Types.Decimal128.fromString(input.amount) }),
          ...(input.currency === undefined ? {} : { currency: input.currency }),
        },
        unset: {},
      };
    });
    return toTransportView(updated);
  }

  /** ITN-16: delete a transport cost after explicit confirmation, enforced here for every caller; totals stop counting it at once. */
  async remove(actor: Actor, transportId: string, confirmation: { readonly confirmed: boolean }): Promise<void> {
    assertTraveller(actor);
    assertDeletionConfirmed(confirmation, 'a transport cost');
    await this.store.delete(actor, transportId);
  }

  private async assertReferences(input: { fromCityId?: string; toCityId?: string; currency?: string }): Promise<void> {
    const errors: FieldError[] = [
      ...(await this.store.cityError(input.fromCityId, 'fromCityId')),
      ...(await this.store.cityError(input.toCityId, 'toCityId')),
      ...(await this.store.currencyError(input.currency, 'currency')),
    ];
    if (errors.length > 0) throw validationFailed(errors);
  }
}
