import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { before, after, test } from 'node:test';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { AccountsService } from '../dist/modules/accounts/accounts.service.js';
import { ItinerariesService } from '../dist/modules/itineraries/itineraries.service.js';
import { startTestDatabase, testEnvironment } from './helpers.mjs';

let database, app, base, connection, owner, other, admin;
const headers = { 'Content-Type': 'application/json', Origin: 'http://localhost:3000' };
const childCollections = ['activities', 'budgetEntries', 'transportCosts'];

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
function send(method, path, body, cookie) {
  return fetch(`${base}/api/itineraries${path}`, {
    method,
    headers: { ...headers, ...(cookie ? { Cookie: cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
function createRequest(user, body, key) {
  return fetch(`${base}/api/itineraries`, { method: 'POST', headers: { ...headers, 'Idempotency-Key': key, Cookie: user.cookie }, body: JSON.stringify(body) });
}
async function createItinerary(user, title) {
  const response = await createRequest(user, { title, countryCodes: ['EG', 'FR'], startDate: '2026-12-01' }, `edit-${randomUUID()}`);
  assert.equal(response.status, 201);
  return response.json();
}
const objectId = value => new Types.ObjectId(value);
const itineraries = () => connection.collection('itineraries');
const stored = id => itineraries().findOne({ _id: objectId(id) });
const recordCount = filter => connection.collection('itineraryCreationRecords').countDocuments(filter);
async function addChildren(itineraryId) {
  for (const name of childCollections) {
    await connection.collection(name).insertMany([
      { itineraryId: objectId(itineraryId), dayId: new Types.ObjectId() },
      { itineraryId: objectId(itineraryId), dayId: new Types.ObjectId() },
    ]);
  }
}
async function childCount(itineraryId) {
  let total = 0;
  for (const name of childCollections) total += await connection.collection(name).countDocuments({ itineraryId: objectId(itineraryId) });
  return total;
}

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
  await connection.models.City.collection.insertMany([
    { _id: 'cairo', name: 'Cairo', countryCode: 'EG' },
    { _id: 'paris', name: 'Paris', countryCode: 'FR' },
  ]);
  owner = await signIn('Owner', 'owner@example.com');
  other = await signIn('Other', 'other@example.com');
  await app.get(AccountsService).seedAdministrator('admin@example.com', 'AdminPassword123');
  const login = await auth('login', { email: 'admin@example.com', password: 'AdminPassword123' });
  assert.equal(login.status, 200);
  admin = { cookie: cookies(login) };
});
after(async () => { if (app) await app.close(); if (database) await database.server.stop(); });

test('ITN-01: direct service deletion requires explicit confirmation', async () => {
  const trip = await createItinerary(owner, 'Service confirmation trip');
  await addChildren(trip.id);

  const actor = {
    id: owner.id,
    name: 'Owner',
    role: 'RegisteredUser',
    status: 'Active',
    mustChangePassword: false,
  };

  const service = app.get(ItinerariesService);

  for (const confirmation of [undefined, { confirmed: false }]) {
    await assert.rejects(
      service.remove(actor, trip.id, confirmation),
      error => error?.getStatus?.() === 400,
    );

    assert.ok(await stored(trip.id), 'The itinerary must still exist');
    assert.equal(
      await childCount(trip.id),
      6,
      'The itinerary children must remain untouched',
    );
  }

  await service.remove(actor, trip.id, { confirmed: true });

  assert.equal(await stored(trip.id), null);
  assert.equal(await childCount(trip.id), 0);
});


test('ITN-01: anonymous requests and administrators cannot edit or delete itineraries', async () => {
  const trip = await createItinerary(owner, 'Access trip');
  for (const [method, body] of [['PATCH', { title: 'Hacked' }], ['DELETE', { confirmed: true }]]) {
    assert.equal((await send(method, `/${trip.id}`, body)).status, 401, `anonymous ${method}`);
    assert.equal((await send(method, `/${trip.id}`, body, admin.cookie)).status, 403, `administrator ${method}`);
  }
  const unchanged = await stored(trip.id);
  assert.equal(unchanged.title, 'Access trip');
  assert.equal(unchanged.revision, 0);
});

test('ITN-01/ITN-20: the owner edits title, countries, start date and visibility', async () => {
  const trip = await createItinerary(owner, 'Edit trip');
  const dayIds = [new Types.ObjectId(), new Types.ObjectId()];
  const longAgo = new Date('2026-01-01T00:00:00Z');
  await itineraries().updateOne({ _id: objectId(trip.id) }, { $set: { updatedAt: longAgo, days: [{ _id: dayIds[0], cityId: 'cairo' }, { _id: dayIds[1], cityId: 'paris' }] } });
  const response = await send('PATCH', `/${trip.id}`, { title: '  Renamed trip  ', countryCodes: ['FR', 'EG'], startDate: '2026-12-30', visibility: 'Public' }, owner.cookie);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.id, trip.id);
  assert.equal(body.title, 'Renamed trip');
  assert.deepEqual(body.countryCodes, ['FR', 'EG']);
  assert.equal(body.startDate, '2026-12-30');
  assert.equal(body.visibility, 'Public');
  assert.equal(body.moderationState, 'Visible');
  assert.deepEqual(body.days.map(day => [day.position, day.date]), [[1, '2026-12-30'], [2, '2026-12-31']]);
  assert.ok(Date.parse(body.updatedAt) > longAgo.getTime(), 'updatedAt moves forward on edit');
  const afterFirst = await stored(trip.id);
  assert.equal(afterFirst.revision, 1);
  assert.equal(afterFirst.ownerId.toHexString(), owner.id);
  const single = await send('PATCH', `/${trip.id}`, { visibility: 'Private' }, owner.cookie);
  assert.equal(single.status, 200);
  const singleBody = await single.json();
  assert.equal(singleBody.visibility, 'Private');
  assert.equal(singleBody.title, 'Renamed trip');
  assert.equal((await stored(trip.id)).revision, 2);
  const read = await (await send('GET', `/${trip.id}`, undefined, owner.cookie)).json();
  assert.deepEqual([read.title, read.startDate, read.visibility], ['Renamed trip', '2026-12-30', 'Private']);
});

test('ITN-20: editing a hidden itinerary keeps it hidden, and the owner cannot change moderation', async () => {
  const trip = await createItinerary(owner, 'Hidden trip');
  await itineraries().updateOne({ _id: objectId(trip.id) }, { $set: { visibility: 'Public', moderationState: 'Hidden' } });
  const edited = await send('PATCH', `/${trip.id}`, { title: 'Still hidden', visibility: 'Private' }, owner.cookie);
  assert.equal(edited.status, 200);
  assert.equal((await edited.json()).moderationState, 'Hidden');
  assert.equal((await stored(trip.id)).moderationState, 'Hidden');
  assert.equal((await send('PATCH', `/${trip.id}`, { moderationState: 'Visible' }, owner.cookie)).status, 400);
  assert.equal((await stored(trip.id)).moderationState, 'Hidden');
});

test('ITN-05: a country that a day city belongs to cannot be removed', async () => {
  const trip = await createItinerary(owner, 'Country rule trip');
  await itineraries().updateOne({ _id: objectId(trip.id) }, { $set: { days: [{ _id: new Types.ObjectId(), cityId: 'paris' }] } });
  const blocked = await send('PATCH', `/${trip.id}`, { countryCodes: ['EG'] }, owner.cookie);
  assert.equal(blocked.status, 409);
  assert.equal((await blocked.json()).code, 'STATE_CONFLICT');
  const unchanged = await stored(trip.id);
  assert.deepEqual(unchanged.countryCodes, ['EG', 'FR']);
  assert.equal(unchanged.revision, 0);
  assert.equal((await send('PATCH', `/${trip.id}`, { countryCodes: ['FR'] }, owner.cookie)).status, 200);
  assert.deepEqual((await stored(trip.id)).countryCodes, ['FR']);
  assert.equal((await send('PATCH', `/${trip.id}`, { countryCodes: ['FR', 'EG'] }, owner.cookie)).status, 200);
  assert.deepEqual((await stored(trip.id)).countryCodes, ['FR', 'EG']);
});

test('ITN-01: invalid edits return 400 and change nothing', async () => {
  const trip = await createItinerary(owner, 'Validation trip');
  const cases = [
    {}, { title: null }, { title: '   ' }, { title: 'x'.repeat(101) },
    { countryCodes: [] }, { countryCodes: ['EG', 'EG'] }, { countryCodes: null },
    { startDate: '2026-02-30' }, { startDate: null }, { visibility: 'Hidden' }, { visibility: null },
    { ownerId: owner.id }, { moderationState: 'Visible' }, { revision: 5 }, { days: [] }, { cloneAttribution: null },
  ];
  for (const [index, body] of cases.entries()) {
    assert.equal((await send('PATCH', `/${trip.id}`, body, owner.cookie)).status, 400, `case ${index}: ${JSON.stringify(body)}`);
  }
  const unknown = await send('PATCH', `/${trip.id}`, { countryCodes: ['ZZ'] }, owner.cookie);
  assert.equal(unknown.status, 400);
  const unknownBody = await unknown.json();
  assert.deepEqual(unknownBody.fieldErrors.map(error => error.field), ['countryCodes.0']);
  assert.ok(!JSON.stringify(unknownBody).includes('ZZ'));
  assert.equal((await send('PATCH', '/not-an-id', { title: 'x' }, owner.cookie)).status, 400);
  const unchanged = await stored(trip.id);
  assert.equal(unchanged.title, 'Validation trip');
  assert.deepEqual(unchanged.countryCodes, ['EG', 'FR']);
  assert.equal(unchanged.revision, 0);
});

test('ITN-01: another user cannot edit or delete an itinerary and learns nothing about it', async () => {
  const mine = await createItinerary(owner, 'Private plans');
  await itineraries().updateOne({ _id: objectId(mine.id) }, { $set: { visibility: 'Public' } });
  const missingId = new Types.ObjectId().toHexString();
  for (const [method, body] of [['PATCH', { title: 'Taken over' }], ['DELETE', { confirmed: true }]]) {
    const foreign = await send(method, `/${mine.id}`, body, other.cookie);
    const missing = await send(method, `/${missingId}`, body, other.cookie);
    assert.equal(foreign.status, 404, method);
    assert.equal(missing.status, 404, method);
    const foreignBody = await foreign.json();
    const missingBody = await missing.json();
    assert.equal(foreignBody.code, 'NOT_FOUND');
    assert.equal(foreignBody.message, missingBody.message);
    assert.ok(!JSON.stringify(foreignBody).includes('Private plans'));
  }
  const unchanged = await stored(mine.id);
  assert.equal(unchanged.title, 'Private plans');
  assert.equal(unchanged.revision, 0);
});

test('ITN-01: deleting needs the exact confirmation body', async () => {
  const trip = await createItinerary(owner, 'Confirm trip');
  for (const body of [{}, { confirmed: false }, { confirmed: 'true' }, { confirmed: 1 }, { confirmed: true, extra: 1 }]) {
    assert.equal((await send('DELETE', `/${trip.id}`, body, owner.cookie)).status, 400, JSON.stringify(body));
  }
  assert.equal((await send('DELETE', '/not-an-id', { confirmed: true }, owner.cookie)).status, 400);
  assert.equal(await itineraries().countDocuments({ _id: objectId(trip.id) }), 1);
});

test('ITN-01: deleting removes the itinerary and all its children but nothing else', async () => {
  const doomed = await createItinerary(owner, 'Doomed trip');
  const sibling = await createItinerary(owner, 'Sibling trip');
  const foreign = await createItinerary(other, 'Foreign trip');
  for (const trip of [doomed, sibling, foreign]) await addChildren(trip.id);
  assert.equal(await childCount(doomed.id), 6);
  const response = await send('DELETE', `/${doomed.id}`, { confirmed: true }, owner.cookie);
  assert.equal(response.status, 204);
  assert.equal(await response.text(), '');
  assert.equal(await itineraries().countDocuments({ _id: objectId(doomed.id) }), 0);
  assert.equal(await childCount(doomed.id), 0);
  assert.equal(await childCount(sibling.id), 6);
  assert.equal(await childCount(foreign.id), 6);
  assert.equal(await itineraries().countDocuments({ _id: { $in: [objectId(sibling.id), objectId(foreign.id)] } }), 2);
  assert.equal((await send('GET', `/${doomed.id}`, undefined, owner.cookie)).status, 404);
  assert.equal((await send('DELETE', `/${doomed.id}`, { confirmed: true }, owner.cookie)).status, 404);
  assert.equal(await recordCount({ itineraryId: objectId(doomed.id) }), 1, 'the creation record survives deletion');
});

test('ITN-01: after the real delete, a retry with the same key answers 410 and creates nothing', async () => {
  const input = { title: 'Retry after delete', countryCodes: ['EG'], startDate: '2026-12-01' };
  const first = await (await createRequest(owner, input, 'retry-delete-1')).json();
  assert.equal((await send('DELETE', `/${first.id}`, { confirmed: true }, owner.cookie)).status, 204);
  const total = await itineraries().countDocuments({});
  const gone = await createRequest(owner, input, 'retry-delete-1');
  assert.equal(gone.status, 410);
  assert.equal((await gone.json()).code, 'GONE');
  assert.equal((await createRequest(owner, { ...input, title: 'Different' }, 'retry-delete-1')).status, 409);
  assert.equal(await itineraries().countDocuments({}), total);
  const fresh = await createRequest(owner, input, 'retry-delete-2');
  assert.equal(fresh.status, 201);
  assert.notEqual((await fresh.json()).id, first.id);
});

test('ITN-01: a delete racing a retry never leaves a second itinerary behind', async () => {
  for (let round = 0; round < 5; round += 1) {
    const input = { title: `Race delete ${round}`, countryCodes: ['EG'], startDate: '2026-12-01' };
    const key = `race-delete-${round}`;
    const first = await (await createRequest(owner, input, key)).json();
    const [deleted, retried] = await Promise.all([
      send('DELETE', `/${first.id}`, { confirmed: true }, owner.cookie),
      createRequest(owner, input, key),
    ]);
    assert.equal(deleted.status, 204, `round ${round} delete`);
    assert.ok([201, 410].includes(retried.status), `round ${round} retry status ${retried.status}`);
    if (retried.status === 201) assert.equal((await retried.json()).id, first.id);
    assert.equal(await itineraries().countDocuments({ title: input.title }), 0, `round ${round} itineraries left`);
    assert.equal(await recordCount({ ownerId: objectId(owner.id), idempotencyKey: key }), 1);
    assert.equal((await createRequest(owner, input, key)).status, 410, `round ${round} settled`);
  }
});

test('ITN-01: simultaneous edits never lose a revision increment', async () => {
  const trip = await createItinerary(owner, 'Concurrent edits');
  const titles = ['First title', 'Second title', 'Third title'];
  const responses = await Promise.all(titles.map(title => send('PATCH', `/${trip.id}`, { title }, owner.cookie)));
  const statuses = responses.map(response => response.status);
  assert.ok(statuses.every(status => status === 200 || status === 409), statuses.join(','));
  const succeeded = statuses.filter(status => status === 200).length;
  assert.ok(succeeded >= 1);
  const after = await stored(trip.id);
  assert.equal(after.revision, succeeded);
  assert.ok(titles.includes(after.title));
});