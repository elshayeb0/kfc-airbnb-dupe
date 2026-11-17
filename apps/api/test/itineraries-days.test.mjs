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
async function createItinerary(user, title) {
  const response = await fetch(`${base}/api/itineraries`, {
    method: 'POST',
    headers: { ...headers, 'Idempotency-Key': `days-${randomUUID()}`, Cookie: user.cookie },
    body: JSON.stringify({ title, countryCodes: ['EG', 'FR'], startDate: '2026-12-01' }),
  });
  assert.equal(response.status, 201);
  return response.json();
}
const objectId = value => new Types.ObjectId(value);
const itineraries = () => connection.collection('itineraries');
const stored = id => itineraries().findOne({ _id: objectId(id) });
const storedDayIds = async id => (await stored(id)).days.map(day => day._id.toHexString());
async function seedDays(itineraryId, cityIds) {
  const days = cityIds.map(cityId => ({ _id: new Types.ObjectId(), cityId }));
  await itineraries().updateOne({ _id: objectId(itineraryId) }, { $set: { days } });
  return days.map(day => day._id.toHexString());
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

test('ITN-08: anonymous requests and administrators cannot reorder days', async () => {
  const trip = await createItinerary(owner, 'Reorder access');
  const ids = await seedDays(trip.id, ['cairo', 'paris', 'cairo']);
  const body = { dayIds: [...ids].reverse() };
  assert.equal((await send('PATCH', `/${trip.id}/days/reorder`, body)).status, 401);
  assert.equal((await send('PATCH', `/${trip.id}/days/reorder`, body, admin.cookie)).status, 403);
  assert.deepEqual(await storedDayIds(trip.id), ids);
  assert.equal((await stored(trip.id)).revision, 0);
});

test('ITN-08: the owner reorders days; IDs stay stable and positions and dates are derived', async () => {
  const trip = await createItinerary(owner, 'Reorder trip');
  const [first, second, third] = await seedDays(trip.id, ['cairo', 'paris', 'cairo']);
  const response = await send('PATCH', `/${trip.id}/days/reorder`, { dayIds: [third, first, second] }, owner.cookie);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.id, trip.id);
  assert.deepEqual(body.days.map(day => [day.id, day.position, day.date, day.cityId]), [
    [third, 1, '2026-12-01', 'cairo'],
    [first, 2, '2026-12-02', 'cairo'],
    [second, 3, '2026-12-03', 'paris'],
  ]);
  assert.deepEqual(await storedDayIds(trip.id), [third, first, second]);
  assert.equal((await stored(trip.id)).revision, 1);
  const read = await (await send('GET', `/${trip.id}`, undefined, owner.cookie)).json();
  assert.deepEqual(read.days.map(day => day.id), [third, first, second]);
});

test('ITN-08: a reorder must list every current day exactly once', async () => {
  const trip = await createItinerary(owner, 'Reorder validation');
  const ids = await seedDays(trip.id, ['cairo', 'paris', 'cairo']);
  const foreignTrip = await createItinerary(owner, 'Foreign days');
  const [foreignDay] = await seedDays(foreignTrip.id, ['paris']);
  const cases = [
    { dayIds: ids.slice(0, 2) },
    { dayIds: [ids[0], ids[0], ids[1]] },
    { dayIds: [...ids, new Types.ObjectId().toHexString()] },
    { dayIds: [ids[0], ids[1], foreignDay] },
    { dayIds: [] },
    { dayIds: 'not-a-list' },
    { dayIds: ['not-an-id', ids[1], ids[2]] },
    { dayIds: ids, extra: true },
    {},
  ];
  for (const [index, body] of cases.entries()) {
    assert.equal((await send('PATCH', `/${trip.id}/days/reorder`, body, owner.cookie)).status, 400, `case ${index}: ${JSON.stringify(body)}`);
  }
  assert.equal((await send('PATCH', '/not-an-id/days/reorder', { dayIds: ids }, owner.cookie)).status, 400);
  assert.deepEqual(await storedDayIds(trip.id), ids);
  assert.equal((await stored(trip.id)).revision, 0);
});

