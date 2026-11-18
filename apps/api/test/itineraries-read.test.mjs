import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { before, after, test } from 'node:test';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { AccountsService } from '../dist/modules/accounts/accounts.service.js';
import { startTestDatabase, testEnvironment } from './helpers.mjs';

let database, app, base, connection, owner, other, lister, mixed, admin;
const headers = { 'Content-Type': 'application/json', Origin: 'http://localhost:3000' };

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
async function createItinerary(user, title) {
  const response = await fetch(`${base}/api/itineraries`, {
    method: 'POST',
    headers: { ...headers, 'Idempotency-Key': `read-${randomUUID()}`, Cookie: user.cookie },
    body: JSON.stringify({ title, countryCodes: ['EG'], startDate: '2026-12-01' }),
  });
  assert.equal(response.status, 201);
  return response.json();
}
function get(path, cookie) { return fetch(`${base}/api/itineraries${path}`, { headers: cookie ? { Cookie: cookie } : {} }); }
const itineraries = () => connection.collection('itineraries');
const objectId = value => new Types.ObjectId(value);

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
  lister = await signIn('Lister', 'lister@example.com');
  mixed = await signIn('Mixed', 'mixed@example.com');
  await app.get(AccountsService).seedAdministrator('admin@example.com', 'AdminPassword123');
  const login = await auth('login', { email: 'admin@example.com', password: 'AdminPassword123' });
  assert.equal(login.status, 200);
  admin = { cookie: cookies(login) };
});
after(async () => { if (app) await app.close(); if (database) await database.server.stop(); });

test('ITN-03: anonymous requests and administrators cannot read itineraries', async () => {
  const mine = await createItinerary(owner, 'Access trip');
  for (const path of ['', `/${mine.id}`]) {
    assert.equal((await get(path)).status, 401, `anonymous ${path}`);
    assert.equal((await get(path, admin.cookie)).status, 403, `administrator ${path}`);
  }
});

test('ITN-03: the list shows only own itineraries, most recently updated first, ten per page', async () => {
  const titles = [];
  for (let index = 1; index <= 12; index += 1) {
    titles.push(`Trip ${index}`);
    await createItinerary(lister, `Trip ${index}`);
  }
  await createItinerary(other, 'Not yours');
  const first = await (await get('', lister.cookie)).json();
  assert.equal(first.page, 1);
  assert.equal(first.pageSize, 10);
  assert.equal(first.total, 12);
  assert.deepEqual(first.items.map(item => item.title), [...titles].reverse().slice(0, 10));
  assert.ok(first.items.every(item => item.owner.id === lister.id && item.owner.name === 'Lister'));
  const second = await (await get('?page=2', lister.cookie)).json();
  assert.deepEqual(second.items.map(item => item.title), ['Trip 2', 'Trip 1']);
  const third = await (await get('?page=3', lister.cookie)).json();
  assert.deepEqual(third.items, []);
  assert.equal(third.total, 12);
  // An update, not creation order, decides the position.
  const oldest = first.items.length > 0 ? (await (await get('?page=2', lister.cookie)).json()).items[1] : null;
  await itineraries().updateOne({ _id: objectId(oldest.id) }, { $set: { updatedAt: new Date(Date.now() + 60000) } });
  const reordered = await (await get('', lister.cookie)).json();
  assert.deepEqual(reordered.items.slice(0, 2).map(item => item.title), ['Trip 1', 'Trip 12']);
});

test('ITN-03: the list includes the owner\'s private, public and hidden itineraries', async () => {
  const privateTrip = await createItinerary(mixed, 'Private one');
  const publicTrip = await createItinerary(mixed, 'Public one');
  const hiddenTrip = await createItinerary(mixed, 'Hidden one');
  await itineraries().updateOne({ _id: objectId(publicTrip.id) }, { $set: { visibility: 'Public' } });
  await itineraries().updateOne({ _id: objectId(hiddenTrip.id) }, { $set: { visibility: 'Public', moderationState: 'Hidden' } });
  const page = await (await get('', mixed.cookie)).json();
  assert.equal(page.total, 3);
  const byId = Object.fromEntries(page.items.map(item => [item.id, item]));
  assert.deepEqual([byId[privateTrip.id].visibility, byId[privateTrip.id].moderationState], ['Private', 'Visible']);
  assert.deepEqual([byId[publicTrip.id].visibility, byId[publicTrip.id].moderationState], ['Public', 'Visible']);
  assert.deepEqual([byId[hiddenTrip.id].visibility, byId[hiddenTrip.id].moderationState], ['Public', 'Hidden']);
});

test('ITN-03/05: opening an itinerary shows each day position and date derived from the start date', async () => {
  const trip = await createItinerary(owner, 'Days trip');
  const dayIds = [new Types.ObjectId(), new Types.ObjectId(), new Types.ObjectId()];
  await itineraries().updateOne({ _id: objectId(trip.id) }, { $set: {
    startDate: '2026-12-30',
    days: [{ _id: dayIds[0], cityId: 'cairo', notes: 'Arrive' }, { _id: dayIds[1], cityId: 'paris' }, { _id: dayIds[2], cityId: 'paris', notes: 'Museum' }],
  } });
  const response = await get(`/${trip.id}`, owner.cookie);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.id, trip.id);
  assert.deepEqual(body.owner, { id: owner.id, name: 'Owner' });
  assert.deepEqual(body.days.map(day => [day.id, day.position, day.date, day.cityId]), [
    [dayIds[0].toHexString(), 1, '2026-12-30', 'cairo'],
    [dayIds[1].toHexString(), 2, '2026-12-31', 'paris'],
    [dayIds[2].toHexString(), 3, '2027-01-01', 'paris'],
  ]);
  assert.equal(body.days[0].notes, 'Arrive');
  assert.equal('notes' in body.days[1], false);
  assert.deepEqual(body.days.map(day => day.activities), [[], [], []]);
});

test('ITN-03: another user\'s itinerary is indistinguishable from a missing one, even when public', async () => {
  const mine = await createItinerary(owner, 'Secret trip');
  const missingId = new Types.ObjectId().toHexString();
  for (const visibility of ['Private', 'Public']) {
    await itineraries().updateOne({ _id: objectId(mine.id) }, { $set: { visibility } });
    const foreign = await get(`/${mine.id}`, other.cookie);
    const missing = await get(`/${missingId}`, other.cookie);
    assert.equal(foreign.status, 404, visibility);
    assert.equal(missing.status, 404);
    const foreignBody = await foreign.json();
    const missingBody = await missing.json();
    assert.equal(foreignBody.code, 'NOT_FOUND');
    assert.equal(foreignBody.code, missingBody.code);
    assert.equal(foreignBody.message, missingBody.message);
    assert.ok(!JSON.stringify(foreignBody).includes('Secret trip'));
  }
  assert.equal((await get(`/${mine.id}`, owner.cookie)).status, 200);
});

test('ITN-03: invalid list queries and malformed identifiers return 400', async () => {
  for (const query of ['?page=0', '?page=-1', '?page=abc', '?page=1.5', '?page=214748365', '?page=1&extra=1']) {
    assert.equal((await get(query, owner.cookie)).status, 400, query);
  }
  assert.equal((await get('/not-an-id', owner.cookie)).status, 400);
});