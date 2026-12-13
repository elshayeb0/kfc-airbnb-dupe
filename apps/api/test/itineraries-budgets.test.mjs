import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { before, after, test } from 'node:test';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { AccountsService } from '../dist/modules/accounts/accounts.service.js';
import { BudgetsService, TransportCostsService } from '../dist/modules/itineraries/expenses.service.js';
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
const decimal = value => Types.Decimal128.fromString(value);
const itineraries = () => connection.collection('itineraries');
async function seedDays(itineraryId, cityIds) {
  const days = cityIds.map(cityId => ({ _id: new Types.ObjectId(), cityId }));
  await itineraries().updateOne({ _id: objectId(itineraryId) }, { $set: { days } });
  return days.map(day => day._id.toHexString());
}
const newKey = () => `expense-${randomUUID()}`;
const confirmed = { confirmed: true };
const addBudget = (tripId, dayId, body, cookie, key = newKey()) => call('POST', `/itineraries/${tripId}/days/${dayId}/budgets`, body, cookie, key);
const addTransport = (tripId, body, cookie, key = newKey()) => call('POST', `/itineraries/${tripId}/transport-costs`, body, cookie, key);
const addActivity = (tripId, dayId, body, cookie) => call('POST', `/itineraries/${tripId}/days/${dayId}/activities`, body, cookie, newKey());
const summaryOf = (tripId, cookie) => call('GET', `/itineraries/${tripId}/budget-summary`, undefined, cookie);
const food = { category: 'Food', amount: '10.10', currency: 'EUR' };
const train = (dayId) => ({ dayId, mode: 'Train', fromCityId: 'cairo', toCityId: 'paris', amount: '25', currency: 'USD' });
const snapshots = () => connection.collection('exchangeRateSnapshots');
function snapshot(cacheDay, rates, fetchedAt) {
  return {
    _id: new Types.ObjectId(), baseCurrency: 'USD', cacheDay, rateDate: new Date(`${cacheDay}T00:00:00Z`), fetchedAt, provider: 'FXRatesAPI', createdAt: fetchedAt,
    rates: Object.fromEntries(Object.entries(rates).map(([code, rate]) => [code, decimal(rate)])),
  };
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
  await connection.models.SupportedCurrency.collection.insertMany([
    { _id: 'USD', name: 'US Dollar', fractionDigits: 2 },
    { _id: 'EUR', name: 'Euro', fractionDigits: 2 },
    { _id: 'EGP', name: 'Egyptian Pound', fractionDigits: 2 },
  ]);
  owner = await signIn('Owner', 'owner@example.com');
  await connection.collection('users').updateOne({ _id: objectId(owner.id) }, { $set: { preferredCurrency: 'USD' } });
  other = await signIn('Other', 'other@example.com');
  await app.get(AccountsService).seedAdministrator('admin@example.com', 'AdminPassword123');
  const login = await auth('login', { email: 'admin@example.com', password: 'AdminPassword123' });
  assert.equal(login.status, 200);
  admin = { cookie: cookies(login) };
});
after(async () => { if (app) await app.close(); if (database) await database.server.stop(); });

test('ITN-14/ITN-18: without a complete stored rate snapshot the summary fails visibly with 503', async () => {
  const trip = await createItinerary(owner, 'No rates');
  await snapshots().insertOne(snapshot('2026-10-01', { USD: '1', EUR: '0.5' }, new Date('2026-10-01T01:00:00Z')));
  const response = await summaryOf(trip.id, owner.cookie);
  assert.deepEqual([response.status, (await response.json()).code], [503, 'FX_RATES_UNAVAILABLE']);
  await snapshots().deleteMany({});
});

