import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { before, after, test } from 'node:test';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { AccountsService } from '../dist/modules/accounts/accounts.service.js';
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