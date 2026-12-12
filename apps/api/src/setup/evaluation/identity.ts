import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { type Connection } from 'mongoose';
import { ConfigurationError } from '../../platform/config';
import { PLATFORM_CURRENCY } from '../../platform/money';
import { EVALUATION_TIME_ZONE, evaluationDate } from './dates';
import { evaluationManifestHash, parseEvaluationManifest } from './manifest';
import { assertEvaluationIdentityMatches, assertEvaluationState, EVALUATION_SCHEMA, type EvaluationIdentity } from './target';

// Operational metadata, not an application-domain model. Never reset or update this marker.
export const EVALUATION_IDENTITY_COLLECTION = 'aeroEvaluationIdentity';
const MARKER_ID = 'evaluation';
type Marker = EvaluationIdentity & { readonly _id: string };

export function readEvaluationIdentity(databaseName: string, env: NodeJS.ProcessEnv): EvaluationIdentity {
  const date = env['AERO_EVALUATION_DATE'] ?? '';
  const rawGeneration = env['AERO_EVALUATION_GENERATION'] ?? '';
  if (!/^[1-9][0-9]*$/.test(rawGeneration)) throw new ConfigurationError('AERO_EVALUATION_GENERATION must be a positive integer');
  try {
    const manifest = parseEvaluationManifest(JSON.parse(readFileSync(resolve(__dirname, '../../../../../docs/requirements/evaluation-seed.json'), 'utf8')));
    const identity: EvaluationIdentity = { databaseName, date: evaluationDate(date, 0), timeZone: EVALUATION_TIME_ZONE, schema: EVALUATION_SCHEMA, currency: PLATFORM_CURRENCY, generation: Number(rawGeneration), manifestHash: evaluationManifestHash(manifest) };
    assertEvaluationIdentityMatches(identity, identity);
    return identity;
  } catch {
    throw new ConfigurationError('Invalid evaluation identity configuration or official manifest; check date, generation and EGP database name');
  }
}

export async function assertEvaluationIdentityReady(connection: Connection, expected: EvaluationIdentity): Promise<void> {
  const db = connection.db;
  if (!db || connection.name !== expected.databaseName || db.databaseName !== expected.databaseName) throw new ConfigurationError('Evaluation connection does not match the expected database');
  if (!(await db.listCollections({ name: EVALUATION_IDENTITY_COLLECTION }).hasNext())) throw new ConfigurationError('Evaluation identity missing; initialize only an approved fresh EGP database before setup');
  const rows = await db.collection<Marker>(EVALUATION_IDENTITY_COLLECTION).find({}).limit(2).toArray();
  const marker = rows[0];
  if (rows.length !== 1 || !marker || marker._id !== MARKER_ID || Object.keys(marker).length !== 8) throw new ConfigurationError('Evaluation identity marker is absent or malformed');
  try { assertEvaluationIdentityMatches(expected, marker); }
  catch { throw new ConfigurationError('Evaluation identity mismatch; refusing runtime or setup'); }
}

/** Explicit owner-only first initialization. Caller must hold exclusive target access. */
export async function initializeEvaluationIdentity(connection: Connection, expected: EvaluationIdentity): Promise<void> {
  const db = connection.db;
  if (!db || connection.name !== expected.databaseName || db.databaseName !== expected.databaseName) throw new ConfigurationError('Evaluation connection does not match the expected database');
  assertEvaluationIdentityMatches(expected, expected);
  const collections = await db.listCollections({}, { nameOnly: true }).toArray();
  if (collections.some(item => item.name === EVALUATION_IDENTITY_COLLECTION)) {
    await assertEvaluationIdentityReady(connection, expected);
    return;
  }
  if (collections.length !== 0) throw new ConfigurationError('Unmarked evaluation database already has collections; refusing adoption');
  // No collections exist, so the observed business-record count and currencies are empty.
  assertEvaluationState(expected, { identity: null, recordCount: 0, transactionCurrencies: [], monetaryFields: [] });
  await db.createCollection(EVALUATION_IDENTITY_COLLECTION, { validator: { $jsonSchema: { bsonType: 'object', required: ['_id', 'databaseName', 'date', 'timeZone', 'schema', 'currency', 'generation', 'manifestHash'], additionalProperties: false, properties: { _id: { enum: [MARKER_ID] }, databaseName: { bsonType: 'string' }, date: { bsonType: 'string' }, timeZone: { enum: [EVALUATION_TIME_ZONE] }, schema: { enum: [EVALUATION_SCHEMA] }, currency: { enum: [PLATFORM_CURRENCY] }, generation: { bsonType: ['int', 'long', 'double'], minimum: 1 }, manifestHash: { bsonType: 'string', pattern: '^[a-f0-9]{64}$' } } } }, validationLevel: 'strict', validationAction: 'error' });
  await db.collection<Marker>(EVALUATION_IDENTITY_COLLECTION).insertOne({ _id: MARKER_ID, ...expected });
  await assertEvaluationIdentityReady(connection, expected);
}
