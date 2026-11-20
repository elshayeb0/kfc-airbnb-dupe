import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { before, after, test } from 'node:test';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { AccountsService } from '../dist/modules/accounts/accounts.service.js';
import { runDatabaseTransaction } from '../dist/database/transaction.js';
import { FLIGHT_NOTIFICATION_WRITER, FLIGHT_PAYMENT_BOOKING_SOURCE, UnavailableFlightNotificationWriter } from '../dist/modules/flights/settlement-contracts.js';
import { startTestDatabase, testEnvironment } from './helpers.mjs';

let database, app, base, connection, adminCookie, moderator, traveler;
const headers = { 'Content-Type': 'application/json', Origin: 'http://localhost:3000' };
const cookiesOf = response => response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
/** FLT-01/03/04: the create routes need an Idempotency-Key; each call gets a fresh one unless the test passes its own. */
const creationKey = (method, path) => method === 'POST' && /^\/(airlines|flights)$|^\/flights\/[^/]+\/cabins$/.test(path) ? { 'Idempotency-Key': randomUUID() } : {};
function call(method, path, cookie, body, extra = {}) {
  return fetch(`${base}/api${path}`, { method, headers: { ...headers, ...creationKey(method, path), ...extra, ...(cookie ? { Cookie: cookie } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
async function login(email, password) {
  const response = await call('POST', '/auth/login', '', { email, password });
  assert.equal(response.status, 200);
  return cookiesOf(response);
}
async function scheduled(number, from, to, date, departure, arrival, capacity) {
  const created = await call('POST', '/flights', moderator, { flightNumber: number, departureAirportCode: from, arrivalAirportCode: to, departureLocal: { date, time: departure }, arrivalLocal: { date, time: arrival } });
  assert.equal(created.status, 201);
  const { id } = await created.json();
  assert.equal((await call('POST', `/flights/${id}/cabins`, moderator, { cabinClass: 'Economy', capacity, fareUsdMinor: 20000, freeBagCount: 1, maxBagWeightKg: 23 })).status, 201);
  return id;
}
const adult = { fullName: 'Ada Adult', birthDate: '1990-05-01', documentNumber: 'P1234567', extraBags: 0, bagWeightKg: 0 };
const birthdayInfant = { fullName: 'Ivo Infant', birthDate: '2028-01-25', documentNumber: 'P3333333', extraBags: 0, bagWeightKg: 0 };
async function held(segments, passengers, key) {
  const selection = { segments: segments.map(flightId => ({ flightId, cabinClass: 'Economy' })), passengers };
  const quote = await (await call('POST', '/flight-bookings', traveler, selection)).json();
  const response = await call('POST', '/flight-bookings/hold', traveler, { selection, expectedPreviewFingerprint: quote.fingerprint }, { 'Idempotency-Key': key });
  assert.equal(response.status, 201, JSON.stringify(await response.clone().json()));
  return (await response.json()).summary.id;
}
const patch = (id, body, cookie = moderator) => call('PATCH', `/flights/${id}`, cookie, body);
const setStatus = (bookingId, status) => connection.collection('flightBookings').updateOne({ _id: new Types.ObjectId(bookingId) }, { $set: { status } });
async function errorCode(response) { return (await response.json()).code; }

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
  const airline = await (await call('POST', '/airlines', adminCookie, { name: 'Air Test', code: 'AT' })).json();
  await call('POST', '/auth/register', '', { name: 'Moderator', email: 'mod@example.com', password: 'travel12345', consent: true });
  await connection.collection('users').updateOne({ emailNormalized: 'mod@example.com' }, { $set: { role: 'AirlineModerator', moderatorAssignment: { kind: 'Airline', providerId: new Types.ObjectId(airline.id) }, registrationConsent: null } });
  moderator = await login('mod@example.com', 'travel12345');
  await call('PUT', `/airlines/${airline.id}/baggage-policy`, moderator, { extraBagUnitPriceUsdMinor: 3000, maxExtraBagCount: 2 });
  await call('PUT', `/airlines/${airline.id}/cancellation-policy`, moderator, { tiers: [{ daysBefore: 7, refundPercentage: 100 }] });
  await call('POST', '/auth/register', '', { name: 'Traveler', email: 'traveler@example.com', password: 'travel12345', consent: true });
  traveler = await login('traveler@example.com', 'travel12345');
});
after(async () => { if (app) await app.close(); if (database) await database.server.stop(); });

test('FLT-05 a flight without bookings can change times and airports; local times become UTC', async () => {
  const id = await scheduled('AT100', 'CAI', 'LHR', '2030-01-20', '10:00', '14:30', 10);
  const moved = await patch(id, { departureLocal: { date: '2030-01-21', time: '11:00' }, arrivalLocal: { date: '2030-01-21', time: '15:00' } });
  assert.equal(moved.status, 200);
  const view = await moved.json();
  assert.equal(view.departureAt, '2030-01-21T09:00:00.000Z'); assert.deepEqual(view.departureLocal, { date: '2030-01-21', time: '11:00', utcOffset: '+02:00' });
  assert.equal((await connection.collection('flights').findOne({ _id: new Types.ObjectId(id) })).departureLocalDate, '2030-01-21');
  const rerouted = await patch(id, { arrivalAirportCode: 'JFK', arrivalLocal: { date: '2030-01-21', time: '18:00' } });
  assert.equal(rerouted.status, 200); assert.equal((await rerouted.json()).arrivalAirport.id, 'JFK');
});

test('FLT-05 invalid schedule edits are rejected', async () => {
  const id = await scheduled('AT110', 'CAI', 'LHR', '2030-01-20', '10:00', '14:30', 10);
  assert.equal(await errorCode(await patch(id, {})), 'EMPTY_PATCH');
  assert.equal((await patch(id, { flightNumber: 'X1' })).status, 400);
  assert.equal(await errorCode(await patch(id, { arrivalLocal: { date: '2030-01-20', time: '07:00' } })), 'ARRIVAL_NOT_AFTER_DEPARTURE');
  assert.equal(await errorCode(await patch(id, { departureLocal: { date: '2020-01-20', time: '10:00' }, arrivalLocal: { date: '2020-01-20', time: '14:00' } })), 'DEPARTURE_IN_PAST');
  assert.equal(await errorCode(await patch(id, { arrivalAirportCode: 'CAI' })), 'SAME_AIRPORTS');
  assert.equal(await errorCode(await patch(id, { arrivalAirportCode: 'XXX' })), 'UNKNOWN_AIRPORT');
  assert.equal((await patch(id, { arrivalLocal: { date: '2030-01-20', time: '15:00' } }, adminCookie)).status, 403);
  await scheduled('AT111', 'CAI', 'LHR', '2030-01-25', '10:00', '14:30', 10);
  const duplicateDate = await call('PATCH', `/flights/${await scheduled('AT111', 'CAI', 'LHR', '2030-01-26', '10:00', '14:30', 10)}`, moderator, { departureLocal: { date: '2030-01-25', time: '09:00' }, arrivalLocal: { date: '2030-01-25', time: '13:00' } });
  assert.equal(await errorCode(duplicateDate), 'DUPLICATE_FLIGHT');
});

test('FLT-05 airports lock once any booking exists; passenger types of existing bookings, even expired ones, cannot change', async () => {
  const id = await scheduled('AT200', 'CAI', 'LHR', '2030-01-20', '10:00', '14:30', 10);
  const bookingId = await held([id], [adult, birthdayInfant], 'type-1');
  assert.equal(await errorCode(await patch(id, { arrivalAirportCode: 'JFK' })), 'AIRPORTS_LOCKED');
  // The infant turns two on 25 January 2030, so a departure on the 26th would make them a child.
  assert.equal(await errorCode(await patch(id, { departureLocal: { date: '2030-01-26', time: '10:00' }, arrivalLocal: { date: '2030-01-26', time: '14:30' } })), 'SCHEDULE_CHANGES_PASSENGER_TYPE');
  assert.equal((await patch(id, { departureLocal: { date: '2030-01-20', time: '12:00' }, arrivalLocal: { date: '2030-01-20', time: '16:30' } })).status, 200);
  await setStatus(bookingId, 'Expired');
  assert.equal(await errorCode(await patch(id, { arrivalAirportCode: 'JFK' })), 'AIRPORTS_LOCKED');
  assert.equal(await errorCode(await patch(id, { departureLocal: { date: '2030-01-26', time: '10:00' }, arrivalLocal: { date: '2030-01-26', time: '14:30' } })), 'SCHEDULE_CHANGES_PASSENGER_TYPE');
});

test('FLT-05/12 a booked round trip keeps its return after the outbound arrival', async () => {
  const out = await scheduled('AT300', 'CAI', 'LHR', '2030-02-01', '10:00', '14:30', 10);
  const back = await scheduled('AT301', 'LHR', 'CAI', '2030-02-03', '09:00', '16:00', 10);
  await held([out, back], [adult], 'round-1');
  assert.equal(await errorCode(await patch(out, { arrivalLocal: { date: '2030-02-03', time: '10:00' } })), 'SCHEDULE_BREAKS_ROUND_TRIP');
  assert.equal(await errorCode(await patch(back, { departureLocal: { date: '2030-02-01', time: '13:00' }, arrivalLocal: { date: '2030-02-01', time: '20:00' } })), 'SCHEDULE_BREAKS_ROUND_TRIP');
  assert.equal((await patch(back, { departureLocal: { date: '2030-02-02', time: '09:00' }, arrivalLocal: { date: '2030-02-02', time: '16:00' } })).status, 200);
});

test('FLT-05/GEN-01 without the notification port a time change for Confirmed travelers rolls back instead of skipping the notice', async t => {
  const unavailable = new UnavailableFlightNotificationWriter();
  t.mock.method(app.get(FLIGHT_NOTIFICATION_WRITER), 'append', unavailable.append);
  const id = await scheduled('AT400', 'CAI', 'LHR', '2030-03-01', '10:00', '14:30', 10);
  const bookingId = await held([id], [adult], 'confirmed-1');
  await setStatus(bookingId, 'Confirmed');
  const before = await connection.collection('flights').findOne({ _id: new Types.ObjectId(id) });
  assert.equal(await errorCode(await patch(id, { departureLocal: { date: '2030-03-01', time: '11:00' } })), 'NOTIFICATION_INTEGRATION_UNAVAILABLE');
  const stored = await connection.collection('flights').findOne({ _id: new Types.ObjectId(id) });
  assert.equal(stored.departureAt.toISOString(), '2030-03-01T08:00:00.000Z'); assert.equal(stored.revision, before.revision);
});

test('PAY-01/GEN-01 without the notification port a paid hold is not confirmed: the whole confirmation rolls back', async t => {
  const unavailable = new UnavailableFlightNotificationWriter();
  t.mock.method(app.get(FLIGHT_NOTIFICATION_WRITER), 'append', unavailable.append);
  const id = await scheduled('AT410', 'CAI', 'LHR', '2030-03-03', '10:00', '14:30', 10);
  const bookingId = await held([id], [adult], 'fail-closed-1');
  const source = app.get(FLIGHT_PAYMENT_BOOKING_SOURCE, { strict: false });
  const ownerId = (await connection.collection('flightBookings').findOne({ _id: new Types.ObjectId(bookingId) })).ownerId.toHexString();
  await runDatabaseTransaction(connection, async scope => source.recordPolicyAcceptance({ bookingKind: 'Flight', bookingId, actorId: ownerId, policyFingerprint: (await source.readPaymentBookingFacts('Flight', bookingId, scope)).policyFingerprint }, scope));
  await assert.rejects(runDatabaseTransaction(connection, scope => source.confirmPaidBooking({ bookingKind: 'Flight', bookingId, paymentId: 'payment-1', providerSucceededAt: new Date() }, scope)), error => error.response?.code === 'NOTIFICATION_INTEGRATION_UNAVAILABLE');
  const stored = await connection.collection('flightBookings').findOne({ _id: new Types.ObjectId(bookingId) });
  assert.deepEqual([stored.status, stored.reference, stored.inventoryClaims[0].disposition], ['PendingPayment', undefined, 'Held']);
  const cabin = (await connection.collection('flights').findOne({ _id: new Types.ObjectId(id) })).cabins[0];
  assert.deepEqual([cabin.heldSeats, cabin.bookedSeats], [1, 0]);
});

test('FLT-04 capacity is compared with booked plus live held seats; overdue holds are released first', async () => {
  const id = await scheduled('AT500', 'CAI', 'LHR', '2030-04-01', '10:00', '14:30', 2);
  const bookingId = await held([id], [adult, { ...adult, documentNumber: 'P7654321' }], 'capacity-1');
  assert.equal(await errorCode(await call('PATCH', `/flights/${id}/cabins/Economy`, moderator, { capacity: 1 })), 'CAPACITY_BELOW_COMMITTED_SEATS');
  const past = Math.floor(Date.now() / 1000) - 3600;
  await connection.collection('flightBookings').updateOne({ _id: new Types.ObjectId(bookingId) }, { $set: { holdCreatedAtEpochSeconds: past, holdExpiresAtEpochSeconds: past + 600, holdExpiresAt: new Date((past + 600) * 1000) } });
  const shrunk = await call('PATCH', `/flights/${id}/cabins/Economy`, moderator, { capacity: 1 });
  assert.equal(shrunk.status, 200);
  assert.equal((await connection.collection('flightBookings').findOne({ _id: new Types.ObjectId(bookingId) })).status, 'Expired');
});

test('FLT-05/12 simultaneous edits to the two legs of a booked round trip cannot both commit an invalid pair', async () => {
  for (const day of ['10', '11', '12']) {
    const out = await scheduled(`AT6${day}`, 'CAI', 'LHR', `2030-05-${day}`, '10:00', '14:30', 10);
    const backDate = `2030-05-${Number(day) + 3}`;
    const back = await scheduled(`AT7${day}`, 'LHR', 'CAI', backDate, '09:00', '16:00', 10);
    await held([out, back], [adult], `race-${day}`);
    // Each edit alone is valid against the other leg's old times; together the return would leave before the outbound lands.
    const middle = `2030-05-${Number(day) + 1}`;
    const [outbound, inbound] = await Promise.all([
      patch(out, { arrivalLocal: { date: middle, time: '20:00' } }),
      patch(back, { departureLocal: { date: middle, time: '10:00' }, arrivalLocal: { date: middle, time: '17:00' } }),
    ]);
    assert.deepEqual([outbound.status, inbound.status].sort(), [200, 409], `day ${day}`);
    const [storedOut, storedBack] = await Promise.all([out, back].map(id => connection.collection('flights').findOne({ _id: new Types.ObjectId(id) })));
    assert.ok(storedBack.departureAt > storedOut.arrivalAt, `day ${day}: the return still leaves after the outbound lands`);
  }
});

test('FLT-05/GEN-01 a compatible schedule change reaches the confirmed traveller', async () => {
  const id = await scheduled('AT420', 'CAI', 'LHR', '2030-03-05', '10:00', '14:30', 10);
  const bookingId = await held([id], [adult], 'schedule-notice-1');
  const source = app.get(FLIGHT_PAYMENT_BOOKING_SOURCE);
  const booking = await connection.collection('flightBookings').findOne({ _id: new Types.ObjectId(bookingId) });
  await runDatabaseTransaction(connection, async scope => {
    const facts = await source.readPaymentBookingFacts('Flight', bookingId, scope);
    await source.recordPolicyAcceptance({ bookingKind: 'Flight', bookingId, actorId: booking.ownerId.toHexString(), policyFingerprint: facts.policyFingerprint }, scope);
    const result = await source.confirmPaidBooking({ bookingKind: 'Flight', bookingId, paymentId: 'schedule-notice-payment', providerSucceededAt: new Date() }, scope);
    assert.equal(result.outcome, 'Confirmed');
  });

  const changed = await patch(id, { departureLocal: { date: '2030-03-05', time: '11:00' } });
  assert.equal(changed.status, 200, await changed.clone().text());
  const inbox = await call('GET', '/notifications', traveler);
  assert.equal(inbox.status, 200);
  const notices = (await inbox.json()).items.filter(item => item.kind === 'FlightScheduleChanged' && item.subjectId === id);
  assert.equal(notices.length, 1);
  assert.match(notices[0].message, /AT420.*2030-03-05T09:00:00.000Z/);
});
