import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import mongoose from 'mongoose';
import { startTestDatabase } from './helpers.mjs';
import { inspectFoundationMigration, migrateFoundation } from '../dist/setup/migration.js';
import { assertSetupReady, modelDefinitions } from '../dist/setup/model-registry.js';

const adoptedAt = new Date('2030-01-01T00:00:00Z');
// Read-only metadata captured from the previous shared Atlas schema; contains no account data.
const legacyUserValidator = JSON.parse(await readFile(new URL('./fixtures/legacy-user-validator.json', import.meta.url), 'utf8'));
function legacyUser() {
  return { _id: new mongoose.Types.ObjectId(), name: 'Legacy traveller', email: 'legacy@example.com', emailNormalized: 'legacy@example.com', passwordHash: 'preserved-password-hash', phone: null, preferredCurrency: 'USD', role: 'RegisteredUser', status: 'Active', moderatorAssignment: null, registrationConsent: { acceptedAt: adoptedAt, termsVersion: 'v1', privacyVersion: 'v1' }, mustChangePassword: false, failedLoginCount: 0, lockedUntil: null, revision: 0, createdAt: adoptedAt, updatedAt: adoptedAt };
}

test('read-only preflight and repeatable migration preserve credentials and initialize explicit eligibility evidence', async () => {
  const database = await startTestDatabase();
  const connection = await mongoose.createConnection(database.uri, { dbName: database.databaseName, autoCreate: false, autoIndex: false }).asPromise();
  try {
    const user = legacyUser();
    await connection.db.createCollection('users', { validator: legacyUserValidator, validationLevel: 'strict', validationAction: 'error' });
    await connection.collection('users').createIndex({ emailNormalized: 1 }, { unique: true });
    await connection.collection('users').insertOne(user);
    const report = await inspectFoundationMigration(connection, adoptedAt);
    assert.equal(report.plannedRecords, 1);
    assert.deepEqual(report.issues, []);
    assert.equal((await connection.collection('users').findOne({ _id: user._id })).eligibilityEpoch, undefined);
    assert.deepEqual((await connection.db.listCollections({ name: 'users' }).next()).options.validator, legacyUserValidator);
    const migrated = await migrateFoundation(connection, adoptedAt);
    assert.equal(migrated.appliedRecords, 1);
    const stored = await connection.collection('users').findOne({ _id: user._id });
    assert.equal(stored.passwordHash, user.passwordHash);
    assert.equal(stored.eligibilityEpoch, 0);
    assert.deepEqual(stored.eligibilityChangedAt, adoptedAt);
    assert.equal((await migrateFoundation(connection, new Date('2030-01-02T00:00Z'))).appliedRecords, 0);
    assert.deepEqual((await inspectFoundationMigration(connection, adoptedAt)).issues, []);
    await assertSetupReady(connection);
    const expectedCollections = modelDefinitions.map(definition =>
      definition.collection ?? definition.schema.options.collection
    );

    assert.ok(expectedCollections.every(name => typeof name === 'string' && name.length > 0));
    assert.equal(new Set(expectedCollections).size, expectedCollections.length, 'Model registry contains duplicate collection names');

    const actualCollections = (await connection.db.listCollections().toArray())
      .map(collection => collection.name)
      .sort();

    assert.deepEqual(
      actualCollections,
      expectedCollections.sort(),
      'Migration must initialize exactly the registered collections'
    );

    for (const name of ['externalIdentities', 'oauthTransactions', 'oauthCompletions']) {
      assert.ok(actualCollections.includes(name), `Missing authentication collection: ${name}`);
    }
  } finally { await connection.close(); await database.server.stop(); }
});