test('ITN-14: anonymous requests, administrators and other users cannot reach budgets, transport or the summary', async () => {
  const trip = await createItinerary(owner, 'Expense access');
  const [day] = await seedDays(trip.id, ['cairo']);
  assert.equal((await addBudget(trip.id, day, food)).status, 401);
  assert.equal((await addBudget(trip.id, day, food, admin.cookie)).status, 403);
  assert.equal((await addTransport(trip.id, train(day), admin.cookie)).status, 403);
  assert.equal((await summaryOf(trip.id, admin.cookie)).status, 403);
  assert.equal((await call('POST', `/itineraries/${trip.id}/days/${day}/budgets`, food, owner.cookie)).status, 400);
  const budget = await (await addBudget(trip.id, day, food, owner.cookie)).json();
  const transport = await (await addTransport(trip.id, train(day), owner.cookie)).json();
  const missing = new Types.ObjectId().toHexString();
  const hidden = {
    addBudget: await addBudget(trip.id, day, food, other.cookie), addBudgetMissing: await addBudget(missing, day, food, owner.cookie),
    listBudgets: await call('GET', `/itineraries/${trip.id}/days/${day}/budgets`, undefined, other.cookie),
    addTransport: await addTransport(trip.id, train(day), other.cookie), listTransport: await call('GET', `/itineraries/${trip.id}/transport-costs`, undefined, other.cookie),
    summary: await summaryOf(trip.id, other.cookie),
    patchBudget: await call('PATCH', `/budgets/${budget.id}`, { amount: '1' }, other.cookie), patchBudgetMissing: await call('PATCH', `/budgets/${missing}`, { amount: '1' }, owner.cookie),
    deleteBudget: await call('DELETE', `/budgets/${budget.id}`, confirmed, other.cookie),
    patchTransport: await call('PATCH', `/transport-costs/${transport.id}`, { amount: '1' }, other.cookie), patchTransportMissing: await call('PATCH', `/transport-costs/${missing}`, { amount: '1' }, owner.cookie),
    deleteTransport: await call('DELETE', `/transport-costs/${transport.id}`, confirmed, other.cookie),
  };
  for (const [name, response] of Object.entries(hidden)) assert.equal(response.status, 404, name);
  const message = async name => (await hidden[name].json()).message;
  assert.equal(await message('addBudget'), await message('addBudgetMissing'));
  assert.equal(await message('patchBudget'), await message('patchBudgetMissing'));
  assert.equal(await message('patchTransport'), await message('patchTransportMissing'));
  assert.equal((await connection.collection('budgetEntries').findOne({ _id: objectId(budget.id) })).amount.toString(), '10.10');
});

test('ITN-14: the owner adds budget entries with exact original amounts; invalid entries return 400', async () => {
  const trip = await createItinerary(owner, 'Budget add');
  const [day] = await seedDays(trip.id, ['cairo']);
  const response = await addBudget(trip.id, day, { ...food, description: '  Dinner  ' }, owner.cookie);
  assert.equal(response.status, 201);
  const entry = await response.json();
  assert.deepEqual({ ...entry, id: undefined }, { id: undefined, itineraryId: trip.id, dayId: day, category: 'Food', amount: '10.10', currency: 'EUR', description: 'Dinner' });
  const bare = await (await addBudget(trip.id, day, { category: 'Accommodation', amount: '0', currency: 'EGP', description: '' }, owner.cookie)).json();
  assert.equal('description' in bare, false);
  for (const body of [{}, { ...food, amount: '-1' }, { ...food, amount: '1e2' }, { ...food, amount: 10 }, { ...food, category: 'IntercityTransport' }, { ...food, currency: 'eur' }, { ...food, extra: 1 }, { ...food, description: 'x'.repeat(1001) }, { ...food, description: null }]) {
    assert.equal((await addBudget(trip.id, day, body, owner.cookie)).status, 400, JSON.stringify(body));
  }
  const unsupported = await addBudget(trip.id, day, { ...food, currency: 'XYZ' }, owner.cookie);
  assert.deepEqual([unsupported.status, (await unsupported.json()).fieldErrors.map(error => error.field)], [400, ['currency']]);
  assert.equal((await addBudget(trip.id, new Types.ObjectId().toHexString(), food, owner.cookie)).status, 404);
  assert.equal(await connection.collection('budgetEntries').countDocuments({ itineraryId: objectId(trip.id) }), 2);
});