test('ITN-08: another user cannot reorder an itinerary and learns nothing about it', async () => {
  const trip = await createItinerary(owner, 'Private reorder');
  const ids = await seedDays(trip.id, ['cairo', 'paris']);
  const body = { dayIds: [...ids].reverse() };
  const foreign = await send('PATCH', `/${trip.id}/days/reorder`, body, other.cookie);
  const missing = await send('PATCH', `/${new Types.ObjectId().toHexString()}/days/reorder`, body, other.cookie);
  assert.equal(foreign.status, 404);
  assert.equal(missing.status, 404);
  const foreignBody = await foreign.json();
  assert.equal(foreignBody.code, 'NOT_FOUND');
  assert.equal(foreignBody.message, (await missing.json()).message);
  assert.deepEqual(await storedDayIds(trip.id), ids);
  assert.equal((await stored(trip.id)).revision, 0);
});

test('ITN-08: simultaneous reorders never lose a day or a revision increment', async () => {
  const trip = await createItinerary(owner, 'Concurrent reorder');
  const ids = await seedDays(trip.id, ['cairo', 'paris', 'cairo']);
  const orders = [[ids[2], ids[1], ids[0]], [ids[1], ids[2], ids[0]], [ids[0], ids[2], ids[1]]];
  const responses = await Promise.all(orders.map(dayIds => send('PATCH', `/${trip.id}/days/reorder`, { dayIds }, owner.cookie)));
  const statuses = responses.map(response => response.status);
  assert.ok(statuses.every(status => status === 200 || status === 409), statuses.join(','));
  const succeeded = statuses.filter(status => status === 200).length;
  assert.ok(succeeded >= 1);
  const after = await stored(trip.id);
  assert.equal(after.revision, succeeded);
  const finalIds = after.days.map(day => day._id.toHexString());
  assert.ok(orders.some(order => order.join() === finalIds.join()), 'the stored order is one of the requested orders');
});

const cityCountry = { cairo: 'EG', paris: 'FR' };

test('ITN-05: anonymous requests and administrators cannot edit a day', async () => {
  const trip = await createItinerary(owner, 'Edit day access');
  const [dayId] = await seedDays(trip.id, ['cairo']);
  assert.equal((await send('PATCH', `/${trip.id}/days/${dayId}`, { notes: 'Hacked' })).status, 401);
  assert.equal((await send('PATCH', `/${trip.id}/days/${dayId}`, { notes: 'Hacked' }, admin.cookie)).status, 403);
  const after = await stored(trip.id);
  assert.equal(after.days[0].notes, undefined);
  assert.equal(after.revision, 0);
});

test('ITN-05: the owner edits a day city and notes; its ID, position and date stay stable and derived', async () => {
  const trip = await createItinerary(owner, 'Edit day trip');
  const [first, second] = await seedDays(trip.id, ['cairo', 'paris']);
  const response = await send('PATCH', `/${trip.id}/days/${second}`, { cityId: 'cairo', notes: '  Pyramids day  ' }, owner.cookie);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { id: second, position: 2, date: '2026-12-02', cityId: 'cairo', notes: 'Pyramids day', activities: [] });
  const after = await stored(trip.id);
  assert.equal(after.revision, 1);
  assert.deepEqual(after.days.map(day => [day._id.toHexString(), day.cityId, day.notes]), [[first, 'cairo', undefined], [second, 'cairo', 'Pyramids day']]);
});

test('ITN-05: notes are kept when omitted, cleared by an empty string and limited to 1000 characters', async () => {
  const trip = await createItinerary(owner, 'Notes trip');
  const [dayId] = await seedDays(trip.id, ['cairo']);
  const path = `/${trip.id}/days/${dayId}`;
  assert.equal((await send('PATCH', path, { notes: 'Visit the museum' }, owner.cookie)).status, 200);
  const kept = await (await send('PATCH', path, { cityId: 'cairo' }, owner.cookie)).json();
  assert.equal(kept.notes, 'Visit the museum');
  const cleared = await (await send('PATCH', path, { notes: '' }, owner.cookie)).json();
  assert.equal('notes' in cleared, false);
  assert.equal('notes' in (await stored(trip.id)).days[0], false);
  assert.equal((await send('PATCH', path, { notes: 'n'.repeat(1000) }, owner.cookie)).status, 200);
  assert.equal((await send('PATCH', path, { notes: 'n'.repeat(1001) }, owner.cookie)).status, 400);
  assert.equal((await send('PATCH', path, { notes: null }, owner.cookie)).status, 400);
  assert.equal((await stored(trip.id)).days[0].notes.length, 1000);
});

