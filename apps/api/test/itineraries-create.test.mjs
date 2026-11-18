import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { AccountsService } from '../dist/modules/accounts/accounts.service.js';
import { startTestDatabase, testEnvironment } from './helpers.mjs';

let database, app, base, connection, owner, other, admin;
const headers = { 'Content-Type': 'application/json', Origin: 'http://localhost:3000' };
const valid = { title: 'Cairo and Paris', countryCodes: ['EG', 'FR'], startDate: '2026-12-01' };

function cookies(response) { return response.headers.getSetCookie().map(value => value.split(';')[0]).join('; '); }
function auth(path, body) { return fetch(`${base}/api/auth/${path}`, { method: 'POST', headers, body: JSON.stringify(body) }); }
async function signIn(name, email) {
  const registered = await auth('register', { name, email, password: 'travel12345', consent: true });
  assert.equal(registered.status, 201);
  const actor = await registered.json();
  const login = await auth('login', { email, password: 'travel12345' });
  assert.equal(login.status, 200);
  return { id: actor.id, cookie: cookies(login) };
}
function create(body, key, cookie) {
  return fetch(`${base}/api/itineraries`, {
    method: 'POST',
    headers: { ...headers, ...(key === null ? {} : { 'Idempotency-Key': key }), ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify(body),
  });
}
const itineraryCount = filter => connection.collection('itineraries').countDocuments(filter);
const recordCount = filter => connection.collection('itineraryCreationRecords').countDocuments(filter);

before(async () => {
  database = await startTestDatabase();
  app = await createApplication(readConfig(testEnvironment(database)));
  await app.listen(0, '127.0.0.1'); base = await app.getUrl();
  connection = app.get(getConnectionToken());
  for (const model of Object.values(connection.models)) await model.createIndexes();
  await connection.models.Country.collection.insertMany([
    { _id: 'EG', name: 'Egypt', currencyCode: 'EGP' },
    { _id: 'FR', name: 'France', currencyCode: 'EUR' },
  ]);
  owner = await signIn('Owner', 'owner@example.com');
  other = await signIn('Other', 'other@example.com');
  await app.get(AccountsService).seedAdministrator('admin@example.com', 'AdminPassword123');
  const login = await auth('login', { email: 'admin@example.com', password: 'AdminPassword123' });
  assert.equal(login.status, 200);
  admin = { cookie: cookies(login) };
});
after(async () => { if (app) await app.close(); if (database) await database.server.stop(); });

test('ITN-01: anonymous requests and non-traveller roles cannot create itineraries', async () => {
  const existing = await itineraryCount({});
  assert.equal((await create(valid, 'auth-1')).status, 401);
  assert.equal((await create(valid, 'auth-1', admin.cookie)).status, 403);
  assert.equal(await itineraryCount({}), existing);
});

test('ITN-01: an owner creates a private itinerary with explicit initial state', async () => {
  const response = await create({ ...valid, title: '  Cairo and Paris  ' }, 'create-1', owner.cookie);
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.match(body.id, /^[0-9a-f]{24}$/);
  assert.equal(body.title, 'Cairo and Paris');
  assert.deepEqual(body.owner, { id: owner.id, name: 'Owner' });
  assert.deepEqual(body.countryCodes, ['EG', 'FR']);
  assert.equal(body.startDate, '2026-12-01');
  assert.deepEqual(body.days, []);
  assert.equal(body.visibility, 'Private');
  assert.equal(body.moderationState, 'Visible');
  assert.equal(body.cloneAttribution, null);
  assert.ok(!Number.isNaN(Date.parse(body.updatedAt)));
  const stored = await connection.collection('itineraries').findOne({ _id: new Types.ObjectId(body.id) });
  assert.equal(stored.ownerId.toHexString(), owner.id);
  assert.equal(stored.revision, 0);
  assert.equal(await recordCount({ ownerId: new Types.ObjectId(owner.id), idempotencyKey: 'create-1' }), 1);
});

test('ITN-01: invalid creation requests return 400 and create nothing', async () => {
  const existing = await itineraryCount({});
  const cases = [
    { countryCodes: ['EG'], startDate: '2026-12-01' },
    { ...valid, title: '   ' },
    { ...valid, title: 'x'.repeat(101) },
    { ...valid, title: null },
    { ...valid, countryCodes: [] },
    { ...valid, countryCodes: ['EG', 'EG'] },
    { ...valid, startDate: '2026-02-30' },
    { ...valid, startDate: '2026-12-01T00:00:00Z' },
    { ...valid, ownerId: owner.id },
    { ...valid, visibility: 'Public' },
  ];
  for (const [index, body] of cases.entries()) {
    assert.equal((await create(body, `invalid-${index}`, owner.cookie)).status, 400, `case ${index}`);
  }
  const unknown = await create({ ...valid, countryCodes: ['EG', 'ZZ'] }, 'unknown-country', owner.cookie);
  assert.equal(unknown.status, 400);
  const unknownBody = await unknown.json();
  assert.deepEqual(unknownBody.fieldErrors.map(error => error.field), ['countryCodes.1']);
  assert.ok(!JSON.stringify(unknownBody).includes('ZZ'));
  const missing = await create(valid, null, owner.cookie);
  assert.equal(missing.status, 400);
  assert.equal((await missing.json()).fieldErrors[0].field, 'Idempotency-Key');
  assert.equal((await create(valid, 'k'.repeat(129), owner.cookie)).status, 400);
  assert.equal(await itineraryCount({}), existing);
});

test('ITN-01: a repeated key returns the same itinerary and never creates another', async () => {
  const first = await (await create(valid, 'retry-1', owner.cookie)).json();
  const total = await itineraryCount({});
  const same = await create({ title: ' Cairo and Paris ', countryCodes: ['FR', 'EG'], startDate: '2026-12-01' }, 'retry-1', owner.cookie);
  assert.equal(same.status, 201);
  assert.equal((await same.json()).id, first.id);
  const changed = await create({ ...valid, title: 'Another title' }, 'retry-1', owner.cookie);
  assert.equal(changed.status, 409);
  assert.equal((await changed.json()).code, 'STATE_CONFLICT');
  assert.equal((await create(valid, 'retry-1')).status, 401);
  assert.equal(await itineraryCount({}), total);
});

test('ITN-01: the same key from another user is independent', async () => {
  const mine = await (await create(valid, 'shared-key', owner.cookie)).json();
  const theirs = await create(valid, 'shared-key', other.cookie);
  assert.equal(theirs.status, 201);
  const theirsBody = await theirs.json();
  assert.notEqual(theirsBody.id, mine.id);
  assert.equal(theirsBody.owner.id, other.id);
});

test('ITN-01: simultaneous identical requests create exactly one itinerary', async () => {
  const body = { ...valid, title: 'Race trip' };
  const responses = await Promise.all(Array.from({ length: 4 }, () => create(body, 'race-1', owner.cookie)));
  assert.deepEqual(responses.map(response => response.status), [201, 201, 201, 201]);
  const ids = new Set((await Promise.all(responses.map(response => response.json()))).map(item => item.id));
  assert.equal(ids.size, 1);
  assert.equal(await itineraryCount({ title: 'Race trip' }), 1);
  assert.equal(await recordCount({ idempotencyKey: 'race-1' }), 1);
});

test('ITN-01: a repeat after the itinerary is deleted returns 410 and creates nothing', async () => {
  const body = { ...valid, title: 'Deleted trip' };
  const first = await (await create(body, 'gone-1', owner.cookie)).json();
  await connection.collection('itineraries').deleteOne({ _id: new Types.ObjectId(first.id) });
  const total = await itineraryCount({});
  const gone = await create(body, 'gone-1', owner.cookie);
  assert.equal(gone.status, 410);
  assert.equal((await gone.json()).code, 'GONE');
  assert.equal((await create({ ...body, title: 'Different' }, 'gone-1', owner.cookie)).status, 409);
  assert.equal(await itineraryCount({}), total);
});

test('ITN-01: an expired record no longer deduplicates and is replaced', async () => {
  const body = { ...valid, title: 'Expired key trip' };
  const first = await (await create(body, 'expired-1', owner.cookie)).json();
  await connection.collection('itineraryCreationRecords').updateOne(
    { ownerId: new Types.ObjectId(owner.id), idempotencyKey: 'expired-1' },
    { $set: { expiresAt: new Date(Date.now() - 60000) } },
  );
  const again = await create(body, 'expired-1', owner.cookie);
  assert.equal(again.status, 201);
  assert.notEqual((await again.json()).id, first.id);
  assert.equal(await recordCount({ idempotencyKey: 'expired-1' }), 1);
});