test('ITN-14: budget retries return the same entry; changed input 409; deleted 410; edits and deletes need the owner', async () => {
  const trip = await createItinerary(owner, 'Budget retry');
  const [day] = await seedDays(trip.id, ['cairo']);
  const key = newKey();
  const entry = await (await addBudget(trip.id, day, food, owner.cookie, key)).json();
  assert.deepEqual(await (await addBudget(trip.id, day, food, owner.cookie, key)).json(), entry);
  assert.equal((await addBudget(trip.id, day, { ...food, amount: '10.1' }, owner.cookie, key)).status, 409);
  const edited = await call('PATCH', `/budgets/${entry.id}`, { amount: '12.00', description: 'Lunch' }, owner.cookie);
  assert.deepEqual(await edited.json(), { ...entry, amount: '12.00', description: 'Lunch' });
  const cleared = await (await call('PATCH', `/budgets/${entry.id}`, { description: '' }, owner.cookie)).json();
  assert.equal('description' in cleared, false);
  for (const body of [{}, { amount: '-0.01' }, { category: 'Other' }, { currency: 'XYZ' }]) assert.equal((await call('PATCH', `/budgets/${entry.id}`, body, owner.cookie)).status, 400, JSON.stringify(body));
  assert.equal((await call('DELETE', `/budgets/${entry.id}`, undefined, owner.cookie)).status, 400);
  assert.equal((await call('DELETE', `/budgets/${entry.id}`, confirmed, owner.cookie)).status, 204);
  assert.equal((await addBudget(trip.id, day, food, owner.cookie, key)).status, 410);
  assert.equal((await call('DELETE', `/budgets/${entry.id}`, confirmed, owner.cookie)).status, 404);
});

test('ITN-16: the owner adds, edits and deletes transport costs on a day of the same itinerary with valid cities', async () => {
  const trip = await createItinerary(owner, 'Transport');
  const [first, second] = await seedDays(trip.id, ['cairo', 'paris']);
  const otherTrip = await createItinerary(owner, 'Transport other');
  const [foreignDay] = await seedDays(otherTrip.id, ['cairo']);
  const created = await addTransport(trip.id, { ...train(first.toUpperCase()), mode: ' Train ' }, owner.cookie);
  assert.equal(created.status, 201);
  const cost = await created.json();
  assert.deepEqual({ ...cost, id: undefined }, { id: undefined, itineraryId: trip.id, dayId: first, mode: 'Train', fromCityId: 'cairo', toCityId: 'paris', amount: '25', currency: 'USD' });
  const foreign = await addTransport(trip.id, train(foreignDay), owner.cookie);
  assert.deepEqual([foreign.status, (await foreign.json()).fieldErrors.map(error => error.field)], [400, ['dayId']]);
  const cities = await addTransport(trip.id, { ...train(first), fromCityId: 'atlantis', toCityId: 'lemuria' }, owner.cookie);
  assert.deepEqual([cities.status, (await cities.json()).fieldErrors.map(error => error.field)], [400, ['fromCityId', 'toCityId']]);
  for (const body of [{}, { ...train(first), mode: '' }, { ...train(first), amount: '-3' }, { ...train(first), dayId: 'nope' }, { ...train(first), extra: 1 }]) {
    assert.equal((await addTransport(trip.id, body, owner.cookie)).status, 400, JSON.stringify(body));
  }
  const moved = await call('PATCH', `/transport-costs/${cost.id}`, { dayId: second, amount: '30.5' }, owner.cookie);
  assert.deepEqual(await moved.json(), { ...cost, dayId: second, amount: '30.5' });
  assert.equal((await call('PATCH', `/transport-costs/${cost.id}`, { dayId: foreignDay }, owner.cookie)).status, 400);
  assert.equal((await call('PATCH', `/transport-costs/${cost.id}`, { toCityId: 'atlantis' }, owner.cookie)).status, 400);
  const listed = await (await call('GET', `/itineraries/${trip.id}/transport-costs`, undefined, owner.cookie)).json();
  assert.deepEqual([listed.total, listed.items.map(item => item.id)], [1, [cost.id]]);
  assert.equal((await call('DELETE', `/transport-costs/${cost.id}`, confirmed, owner.cookie)).status, 204);
  assert.equal((await call('GET', `/itineraries/${trip.id}/transport-costs`, undefined, owner.cookie).then(response => response.json())).total, 0);
});