test('ITN-05: a day city must exist and belong to a selected country', async () => {
  const trip = await createItinerary(owner, 'City rule trip');
  await itineraries().updateOne({ _id: objectId(trip.id) }, { $set: { countryCodes: ['EG'] } });
  const [dayId] = await seedDays(trip.id, ['cairo']);
  for (const cityId of ['paris', 'atlantis']) {
    const response = await send('PATCH', `/${trip.id}/days/${dayId}`, { cityId }, owner.cookie);
    assert.equal(response.status, 400, cityId);
    assert.deepEqual((await response.json()).fieldErrors.map(error => error.field), ['cityId']);
  }
  const after = await stored(trip.id);
  assert.equal(after.days[0].cityId, 'cairo');
  assert.equal(after.revision, 0);
});

test('ITN-05: invalid day edits return 400 and change nothing', async () => {
  const trip = await createItinerary(owner, 'Invalid day edits');
  const [dayId] = await seedDays(trip.id, ['cairo']);
  const cases = [{}, { cityId: null }, { cityId: '' }, { cityId: 5 }, { notes: null }, { notes: 5 }, { notes: 'x'.repeat(1001) }, { position: 1 }, { id: dayId }, { activities: [] }];
  for (const [index, body] of cases.entries()) {
    assert.equal((await send('PATCH', `/${trip.id}/days/${dayId}`, body, owner.cookie)).status, 400, `case ${index}: ${JSON.stringify(body)}`);
  }
  assert.equal((await send('PATCH', `/${trip.id}/days/not-an-id`, { notes: 'x' }, owner.cookie)).status, 400);
  const after = await stored(trip.id);
  assert.equal(after.days[0].cityId, 'cairo');
  assert.equal(after.revision, 0);
});

test('ITN-05: an unknown day or another user itinerary answers 404 without revealing anything', async () => {
  const trip = await createItinerary(owner, 'Hidden day trip');
  const [dayId] = await seedDays(trip.id, ['cairo']);
  const otherTrip = await createItinerary(owner, 'Other trip');
  const [otherDay] = await seedDays(otherTrip.id, ['paris']);
  const unknownDay = await send('PATCH', `/${trip.id}/days/${otherDay}`, { notes: 'x' }, owner.cookie);
  assert.equal(unknownDay.status, 404);
  const foreign = await send('PATCH', `/${trip.id}/days/${dayId}`, { notes: 'x' }, other.cookie);
  const missing = await send('PATCH', `/${new Types.ObjectId().toHexString()}/days/${dayId}`, { notes: 'x' }, other.cookie);
  assert.equal(foreign.status, 404);
  assert.equal(missing.status, 404);
  assert.equal((await foreign.json()).message, (await missing.json()).message);
  const after = await stored(trip.id);
  assert.equal(after.days[0].notes, undefined);
  assert.equal(after.revision, 0);
});

test('ITN-05: simultaneous day edits never lose a revision increment', async () => {
  const trip = await createItinerary(owner, 'Concurrent day edits');
  const [dayId] = await seedDays(trip.id, ['cairo']);
  const notes = ['First note', 'Second note', 'Third note'];
  const responses = await Promise.all(notes.map(note => send('PATCH', `/${trip.id}/days/${dayId}`, { notes: note }, owner.cookie)));
  const statuses = responses.map(response => response.status);
  assert.ok(statuses.every(status => status === 200 || status === 409), statuses.join(','));
  const succeeded = statuses.filter(status => status === 200).length;
  assert.ok(succeeded >= 1);
  const after = await stored(trip.id);
  assert.equal(after.revision, succeeded);
  assert.ok(notes.includes(after.days[0].notes));
});

