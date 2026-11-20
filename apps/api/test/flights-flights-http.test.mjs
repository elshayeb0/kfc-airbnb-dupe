import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { before, after, test } from 'node:test';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { AccountsService } from '../dist/modules/accounts/accounts.service.js';
import { FlightsService } from '../dist/modules/flights/flights.service.js';
import { startTestDatabase, testEnvironment } from './helpers.mjs';

let database, app, base, connection, adminCookie, airline, moderator, otherAirline, otherModerator;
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
const flightBody = (overrides = {}) => ({
  flightNumber: 'MS777', departureAirportCode: 'CAI', arrivalAirportCode: 'LHR',
  departureLocal: { date: '2030-01-15', time: '10:00' }, arrivalLocal: { date: '2030-01-15', time: '14:30' }, ...overrides,
});
const cabinBody = (overrides = {}) => ({ cabinClass: 'Economy', capacity: 20, fareUsdMinor: 25000, freeBagCount: 1, maxBagWeightKg: 23, ...overrides });
async function fieldsOf(response) { return ((await response.json()).fieldErrors ?? []).map(error => error.field); }
async function errorCode(response) { return (await response.json()).code; }
async function newFlight(number) {
  const response = await call('POST', '/flights', moderator, flightBody({ flightNumber: number }));
  assert.equal(response.status, 201);
  return response.json();
}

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
  otherAirline = await createAirline('OT');
  moderator = await moderatorFor('mod-af@example.com', airline.id);
  otherModerator = await moderatorFor('mod-ot@example.com', otherAirline.id);
});
after(async () => { if (app) await app.close(); if (database) await database.server.stop(); });

test('FLT-03 a moderator schedules a flight; airport-local times become UTC and the airline comes from the assignment', async () => {
  const response = await call('POST', '/flights', moderator, flightBody());
  assert.equal(response.status, 201);
  const flight = await response.json();
  assert.equal(flight.airline.id, airline.id);
  assert.equal(flight.flightNumber, 'MS777');
  assert.equal(flight.departureAt, '2030-01-15T08:00:00.000Z');
  assert.equal(flight.arrivalAt, '2030-01-15T14:30:00.000Z');
  assert.equal(flight.durationMinutes, 390);
  assert.deepEqual(flight.departureLocal, { date: '2030-01-15', time: '10:00', utcOffset: '+02:00' });
  assert.deepEqual(flight.arrivalLocal, { date: '2030-01-15', time: '14:30', utcOffset: '+00:00' });
  assert.equal(flight.departureAirport.timeZone, 'Africa/Cairo');
  assert.equal(flight.status, 'Scheduled');
  assert.deepEqual(flight.cabins, []);
});

test('FLT-03 invalid flights are rejected: roles, fields, airports, times and duplicates', async () => {
  assert.equal((await call('POST', '/flights', '', flightBody({ flightNumber: 'MS800' }))).status, 401);
  assert.equal((await call('POST', '/flights', adminCookie, flightBody({ flightNumber: 'MS800' }))).status, 403);
  assert.equal((await call('POST', '/flights', moderator, { ...flightBody({ flightNumber: 'MS801' }), airlineId: otherAirline.id })).status, 400);
  assert.equal(await errorCode(await call('POST', '/flights', moderator, flightBody({ flightNumber: 'MS802', arrivalAirportCode: 'CAI' }))), 'SAME_AIRPORTS');
  assert.equal(await errorCode(await call('POST', '/flights', moderator, flightBody({ flightNumber: 'MS803', arrivalAirportCode: 'XXX' }))), 'UNKNOWN_AIRPORT');
  assert.equal(await errorCode(await call('POST', '/flights', moderator, flightBody({ flightNumber: 'MS804', arrivalLocal: { date: '2030-01-15', time: '07:00' } }))), 'ARRIVAL_NOT_AFTER_DEPARTURE');
  assert.equal(await errorCode(await call('POST', '/flights', moderator, flightBody({ flightNumber: 'MS805', departureLocal: { date: '2020-01-15', time: '10:00' }, arrivalLocal: { date: '2020-01-15', time: '14:00' } }))), 'DEPARTURE_IN_PAST');
  assert.equal(await errorCode(await call('POST', '/flights', moderator, flightBody({ flightNumber: 'MS 777' }))), 'DUPLICATE_FLIGHT');
  assert.equal((await call('POST', '/flights', moderator, flightBody({ departureLocal: { date: '2030-01-16', time: '10:00' }, arrivalLocal: { date: '2030-01-16', time: '14:30' } }))).status, 201);
});