test('ITN-14/ITN-16: direct service budget and transport deletion requires explicit confirmation', async () => {
  const trip = await createItinerary(owner, 'Expense service confirmation');
  const [day] = await seedDays(trip.id, ['cairo']);
  const budget = await (await addBudget(trip.id, day, food, owner.cookie)).json();
  const transport = await (await addTransport(trip.id, train(day), owner.cookie)).json();
  const actor = { id: owner.id, name: 'Owner', role: 'RegisteredUser', status: 'Active', mustChangePassword: false };
  const cases = [
    [app.get(BudgetsService), budget.id, 'budgetEntries'],
    [app.get(TransportCostsService), transport.id, 'transportCosts'],
  ];
  for (const [service, id, collection] of cases) {
    for (const confirmation of [undefined, { confirmed: false }]) {
      await assert.rejects(service.remove(actor, id, confirmation), error => error?.getStatus?.() === 400, collection);
      assert.ok(await connection.collection(collection).findOne({ _id: objectId(id) }), `${collection} entry must still exist`);
    }
    await service.remove(actor, id, { confirmed: true });
    assert.equal(await connection.collection(collection).findOne({ _id: objectId(id) }), null);
  }
});

test('ITN-09/ITN-14: the summary converts each entry half-up, counts activities and transport once, and groups consecutive cities', async () => {
  await snapshots().insertOne(snapshot('2026-11-01', { USD: '1', EUR: '0.5', EGP: '50' }, new Date('2026-11-01T01:00:00Z')));
  const trip = await createItinerary(owner, 'Summary');
  const [d1, d2, d3] = await seedDays(trip.id, ['cairo', 'cairo', 'paris']);
  await addBudget(trip.id, d1, food, owner.cookie);
  await addActivity(trip.id, d2, { name: 'Museum', description: 'Entry', cost: { amount: '100', currency: 'EGP' } }, owner.cookie);
  await addActivity(trip.id, d2, { name: 'Walk', description: 'Free' }, owner.cookie);
  await addTransport(trip.id, train(d3), owner.cookie);
  await addBudget(trip.id, d3, { category: 'Accommodation', amount: '0.005', currency: 'USD' }, owner.cookie);
  await addBudget(trip.id, d3, { category: 'Accommodation', amount: '0.005', currency: 'USD' }, owner.cookie);
  const response = await summaryOf(trip.id, owner.cookie);
  assert.equal(response.status, 200);
  const summary = await response.json();
  assert.deepEqual([summary.currency, summary.rateDate, summary.usingCachedRates], ['USD', '2026-11-01T00:00:00.000Z', true]);
  assert.deepEqual(summary.categories, [
    { category: 'Food', amount: '20.20' }, { category: 'Accommodation', amount: '0.02' }, { category: 'LocalTransport', amount: '0.00' },
    { category: 'Activities', amount: '2.00' }, { category: 'IntercityTransport', amount: '25.00' },
  ]);
  assert.equal(summary.total, '47.22');
  assert.deepEqual(summary.days.map(day => [day.dayId, day.date, day.total]), [[d1, '2026-12-01', '20.20'], [d2, '2026-12-02', '2.00'], [d3, '2026-12-03', '25.02']]);
  assert.deepEqual(summary.cityGroups, [
    { firstDayId: d1, lastDayId: d2, cityId: 'cairo', dayCount: 2, checkInDate: '2026-12-01', checkOutDate: '2026-12-03', total: '22.20' },
    { firstDayId: d3, lastDayId: d3, cityId: 'paris', dayCount: 1, checkInDate: '2026-12-03', checkOutDate: '2026-12-04', total: '25.02' },
  ]);
  await connection.collection('users').updateOne({ _id: objectId(owner.id) }, { $set: { preferredCurrency: 'EGP' } });
  const inPounds = await (await summaryOf(trip.id, owner.cookie)).json();
  // 10.10 EUR = 1010.00, 100 EGP, 25 USD = 1250.00 and 2 x 0.005 USD = 2 x 0.25 EGP.
  assert.deepEqual([inPounds.currency, inPounds.total], ['EGP', '2360.50']);
  await connection.collection('users').updateOne({ _id: objectId(owner.id) }, { $set: { preferredCurrency: 'USD' } });
});

