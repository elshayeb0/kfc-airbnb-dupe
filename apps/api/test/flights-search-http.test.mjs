import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { before, after, test } from 'node:test';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { AccountsService } from '../dist/modules/accounts/accounts.service.js';
import { FlightSearchService } from '../dist/modules/flights/flight-search.service.js';
import { startTestDatabase, testEnvironment } from './helpers.mjs';

let database, app, base, connection, adminCookie, airline, moderator, unconfigured, unconfiguredModerator, otherModerator, deactivated, deactivatedModerator;
const headers = { 'Content-Type': 'application/json', Origin: 'http://localhost:3000' };
const cookiesOf = response => response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
/** FLT-01/03/04: the create routes need an Idempotency-Key; each call gets a fresh one unless the test passes its own. */
const creationKey = (method, path) => method === 'POST' && /^\/(airlines|flights)$|^\/flights\/[^/]+\/cabins$/.test(path) ? { 'Idempotency-Key': randomUUID() } : {};
function call(method, path, cookie, body) {
  return fetch(`${base}/api${path}`, { method, headers: { ...headers, ...creationKey(method, path), ...(cookie ? { Cookie: cookie } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
async function login(email, password) {
  const response = await call('POST', '/auth/login', '', { email, password });
  assert.equal(response.status, 200);
  return cookiesOf(response);
}
async function createAirline(code) {
  const response = await call('POST', '/airlines', adminCookie, { name: `Airline ${code}`, code });
  assert.equal(response.status, 201);
  return response.json();
}
async function moderatorFor(email, airlineId) {
  await call('POST', '/auth/register', '', { name: 'Moderator', email, password: 'travel12345', consent: true });
  await connection.collection('users').updateOne({ emailNormalized: email }, { $set: { role: 'AirlineModerator', moderatorAssignment: { kind: 'Airline', providerId: new Types.ObjectId(airlineId) }, registrationConsent: null } });
  return login(email, 'travel12345');
}
async function configure(airlineId, cookie) {
  assert.equal((await call('PUT', `/airlines/${airlineId}/baggage-policy`, cookie, { extraBagUnitPriceUsdMinor: 3000, maxExtraBagCount: 2 })).status, 200);
  assert.equal((await call('PUT', `/airlines/${airlineId}/cancellation-policy`, cookie, { tiers: [{ daysBefore: 7, refundPercentage: 100 }, { daysBefore: 1, refundPercentage: 50 }] })).status, 200);
}
/** Schedules a flight and adds the given cabins; each cabin is { cabinClass, capacity, fareUsdMinor }. */
async function scheduled(cookie, flight, cabins) {
  const created = await call('POST', '/flights', cookie, flight);
  assert.equal(created.status, 201, JSON.stringify(await created.clone().json()));
  const { id } = await created.json();
  for (const cabin of cabins) {
    const added = await call('POST', `/flights/${id}/cabins`, cookie, { freeBagCount: 1, maxBagWeightKg: 23, ...cabin });
    assert.equal(added.status, 201);
  }
  return id;
}
const route = (number, from, to, date, departure, arrival) => ({
  flightNumber: number, departureAirportCode: from, arrivalAirportCode: to,
  departureLocal: { date, time: departure }, arrivalLocal: { date: arrival.date ?? date, time: arrival.time ?? arrival },
});
const economy = (capacity, fareUsdMinor) => ({ cabinClass: 'Economy', capacity, fareUsdMinor });
const search = params => call('GET', `/flights/search?${new URLSearchParams(params)}`, '');
const ids = page => page.items.map(item => item.id);
async function errorCode(response) { return (await response.json()).code; }

let match, lateEvening, otherDate, cancelled, full, unconfiguredFlight, deactivatedFlight, departed, back, toNewYork;

before(async () => {
  database = await startTestDatabase();
  app = await createApplication(readConfig(testEnvironment(database)));
  await app.listen(0, '127.0.0.1'); base = await app.getUrl();
  connection = app.get(getConnectionToken());
  for (const model of Object.values(connection.models)) await model.createIndexes();
  await connection.models.Airport.collection.insertMany([
    { _id: 'CAI', name: 'Cairo International', cityId: 'CAIRO', countryCode: 'EG', timeZone: 'Africa/Cairo' },
    { _id: 'LHR', name: 'London Heathrow', cityId: 'LONDON', countryCode: 'GB', timeZone: 'Europe/London' },
    { _id: 'JFK', name: 'John F. Kennedy', cityId: 'NEWYORK', countryCode: 'US', timeZone: 'America/New_York' },
  ]);
  await app.get(AccountsService, { strict: false }).seedAdministrator('admin@example.com', 'AdminPassword123');
  adminCookie = await login('admin@example.com', 'AdminPassword123');
  airline = await createAirline('AF');
  unconfigured = await createAirline('UN');
  deactivated = await createAirline('DE');
  const other = await createAirline('OT');
  moderator = await moderatorFor('mod-af@example.com', airline.id);
  unconfiguredModerator = await moderatorFor('mod-un@example.com', unconfigured.id);
  deactivatedModerator = await moderatorFor('mod-de@example.com', deactivated.id);
  otherModerator = await moderatorFor('mod-ot@example.com', other.id);
  await configure(airline.id, moderator);
  await configure(deactivated.id, deactivatedModerator);

  match = await scheduled(moderator, route('AF100', 'CAI', 'LHR', '2030-01-20', '10:00', '14:30'), [economy(5, 20000), { cabinClass: 'Business', capacity: 2, fareUsdMinor: 90000 }]);
  // 00:30 in Cairo on 20 January is still 19 January in UTC; search uses the departure-airport local date.
  lateEvening = await scheduled(moderator, route('AF101', 'CAI', 'LHR', '2030-01-20', '00:30', '04:30'), [economy(5, 18000)]);
  otherDate = await scheduled(moderator, route('AF102', 'CAI', 'LHR', '2030-01-21', '10:00', '14:30'), [economy(5, 20000)]);
  cancelled = await scheduled(moderator, route('AF103', 'CAI', 'LHR', '2030-01-20', '12:00', '16:30'), [economy(5, 20000)]);
  full = await scheduled(moderator, route('AF104', 'CAI', 'LHR', '2030-01-20', '13:00', '17:30'), [economy(2, 20000)]);
  departed = await scheduled(moderator, route('AF105', 'CAI', 'LHR', '2030-01-20', '15:00', '19:30'), [economy(5, 20000)]);
  unconfiguredFlight = await scheduled(unconfiguredModerator, route('UN100', 'CAI', 'LHR', '2030-01-20', '10:00', '14:30'), [economy(5, 20000)]);
  deactivatedFlight = await scheduled(deactivatedModerator, route('DE100', 'CAI', 'LHR', '2030-01-20', '10:00', '14:30'), [economy(5, 20000)]);
  back = await scheduled(moderator, route('AF200', 'LHR', 'CAI', '2030-01-27', '09:00', '16:00'), [economy(5, 21000)]);
  toNewYork = await scheduled(moderator, route('AF400', 'CAI', 'JFK', '2030-01-20', '08:00', '14:00'), [economy(5, 30000)]);
  const flights = connection.collection('flights');
  await flights.updateOne({ _id: new Types.ObjectId(cancelled) }, { $set: { status: 'Cancelled' } });
  await flights.updateOne({ _id: new Types.ObjectId(full) }, { $set: { 'cabins.0.bookedSeats': 1 } });
  await flights.updateOne({ _id: new Types.ObjectId(departed) }, { $set: { status: 'Departed' } });
  await connection.collection('airlines').updateOne({ _id: new Types.ObjectId(deactivated.id) }, { $set: { status: 'Deactivated' } });
});
after(async () => { if (app) await app.close(); if (database) await database.server.stop(); });

test('FLT-11 search lists only Scheduled, bookable flights on the departure-local date with enough seats', async () => {
  const response = await search({ departureAirportCode: 'CAI', arrivalAirportCode: 'LHR', departureDate: '2030-01-20', passengerCount: '2' });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.return, null);
  assert.deepEqual(ids(result.outbound).sort(), [match, lateEvening].sort());
  assert.equal(result.outbound.total, 2); assert.equal(result.outbound.page, 1); assert.equal(result.outbound.pageSize, 10);
  const late = result.outbound.items.find(item => item.id === lateEvening);
  assert.equal(late.departureAt, '2030-01-19T22:30:00.000Z');
  assert.deepEqual(late.departureLocal, { date: '2030-01-20', time: '00:30', utcOffset: '+02:00' });
  // One seat left on AF104 is enough for one passenger but not for two.
  assert.ok(ids(await (await search({ departureAirportCode: 'CAI', arrivalAirportCode: 'LHR', departureDate: '2030-01-20', passengerCount: '1' })).json().then(r => r.outbound)).includes(full));
  const empty = await (await search({ departureAirportCode: 'CAI', arrivalAirportCode: 'LHR', departureDate: '2030-01-22', passengerCount: '1' })).json();
  assert.deepEqual(empty.outbound, { items: [], page: 1, pageSize: 10, total: 0 });
  assert.ok(!ids(result.outbound).some(id => [otherDate, cancelled, full, departed, unconfiguredFlight, deactivatedFlight].includes(id)));
});

test('FLT-11/17 overdue holds do not reduce the seats shown; live holds do', async () => {
  const flightId = new Types.ObjectId(full);
  await connection.collection('flights').updateOne({ _id: flightId }, { $set: { 'cabins.0.bookedSeats': 0, 'cabins.0.heldSeats': 2 } });
  const claim = (expiresAt) => ({ ownerId: new Types.ObjectId(), clientRequestKey: `hold-${expiresAt.getTime()}`, status: 'PendingPayment', holdExpiresAt: expiresAt, inventoryClaims: [{ flightId, cabinClass: 'Economy', seatCount: 1, disposition: 'Held', releasedAt: null, consumedAt: null }] });
  await connection.collection('flightBookings').insertMany([claim(new Date(Date.now() - 60_000)), claim(new Date(Date.now() + 600_000))]);
  const detail = await (await call('GET', `/flights/${full}`, '')).json();
  assert.equal(detail.cabins[0].availableSeats, 1);
  const result = await (await search({ departureAirportCode: 'CAI', arrivalAirportCode: 'LHR', departureDate: '2030-01-20', passengerCount: '1' })).json();
  assert.ok(ids(result.outbound).includes(full));
  const two = await (await search({ departureAirportCode: 'CAI', arrivalAirportCode: 'LHR', departureDate: '2030-01-20', passengerCount: '2' })).json();
  assert.ok(!ids(two.outbound).includes(full));
});

test('FLT-12 round trip returns independent outbound and return pages and supports a cabin filter', async () => {
  const roundTrip = await (await search({ departureAirportCode: 'CAI', arrivalAirportCode: 'LHR', departureDate: '2030-01-20', returnDate: '2030-01-27', passengerCount: '1' })).json();
  assert.deepEqual(ids(roundTrip.return), [back]);
  assert.ok(ids(roundTrip.outbound).includes(match));
  const business = await (await search({ departureAirportCode: 'CAI', arrivalAirportCode: 'LHR', departureDate: '2030-01-20', passengerCount: '2', cabinClass: 'Business' })).json();
  assert.deepEqual(ids(business.outbound), [match]);
  assert.deepEqual(business.outbound.items[0].cabins.map(cabin => cabin.cabinClass), ['Business']);
  const tooMany = await (await search({ departureAirportCode: 'CAI', arrivalAirportCode: 'LHR', departureDate: '2030-01-20', passengerCount: '3', cabinClass: 'Business' })).json();
  assert.equal(tooMany.outbound.total, 0);
  assert.equal(await errorCode(await search({ departureAirportCode: 'CAI', arrivalAirportCode: 'LHR', departureDate: '2030-01-20', returnDate: '2030-01-19', passengerCount: '1' })), 'INVALID_RETURN_DATE');
});

test('FLT-15 inclusive adult-fare filter, min > max error, price/duration/departure sorts and pages of 10', async () => {
  const created = [];
  for (let index = 0; index < 12; index += 1) {
    const hour = String(6 + index).padStart(2, '0');
    // London to New York: arrival local time is departure + 3h plus a varying extra duration.
    const arrivalMinutes = (6 + index + 3) * 60 + (index % 3) * 20;
    const arrival = `${String(Math.floor(arrivalMinutes / 60)).padStart(2, '0')}:${String(arrivalMinutes % 60).padStart(2, '0')}`;
    created.push(await scheduled(moderator, route(`AF3${String(index).padStart(2, '0')}`, 'LHR', 'JFK', '2030-02-01', `${hour}:00`, arrival), [economy(9, 10000 + (12 - index) * 1000)]));
  }
  const base = { departureAirportCode: 'LHR', arrivalAirportCode: 'JFK', departureDate: '2030-02-01', passengerCount: '1' };
  const byDeparture = await (await search({ ...base, sort: 'DepartureAsc' })).json();
  assert.equal(byDeparture.outbound.total, 12); assert.equal(byDeparture.outbound.items.length, 10);
  assert.deepEqual(ids(byDeparture.outbound), created.slice(0, 10));
  const second = await (await search({ ...base, sort: 'DepartureAsc', page: '2' })).json();
  assert.deepEqual(ids(second.outbound), created.slice(10));
  const cheapest = await (await search({ ...base, sort: 'PriceAsc' })).json();
  assert.equal(cheapest.outbound.items[0].id, created[11]);
  const dearest = await (await search({ ...base, sort: 'PriceDesc' })).json();
  assert.equal(dearest.outbound.items[0].id, created[0]);
  const shortest = await (await search({ ...base, sort: 'DurationAsc' })).json();
  const durations = shortest.outbound.items.map(item => item.durationMinutes);
  assert.deepEqual(durations, [...durations].sort((a, b) => a - b));
  // Fares are 11000..22000; the inclusive range 12000..14000 keeps exactly three flights.
  const ranged = await (await search({ ...base, minPriceUsdMinor: '12000', maxPriceUsdMinor: '14000', sort: 'PriceAsc' })).json();
  assert.deepEqual(ranged.outbound.items.map(item => item.cabins[0].fareUsdMinor), [12000, 13000, 14000]);
  assert.equal(await errorCode(await search({ ...base, minPriceUsdMinor: '15000', maxPriceUsdMinor: '14000' })), 'INVALID_PRICE_RANGE');
});

test('FLT-11 invalid search input is rejected', async () => {
  const valid = { departureAirportCode: 'CAI', arrivalAirportCode: 'LHR', departureDate: '2030-01-20', passengerCount: '1' };
  assert.equal((await search({ departureAirportCode: 'CAI', arrivalAirportCode: 'LHR', departureDate: '2030-01-20' })).status, 400);
  assert.equal((await search({ ...valid, passengerCount: '0' })).status, 400);
  assert.equal((await search({ ...valid, passengerCount: 'two' })).status, 400);
  assert.equal((await search({ ...valid, cabinClass: 'Luxury' })).status, 400);
  assert.equal((await search({ ...valid, sort: 'Random' })).status, 400);
  assert.equal((await search({ ...valid, airlineId: airline.id })).status, 400);
  const impossible = await search({ ...valid, departureDate: '2030-02-30' });
  assert.equal(impossible.status, 400); assert.deepEqual((await impossible.json()).fieldErrors.map(error => error.field), ['departureDate']);
  assert.equal(await errorCode(await search({ ...valid, arrivalAirportCode: 'XXX' })), 'UNKNOWN_AIRPORT');
  assert.equal(await errorCode(await search({ ...valid, arrivalAirportCode: 'CAI' })), 'SAME_AIRPORTS');
});

test('FLT-17 flight details show airline, airports, local times, duration, cabins and cancellation policy', async () => {
  const response = await call('GET', `/flights/${match}`, '');
  assert.equal(response.status, 200);
  const detail = await response.json();
  assert.equal(detail.airline.id, airline.id); assert.equal(detail.flightNumber, 'AF100');
  assert.equal(detail.departureAirport.id, 'CAI'); assert.equal(detail.arrivalAirport.id, 'LHR');
  assert.deepEqual(detail.departureLocal, { date: '2030-01-20', time: '10:00', utcOffset: '+02:00' });
  assert.deepEqual(detail.arrivalLocal, { date: '2030-01-20', time: '14:30', utcOffset: '+00:00' });
  assert.equal(detail.durationMinutes, 390);
  assert.deepEqual(detail.cabins.map(cabin => [cabin.cabinClass, cabin.fareUsdMinor, cabin.availableSeats, cabin.freeBagCount, cabin.maxBagWeightKg]), [['Economy', 20000, 5, 1, 23], ['Business', 90000, 2, 1, 23]]);
  assert.deepEqual(detail.cancellationPolicy.tiers, [{ daysBefore: 1, refundPercentage: 50 }, { daysBefore: 7, refundPercentage: 100 }]);
  assert.equal(detail.airline.baggagePolicy.extraBagUnitPriceUsdMinor, 3000);
});

test('FLT-17 unbookable flights are hidden from the public but visible to the assigned moderator', async () => {
  for (const hidden of [unconfiguredFlight, deactivatedFlight, cancelled, departed]) assert.equal((await call('GET', `/flights/${hidden}`, '')).status, 404);
  assert.equal((await call('GET', `/flights/${unconfiguredFlight}`, otherModerator)).status, 404);
  const own = await call('GET', `/flights/${unconfiguredFlight}`, unconfiguredModerator);
  assert.equal(own.status, 200); assert.equal((await own.json()).airline.bookable, false);
  const ownCancelled = await call('GET', `/flights/${cancelled}`, moderator);
  assert.equal(ownCancelled.status, 200); assert.equal((await ownCancelled.json()).status, 'Cancelled');
  assert.equal((await call('GET', `/flights/${new Types.ObjectId()}`, '')).status, 404);
  assert.equal((await call('GET', '/flights/not-an-id', '')).status, 404);
});

test('FLT-02 the predefined airports are listed read-only, ten per page', async () => {
  const response = await call('GET', '/airports', '');
  assert.equal(response.status, 200);
  const page = await response.json();
  assert.equal(page.total, 3); assert.equal(page.pageSize, 10);
  assert.deepEqual(page.items.map(item => item.id).sort(), ['CAI', 'JFK', 'LHR']);
  assert.equal(page.items.find(item => item.id === 'JFK').timeZone, 'America/New_York');
  assert.equal((await call('GET', '/airports?page=0', '')).status, 400);
  assert.equal((await call('GET', '/airports?kind=cities', '')).status, 400);
  assert.equal((await call('POST', '/airports', adminCookie, {})).status, 404);
});

test('ITN-26/FLT-11/12 the exported search pages one origin to several destination airports together, both legs', async () => {
  const searches = app.get(FlightSearchService, { strict: false });
  const request = { originAirportCode: 'CAI', destinationAirportCodes: ['LHR', 'JFK'], outboundDate: '2030-01-20', returnDate: '2030-01-27', passengerCount: 1, cabinClass: null, page: 1 };
  const result = await searches.searchFlights(request);
  assert.ok(ids(result.outbound).includes(match)); assert.ok(ids(result.outbound).includes(toNewYork)); assert.ok(ids(result.outbound).includes(lateEvening));
  const departures = result.outbound.items.map(item => item.departureAt);
  assert.deepEqual(departures, [...departures].sort());
  assert.equal(result.outbound.items.find(item => item.id === toNewYork).arrivalAirport.id, 'JFK');
  assert.deepEqual(ids(result.return), [back]);
  const oneWay = await searches.searchFlights({ ...request, returnDate: null, cabinClass: 'Business' });
  assert.deepEqual(ids(oneWay.outbound), [match]); assert.equal(oneWay.return, null);
  const codeOf = promise => promise.then(() => null, error => error.response?.code);
  assert.equal(await codeOf(searches.searchFlights({ ...request, destinationAirportCodes: [] })), 'AIRPORT_REQUIRED');
  assert.equal(await codeOf(searches.searchFlights({ ...request, destinationAirportCodes: ['LHR', 'LHR'] })), 'DUPLICATE_AIRPORT');
  assert.equal(await codeOf(searches.searchFlights({ ...request, destinationAirportCodes: ['LHR', 'CAI'] })), 'SAME_AIRPORTS');
  assert.equal(await codeOf(searches.searchFlights({ ...request, destinationAirportCodes: ['LHR', 'XXX'] })), 'UNKNOWN_AIRPORT');
  assert.equal(await codeOf(searches.searchFlights({ ...request, returnDate: '2030-01-19' })), 'INVALID_RETURN_DATE');
});