test('ITN-05: a day edit racing a country edit never leaves a day outside the selected countries', async () => {
  for (let round = 0; round < 5; round += 1) {
    const trip = await createItinerary(owner, `Country race ${round}`);
    const [dayId] = await seedDays(trip.id, ['cairo']);
    const results = await Promise.all([
      send('PATCH', `/${trip.id}/days/${dayId}`, { cityId: 'paris' }, owner.cookie),
      send('PATCH', `/${trip.id}`, { countryCodes: ['EG'] }, owner.cookie),
    ]);
    for (const result of results) assert.ok([200, 400, 409].includes(result.status), `round ${round} status ${result.status}`);
    const after = await stored(trip.id);
    for (const day of after.days) assert.ok(after.countryCodes.includes(cityCountry[day.cityId]), `round ${round}: day city ${day.cityId} outside ${after.countryCodes}`);
  }
});
const childCollections = ['activities', 'budgetEntries', 'transportCosts'];
const confirmed = { confirmed: true };
async function addDayChildren(itineraryId, dayId) {
  for (const name of childCollections) {
    await connection.collection(name).insertOne({ itineraryId: objectId(itineraryId), dayId: objectId(dayId) });
  }
}
async function dayChildCount(dayId) {
  let total = 0;
  for (const name of childCollections) total += await connection.collection(name).countDocuments({ dayId: objectId(dayId) });
  return total;
}

test('ITN-07: direct service day deletion requires explicit confirmation', async () => {
  const trip = await createItinerary(owner, 'Day service confirmation');
  const [day, kept] = await seedDays(trip.id, ['cairo', 'paris']);
  await addDayChildren(trip.id, day);
  const actor = { id: owner.id, name: 'Owner', role: 'RegisteredUser', status: 'Active', mustChangePassword: false };
  const service = app.get(ItinerariesService);
  for (const confirmation of [undefined, { confirmed: false }]) {
    await assert.rejects(service.deleteDay(actor, trip.id, day, confirmation), error => error?.getStatus?.() === 400);
    assert.deepEqual(await storedDayIds(trip.id), [day, kept], 'the day must still exist');
    assert.equal(await dayChildCount(day), 3, 'its children must remain untouched');
    assert.equal((await stored(trip.id)).revision, 0);
  }
  await service.deleteDay(actor, trip.id, day, { confirmed: true });
  assert.deepEqual(await storedDayIds(trip.id), [kept]);
  assert.equal(await dayChildCount(day), 0);
});

test('ITN-07: anonymous requests and administrators cannot delete days', async () => {
  const trip = await createItinerary(owner, 'Delete access');
  const ids = await seedDays(trip.id, ['cairo', 'paris']);
  assert.equal((await send('DELETE', `/${trip.id}/days/${ids[0]}`, confirmed)).status, 401);
  assert.equal((await send('DELETE', `/${trip.id}/days/${ids[0]}`, confirmed, admin.cookie)).status, 403);
  assert.deepEqual(await storedDayIds(trip.id), ids);
  assert.equal((await stored(trip.id)).revision, 0);
});

test('ITN-07: deleting a day needs explicit confirmation', async () => {
  const trip = await createItinerary(owner, 'Delete confirmation');
  const ids = await seedDays(trip.id, ['cairo', 'paris']);
  await addDayChildren(trip.id, ids[0]);
  for (const body of [{}, { confirmed: false }, { confirmed: 'true' }, { confirmed: true, extra: 1 }]) {
    assert.equal((await send('DELETE', `/${trip.id}/days/${ids[0]}`, body, owner.cookie)).status, 400);
  }
  assert.deepEqual(await storedDayIds(trip.id), ids);
  assert.equal(await dayChildCount(ids[0]), 3);
  assert.equal((await stored(trip.id)).revision, 0);
});