test('FLT-03 a repeated local time needs an explicit offset', async () => {
  const body = flightBody({ flightNumber: 'MS900', departureAirportCode: 'JFK', departureLocal: { date: '2030-11-03', time: '01:30' }, arrivalLocal: { date: '2030-11-03', time: '20:00' } });
  assert.equal(await errorCode(await call('POST', '/flights', moderator, body)), 'AMBIGUOUS_LOCAL_TIME');
  const created = await call('POST', '/flights', moderator, { ...body, departureLocal: { date: '2030-11-03', time: '01:30', utcOffset: '-04:00' } });
  assert.equal(created.status, 201);
  assert.equal((await created.json()).departureAt, '2030-11-03T05:30:00.000Z');
});

test('FLT-04 cabins are validated, unique per class and limited to the assigned airline', async () => {
  const flight = await newFlight('MS1000');
  const added = await call('POST', `/flights/${flight.id}/cabins`, moderator, cabinBody());
  assert.equal(added.status, 201);
  const view = await added.json();
  assert.equal(view.cabins[0].cabinClass, 'Economy'); assert.equal(view.cabins[0].availableSeats, 20);
  assert.equal(await errorCode(await call('POST', `/flights/${flight.id}/cabins`, moderator, cabinBody())), 'DUPLICATE_CABIN');
  assert.equal((await call('POST', `/flights/${flight.id}/cabins`, moderator, cabinBody({ cabinClass: 'Business', capacity: 0 }))).status, 400);
  assert.equal((await call('POST', `/flights/${flight.id}/cabins`, moderator, cabinBody({ cabinClass: 'Business', maxBagWeightKg: 0 }))).status, 400);
  assert.equal((await call('POST', `/flights/${flight.id}/cabins`, moderator, cabinBody({ cabinClass: 'Luxury' }))).status, 400);
  assert.equal((await call('POST', `/flights/${flight.id}/cabins`, moderator, { ...cabinBody({ cabinClass: 'First' }), heldSeats: 3 })).status, 400);
  assert.equal((await call('POST', `/flights/${flight.id}/cabins`, otherModerator, cabinBody({ cabinClass: 'First' }))).status, 403);
  assert.equal((await call('POST', `/flights/${new Types.ObjectId()}/cabins`, moderator, cabinBody({ cabinClass: 'First' }))).status, 404);
});

test('FLT-04/05 cabin edits keep capacity above committed seats and version changed terms', async () => {
  const flight = await newFlight('MS1100');
  await call('POST', `/flights/${flight.id}/cabins`, moderator, cabinBody());
  const fareChange = await call('PATCH', `/flights/${flight.id}/cabins/Economy`, moderator, { fareUsdMinor: 27000 });
  assert.equal(fareChange.status, 200); assert.equal((await fareChange.json()).cabins[0].fareUsdMinor, 27000);
  const stored = await connection.collection('flights').findOne({ _id: new Types.ObjectId(flight.id) });
  assert.equal(stored.cabins[0].priceVersion, 2);
  await connection.collection('flights').updateOne({ _id: new Types.ObjectId(flight.id) }, { $set: { 'cabins.0.bookedSeats': 5 } });
  assert.equal(await errorCode(await call('PATCH', `/flights/${flight.id}/cabins/Economy`, moderator, { capacity: 4 })), 'CAPACITY_BELOW_COMMITTED_SEATS');
  const exact = await call('PATCH', `/flights/${flight.id}/cabins/Economy`, moderator, { capacity: 5 });
  assert.equal(exact.status, 200); assert.equal((await exact.json()).cabins[0].availableSeats, 0);
  assert.equal((await call('PATCH', `/flights/${flight.id}/cabins/Economy`, moderator, {})).status, 400);
  assert.equal((await call('PATCH', `/flights/${flight.id}/cabins/Business`, moderator, { capacity: 9 })).status, 404);
  assert.equal((await call('PATCH', `/flights/${flight.id}/cabins/Luxury`, moderator, { capacity: 9 })).status, 404);
  assert.equal((await call('PATCH', `/flights/${flight.id}/cabins/Economy`, otherModerator, { capacity: 9 })).status, 403);
});

test('FLT-30 only Scheduled flights are editable and deactivated airlines cannot schedule flights', async () => {
  const flight = await newFlight('MS1200');
  await connection.collection('flights').updateOne({ _id: new Types.ObjectId(flight.id) }, { $set: { status: 'Departed' } });
  assert.equal(await errorCode(await call('POST', `/flights/${flight.id}/cabins`, moderator, cabinBody())), 'FLIGHT_NOT_EDITABLE');
  const third = await createAirline('TH');
  const thirdModerator = await moderatorFor('mod-th@example.com', third.id);
  await connection.collection('airlines').updateOne({ _id: new Types.ObjectId(third.id) }, { $set: { status: 'Deactivated' } });
  assert.equal(await errorCode(await call('POST', '/flights', thirdModerator, flightBody({ flightNumber: 'TH1' }))), 'PROVIDER_DEACTIVATED');
});
test('FLT-03 a flight without nested local times is a 400 field error, not a server error', async () => {
  const { departureLocal, ...withoutDeparture } = flightBody({ flightNumber: 'MS1300' });
  const response = await call('POST', '/flights', moderator, withoutDeparture);
  assert.equal(response.status, 400); assert.ok((await fieldsOf(response)).includes('departureLocal'));
  const impossible = await call('POST', '/flights', moderator, flightBody({ flightNumber: 'MS1301', departureLocal: { date: '2030-02-30', time: '10:00' } }));
  assert.equal(impossible.status, 400); assert.ok((await fieldsOf(impossible)).includes('departureLocal.date'));
});