test('a legacy validator incompatible with adoption requires deliberate repair without changing records or metadata', async () => {
  const database = await startTestDatabase();
  const connection = await mongoose.createConnection(database.uri, { dbName: database.databaseName, autoCreate: false, autoIndex: false }).asPromise();
  try {
    const user = legacyUser();
    const closedValidator = { $jsonSchema: { ...legacyUserValidator.$jsonSchema, additionalProperties: false } };
    await connection.db.createCollection('users', { validator: closedValidator, validationLevel: 'strict', validationAction: 'error' });
    await connection.collection('users').insertOne(user);
    const report = await inspectFoundationMigration(connection, adoptedAt);
    assert.ok(report.issues.some(issue => issue.kind === 'incompatible-validator' && issue.collection === 'users'));
    await assert.rejects(migrateFoundation(connection, adoptedAt), error => error.name === 'FoundationMigrationBlockedError');
    assert.deepEqual(await connection.collection('users').findOne({ _id: user._id }), user);
    assert.deepEqual((await connection.db.listCollections({ name: 'users' }).next()).options.validator, closedValidator);
    assert.equal((await connection.db.listCollections().toArray()).length, 1);
  } finally { await connection.close(); await database.server.stop(); }
});

test('manual-repair and duplicate records block migration before any compatible data or schema is changed', async () => {
  const database = await startTestDatabase();
  const connection = await mongoose.createConnection(database.uri, { dbName: database.databaseName, autoCreate: false, autoIndex: false }).asPromise();
  try {
    const user = legacyUser();
    await connection.collection('users').insertMany([user, { ...user, _id: new mongoose.Types.ObjectId() }]);
    await connection.collection('activities').insertOne({ itineraryId: new mongoose.Types.ObjectId(), dayId: new mongoose.Types.ObjectId(), name: 'Missing description', imageAssetIds: [], unknownLegacyField: 'retained-for-deliberate-repair' });
    const report = await inspectFoundationMigration(connection, adoptedAt);
    assert.ok(report.issues.some(issue => issue.kind === 'duplicate-index'));
    assert.ok(report.issues.some(issue => issue.collection === 'activities'));
    assert.ok(report.issues.some(issue => issue.fields.includes('unknownLegacyField')));
    assert.equal(JSON.stringify(report).includes('retained-for-deliberate-repair'), false);
    await assert.rejects(migrateFoundation(connection, adoptedAt), error => error.name === 'FoundationMigrationBlockedError');
    assert.equal((await connection.collection('users').findOne({ _id: user._id })).eligibilityEpoch, undefined);
    assert.equal((await connection.db.listCollections().toArray()).length, 2);
  } finally { await connection.close(); await database.server.stop(); }
});

test('ITN-21: a historical clone without sourceAuthorId is reported for owner repair and its provenance is never invented', async () => {
  const database = await startTestDatabase();
  const connection = await mongoose.createConnection(database.uri, { dbName: database.databaseName, autoCreate: false, autoIndex: false }).asPromise();
  try {
    const id = () => new mongoose.Types.ObjectId();
    const itinerary = cloneAttribution => ({ _id: id(), ownerId: id(), title: 'Historical trip', countryCodes: ['EG'], startDate: '2027-04-01', days: [{ _id: id(), cityId: 'cairo' }], visibility: 'Private', moderationState: 'Visible', cloneAttribution, revision: 0, createdAt: adoptedAt, updatedAt: adoptedAt });
    const root = { originalItineraryId: id(), originalAuthorId: id(), sourceItineraryId: id(), authorName: 'Root Author' };
    const legacy = itinerary(root);
    const complete = itinerary({ ...root, sourceAuthorId: id() });
    const original = itinerary(null);
    await connection.collection('itineraries').insertMany([legacy, complete, original]);
    const report = await inspectFoundationMigration(connection, adoptedAt);
    const itineraryIssues = report.issues.filter(issue => issue.collection === 'itineraries');
    assert.deepEqual(itineraryIssues.map(issue => [issue.recordId, issue.kind, issue.fields]), [[String(legacy._id), 'invalid-record', ['cloneAttribution.sourceAuthorId']]], 'only the clone lacking immediate-source credit needs repair');
    assert.match(itineraryIssues[0].action, /never fabricated/);
    assert.equal(JSON.stringify(report).includes('Root Author'), false, 'the report names fields, not stored content');
    await assert.rejects(migrateFoundation(connection, adoptedAt), error => error.name === 'FoundationMigrationBlockedError');
    assert.deepEqual(await connection.collection('itineraries').findOne({ _id: legacy._id }), legacy, 'no sourceAuthorId is invented and nothing else changes');
  } finally { await connection.close(); await database.server.stop(); }
});