test('ITN-14/GEN-05: every entry counts in the summary however the lists are paged', async () => {
  const trip = await createItinerary(owner, 'Summary paging');
  const [day] = await seedDays(trip.id, ['cairo']);
  for (let index = 0; index < 12; index += 1) await addBudget(trip.id, day, { category: 'Food', amount: '1', currency: 'USD' }, owner.cookie);
  const page = await (await call('GET', `/itineraries/${trip.id}/days/${day}/budgets`, undefined, owner.cookie)).json();
  assert.deepEqual([page.items.length, page.total, page.pageSize], [10, 12, 10]);
  assert.equal((await (await call('GET', `/itineraries/${trip.id}/days/${day}/budgets?page=2`, undefined, owner.cookie)).json()).items.length, 2);
  assert.equal((await (await summaryOf(trip.id, owner.cookie)).json()).total, '12.00');
});

test('ITN-07/ITN-14: deleting an entry, activity, transport cost or day changes the totals at once', async () => {
  const trip = await createItinerary(owner, 'Summary recalc');
  const [d1, d2] = await seedDays(trip.id, ['cairo', 'paris']);
  const budget = await (await addBudget(trip.id, d1, { category: 'Food', amount: '5', currency: 'USD' }, owner.cookie)).json();
  const activity = await (await addActivity(trip.id, d1, { name: 'Tour', description: 'Guided', cost: { amount: '7', currency: 'USD' } }, owner.cookie)).json();
  const transport = await (await addTransport(trip.id, train(d1), owner.cookie)).json();
  await addBudget(trip.id, d2, { category: 'Food', amount: '3', currency: 'USD' }, owner.cookie);
  const total = async () => (await (await summaryOf(trip.id, owner.cookie)).json()).total;
  assert.equal(await total(), '40.00');
  await call('DELETE', `/budgets/${budget.id}`, confirmed, owner.cookie);
  assert.equal(await total(), '35.00');
  await call('PATCH', `/activities/${activity.id}`, { cost: null }, owner.cookie);
  assert.equal(await total(), '28.00');
  await call('DELETE', `/transport-costs/${transport.id}`, confirmed, owner.cookie);
  assert.equal(await total(), '3.00');
  await call('DELETE', `/itineraries/${trip.id}/days/${d2}`, confirmed, owner.cookie);
  const after = await (await summaryOf(trip.id, owner.cookie)).json();
  assert.deepEqual([after.total, after.days.length, after.cityGroups.length], ['0.00', 1, 1]);
});