test('ITN-07: the owner deletes a day; its children go and the rest renumber', async () => {
  const trip = await createItinerary(owner, 'Delete trip');
  const [first, second, third] = await seedDays(trip.id, ['cairo', 'paris', 'cairo']);
  const untouched = await createItinerary(owner, 'Untouched trip');
  const [elsewhere] = await seedDays(untouched.id, ['paris']);
  for (const dayId of [first, second, third]) await addDayChildren(trip.id, dayId);
  await addDayChildren(untouched.id, elsewhere);
  const response = await send('DELETE', `/${trip.id}/days/${second}`, confirmed, owner.cookie);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.id, trip.id);
  assert.deepEqual(body.days.map(day => [day.id, day.position, day.date, day.cityId]), [
    [first, 1, '2026-12-01', 'cairo'],
    [third, 2, '2026-12-02', 'cairo'],
  ]);
  assert.deepEqual(await storedDayIds(trip.id), [first, third]);
  assert.equal((await stored(trip.id)).revision, 1);
  assert.equal(await dayChildCount(second), 0);
  assert.equal(await dayChildCount(first), 3);
  assert.equal(await dayChildCount(third), 3);
  assert.equal(await dayChildCount(elsewhere), 3);
  assert.deepEqual(await storedDayIds(untouched.id), [elsewhere]);
});

test('ITN-07: an unknown day or another user\'s itinerary answers an identical 404', async () => {
  const trip = await createItinerary(owner, 'Delete hidden');
  const [dayId] = await seedDays(trip.id, ['cairo']);
  await addDayChildren(trip.id, dayId);
  const unknownDay = await send('DELETE', `/${trip.id}/days/${new Types.ObjectId().toHexString()}`, confirmed, owner.cookie);
  const otherUser = await send('DELETE', `/${trip.id}/days/${dayId}`, confirmed, other.cookie);
  const missingTrip = await send('DELETE', `/${new Types.ObjectId().toHexString()}/days/${dayId}`, confirmed, owner.cookie);
  assert.equal(unknownDay.status, 404);
  assert.equal(otherUser.status, 404);
  assert.equal(missingTrip.status, 404);
  assert.equal((await otherUser.json()).message, (await missingTrip.json()).message);
  assert.deepEqual(await storedDayIds(trip.id), [dayId]);
  assert.equal(await dayChildCount(dayId), 3);
  assert.equal((await stored(trip.id)).revision, 0);
});

