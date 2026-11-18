import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { before, after, test } from 'node:test';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { AccountsService } from '../dist/modules/accounts/accounts.service.js';
import { ActivitiesService } from '../dist/modules/itineraries/activities.service.js';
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
function call(method, path, body, cookie, key) {
  return fetch(`${base}/api${path}`, {
    method,
    headers: { ...headers, ...(cookie ? { Cookie: cookie } : {}), ...(key === undefined ? {} : { 'Idempotency-Key': key }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
async function createItinerary(user, title) {
  const response = await call('POST', '/itineraries', { title, countryCodes: ['EG', 'FR'], startDate: '2026-12-01' }, user.cookie, `trip-${randomUUID()}`);
  assert.equal(response.status, 201);
  return response.json();
}
const objectId = value => new Types.ObjectId(value);
const itineraries = () => connection.collection('itineraries');
const activityRecords = () => connection.collection('activities');
const childRecords = () => connection.collection('itineraryChildCreationRecords');
async function seedDays(itineraryId, cityIds) {
  const days = cityIds.map(cityId => ({ _id: new Types.ObjectId(), cityId }));
  await itineraries().updateOne({ _id: objectId(itineraryId) }, { $set: { days } });
  return days.map(day => day._id.toHexString());
}
const newKey = () => `activity-${randomUUID()}`;
const addActivity = (tripId, dayId, body, cookie, key = newKey()) => call('POST', `/itineraries/${tripId}/days/${dayId}/activities`, body, cookie, key);
const listActivities = (tripId, dayId, cookie, page) => call('GET', `/itineraries/${tripId}/days/${dayId}/activities${page === undefined ? '' : `?page=${page}`}`, undefined, cookie);
const confirmed = { confirmed: true };
const visit = { name: 'Visit', description: 'Morning visit' };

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
  await connection.models.Attraction.collection.insertMany([
    { _id: 'pyramids', name: 'Pyramids of Giza', cityId: 'cairo' },
    { _id: 'louvre', name: 'Louvre', cityId: 'paris' },
  ]);
  await connection.models.SupportedCurrency.collection.insertMany([
    { _id: 'USD', name: 'US Dollar', fractionDigits: 2 },
    { _id: 'EUR', name: 'Euro', fractionDigits: 2 },
    { _id: 'EGP', name: 'Egyptian Pound', fractionDigits: 2 },
  ]);
  owner = await signIn('Owner', 'owner@example.com');
  other = await signIn('Other', 'other@example.com');
  await app.get(AccountsService).seedAdministrator('admin@example.com', 'AdminPassword123');
  const login = await auth('login', { email: 'admin@example.com', password: 'AdminPassword123' });
  assert.equal(login.status, 200);
  admin = { cookie: cookies(login) };
});
after(async () => { if (app) await app.close(); if (database) await database.server.stop(); });

test('ITN-10: anonymous requests, administrators and bad Idempotency-Keys cannot add or list activities', async () => {
  const trip = await createItinerary(owner, 'Activity access');
  const [day] = await seedDays(trip.id, ['cairo']);
  assert.equal((await addActivity(trip.id, day, visit)).status, 401);
  assert.equal((await addActivity(trip.id, day, visit, admin.cookie)).status, 403);
  assert.equal((await call('POST', `/itineraries/${trip.id}/days/${day}/activities`, visit, owner.cookie)).status, 400);
  assert.equal((await addActivity(trip.id, day, visit, owner.cookie, '  ')).status, 400);
  assert.equal((await listActivities(trip.id, day)).status, 401);
  assert.equal((await listActivities(trip.id, day, admin.cookie)).status, 403);
  assert.equal(await activityRecords().countDocuments({ itineraryId: objectId(trip.id) }), 0);
});

test('ITN-10: the owner adds an activity with exact cost, time and an attraction in the day city', async () => {
  const trip = await createItinerary(owner, 'Activity add');
  const [day] = await seedDays(trip.id, ['cairo']);
  const response = await addActivity(trip.id, day, { name: '  Pyramids  ', description: ' Camel ride ', time: '09:30', cost: { amount: '100.050', currency: 'EGP' }, attractionId: 'pyramids' }, owner.cookie);
  assert.equal(response.status, 201);
  const activity = await response.json();
  assert.match(activity.id, /^[a-f0-9]{24}$/);
  assert.deepEqual({ ...activity, id: undefined }, {
    id: undefined, itineraryId: trip.id, dayId: day, name: 'Pyramids', description: 'Camel ride', time: '09:30',
    cost: { amount: '100.050', currency: 'EGP' }, attractionId: 'pyramids', images: [],
  });
  const plain = await (await addActivity(trip.id, day, { ...visit, time: null, cost: null, attractionId: null }, owner.cookie)).json();
  assert.deepEqual([plain.time, plain.cost, plain.attractionId], [null, null, null]);
  const opened = await (await call('GET', `/itineraries/${trip.id}`, undefined, owner.cookie)).json();
  assert.deepEqual(opened.days[0].activities, [activity.id, plain.id]);
  const stored = await activityRecords().findOne({ _id: objectId(activity.id) });
  assert.equal(stored.cost.amount.toString(), '100.050');
  assert.equal('time' in (await activityRecords().findOne({ _id: objectId(plain.id) })), false);
});

test('ITN-10: invalid activities return 400 and store nothing', async () => {
  const trip = await createItinerary(owner, 'Activity invalid');
  const [day] = await seedDays(trip.id, ['cairo']);
  const bodies = [
    {}, { name: 'x' }, { description: 'x' }, { name: ' ', description: 'x' }, { name: 'x', description: '' },
    { ...visit, time: '24:00' }, { ...visit, time: '9:30' }, { ...visit, cost: { amount: '-1', currency: 'EGP' } },
    { ...visit, cost: { amount: '1e3', currency: 'EGP' } }, { ...visit, cost: { amount: '01.5', currency: 'EGP' } },
    { ...visit, cost: { amount: 5, currency: 'EGP' } }, { ...visit, cost: { amount: '1', currency: 'egp' } },
    { ...visit, cost: { amount: '1'.repeat(35), currency: 'EGP' } }, { ...visit, cost: { amount: '1', currency: 'EGP', extra: 1 } },
    { ...visit, cost: 'free' }, { ...visit, extra: true },
  ];
  for (const body of bodies) assert.equal((await addActivity(trip.id, day, body, owner.cookie)).status, 400, JSON.stringify(body));
  const unsupported = await addActivity(trip.id, day, { ...visit, cost: { amount: '1', currency: 'XYZ' } }, owner.cookie);
  assert.equal(unsupported.status, 400);
  assert.deepEqual((await unsupported.json()).fieldErrors.map(error => error.field), ['cost.currency']);
  const unknown = await addActivity(trip.id, day, { ...visit, attractionId: 'atlantis' }, owner.cookie);
  assert.deepEqual([unknown.status, (await unknown.json()).fieldErrors.map(error => error.field)], [400, ['attractionId']]);
  const elsewhere = await addActivity(trip.id, day, { ...visit, attractionId: 'louvre' }, owner.cookie);
  assert.equal(elsewhere.status, 400);
  assert.deepEqual((await elsewhere.json()).fieldErrors.map(error => error.code), ['attractionCity']);
  assert.equal(await activityRecords().countDocuments({ itineraryId: objectId(trip.id) }), 0);
  assert.equal((await itineraries().findOne({ _id: objectId(trip.id) })).revision, 0);
});

test('ITN-10: repeating an add with the same key returns the same activity; changed input 409; deleted 410', async () => {
  const trip = await createItinerary(owner, 'Activity retry');
  const [day, second] = await seedDays(trip.id, ['cairo', 'cairo']);
  const key = newKey();
  const first = await (await addActivity(trip.id, day, visit, owner.cookie, key)).json();
  const again = await addActivity(trip.id, day, { name: ' Visit ', description: 'Morning visit ' }, owner.cookie, key);
  assert.equal(again.status, 201);
  assert.deepEqual(await again.json(), first);
  assert.equal((await addActivity(trip.id, day, { ...visit, time: '10:00' }, owner.cookie, key)).status, 409);
  assert.equal((await addActivity(trip.id, second, visit, owner.cookie, key)).status, 409);
  assert.equal(await activityRecords().countDocuments({ itineraryId: objectId(trip.id) }), 1);
  assert.equal(await childRecords().countDocuments({ itineraryId: objectId(trip.id), kind: 'Activity' }), 1);
  assert.equal((await call('DELETE', `/activities/${first.id}`, confirmed, owner.cookie)).status, 204);
  const gone = await addActivity(trip.id, day, visit, owner.cookie, key);
  assert.deepEqual([gone.status, (await gone.json()).code], [410, 'GONE']);
  const theirs = await createItinerary(other, 'Activity retry theirs');
  const [theirDay] = await seedDays(theirs.id, ['cairo']);
  assert.equal((await addActivity(theirs.id, theirDay, visit, other.cookie, key)).status, 201);
});

test('ITN-10: another user\'s itinerary, day or activity answers the same 404 as a missing one', async () => {
  const trip = await createItinerary(owner, 'Activity hidden');
  const [day] = await seedDays(trip.id, ['cairo']);
  const activity = await (await addActivity(trip.id, day, visit, owner.cookie)).json();
  const missing = new Types.ObjectId().toHexString();
  const responses = {
    addOther: await addActivity(trip.id, day, visit, other.cookie),
    addMissing: await addActivity(missing, day, visit, owner.cookie),
    addMissingDay: await addActivity(trip.id, missing, visit, owner.cookie),
    listOther: await listActivities(trip.id, day, other.cookie),
    patchOther: await call('PATCH', `/activities/${activity.id}`, { name: 'Taken' }, other.cookie),
    patchMissing: await call('PATCH', `/activities/${missing}`, { name: 'Taken' }, owner.cookie),
    deleteOther: await call('DELETE', `/activities/${activity.id}`, confirmed, other.cookie),
    deleteMissing: await call('DELETE', `/activities/${missing}`, confirmed, owner.cookie),
  };
  for (const [name, response] of Object.entries(responses)) assert.equal(response.status, 404, name);
  const bodies = Object.fromEntries(await Promise.all(Object.entries(responses).map(async ([name, response]) => [name, (await response.json()).message])));
  assert.equal(bodies.addOther, bodies.addMissing);
  assert.equal(bodies.patchOther, bodies.patchMissing);
  assert.equal(bodies.deleteOther, bodies.deleteMissing);
  const stored = await activityRecords().findOne({ _id: objectId(activity.id) });
  assert.equal(stored.name, 'Visit');
  assert.equal(await activityRecords().countDocuments({ itineraryId: objectId(trip.id) }), 1);
});

test('ITN-10: editing an activity keeps omitted fields, and explicit null clears time, cost and attraction', async () => {
  const trip = await createItinerary(owner, 'Activity edit');
  const [day] = await seedDays(trip.id, ['cairo']);
  const activity = await (await addActivity(trip.id, day, { ...visit, time: '08:00', cost: { amount: '5', currency: 'USD' }, attractionId: 'pyramids' }, owner.cookie)).json();
  const renamed = await call('PATCH', `/activities/${activity.id}`, { name: ' Sunrise ', cost: { amount: '7.25', currency: 'EUR' } }, owner.cookie);
  assert.equal(renamed.status, 200);
  assert.deepEqual(await renamed.json(), { ...activity, name: 'Sunrise', cost: { amount: '7.25', currency: 'EUR' } });
  const cleared = await (await call('PATCH', `/activities/${activity.id}`, { time: null, cost: null, attractionId: null }, owner.cookie)).json();
  assert.deepEqual([cleared.name, cleared.description, cleared.time, cleared.cost, cleared.attractionId], ['Sunrise', 'Morning visit', null, null, null]);
  const stored = await activityRecords().findOne({ _id: objectId(activity.id) });
  assert.deepEqual(['time', 'cost', 'attractionId'].map(field => field in stored), [false, false, false]);
  for (const body of [{}, { name: '' }, { description: null }, { time: '25:00' }, { cost: { amount: '-2', currency: 'EUR' } }, { extra: 1 }]) {
    assert.equal((await call('PATCH', `/activities/${activity.id}`, body, owner.cookie)).status, 400, JSON.stringify(body));
  }
  assert.equal((await call('PATCH', `/activities/${activity.id}`, { attractionId: 'louvre' }, owner.cookie)).status, 400);
  assert.equal((await call('PATCH', `/activities/${activity.id}`, { cost: { amount: '1', currency: 'XYZ' } }, owner.cookie)).status, 400);
  assert.equal((await activityRecords().findOne({ _id: objectId(activity.id) })).name, 'Sunrise');
});

test('ITN-10: direct service activity deletion requires explicit confirmation', async () => {
  const trip = await createItinerary(owner, 'Activity service confirmation');
  const [day] = await seedDays(trip.id, ['cairo']);
  const activity = await (await addActivity(trip.id, day, visit, owner.cookie)).json();
  const actor = { id: owner.id, name: 'Owner', role: 'RegisteredUser', status: 'Active', mustChangePassword: false };
  const service = app.get(ActivitiesService);
  const revision = (await itineraries().findOne({ _id: objectId(trip.id) })).revision;
  for (const confirmation of [undefined, { confirmed: false }]) {
    await assert.rejects(service.remove(actor, activity.id, confirmation), error => error?.getStatus?.() === 400);
    assert.ok(await activityRecords().findOne({ _id: objectId(activity.id) }), 'the activity must still exist');
    assert.equal((await itineraries().findOne({ _id: objectId(trip.id) })).revision, revision, 'the parent must be untouched');
  }
  await service.remove(actor, activity.id, { confirmed: true });
  assert.equal(await activityRecords().findOne({ _id: objectId(activity.id) }), null);
});

test('ITN-10: deleting an activity needs confirmation and removes it from the day and its list', async () => {
  const trip = await createItinerary(owner, 'Activity delete');
  const [day] = await seedDays(trip.id, ['cairo']);
  const keep = await (await addActivity(trip.id, day, visit, owner.cookie)).json();
  const drop = await (await addActivity(trip.id, day, { ...visit, name: 'Drop' }, owner.cookie)).json();
  assert.equal((await call('DELETE', `/activities/${drop.id}`, undefined, owner.cookie)).status, 400);
  assert.equal((await call('DELETE', `/activities/${drop.id}`, { confirmed: false }, owner.cookie)).status, 400);
  assert.equal((await call('DELETE', `/activities/${drop.id}`, confirmed, owner.cookie)).status, 204);
  assert.equal((await call('DELETE', `/activities/${drop.id}`, confirmed, owner.cookie)).status, 404);
  const page = await (await listActivities(trip.id, day, owner.cookie)).json();
  assert.deepEqual(page.items.map(item => item.id), [keep.id]);
  const opened = await (await call('GET', `/itineraries/${trip.id}`, undefined, owner.cookie)).json();
  assert.deepEqual(opened.days[0].activities, [keep.id]);
});

test('ITN-10/GEN-05: activities list ten per page, oldest first, with the full total', async () => {
  const trip = await createItinerary(owner, 'Activity pages');
  const [day, otherDay] = await seedDays(trip.id, ['cairo', 'cairo']);
  const ids = [];
  for (let index = 0; index < 12; index += 1) ids.push((await (await addActivity(trip.id, day, { ...visit, name: `A${index}` }, owner.cookie)).json()).id);
  await addActivity(trip.id, otherDay, visit, owner.cookie);
  const first = await (await listActivities(trip.id, day, owner.cookie)).json();
  const second = await (await listActivities(trip.id, day, owner.cookie, 2)).json();
  assert.deepEqual([first.page, first.pageSize, first.total, second.page, second.total], [1, 10, 12, 2, 12]);
  assert.deepEqual([...first.items, ...second.items].map(item => item.id), ids);
  assert.equal((await listActivities(trip.id, day, owner.cookie, 0)).status, 400);
  assert.equal((await call('GET', `/itineraries/${trip.id}/days/${day}/activities?page=1&size=50`, undefined, owner.cookie)).status, 400);
});

test('ITN-10: a day cannot move to another city while one of its activities names an attraction there', async () => {
  const trip = await createItinerary(owner, 'Activity city');
  const [day, free] = await seedDays(trip.id, ['cairo', 'cairo']);
  const activity = await (await addActivity(trip.id, day, { ...visit, attractionId: 'pyramids' }, owner.cookie)).json();
  await addActivity(trip.id, free, visit, owner.cookie);
  const blocked = await call('PATCH', `/itineraries/${trip.id}/days/${day}`, { cityId: 'paris' }, owner.cookie);
  assert.deepEqual([blocked.status, (await blocked.json()).code], [409, 'STATE_CONFLICT']);
  assert.equal((await call('PATCH', `/itineraries/${trip.id}/days/${free}`, { cityId: 'paris' }, owner.cookie)).status, 200);
  assert.equal((await call('PATCH', `/activities/${activity.id}`, { attractionId: null }, owner.cookie)).status, 200);
  assert.equal((await call('PATCH', `/itineraries/${trip.id}/days/${day}`, { cityId: 'paris' }, owner.cookie)).status, 200);
});

test('ITN-10/ITN-07: an activity added while its day is deleted never survives as an orphan', async () => {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const trip = await createItinerary(owner, `Activity race ${attempt}`);
    const [day, kept] = await seedDays(trip.id, ['cairo', 'cairo']);
    const [added, deleted] = await Promise.all([
      addActivity(trip.id, day, visit, owner.cookie),
      call('DELETE', `/itineraries/${trip.id}/days/${day}`, confirmed, owner.cookie),
    ]);
    assert.ok([201, 404, 409].includes(added.status), `add answered ${added.status}`);
    assert.ok([200, 409].includes(deleted.status), `delete answered ${deleted.status}`);
    const days = (await itineraries().findOne({ _id: objectId(trip.id) })).days.map(item => item._id.toHexString());
    const orphans = await activityRecords().countDocuments({ itineraryId: objectId(trip.id), dayId: objectId(day) });
    if (days.includes(day)) assert.equal(orphans, added.status === 201 ? 1 : 0);
    else assert.equal(orphans, 0);
    assert.ok(days.includes(kept));
  }
});

test('ITN-01: deleting an itinerary removes its activities and keeps the creation records for retries', async () => {
  const trip = await createItinerary(owner, 'Activity parent delete');
  const [day] = await seedDays(trip.id, ['cairo']);
  const key = newKey();
  await addActivity(trip.id, day, visit, owner.cookie, key);
  assert.equal((await call('DELETE', `/itineraries/${trip.id}`, confirmed, owner.cookie)).status, 204);
  assert.equal(await activityRecords().countDocuments({ itineraryId: objectId(trip.id) }), 0);
  assert.equal((await addActivity(trip.id, day, visit, owner.cookie, key)).status, 404);
});