test('ITN-18: a newer incomplete snapshot is never mixed in, and a snapshot for today is not reported as cached', async () => {
  const trip = await createItinerary(owner, 'Summary snapshots');
  const [day] = await seedDays(trip.id, ['paris']);
  await addBudget(trip.id, day, { category: 'Food', amount: '10', currency: 'EUR' }, owner.cookie);
  await snapshots().insertOne(snapshot('2026-11-10', { USD: '1', EUR: '2' }, new Date('2026-11-10T01:00:00Z')));
  const partial = await (await summaryOf(trip.id, owner.cookie)).json();
  assert.deepEqual([partial.total, partial.rateDate], ['20.00', '2026-11-01T00:00:00.000Z']);
  const today = new Date().toISOString().slice(0, 10);
  await snapshots().insertOne(snapshot(today, { USD: '1', EUR: '4', EGP: '50' }, new Date()));
  const fresh = await (await summaryOf(trip.id, owner.cookie)).json();
  assert.deepEqual([fresh.total, fresh.usingCachedRates], ['2.50', false]);
});

test('ITN-14/ITN-16: a budget or transport cost added while its day is deleted never survives as an orphan', async () => {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const trip = await createItinerary(owner, `Expense race ${attempt}`);
    const [day, kept] = await seedDays(trip.id, ['cairo', 'cairo']);
    await Promise.all([
      addBudget(trip.id, day, food, owner.cookie),
      addTransport(trip.id, train(day), owner.cookie),
      call('DELETE', `/itineraries/${trip.id}/days/${day}`, confirmed, owner.cookie),
    ]);
    const days = (await itineraries().findOne({ _id: objectId(trip.id) })).days.map(item => item._id.toHexString());
    assert.ok(days.includes(kept));
    if (!days.includes(day)) {
      assert.equal(await connection.collection('budgetEntries').countDocuments({ dayId: objectId(day) }), 0);
      assert.equal(await connection.collection('transportCosts').countDocuments({ dayId: objectId(day) }), 0);
    }
  }
});

test('ITN-14: summary handles small exact amounts stored in Decimal128 exponent notation', async () => {
  await snapshots().insertOne(snapshot('2026-01-01', { USD: '1', EUR: '0.5', EGP: '50' }, new Date('2026-01-01T01:00:00Z')));
  const trip = await createItinerary(owner, 'Small amount');
  const [day] = await seedDays(trip.id, ['cairo']);
  const created = await addBudget(trip.id, day, { category: 'Food', amount: '0.0000001', currency: 'USD' }, owner.cookie);
  assert.equal(created.status, 201);
  assert.equal((await created.json()).amount, '0.0000001');
  const response = await summaryOf(trip.id, owner.cookie);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).total, '0.00');
});

test('ITN-18: summary finds a complete snapshot behind 31 newer partial snapshots', async () => {
  await snapshots().insertOne(snapshot('2025-01-01', { USD: '1', EUR: '0.5', EGP: '50' }, new Date('2035-01-01T01:00:00Z')));
  const partials = Array.from({ length: 31 }, (_, index) => {
    const date = new Date(Date.UTC(2025, 1, 1 + index));
    const day = date.toISOString().slice(0, 10);
    return snapshot(day, { USD: '1', EUR: '2' }, new Date(Date.UTC(2036, 1, 1 + index)));
  });
  await snapshots().insertMany(partials);
  const trip = await createItinerary(owner, 'Older complete rates');
  const response = await summaryOf(trip.id, owner.cookie);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).rateDate, '2025-01-01T00:00:00.000Z');
});

test('ITN-14: direct service calls enforce the budget description limit', async () => {
  const trip = await createItinerary(owner, 'Description limit');
  const [day] = await seedDays(trip.id, ['cairo']);
  const actor = { id: owner.id, name: 'Owner', role: 'RegisteredUser', status: 'Active', mustChangePassword: false };
  const service = app.get(BudgetsService);
  await assert.rejects(service.add(actor, trip.id, day, newKey(), { ...food, description: 'x'.repeat(1001) }), error => error?.getStatus?.() === 400);
  const created = await service.add(actor, trip.id, day, newKey(), food);
  await assert.rejects(service.update(actor, created.id, { description: 'x'.repeat(1001) }), error => error?.getStatus?.() === 400);
});
