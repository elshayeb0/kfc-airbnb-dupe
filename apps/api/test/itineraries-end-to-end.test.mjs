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
/** Sends one request and asserts its status; returns the parsed body (or null for 204). */
async function expect(status, method, path, body, user, idempotent) {
  const response = await fetch(`${base}/api${path}`, {
    method,
    headers: { ...headers, ...(user ? { Cookie: user.cookie } : {}), ...(idempotent ? { 'Idempotency-Key': `e2e-${randomUUID()}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  assert.equal(response.status, status, `${method} ${path} answered ${response.status}: ${text}`);
  return text === '' ? null : JSON.parse(text);
}
const confirmed = { confirmed: true };

before(async () => {
  database = await startTestDatabase();
  app = await createApplication(readConfig(testEnvironment(database)));
  await app.listen(0, '127.0.0.1'); base = await app.getUrl();
  connection = app.get(getConnectionToken());
  for (const model of Object.values(connection.models)) await model.createIndexes();
  await connection.models.Country.collection.insertMany([
    { _id: 'EG', name: 'Egypt', currencyCode: 'EGP' }, { _id: 'FR', name: 'France', currencyCode: 'EUR' }, { _id: 'IT', name: 'Italy', currencyCode: 'EUR' },
  ]);
  await connection.models.City.collection.insertMany([
    { _id: 'cairo', name: 'Cairo', countryCode: 'EG' }, { _id: 'luxor', name: 'Luxor', countryCode: 'EG' },
    { _id: 'paris', name: 'Paris', countryCode: 'FR' }, { _id: 'rome', name: 'Rome', countryCode: 'IT' },
  ]);
  await connection.models.Attraction.collection.insertMany([{ _id: 'pyramids', name: 'Pyramids of Giza', cityId: 'cairo' }]);
  await connection.models.SupportedCurrency.collection.insertMany([
    { _id: 'USD', name: 'US Dollar', fractionDigits: 2 }, { _id: 'EUR', name: 'Euro', fractionDigits: 2 }, { _id: 'EGP', name: 'Egyptian Pound', fractionDigits: 2 },
  ]);
  // ITN-FX (issue 17) will publish snapshots from the provider; this scenario stores one complete snapshot directly.
  await connection.collection('exchangeRateSnapshots').insertOne({
    baseCurrency: 'USD', cacheDay: '2026-11-15', rateDate: new Date('2026-11-15T00:00:00Z'), fetchedAt: new Date('2026-11-15T01:00:00Z'), provider: 'FXRatesAPI', createdAt: new Date('2026-11-15T01:00:00Z'),
    rates: { USD: Types.Decimal128.fromString('1'), EUR: Types.Decimal128.fromString('0.8'), EGP: Types.Decimal128.fromString('50') },
  });
  owner = await signIn('Traveller', 'traveller@example.com');
  await connection.collection('users').updateOne({ _id: new Types.ObjectId(owner.id) }, { $set: { preferredCurrency: 'USD' } });
  other = await signIn('Stranger', 'stranger@example.com');
  await app.get(AccountsService).seedAdministrator('admin@example.com', 'AdminPassword123');
  const login = await auth('login', { email: 'admin@example.com', password: 'AdminPassword123' });
  assert.equal(login.status, 200);
  admin = { cookie: cookies(login) };
});
after(async () => { if (app) await app.close(); if (database) await database.server.stop(); });

test('ITN-EDITOR acceptance 1: owner-only CRUD, country/day-city invariant, max 60, stable-ID reorder, cleanup and derived groups and dates', async () => {
  const trip = await expect(201, 'POST', '/itineraries', { title: 'Egypt and France', countryCodes: ['EG', 'FR'], startDate: '2026-12-30' }, owner, true);
  assert.equal(trip.visibility, 'Private');
  const cairo1 = await expect(201, 'POST', `/itineraries/${trip.id}/days`, { cityId: 'cairo' }, owner, true);
  const luxor = await expect(201, 'POST', `/itineraries/${trip.id}/days`, { cityId: 'luxor' }, owner, true);
  const cairo2 = await expect(201, 'POST', `/itineraries/${trip.id}/days`, { cityId: 'cairo', notes: 'Museum' }, owner, true);
  const paris = await expect(201, 'POST', `/itineraries/${trip.id}/days`, { cityId: 'paris' }, owner, true);
  assert.deepEqual([cairo1, luxor, cairo2, paris].map(day => [day.position, day.date]), [[1, '2026-12-30'], [2, '2026-12-31'], [3, '2027-01-01'], [4, '2027-01-02']]);

  // Day-city invariant: a city outside the selected countries is rejected, and a used country cannot be removed.
  await expect(400, 'POST', `/itineraries/${trip.id}/days`, { cityId: 'rome' }, owner, true);
  await expect(409, 'PATCH', `/itineraries/${trip.id}`, { countryCodes: ['EG'] }, owner);
  await expect(200, 'PATCH', `/itineraries/${trip.id}`, { countryCodes: ['EG', 'FR', 'IT'] }, owner);

  // Owner only: another traveller and an administrator learn nothing.
  await expect(404, 'GET', `/itineraries/${trip.id}`, undefined, other);
  await expect(404, 'POST', `/itineraries/${trip.id}/days`, { cityId: 'cairo' }, other, true);
  await expect(403, 'GET', `/itineraries/${trip.id}`, undefined, admin);

  // Children on several days; the summary groups consecutive same-city days.
  const pyramids = await expect(201, 'POST', `/itineraries/${trip.id}/days/${cairo1.id}/activities`, { name: 'Pyramids', description: 'Sunrise visit', time: '06:00', cost: { amount: '500', currency: 'EGP' }, attractionId: 'pyramids' }, owner, true);
  await expect(201, 'POST', `/itineraries/${trip.id}/days/${luxor.id}/budgets`, { category: 'Accommodation', amount: '40', currency: 'USD' }, owner, true);
  await expect(201, 'POST', `/itineraries/${trip.id}/days/${cairo2.id}/budgets`, { category: 'Food', amount: '8', currency: 'EUR' }, owner, true);
  await expect(201, 'POST', `/itineraries/${trip.id}/transport-costs`, { dayId: paris.id, mode: 'Flight', fromCityId: 'cairo', toCityId: 'paris', amount: '200', currency: 'USD' }, owner, true);
  const before = await expect(200, 'GET', `/itineraries/${trip.id}/budget-summary`, undefined, owner);
  assert.deepEqual(before.cityGroups.map(group => [group.cityId, group.dayCount, group.total]), [['cairo', 1, '10.00'], ['luxor', 1, '40.00'], ['cairo', 1, '10.00'], ['paris', 1, '200.00']]);
  assert.equal(before.total, '260.00');

  // Reorder by stable IDs: the two Cairo days become consecutive, so they form one group with derived dates.
  const reordered = await expect(200, 'PATCH', `/itineraries/${trip.id}/days/reorder`, { dayIds: [luxor.id, cairo1.id, cairo2.id, paris.id] }, owner);
  assert.deepEqual(reordered.days.map(day => [day.id, day.position, day.date]), [[luxor.id, 1, '2026-12-30'], [cairo1.id, 2, '2026-12-31'], [cairo2.id, 3, '2027-01-01'], [paris.id, 4, '2027-01-02']]);
  assert.deepEqual(reordered.days[1].activities, [pyramids.id]);
  const grouped = await expect(200, 'GET', `/itineraries/${trip.id}/budget-summary`, undefined, owner);
  assert.deepEqual(grouped.cityGroups.map(group => [group.cityId, group.dayCount, group.checkInDate, group.checkOutDate, group.total]), [
    ['luxor', 1, '2026-12-30', '2026-12-31', '40.00'], ['cairo', 2, '2026-12-31', '2027-01-02', '20.00'], ['paris', 1, '2027-01-02', '2027-01-03', '200.00'],
  ]);

  // Deleting a day cleans up its children and renumbers the rest; the totals follow.
  const afterDelete = await expect(200, 'DELETE', `/itineraries/${trip.id}/days/${cairo1.id}`, confirmed, owner);
  assert.deepEqual(afterDelete.days.map(day => [day.id, day.position]), [[luxor.id, 1], [cairo2.id, 2], [paris.id, 3]]);
  await expect(404, 'PATCH', `/activities/${pyramids.id}`, { name: 'Gone' }, owner);
  assert.equal((await expect(200, 'GET', `/itineraries/${trip.id}/budget-summary`, undefined, owner)).total, '250.00');

  // At most 60 days.
  for (let index = afterDelete.days.length; index < 60; index += 1) await expect(201, 'POST', `/itineraries/${trip.id}/days`, { cityId: 'paris' }, owner, true);
  await expect(409, 'POST', `/itineraries/${trip.id}/days`, { cityId: 'paris' }, owner, true);

  // Deleting the itinerary removes everything that belongs to it.
  await expect(204, 'DELETE', `/itineraries/${trip.id}`, confirmed, owner);
  await expect(404, 'GET', `/itineraries/${trip.id}`, undefined, owner);
  for (const collection of ['activities', 'budgetEntries', 'transportCosts']) {
    assert.equal(await connection.collection(collection).countDocuments({ itineraryId: new Types.ObjectId(trip.id) }), 0, collection);
  }
});

test('ITN-EDITOR acceptance 2: original nonnegative amounts, activities and transport counted once, paging independent of totals', async () => {
  const trip = await expect(201, 'POST', '/itineraries', { title: 'Budget check', countryCodes: ['EG'], startDate: '2027-03-01' }, owner, true);
  const day = await expect(201, 'POST', `/itineraries/${trip.id}/days`, { cityId: 'cairo' }, owner, true);
  for (let index = 0; index < 11; index += 1) {
    await expect(201, 'POST', `/itineraries/${trip.id}/days/${day.id}/activities`, { name: `Stop ${index}`, description: 'Walk', cost: { amount: '0.333', currency: 'USD' } }, owner, true);
    await expect(201, 'POST', `/itineraries/${trip.id}/days/${day.id}/budgets`, { category: 'Food', amount: '12.5', currency: 'EGP' }, owner, true);
    await expect(201, 'POST', `/itineraries/${trip.id}/transport-costs`, { dayId: day.id, mode: 'Bus', fromCityId: 'cairo', toCityId: 'luxor', amount: '1.00', currency: 'EUR' }, owner, true);
  }
  await expect(400, 'POST', `/itineraries/${trip.id}/days/${day.id}/budgets`, { category: 'Food', amount: '-1', currency: 'USD' }, owner, true);
  const budgets = await expect(200, 'GET', `/itineraries/${trip.id}/days/${day.id}/budgets`, undefined, owner);
  const activities = await expect(200, 'GET', `/itineraries/${trip.id}/days/${day.id}/activities`, undefined, owner);
  const transport = await expect(200, 'GET', `/itineraries/${trip.id}/transport-costs?page=2`, undefined, owner);
  assert.deepEqual([budgets.items.length, budgets.total, activities.items.length, activities.total, transport.items.length, transport.total], [10, 11, 10, 11, 1, 11]);
  assert.deepEqual([budgets.items[0].amount, budgets.items[0].currency, activities.items[0].cost, transport.items[0].amount], ['12.5', 'EGP', { amount: '0.333', currency: 'USD' }, '1.00']);
  const summary = await expect(200, 'GET', `/itineraries/${trip.id}/budget-summary`, undefined, owner);
  // Per entry, half-up: 0.333 USD -> 0.33; 12.5 EGP -> 0.25 USD; 1.00 EUR -> 1.25 USD. Eleven of each, each counted once.
  assert.deepEqual(summary.categories, [
    { category: 'Food', amount: '2.75' }, { category: 'Accommodation', amount: '0.00' }, { category: 'LocalTransport', amount: '0.00' },
    { category: 'Activities', amount: '3.63' }, { category: 'IntercityTransport', amount: '13.75' },
  ]);
  assert.deepEqual([summary.total, summary.days[0].total, summary.cityGroups[0].total, summary.cityGroups[0].dayCount], ['20.13', '20.13', '20.13', 1]);
});


test('ACC-09/ITN-18: a profile currency change updates the itinerary budget summary', async () => {
  const trip = await expect(201, 'POST', '/itineraries', { title: 'Currency integration', countryCodes: ['EG'], startDate: '2027-04-01' }, owner, true);
  const day = await expect(201, 'POST', `/itineraries/${trip.id}/days`, { cityId: 'cairo' }, owner, true);
  await expect(201, 'POST', `/itineraries/${trip.id}/days/${day.id}/budgets`, { category: 'Food', amount: '10', currency: 'USD' }, owner, true);
  const before = await expect(200, 'GET', `/itineraries/${trip.id}/budget-summary`, undefined, owner);
  assert.deepEqual([before.currency, before.total], ['USD', '10.00']);
  await expect(200, 'PATCH', '/users/me', { name: 'Traveller', phone: null, preferredCurrency: 'EUR' }, owner);
  const after = await expect(200, 'GET', `/itineraries/${trip.id}/budget-summary`, undefined, owner);
  assert.deepEqual([after.currency, after.total], ['EUR', '8.00']);
});
