import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { runDatabaseTransaction } from '../dist/database/transaction.js';
import { AccountsService } from '../dist/modules/accounts/accounts.service.js';
import { FlightSeatsService } from '../dist/modules/flights/flight-seats.service.js';
import { FLIGHT_PAYMENT_BOOKING_SOURCE } from '../dist/modules/flights/settlement-contracts.js';
import { startTestDatabase } from './helpers.mjs';
import { createComposedFlightsApp, createRecordingPorts } from './flights-test-app.mjs';

let database, app, base, connection, source, ports, moderator, airlineId;
const headers = { 'Content-Type': 'application/json', Origin: 'http://localhost:3000' };
const cookiesOf = response => response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
const creationKey = (method, path) => method === 'POST' && /^\/(airlines|flights)$|^\/flights\/[^/]+\/cabins$/.test(path) ? { 'Idempotency-Key': randomUUID() } : {};
function call(method, path, cookie, body, extra = {}) {
  return fetch(`${base}/api${path}`, { method, headers: { ...headers, ...creationKey(method, path), ...extra, ...(cookie ? { Cookie: cookie } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
async function login(email, password) {
  const response = await call('POST', '/auth/login', '', { email, password });
  assert.equal(response.status, 200);
  return cookiesOf(response);
}
async function traveler(email) {
  await call('POST', '/auth/register', '', { name: `Traveler ${email}`, email, password: 'travel12345', consent: true });
  return { cookie: await login(email, 'travel12345'), id: (await connection.collection('users').findOne({ emailNormalized: email }))._id.toHexString() };
}
const layout = { firstRow: 1, lastRow: 3, letters: ['A', 'B'] };
let flightNumber = 500;
/** A Scheduled CAI→LHR flight with one Economy cabin; `seatLayout` is omitted when null. */
async function scheduled(date, capacity, seatLayout) {
  flightNumber += 1;
  const created = await call('POST', '/flights', moderator, { flightNumber: `AT${flightNumber}`, departureAirportCode: 'CAI', arrivalAirportCode: 'LHR', departureLocal: { date, time: '10:00' }, arrivalLocal: { date, time: '14:30' } });
  assert.equal(created.status, 201);
  const { id } = await created.json();
  const cabin = { cabinClass: 'Economy', capacity, fareUsdMinor: 20000, freeBagCount: 1, maxBagWeightKg: 23, ...(seatLayout ? { seatLayout } : {}) };
  const added = await call('POST', `/flights/${id}/cabins`, moderator, cabin);
  assert.equal(added.status, 201, JSON.stringify(await added.clone().json()));
  return id;
}
const adult = { fullName: 'Ada Adult', birthDate: '1990-05-01', documentNumber: 'P1234567', extraBags: 0, bagWeightKg: 0 };
const infant = { fullName: 'Ian Infant', birthDate: '2029-12-01', documentNumber: 'P7654321', extraBags: 0, bagWeightKg: 0 };
const inScope = operation => runDatabaseTransaction(connection, scope => operation(scope));
async function held(person, flightId, passengers) {
  const selection = { segments: [{ flightId, cabinClass: 'Economy' }], passengers };
  const quote = await (await call('POST', '/flight-bookings', person.cookie, selection)).json();
  const response = await call('POST', '/flight-bookings/hold', person.cookie, { selection, expectedPreviewFingerprint: quote.fingerprint }, { 'Idempotency-Key': randomUUID() });
  assert.equal(response.status, 201, JSON.stringify(await response.clone().json()));
  return (await response.json()).summary.id;
}
/** A Confirmed booking through the real payment-source operations. */
async function confirmed(person, flightId, passengers = [adult]) {
  const bookingId = await held(person, flightId, passengers);
  await inScope(async scope => source.recordPolicyAcceptance({ bookingKind: 'Flight', bookingId, actorId: person.id, policyFingerprint: (await source.readPaymentBookingFacts('Flight', bookingId, scope)).policyFingerprint }, scope));
  const result = await inScope(scope => source.confirmPaidBooking({ bookingKind: 'Flight', bookingId, paymentId: 'payment-1', providerSucceededAt: new Date() }, scope));
  assert.equal(result.outcome, 'Confirmed');
  const booking = await connection.collection('flightBookings').findOne({ _id: new Types.ObjectId(bookingId) });
  ports.recordPayment(bookingId, person.id, booking.totalUsdMinor);
  return bookingId;
}
function choose(person, bookingId, body, key = randomUUID()) {
  return call('PATCH', `/flight-bookings/${bookingId}/seat`, person.cookie, body, { 'Idempotency-Key': key });
}
async function expectCode(response, status, code) {
  const text = await response.text();
  assert.equal(response.status, status, text);
  assert.equal(JSON.parse(text).code, code);
}
const seatsOf = bookingId => connection.collection('flightSeatAssignments').find({ bookingId: new Types.ObjectId(bookingId) }).toArray();

/** Keep a competing parent change uncommitted while the seat request reads its prior snapshot. */
async function racing(change, request) {
  const session = await connection.startSession();
  session.startTransaction({ readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } });
  try {
    await change(session);
    const pending = request();
    await delay(400);
    await session.commitTransaction();
    return await pending;
  } finally {
    await session.endSession();
  }
}

before(async () => {
  database = await startTestDatabase();
  ports = createRecordingPorts();
  app = await createComposedFlightsApp(database, ports);
  await app.listen(0, '127.0.0.1'); base = await app.getUrl();
  connection = app.get(getConnectionToken());
  source = app.get(FLIGHT_PAYMENT_BOOKING_SOURCE, { strict: false });
  for (const model of Object.values(connection.models)) await model.createIndexes();
  await connection.models.Airport.collection.insertMany([
    { _id: 'CAI', name: 'Cairo International', cityId: 'CAIRO', countryCode: 'EG', timeZone: 'Africa/Cairo' },
    { _id: 'LHR', name: 'London Heathrow', cityId: 'LONDON', countryCode: 'GB', timeZone: 'Europe/London' },
  ]);
  await app.get(AccountsService, { strict: false }).seedAdministrator('admin@example.com', 'AdminPassword123');
  const adminCookie = await login('admin@example.com', 'AdminPassword123');
  airlineId = (await (await call('POST', '/airlines', adminCookie, { name: 'Air Test', code: 'AT' })).json()).id;
  await call('POST', '/auth/register', '', { name: 'Moderator', email: 'mod@example.com', password: 'travel12345', consent: true });
  await connection.collection('users').updateOne({ emailNormalized: 'mod@example.com' }, { $set: { role: 'AirlineModerator', moderatorAssignment: { kind: 'Airline', providerId: new Types.ObjectId(airlineId) }, registrationConsent: null } });
  moderator = await login('mod@example.com', 'travel12345');
  await call('PUT', `/airlines/${airlineId}/baggage-policy`, moderator, { extraBagUnitPriceUsdMinor: 3000, maxExtraBagCount: 2 });
  await call('PUT', `/airlines/${airlineId}/cancellation-policy`, moderator, { tiers: [{ daysBefore: 7, refundPercentage: 100 }] });
});
after(async () => { if (app) await app.close(); if (database) await database.server.stop(); });

test('FLT-28 the airline moderator sets a cabin seat layout; it must cover the capacity and is shown on the flight', async () => {
  const flight = await scheduled('2030-07-01', 6, layout);
  const read = await (await call('GET', `/flights/${flight}`, moderator)).json();
  assert.deepEqual(read.cabins[0].seatLayout, layout);

  const bare = await scheduled('2030-07-02', 4, null);
  assert.equal((await (await call('GET', `/flights/${bare}`, moderator)).json()).cabins[0].seatLayout, null);
  await expectCode(await call('PATCH', `/flights/${bare}/cabins/Economy`, moderator, { seatLayout: { firstRow: 1, lastRow: 1, letters: ['A', 'B'] } }), 400, 'SEAT_LAYOUT_TOO_SMALL');
  await expectCode(await call('PATCH', `/flights/${bare}/cabins/Economy`, moderator, { seatLayout: { firstRow: 2, lastRow: 1, letters: ['A', 'B', 'C', 'D'] } }), 400, 'INVALID_SEAT_LAYOUT');
  await expectCode(await call('PATCH', `/flights/${bare}/cabins/Economy`, moderator, { seatLayout: { firstRow: 1, lastRow: 2, letters: ['A', 'A'] } }), 400, 'INVALID_SEAT_LAYOUT');
  const patched = await call('PATCH', `/flights/${bare}/cabins/Economy`, moderator, { seatLayout: { firstRow: 10, lastRow: 11, letters: ['C', 'D'] } });
  assert.equal(patched.status, 200);
  assert.deepEqual((await patched.json()).cabins[0].seatLayout, { firstRow: 10, lastRow: 11, letters: ['C', 'D'] });
  // Capacity can no longer grow beyond the seats the layout has.
  await expectCode(await call('PATCH', `/flights/${bare}/cabins/Economy`, moderator, { capacity: 5 }), 409, 'SEAT_LAYOUT_TOO_SMALL');
});

test('FLT-28 the owner picks a seat per traveler per segment; it shows on the booking and changing it frees the old seat', async () => {
  const flight = await scheduled('2030-07-03', 6, layout);
  const owner = await traveler('seat-owner@example.com');
  const bookingId = await confirmed(owner, flight);

  const picked = await choose(owner, bookingId, { segmentIndex: 0, passengerIndex: 0, seatNumber: '2A' });
  assert.equal(picked.status, 200, await picked.clone().text());
  assert.deepEqual((await picked.json()).passengers[0].seats, [{ segmentIndex: 0, seatNumber: '2A' }]);
  assert.deepEqual((await (await call('GET', `/flight-bookings/${bookingId}`, owner.cookie)).json()).passengers[0].seats, [{ segmentIndex: 0, seatNumber: '2A' }]);

  const changed = await choose(owner, bookingId, { segmentIndex: 0, passengerIndex: 0, seatNumber: '3B' });
  assert.equal(changed.status, 200);
  assert.deepEqual((await changed.json()).passengers[0].seats, [{ segmentIndex: 0, seatNumber: '3B' }]);
  assert.deepEqual((await seatsOf(bookingId)).map(seat => seat.seatCode), ['3B'], 'one seat per traveler per segment');

  const other = await traveler('seat-other@example.com');
  const otherBooking = await confirmed(other, flight);
  assert.equal((await choose(other, otherBooking, { segmentIndex: 0, passengerIndex: 0, seatNumber: '2A' })).status, 200, 'the old seat is free again');
});

test('FLT-28 only the owner of a Confirmed booking can choose, and only a seat in the layout', async () => {
  const flight = await scheduled('2030-07-04', 6, layout);
  const owner = await traveler('seat-rules@example.com');
  const stranger = await traveler('seat-stranger@example.com');
  const bookingId = await confirmed(owner, flight);
  await expectCode(await choose(stranger, bookingId, { segmentIndex: 0, passengerIndex: 0, seatNumber: '1A' }), 404, 'NOT_FOUND');

  const pending = await held(owner, flight, [adult]);
  await expectCode(await choose(owner, pending, { segmentIndex: 0, passengerIndex: 0, seatNumber: '1A' }), 409, 'BOOKING_NOT_CONFIRMED');

  for (const seatNumber of ['4A', '1C', '0A', 'A1', '']) {
    const response = await choose(owner, bookingId, { segmentIndex: 0, passengerIndex: 0, seatNumber });
    assert.equal(response.status, 400, `${seatNumber}: ${await response.clone().text()}`);
  }
  await expectCode(await choose(owner, bookingId, { segmentIndex: 1, passengerIndex: 0, seatNumber: '1A' }), 400, 'INVALID_SEAT_TARGET');
  await expectCode(await choose(owner, bookingId, { segmentIndex: 0, passengerIndex: 3, seatNumber: '1A' }), 400, 'INVALID_SEAT_TARGET');
  assert.deepEqual(await seatsOf(bookingId), []);
});

test('FLT-28 an infant does not occupy a seat, and a cabin without a layout offers no seat choice', async () => {
  const flight = await scheduled('2030-07-05', 6, layout);
  const parent = await traveler('seat-parent@example.com');
  const family = await confirmed(parent, flight, [adult, infant]);
  await expectCode(await choose(parent, family, { segmentIndex: 0, passengerIndex: 1, seatNumber: '1B' }), 409, 'SEAT_NOT_APPLICABLE');

  const bare = await scheduled('2030-07-06', 4, null);
  const owner = await traveler('seat-bare@example.com');
  const bookingId = await confirmed(owner, bare);
  await expectCode(await choose(owner, bookingId, { segmentIndex: 0, passengerIndex: 0, seatNumber: '1A' }), 409, 'SEAT_MAP_UNAVAILABLE');
});

test('FLT-28 a taken seat is 409, and of two concurrent picks of the same seat exactly one wins', async () => {
  const flight = await scheduled('2030-07-07', 6, layout);
  const first = await traveler('seat-first@example.com');
  const second = await traveler('seat-second@example.com');
  const third = await traveler('seat-third@example.com');
  const firstBooking = await confirmed(first, flight);
  const secondBooking = await confirmed(second, flight);
  const thirdBooking = await confirmed(third, flight);
  assert.equal((await choose(first, firstBooking, { segmentIndex: 0, passengerIndex: 0, seatNumber: '1A' })).status, 200);
  await expectCode(await choose(second, secondBooking, { segmentIndex: 0, passengerIndex: 0, seatNumber: '1A' }), 409, 'SEAT_TAKEN');

  const race = await Promise.all([
    choose(second, secondBooking, { segmentIndex: 0, passengerIndex: 0, seatNumber: '1B' }),
    choose(third, thirdBooking, { segmentIndex: 0, passengerIndex: 0, seatNumber: '1B' }),
  ]);
  assert.deepEqual(race.map(response => response.status).sort(), [200, 409]);
  const loser = race.find(response => response.status === 409);
  assert.equal((await loser.json()).code, 'SEAT_TAKEN');
  assert.equal(await connection.collection('flightSeatAssignments').countDocuments({ flightId: new Types.ObjectId(flight), seatCode: '1B' }), 1);
});

test('FLT-28 seat choice closes one hour before departure', async () => {
  const flight = await scheduled('2030-07-08', 6, layout);
  const owner = await traveler('seat-cutoff@example.com');
  const bookingId = await confirmed(owner, flight);
  const soon = new Date(Date.now() + 30 * 60 * 1000);
  await connection.collection('flights').updateOne({ _id: new Types.ObjectId(flight) }, { $set: { departureAt: soon, arrivalAt: new Date(soon.getTime() + 4 * 3600 * 1000) } });
  await expectCode(await choose(owner, bookingId, { segmentIndex: 0, passengerIndex: 0, seatNumber: '1A' }), 409, 'SEAT_SELECTION_CLOSED');
});

test('FLT-28 the same Idempotency-Key replays, other input under it conflicts, and a key is required', async () => {
  const flight = await scheduled('2030-07-09', 6, layout);
  const owner = await traveler('seat-key@example.com');
  const bookingId = await confirmed(owner, flight);
  const key = randomUUID();
  const body = { segmentIndex: 0, passengerIndex: 0, seatNumber: '2B' };
  assert.equal((await choose(owner, bookingId, body, key)).status, 200);
  const replay = await choose(owner, bookingId, body, key);
  assert.equal(replay.status, 200);
  assert.deepEqual((await replay.json()).passengers[0].seats, [{ segmentIndex: 0, seatNumber: '2B' }]);
  await expectCode(await choose(owner, bookingId, { ...body, seatNumber: '3A' }, key), 409, 'IDEMPOTENCY_KEY_REUSED');
  assert.equal((await call('PATCH', `/flight-bookings/${bookingId}/seat`, owner.cookie, body)).status, 400);
  assert.deepEqual((await seatsOf(bookingId)).map(seat => seat.seatCode), ['2B']);
});

test('FLT-28 seats are released when the traveler or the airline cancels, and kept when only the schedule changes', async () => {
  const flight = await scheduled('2030-07-10', 6, layout);
  const owner = await traveler('seat-cancel@example.com');
  const bookingId = await confirmed(owner, flight);
  assert.equal((await choose(owner, bookingId, { segmentIndex: 0, passengerIndex: 0, seatNumber: '1A' })).status, 200);

  // A schedule change keeps the seat; only times change.
  const moved = await call('PATCH', `/flights/${flight}`, moderator, { departureLocal: { date: '2030-07-10', time: '11:00' }, arrivalLocal: { date: '2030-07-10', time: '15:30' } });
  assert.equal(moved.status, 200, await moved.clone().text());
  assert.deepEqual((await seatsOf(bookingId)).map(seat => seat.seatCode), ['1A']);

  // A layout change may not drop an assigned seat.
  await expectCode(await call('PATCH', `/flights/${flight}/cabins/Economy`, moderator, { seatLayout: { firstRow: 2, lastRow: 4, letters: ['A', 'B'] } }), 409, 'SEAT_LAYOUT_CONFLICT');

  const quote = await (await call('GET', `/flight-bookings/${bookingId}/cancellation-quote`, owner.cookie)).json();
  const cancelled = await call('POST', `/flight-bookings/${bookingId}/cancel`, owner.cookie, { confirmed: true, quoteFingerprint: quote.fingerprint }, { 'Idempotency-Key': randomUUID() });
  assert.equal(cancelled.status, 200, await cancelled.clone().text());
  assert.deepEqual(await seatsOf(bookingId), []);

  const other = await traveler('seat-after-cancel@example.com');
  const otherBooking = await confirmed(other, flight);
  assert.equal((await choose(other, otherBooking, { segmentIndex: 0, passengerIndex: 0, seatNumber: '1A' })).status, 200);
  const flightCancelled = await call('POST', `/flights/${flight}/cancel`, moderator, { confirmed: true }, { 'Idempotency-Key': randomUUID() });
  assert.equal(flightCancelled.status, 200, await flightCancelled.clone().text());
  assert.deepEqual(await seatsOf(otherBooking), []);
});

test('FLT-28 seat choice cannot commit against a concurrent cancellation or removed seat layout', async () => {
  for (const kind of ['Booking', 'Flight', 'Layout']) {
    const flight = await scheduled('2030-07-11', 6, layout);
    const owner = await traveler(`seat-parent-race-${kind.toLowerCase()}@example.com`);
    const bookingId = await confirmed(owner, flight);
    const response = await racing(async session => {
      if (kind === 'Booking') {
        await connection.collection('flightBookings').updateOne({ _id: new Types.ObjectId(bookingId) }, { $set: { status: 'Cancelled' }, $inc: { revision: 1 } }, { session });
      } else if (kind === 'Flight') {
        await connection.collection('flights').updateOne({ _id: new Types.ObjectId(flight) }, { $set: { status: 'Cancelled' }, $inc: { revision: 1 } }, { session });
      } else {
        await connection.collection('flights').updateOne({ _id: new Types.ObjectId(flight) }, { $set: { 'cabins.0.seatLayout': { firstRow: 10, lastRow: 12, letters: ['A', 'B'] } }, $inc: { revision: 1 } }, { session });
      }
    }, () => choose(owner, bookingId, { segmentIndex: 0, passengerIndex: 0, seatNumber: '1A' }));
    await expectCode(response, kind === 'Layout' ? 400 : 409, kind === 'Booking' ? 'BOOKING_NOT_CONFIRMED' : kind === 'Flight' ? 'SEAT_SELECTION_CLOSED' : 'INVALID_SEAT');
    assert.deepEqual(await seatsOf(bookingId), [], `${kind}: no stale assignment remains`);
  }
});

test('FLT-28 the owning operation rejects ineligible actors without relying on HTTP guards', async () => {
  const flight = await scheduled('2030-07-12', 6, layout);
  const owner = await traveler('seat-operation-actor@example.com');
  const bookingId = await confirmed(owner, flight);
  const actor = { id: owner.id, name: 'Owner', role: 'RegisteredUser', status: 'Active', preferredCurrency: 'USD', moderatorAssignment: null, mustChangePassword: false };
  for (const ineligible of [{ ...actor, role: 'Administrator' }, { ...actor, status: 'Suspended' }, { ...actor, mustChangePassword: true }]) {
    await assert.rejects(app.get(FlightSeatsService, { strict: false }).chooseSeat(ineligible, bookingId, { segmentIndex: 0, passengerIndex: 0, seatNumber: '1A' }, randomUUID(), new Date()), error => error.getStatus() === 403);
  }
  assert.deepEqual(await seatsOf(bookingId), []);
});

test('FLT-28 HTTP accepts multi-digit rows and rejects malformed or out-of-layout seats without altering the assignment', async () => {
  const flight = await scheduled('2030-08-01', 6, { firstRow: 1, lastRow: 999, letters: ['A', 'B', 'C'] });
  const owner = await traveler('seat-multi-digit@example.com');
  const bookingId = await confirmed(owner, flight);
  const target = { segmentIndex: 0, passengerIndex: 0 };
  for (const seatNumber of ['1A', '10A', '12C', '100B', '999A']) {
    const response = await choose(owner, bookingId, { ...target, seatNumber });
    assert.equal(response.status, 200, await response.clone().text());
    assert.deepEqual((await response.json()).passengers[0].seats, [{ segmentIndex: 0, seatNumber }]);
    const read = await call('GET', `/flight-bookings/${bookingId}`, owner.cookie);
    assert.equal(read.status, 200);
    assert.deepEqual((await read.json()).passengers[0].seats, [{ segmentIndex: 0, seatNumber }]);
    assert.deepEqual((await seatsOf(bookingId)).map(seat => seat.seatCode), [seatNumber]);
  }
  for (const seatNumber of ['0A', '01A', '1000A', '1dA', '1dDA', '12c', 'A12', '']) {
    const response = await choose(owner, bookingId, { ...target, seatNumber });
    assert.equal(response.status, 400, await response.clone().text());
    const body = await response.json();
    assert.equal(body.code, 'HTTP_400');
    assert.ok(body.fieldErrors.some(error => error.field === 'seatNumber' && error.code === 'matches'));
    assert.deepEqual((await seatsOf(bookingId)).map(seat => seat.seatCode), ['999A']);
  }
  await expectCode(await choose(owner, bookingId, { ...target, seatNumber: '12D' }), 400, 'INVALID_SEAT');
  assert.deepEqual((await seatsOf(bookingId)).map(seat => seat.seatCode), ['999A']);
});
