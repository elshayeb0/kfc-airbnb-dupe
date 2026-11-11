import { isDeepStrictEqual } from 'node:util';
import { Connection, Error as MongooseError, Schema, SchemaType, Types } from 'mongoose';
import type { ModelDefinition } from '@nestjs/mongoose';
import { ConfigurationError } from '../platform/config';
import { buildCollectionValidator } from './collection-validator';
import { modelDefinitions, setupCollections } from './model-registry';

interface StoredRecord {
  readonly _id: Types.ObjectId | string;
  readonly [field: string]: unknown;
}
export interface MigrationIssue {
  readonly collection: string;
  readonly recordId: string | null;
  readonly kind: 'invalid-record' | 'duplicate-index' | 'index-conflict' | 'incompatible-validator';
  readonly fields: readonly string[];
  readonly action: string;
}
export interface MigrationReport {
  readonly database: string;
  readonly scannedRecords: number;
  readonly plannedRecords: number;
  readonly appliedRecords: number;
  readonly issues: readonly MigrationIssue[];
}
interface RecordPatch {
  readonly collection: string;
  readonly recordId: Types.ObjectId | string;
  readonly before: StoredRecord;
  readonly changes: Readonly<Record<string, unknown>>;
}
interface MigrationPlan {
  readonly report: MigrationReport;
  readonly patches: readonly RecordPatch[];
}

export class FoundationMigrationBlockedError extends ConfigurationError {
  constructor(issueCount: number) {
    super(`Foundation migration blocked by ${issueCount} record/index issues; run npm run db:preflight and repair the reported records deliberately before retrying`);
    this.name = 'FoundationMigrationBlockedError';
  }
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && !(value instanceof Date) && !(value instanceof Types.ObjectId) && !Buffer.isBuffer(value);
}

/** Normalize only explicit nullable absence; never create policies, files, financial facts or booking history. */
function explicitNulls(schema: Schema, record: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  const discriminatorKey: string | undefined = schema.options.discriminatorKey;
  const discriminatorValue: unknown = discriminatorKey === undefined ? undefined : record[discriminatorKey];
  const discriminator: Schema | undefined = typeof discriminatorValue === 'string' ? schema.discriminators?.[discriminatorValue] : undefined;
  const activeSchema: Schema = discriminator ?? schema;
  const entries: Array<[string, unknown]> = Object.entries(record).map(([key, value]: [string, unknown]): [string, unknown] => {
    const path: SchemaType | undefined = activeSchema.paths[key];
    if (!path?.schema) return [key, value];
    const nestedSchema: Schema = path.schema;
    if (Array.isArray(value)) return [key, value.map((item: unknown): unknown => isRecord(item) ? explicitNulls(nestedSchema, item) : item)];
    return [key, isRecord(value) ? explicitNulls(nestedSchema, value) : value];
  });
  const nullable: Array<[string, unknown]> = Object.entries(activeSchema.paths)
    .filter(([key, path]: [string, SchemaType]): boolean => !Object.hasOwn(record, key) && path.options.default === null)
    .map(([key]: [string, SchemaType]): [string, unknown] => [key, null]);
  return Object.fromEntries([...entries, ...nullable]);
}

function adoptionCandidate(definition: ModelDefinition, record: StoredRecord, adoptedAt: Date): StoredRecord {
  const normalized: Readonly<Record<string, unknown>> = explicitNulls(definition.schema, record);
  const eligibilityOwner: boolean = ['User', 'Airline', 'Hotel', 'Flight'].includes(definition.name);
  return {
    ...normalized,
    ...(eligibilityOwner && !Object.hasOwn(record, 'eligibilityEpoch') ? { eligibilityEpoch: 0 } : {}),
    ...(eligibilityOwner && !Object.hasOwn(record, 'eligibilityChangedAt') ? { eligibilityChangedAt: adoptedAt } : {}),
    _id: record._id,
  };
}

/** A server-side match evaluates the actual BSON validator without writing a temporary collection. */
async function matchesValidator(connection: Connection, record: StoredRecord, validator: Readonly<Record<string, unknown>>): Promise<boolean> {
  if (!connection.db) throw new ConfigurationError('Migration inspection requires a connected database');
  const result: StoredRecord[] = await connection.db.aggregate<StoredRecord>([
    { $documents: { $literal: [record] } },
    { $match: validator },
    { $project: { _id: 1 } },
  ]).toArray();
  return result.length === 1;
}