test('ITN-07: two simultaneous deletes of the same day remove it only once', async () => {
  const trip = await createItinerary(owner, 'Delete race');
  const [first, second] = await seedDays(trip.id, ['cairo', 'paris']);
  await addDayChildren(trip.id, first);
  await addDayChildren(trip.id, second);
  const results = await Promise.all([
    send('DELETE', `/${trip.id}/days/${first}`, confirmed, owner.cookie),
    send('DELETE', `/${trip.id}/days/${first}`, confirmed, owner.cookie),
  ]);
  const statuses = results.map(result => result.status).sort();
  assert.equal(statuses[0], 200);
  assert.ok([404, 409].includes(statuses[1]), `unexpected second status ${statuses[1]}`);
  assert.deepEqual(await storedDayIds(trip.id), [second]);
  assert.equal((await stored(trip.id)).revision, 1);
  assert.equal(await dayChildCount(first), 0);
  assert.equal(await dayChildCount(second), 3);
});
const dayRecords = () => connection.collection('itineraryDayCreationRecords');
const dayRecordCount = filter => dayRecords().countDocuments(filter);
const newKey = () => `add-day-${randomUUID()}`;
function addDay(itineraryId, body, key, cookie) {
  return fetch(`${base}/api/itineraries/${itineraryId}/days`, {
    method: 'POST',
    headers: { ...headers, ...(key === undefined ? {} : { 'Idempotency-Key': key }), ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify(body),
  });
}

test('ITN-05: anonymous requests, administrators and bad Idempotency-Keys cannot add a day', async () => {
  const trip = await createItinerary(owner, 'Add access');
  const body = { cityId: 'cairo' };
  assert.equal((await addDay(trip.id, body, newKey())).status, 401);
  assert.equal((await addDay(trip.id, body, newKey(), admin.cookie)).status, 403);
  assert.equal((await addDay(trip.id, body, undefined, owner.cookie)).status, 400);
  assert.equal((await addDay(trip.id, body, '   ', owner.cookie)).status, 400);
  assert.equal((await addDay(trip.id, body, 'k'.repeat(129), owner.cookie)).status, 400);
  assert.deepEqual(await storedDayIds(trip.id), []);
  assert.equal((await stored(trip.id)).revision, 0);
  assert.equal(await dayRecordCount({ itineraryId: objectId(trip.id) }), 0);
});

test('ITN-05: the owner adds a day with a stable ID, derived position and date; empty notes are not stored', async () => {
  const trip = await createItinerary(owner, 'Add trip');
  const [first] = await seedDays(trip.id, ['cairo']);
  const response = await addDay(trip.id, { cityId: 'paris', notes: '  Louvre  ' }, newKey(), owner.cookie);
  assert.equal(response.status, 201);
  const day = await response.json();
  assert.match(day.id, /^[a-f0-9]{24}$/);
  assert.deepEqual([day.position, day.date, day.cityId, day.notes], [2, '2026-12-02', 'paris', 'Louvre']);
  assert.deepEqual(day.activities, []);
  assert.deepEqual(await storedDayIds(trip.id), [first, day.id]);
  assert.equal((await stored(trip.id)).revision, 1);
  assert.equal(await dayRecordCount({ itineraryId: objectId(trip.id) }), 1);
  const plain = await (await addDay(trip.id, { cityId: 'cairo', notes: '' }, newKey(), owner.cookie)).json();
  assert.equal('notes' in plain, false);
  assert.equal('notes' in (await stored(trip.id)).days[2], false);
});

test('ITN-05: invalid new days return 400 and change nothing', async () => {
  const trip = await createItinerary(owner, 'Add invalid');
  const bodies = [{}, { cityId: '' }, { cityId: 5 }, { cityId: null }, { cityId: 'cairo', notes: null }, { cityId: 'cairo', notes: 'x'.repeat(1001) }, { cityId: 'cairo', extra: true }];
  for (const body of bodies) assert.equal((await addDay(trip.id, body, newKey(), owner.cookie)).status, 400);
  const unknown = await addDay(trip.id, { cityId: 'atlantis' }, newKey(), owner.cookie);
  assert.equal(unknown.status, 400);
  assert.deepEqual((await unknown.json()).fieldErrors.map(error => error.field), ['cityId']);
  assert.equal((await send('PATCH', `/${trip.id}`, { countryCodes: ['EG'] }, owner.cookie)).status, 200);
  const outside = await addDay(trip.id, { cityId: 'paris' }, newKey(), owner.cookie);
  assert.equal(outside.status, 400);
  assert.deepEqual((await outside.json()).fieldErrors.map(error => error.field), ['cityId']);
  assert.deepEqual(await storedDayIds(trip.id), []);
  assert.equal(await dayRecordCount({ itineraryId: objectId(trip.id) }), 0);
});

test('ITN-05: an itinerary holds at most 60 days', async () => {
  const trip = await createItinerary(owner, 'Add limit');
  await seedDays(trip.id, Array.from({ length: 59 }, () => 'cairo'));
  const sixtieth = await addDay(trip.id, { cityId: 'paris' }, newKey(), owner.cookie);
  assert.equal(sixtieth.status, 201);
  assert.equal((await sixtieth.json()).position, 60);
  const overflow = await addDay(trip.id, { cityId: 'paris' }, newKey(), owner.cookie);
  assert.equal(overflow.status, 409);
  assert.equal((await storedDayIds(trip.id)).length, 60);
  assert.equal(await dayRecordCount({ itineraryId: objectId(trip.id) }), 1);
});

test('ITN-05: repeating an add with the same key and input returns the same day without adding another', async () => {
  const trip = await createItinerary(owner, 'Add retry');
  const key = newKey();
  const first = await addDay(trip.id, { cityId: 'cairo', notes: 'Pyramids' }, key, owner.cookie);
  assert.equal(first.status, 201);
  const day = await first.json();
  const again = await addDay(trip.id, { cityId: 'cairo', notes: ' Pyramids ' }, key, owner.cookie);
  assert.equal(again.status, 201);
  assert.deepEqual(await again.json(), day);
  assert.deepEqual(await storedDayIds(trip.id), [day.id]);
  assert.equal((await stored(trip.id)).revision, 1);
  assert.equal(await dayRecordCount({ itineraryId: objectId(trip.id) }), 1);
  assert.equal((await send('PATCH', `/${trip.id}/days/${day.id}`, { notes: 'Giza' }, owner.cookie)).status, 200);
  const current = await (await addDay(trip.id, { cityId: 'cairo', notes: 'Pyramids' }, key, owner.cookie)).json();
  assert.equal(current.id, day.id);
  assert.equal(current.notes, 'Giza');
  assert.deepEqual(await storedDayIds(trip.id), [day.id]);
});

test('ITN-05: a retry still succeeds after the itinerary has become full', async () => {
  const trip = await createItinerary(owner, 'Add retry full');
  await seedDays(trip.id, Array.from({ length: 59 }, () => 'cairo'));
  const key = newKey();
  const added = await (await addDay(trip.id, { cityId: 'paris' }, key, owner.cookie)).json();
  assert.equal(added.position, 60);
  const again = await addDay(trip.id, { cityId: 'paris' }, key, owner.cookie);
  assert.equal(again.status, 201);
  assert.equal((await again.json()).id, added.id);
  assert.equal((await storedDayIds(trip.id)).length, 60);
});

test('ITN-05: reusing a key with different input or another itinerary answers 409 and adds nothing', async () => {
  const trip = await createItinerary(owner, 'Add conflict');
  const second = await createItinerary(owner, 'Add conflict other');
  const key = newKey();
  const day = await (await addDay(trip.id, { cityId: 'cairo' }, key, owner.cookie)).json();
  assert.equal((await addDay(trip.id, { cityId: 'paris' }, key, owner.cookie)).status, 409);
  assert.equal((await addDay(trip.id, { cityId: 'cairo', notes: 'new' }, key, owner.cookie)).status, 409);
  assert.equal((await addDay(second.id, { cityId: 'cairo' }, key, owner.cookie)).status, 409);
  assert.deepEqual(await storedDayIds(trip.id), [day.id]);
  assert.deepEqual(await storedDayIds(second.id), []);
});

test('ITN-05: the same key used by two different users is independent', async () => {
  const mine = await createItinerary(owner, 'Add shared key mine');
  const theirs = await createItinerary(other, 'Add shared key theirs');
  const key = newKey();
  const first = await addDay(mine.id, { cityId: 'cairo' }, key, owner.cookie);
  const second = await addDay(theirs.id, { cityId: 'cairo' }, key, other.cookie);
  assert.equal(first.status, 201);
  assert.equal(second.status, 201);
  assert.notEqual((await first.json()).id, (await second.json()).id);
});

test('ITN-05: a retry after the created day was deleted answers 410 and adds nothing', async () => {
  const trip = await createItinerary(owner, 'Add retry deleted');
  const key = newKey();
  const day = await (await addDay(trip.id, { cityId: 'cairo' }, key, owner.cookie)).json();
  assert.equal((await send('DELETE', `/${trip.id}/days/${day.id}`, confirmed, owner.cookie)).status, 200);
  const retry = await addDay(trip.id, { cityId: 'cairo' }, key, owner.cookie);
  assert.equal(retry.status, 410);
  assert.equal((await retry.json()).code, 'GONE');
  const changed = await addDay(trip.id, { cityId: 'paris' }, key, owner.cookie);
  assert.equal(changed.status, 409);
  assert.deepEqual(await storedDayIds(trip.id), []);
  assert.equal((await stored(trip.id)).revision, 2);
});

test('ITN-05: a retry after the parent itinerary was deleted answers 404', async () => {
  const trip = await createItinerary(owner, 'Add parent deleted');
  const key = newKey();
  assert.equal((await addDay(trip.id, { cityId: 'cairo' }, key, owner.cookie)).status, 201);
  assert.equal((await send('DELETE', `/${trip.id}`, confirmed, owner.cookie)).status, 204);
  const retry = await addDay(trip.id, { cityId: 'cairo' }, key, owner.cookie);
  assert.equal(retry.status, 404);
  assert.equal(await stored(trip.id), null);
});

test('ITN-05: adding to another user\'s itinerary answers the same 404 as a missing one', async () => {
  const trip = await createItinerary(owner, 'Add hidden');
  const otherUser = await addDay(trip.id, { cityId: 'cairo' }, newKey(), other.cookie);
  const missing = await addDay(new Types.ObjectId().toHexString(), { cityId: 'cairo' }, newKey(), owner.cookie);
  assert.equal(otherUser.status, 404);
  assert.equal(missing.status, 404);
  const [hidden, absent] = [await otherUser.json(), await missing.json()];
  assert.deepEqual([hidden.code, hidden.message], [absent.code, absent.message]);
  assert.deepEqual(await storedDayIds(trip.id), []);
  assert.equal((await stored(trip.id)).revision, 0);
  assert.equal(await dayRecordCount({ itineraryId: objectId(trip.id) }), 0);
});

test('ITN-05: an expired creation record is replaced in code instead of trusting TTL cleanup', async () => {
  const trip = await createItinerary(owner, 'Add expired key');
  const key = newKey();
  const old = await (await addDay(trip.id, { cityId: 'cairo' }, key, owner.cookie)).json();
  await dayRecords().updateOne({ idempotencyKey: key }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
  const fresh = await addDay(trip.id, { cityId: 'paris' }, key, owner.cookie);
  assert.equal(fresh.status, 201);
  const day = await fresh.json();
  assert.notEqual(day.id, old.id);
  assert.deepEqual(await storedDayIds(trip.id), [old.id, day.id]);
  const records = await dayRecords().find({ idempotencyKey: key }).toArray();
  assert.equal(records.length, 1);
  assert.equal(records[0].dayId.toHexString(), day.id);
  assert.ok(records[0].expiresAt.getTime() > Date.now());
});

test('ITN-05: two simultaneous adds with the same key create exactly one day', async () => {
  const trip = await createItinerary(owner, 'Add same key race');
  const key = newKey();
  const results = await Promise.all([
    addDay(trip.id, { cityId: 'cairo' }, key, owner.cookie),
    addDay(trip.id, { cityId: 'cairo' }, key, owner.cookie),
  ]);
  assert.deepEqual(results.map(result => result.status), [201, 201]);
  const [first, second] = await Promise.all(results.map(result => result.json()));
  assert.equal(first.id, second.id);
  assert.deepEqual(await storedDayIds(trip.id), [first.id]);
  assert.equal((await stored(trip.id)).revision, 1);
  assert.equal(await dayRecordCount({ idempotencyKey: key }), 1);
});

test('ITN-05: simultaneous adds with different keys never lose a day or a revision increment', async () => {
  const trip = await createItinerary(owner, 'Add different key race');
  const results = await Promise.all(
    ['cairo', 'paris', 'cairo', 'paris'].map(cityId => addDay(trip.id, { cityId }, newKey(), owner.cookie)),
  );
  const bodies = await Promise.all(results.map(result => result.json()));
  const statuses = results.map(result => result.status);
  assert.ok(statuses.every(status => status === 201 || status === 409), `unexpected statuses ${statuses}`);
  const created = bodies.filter((_, index) => statuses[index] === 201);
  const conflicts = bodies.filter((_, index) => statuses[index] === 409);
  assert.ok(created.length >= 1, 'at least one simultaneous add must succeed');
  assert.ok(conflicts.every(body => body.code === 'STATE_CONFLICT'));
  const storedIds = await storedDayIds(trip.id);
  assert.deepEqual([...storedIds].sort(), created.map(day => day.id).sort());
  assert.equal((await stored(trip.id)).revision, created.length);
  assert.equal(await dayRecordCount({ itineraryId: objectId(trip.id) }), created.length);
});