test('FLT-03/04 creation keys replay the same flight or cabin; a reused key with other input is 409', async () => {
  const create = (key, body) => fetch(`${base}/api/flights`, { method: 'POST', headers: { ...headers, Cookie: moderator, ...(key === null ? {} : { 'Idempotency-Key': key }) }, body: JSON.stringify(body) });
  const missing = await create(null, flightBody({ flightNumber: 'MS1400' }));
  assert.equal(missing.status, 400); assert.ok((await fieldsOf(missing)).includes('Idempotency-Key'));
  const [first, second] = await Promise.all([create('flight-key-1', flightBody({ flightNumber: 'MS1400' })), create('flight-key-1', flightBody({ flightNumber: 'MS1400' }))]);
  assert.deepEqual([first.status, second.status], [201, 201]);
  const id = (await first.json()).id;
  assert.equal((await second.json()).id, id);
  assert.equal(await connection.collection('flights').countDocuments({ flightNumber: 'MS1400' }), 1);
  assert.equal(await errorCode(await create('flight-key-1', flightBody({ flightNumber: 'MS1401' }))), 'IDEMPOTENCY_KEY_REUSED');
  const addCabin = (key, body) => fetch(`${base}/api/flights/${id}/cabins`, { method: 'POST', headers: { ...headers, Cookie: moderator, 'Idempotency-Key': key }, body: JSON.stringify(body) });
  assert.equal((await addCabin('cabin-key-1', cabinBody())).status, 201);
  const replay = await addCabin('cabin-key-1', cabinBody());
  assert.equal(replay.status, 201); assert.equal((await replay.json()).cabins.length, 1);
  assert.equal(await errorCode(await addCabin('cabin-key-1', cabinBody({ capacity: 30 }))), 'IDEMPOTENCY_KEY_REUSED');
  // Keys are scoped to the operation: the flight key can be reused for a cabin without clashing.
  assert.equal((await addCabin('flight-key-1', cabinBody({ cabinClass: 'Business' }))).status, 201);
  assert.equal(await connection.collection('flightRequestKeys').countDocuments({ requestKey: { $in: ['flight-key-1', 'cabin-key-1'] } }), 3);
});

test('FLT-03 a creation key replays the created flight after its departure; new or changed requests still follow the rules', async () => {
  const response = await fetch(`${base}/api/flights`, { method: 'POST', headers: { ...headers, Cookie: moderator, 'Idempotency-Key': 'replay-after-departure' }, body: JSON.stringify(flightBody({ flightNumber: 'MS1500' })) });
  assert.equal(response.status, 201);
  const created = await response.json();
  const departureAt = (await connection.collection('flights').findOne({ _id: new Types.ObjectId(created.id) })).departureAt;
  const afterDeparture = { now: () => new Date(departureAt.getTime() + 3_600_000) };
  const account = await connection.collection('users').findOne({ emailNormalized: 'mod-af@example.com' });
  const actor = { id: account._id.toHexString(), name: account.name, role: 'AirlineModerator', status: 'Active', preferredCurrency: 'USD', moderatorAssignment: { kind: 'Airline', providerId: airline.id }, mustChangePassword: false };
  const flights = app.get(FlightsService, { strict: false });
  const replayed = await flights.createFlight(actor, flightBody({ flightNumber: 'MS1500' }), 'replay-after-departure', afterDeparture);
  assert.equal(replayed.id, created.id, 'the same body and key replay the original flight');
  await assert.rejects(flights.createFlight(actor, flightBody({ flightNumber: 'MS1501' }), 'replay-after-departure', afterDeparture), error => error.response?.code === 'IDEMPOTENCY_KEY_REUSED');
  await assert.rejects(flights.createFlight(actor, flightBody({ flightNumber: 'MS1502' }), 'new-after-departure', afterDeparture), error => error.response?.code === 'DEPARTURE_IN_PAST');
  const stranger = { ...actor, id: new Types.ObjectId().toHexString(), moderatorAssignment: { kind: 'Airline', providerId: otherAirline.id } };
  await assert.rejects(flights.createFlight(stranger, flightBody({ flightNumber: 'MS1500' }), 'replay-after-departure', afterDeparture), error => error.response?.code === 'DEPARTURE_IN_PAST', 'keys are scoped to the actor, so another moderator never replays this one');
  assert.equal(await connection.collection('flights').countDocuments({ flightNumber: { $in: ['MS1500', 'MS1501', 'MS1502'] } }), 1);
});