async function inspectIndexes(connection: Connection, definition: ModelDefinition, collection: string): Promise<MigrationIssue[]> {
  if (!connection.db) throw new ConfigurationError('Index inspection requires a connected database');
  const exists: boolean = await connection.db.listCollections({ name: collection }).hasNext();
  if (!exists) return [];
  const existing = await connection.db.collection(collection).indexes();
  const issues: MigrationIssue[] = [];
  for (const [keys, options] of definition.schema.indexes()) {
    const fields: string[] = Object.keys(keys);
    const sameKeys = existing.find(index => JSON.stringify(index.key) === JSON.stringify(keys));
    if (sameKeys && (Boolean(sameKeys.unique) !== Boolean(options.unique) || !isDeepStrictEqual(sameKeys.partialFilterExpression, options.partialFilterExpression))) {
      issues.push({ collection, recordId: null, kind: 'index-conflict', fields, action: 'Review the existing index options explicitly; setup never drops or replaces indexes automatically' });
    }
    if (options.unique !== true) continue;
    const groupedKey: Readonly<Record<string, string>> = Object.fromEntries(fields.map((field: string, index: number): [string, string] => [`key${index}`, `$${field}`]));
    const duplicates = await connection.db.collection(collection).aggregate<{ firstId: Types.ObjectId | string; count: number }>([
      ...(options.partialFilterExpression ? [{ $match: options.partialFilterExpression }] : []),
      { $group: { _id: groupedKey, firstId: { $first: '$_id' }, count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
      { $project: { _id: 0, firstId: 1, count: 1 } },
    ]).toArray();
    for (const duplicate of duplicates) issues.push({ collection, recordId: String(duplicate.firstId), kind: 'duplicate-index', fields, action: `Resolve ${duplicate.count} duplicate records for this reviewed unique index without deleting history automatically` });
  }
  return issues;
}

async function planMigration(connection: Connection, adoptedAt: Date): Promise<MigrationPlan> {
  if (!connection.db || connection.readyState !== 1 || !Number.isFinite(adoptedAt.getTime())) throw new ConfigurationError('Migration requires a connected database and a valid explicit adoption time');
  const issues: MigrationIssue[] = [];
  const patches: RecordPatch[] = [];
  let scannedRecords: number = 0;
  for (const definition of modelDefinitions) {
    const collection: string | undefined = definition.collection ?? definition.schema.options.collection;
    if (!collection) throw new ConfigurationError(`Collection name missing for ${definition.name}`);
    const model = connection.models[definition.name] ?? connection.model(definition.name, definition.schema, collection);
    const metadata = await connection.db.listCollections({ name: collection }).next();
    const currentValidator: Readonly<Record<string, unknown>> | null = metadata && 'options' in metadata ? metadata.options?.validator ?? null : null;
    const validator: Record<string, unknown> = buildCollectionValidator(definition);
    for await (const record of connection.db.collection<StoredRecord>(collection).find({})) {
      scannedRecords += 1;
      const candidate: StoredRecord = adoptionCandidate(definition, record, adoptedAt);
      if (definition.name === 'MediaAsset' && candidate['fileId'] === null) {
        issues.push({ collection, recordId: String(record._id), kind: 'invalid-record', fields: ['fileId'], action: 'Import the actual verified image bytes and explicitly associate a MediaFile; migration never invents or discards files' });
        continue;
      }
      try { await new model(candidate).validate(); }
      catch (error: unknown) {
        if (error instanceof MongooseError.StrictModeError) {
          issues.push({ collection, recordId: String(record._id), kind: 'invalid-record', fields: [error.path], action: 'Review this unrecognized legacy field explicitly; migration never discards existing fields automatically' });
          continue;
        }
        if (!(error instanceof MongooseError.ValidationError)) throw error;
        issues.push({ collection, recordId: String(record._id), kind: 'invalid-record', fields: Object.keys(error.errors), action: 'Supply reviewed missing facts or correct invalid values; credentials and historical facts are never fabricated' });
        continue;
      }
      if (!await matchesValidator(connection, candidate, validator)) {
        issues.push({ collection, recordId: String(record._id), kind: 'invalid-record', fields: [], action: 'Repair this record against the reviewed domain validator; no values have been changed' });
        continue;
      }
      const changes: Readonly<Record<string, unknown>> = Object.fromEntries(Object.entries(candidate).filter(([key, value]: [string, unknown]): boolean => key !== '_id' && !isDeepStrictEqual(value, record[key])));
      if (Object.keys(changes).length === 0) continue;
      if (currentValidator && !await matchesValidator(connection, candidate, currentValidator)) {
        issues.push({ collection, recordId: String(record._id), kind: 'incompatible-validator', fields: Object.keys(changes), action: 'This record needs a separately reviewed schema transition; automatic adoption only writes records accepted by both current and target validators' });
        continue;
      }
      patches.push({ collection, recordId: record._id, before: record, changes });
    }
    issues.push(...await inspectIndexes(connection, definition, collection));
  }
  return { report: { database: connection.name, scannedRecords, plannedRecords: patches.length, appliedRecords: 0, issues }, patches };
}

/** Owner-only, read-only preflight. Reports IDs and field names, never document contents or credentials. */
export async function inspectFoundationMigration(connection: Connection, adoptedAt: Date): Promise<MigrationReport> {
  return (await planMigration(connection, adoptedAt)).report;
}

/** Apply compatible adoption atomically before additive setup. Pause application writers during owner setup. */
export async function migrateFoundation(connection: Connection, adoptedAt: Date): Promise<MigrationReport> {
  const plan: MigrationPlan = await planMigration(connection, adoptedAt);
  if (plan.report.issues.length > 0) throw new FoundationMigrationBlockedError(plan.report.issues.length);
  await connection.transaction(async (session): Promise<void> => {
    if (!connection.db) throw new ConfigurationError('Migration connection closed before adoption');
    for (const patch of plan.patches) {
      const conditions = Object.keys(patch.changes).map((field: string): Readonly<Record<string, unknown>> => Object.hasOwn(patch.before, field) ? { [field]: { $eq: patch.before[field] } } : { [field]: { $exists: false } });
      const result = await connection.db.collection<StoredRecord>(patch.collection).updateOne(
        { _id: patch.recordId, $and: conditions }, { $set: patch.changes }, { session },
      );
      if (result.matchedCount !== 1) throw new ConfigurationError(`Migration conflict in ${patch.collection} record ${String(patch.recordId)}; pause writers and rerun preflight`);
    }
  }, { readPreference: 'primary', readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } });
  const remaining: MigrationReport = await inspectFoundationMigration(connection, adoptedAt);
  if (remaining.issues.length > 0 || remaining.plannedRecords > 0) throw new ConfigurationError('Data changed during migration; keep application writers paused and rerun db:preflight before applying schemas');
  await setupCollections(connection);
  return { ...plan.report, appliedRecords: plan.patches.length };
}
