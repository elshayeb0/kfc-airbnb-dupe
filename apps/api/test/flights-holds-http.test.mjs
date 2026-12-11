import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { before, after, test } from 'node:test';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { AccountsService } from '../dist/modules/accounts/accounts.service.js';
import { FlightHoldsService } from '../dist/modules/flights/flight-holds.service.js';
import { startTestDatabase, testEnvironment } from './helpers.mjs';

let database, app, base, connection, adminCookie, moderator, traveler, otherTraveler, airline;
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
async function register(email) {
  assert.equal((await call('POST', '/auth/register', '', { name: `Traveler ${email}`, email, password: 'travel12345', consent: true })).status, 201);
  return login(email, 'travel12345');
}
async function scheduled(number, from, to, date, departure, arrival, capacity, fareUsdMinor) {
  const created = await call('POST', '/flights', moderator, { flightNumber: number, departureAirportCode: from, arrivalAirportCode: to, departureLocal: { date, time: departure }, arrivalLocal: { date, time: arrival } });
  assert.equal(created.status, 201);
  const { id } = await created.json();
  assert.equal((await call('POST', `/flights/${id}/cabins`, moderator, { cabinClass: 'Economy', capacity, fareUsdMinor, freeBagCount: 1, maxBagWeightKg: 23 })).status, 201);
  return id;
}
const adult = (overrides = {}) => ({ fullName: 'Ada Adult', birthDate: '1990-05-01', documentNumber: 'P1234567', extraBags: 0, bagWeightKg: 0, ...overrides });
const child = { fullName: 'Cleo Child', birthDate: '2022-03-10', documentNumber: 'P2222222', extraBags: 0, bagWeightKg: 0 };
const infant = { fullName: 'Ivo Infant', birthDate: '2029-06-01', documentNumber: 'P3333333', extraBags: 0, bagWeightKg: 0 };
const oneWay = (flightId, passengers) => ({ segments: [{ flightId, cabinClass: 'Economy' }], passengers });
const preview = (cookie, selection) => call('POST', '/flight-bookings', cookie, selection);
async function previewed(cookie, selection) {
  const response = await preview(cookie, selection);
  assert.equal(response.status, 200, JSON.stringify(await response.clone().json()));
  return response.json();
}
const hold = (cookie, selection, fingerprint, key) => call('POST', '/flight-bookings/hold', cookie, { selection, expectedPreviewFingerprint: fingerprint }, key === null ? {} : { 'Idempotency-Key': key });
const flightDoc = id => connection.collection('flights').findOne({ _id: new Types.ObjectId(id) });
async function fieldsOf(response) { return ((await response.json()).fieldErrors ?? []).map(error => error.field); }
async function errorCode(response) { return (await response.json()).code; }

let outbound, inbound, small, single, roundOut, roundBack;

before(async () => {
  database = await startTestDatabase();
  app = await createApplication(readConfig(testEnvironment(database)));
  await app.listen(0, '127.0.0.1'); base = await app.getUrl();
  connection = app.get(getConnectionToken());
  for (const model of Object.values(connection.models)) await model.createIndexes();
  await connection.models.Airport.collection.insertMany([
    { _id: 'CAI', name: 'Cairo International', cityId: 'CAIRO', countryCode: 'EG', timeZone: 'Africa/Cairo' },
    { _id: 'LHR', name: 'London Heathrow', cityId: 'LONDON', countryCode: 'GB', timeZone: 'Europe/London' },
  ]);
  await app.get(AccountsService, { strict: false }).seedAdministrator('admin@example.com', 'AdminPassword123');
  adminCookie = await login('admin@example.com', 'AdminPassword123');
  airline = await (await call('POST', '/airlines', adminCookie, { name: 'Air Test', code: 'AT' })).json();
  await call('POST', '/auth/register', '', { name: 'Moderator', email: 'mod@example.com', password: 'travel12345', consent: true });
  await connection.collection('users').updateOne({ emailNormalized: 'mod@example.com' }, { $set: { role: 'AirlineModerator', moderatorAssignment: { kind: 'Airline', providerId: new Types.ObjectId(airline.id) }, registrationConsent: null } });
  moderator = await login('mod@example.com', 'travel12345');
  assert.equal((await call('PUT', `/airlines/${airline.id}/baggage-policy`, moderator, { extraBagUnitPriceUsdMinor: 3000, maxExtraBagCount: 2 })).status, 200);
  assert.equal((await call('PUT', `/airlines/${airline.id}/cancellation-policy`, moderator, { tiers: [{ daysBefore: 7, refundPercentage: 100 }] })).status, 200);
  traveler = await register('traveler@example.com');
  otherTraveler = await register('other@example.com');
  outbound = await scheduled('AT100', 'CAI', 'LHR', '2030-01-20', '10:00', '14:30', 10, 20000);
  inbound = await scheduled('AT200', 'LHR', 'CAI', '2030-01-27', '09:00', '16:00', 10, 21000);
  small = await scheduled('AT300', 'CAI', 'LHR', '2030-01-21', '10:00', '14:30', 2, 20000);
  single = await scheduled('AT400', 'CAI', 'LHR', '2030-01-22', '10:00', '14:30', 1, 20000);
  roundOut = await scheduled('AT500', 'CAI', 'LHR', '2030-01-23', '10:00', '14:30', 5, 20000);
  roundBack = await scheduled('AT600', 'LHR', 'CAI', '2030-01-28', '09:00', '16:00', 1, 21000);
});
after(async () => { if (app) await app.close(); if (database) await database.server.stop(); });

test('FLT-19/21 preview prices adults, children, infants and extra baggage without reserving seats', async () => {
  const quote = await previewed(traveler, oneWay(outbound, [adult({ extraBags: 2, bagWeightKg: 20 }), child, infant]));
  assert.equal(quote.reservesInventory, false); assert.equal(quote.currency, 'USD');
  const [segment] = quote.segments;
  assert.deepEqual(segment.charges.map(charge => [charge.category, charge.seatCount, charge.fareUsdMinor, charge.baggageUsdMinor]), [['Adult', 1, 20000, 6000], ['Child', 1, 20000, 0], ['Infant', 0, 2000, 0]]);
  assert.equal(segment.seatCount, 2); assert.equal(segment.totalUsdMinor, 48000); assert.equal(quote.totalUsdMinor, 48000);
  assert.deepEqual(segment.baggagePolicy, { version: 1, extraBagUnitPriceUsdMinor: 3000, maxExtraBagCount: 2 });
  assert.equal(quote.cancellationPolicy.tiers[0].daysBefore, 7);
  assert.match(quote.fingerprint, /^[0-9a-f]{64}$/);
  assert.equal((await flightDoc(outbound)).cabins[0].heldSeats, 0);
  assert.equal(await connection.collection('flightBookings').countDocuments(), 0);
});

test('FLT-12 a round trip evaluates each passenger type on that leg\'s local departure date', async () => {
  // Born 25 January 2028: an infant on 20 January 2030, a two-year-old child on 27 January 2030.
  const birthdayInfant = { ...infant, birthDate: '2028-01-25' };
  const quote = await previewed(traveler, { segments: [{ flightId: outbound, cabinClass: 'Economy' }, { flightId: inbound, cabinClass: 'Economy' }], passengers: [adult(), birthdayInfant] });
  assert.deepEqual(quote.segments.map(segment => segment.charges[1].category), ['Infant', 'Child']);
  assert.deepEqual(quote.segments.map(segment => segment.seatCount), [1, 2]);
  assert.equal(quote.totalUsdMinor, 20000 + 2000 + 21000 + 21000);
});

test('FLT-12/19 invalid passenger mixes, baggage and routes are rejected', async () => {
  assert.equal(await errorCode(await preview(traveler, oneWay(outbound, [child]))), 'ADULT_REQUIRED');
  assert.equal(await errorCode(await preview(traveler, oneWay(outbound, [adult(), infant, { ...infant, documentNumber: 'P4' }]))), 'TOO_MANY_INFANTS');
  assert.equal(await errorCode(await preview(traveler, oneWay(outbound, [adult({ extraBags: 3, bagWeightKg: 10 })]))), 'TOO_MANY_EXTRA_BAGS');
  assert.equal(await errorCode(await preview(traveler, oneWay(outbound, [adult({ extraBags: 1, bagWeightKg: 30 })]))), 'INVALID_BAG_WEIGHT');
  assert.equal(await errorCode(await preview(traveler, oneWay(outbound, [adult({ birthDate: '2031-01-01' })]))), 'BIRTH_DATE_AFTER_TRAVEL');
  assert.equal(await errorCode(await preview(traveler, { segments: [{ flightId: outbound, cabinClass: 'Economy' }, { flightId: small, cabinClass: 'Economy' }], passengers: [adult()] })), 'NOT_A_ROUND_TRIP');
  assert.equal(await errorCode(await preview(traveler, oneWay(small, [adult(), adult({ documentNumber: 'P2' }), adult({ documentNumber: 'P3' })]))), 'INSUFFICIENT_SEATS');
  assert.equal((await preview(traveler, oneWay(outbound, [{ ...adult(), seat: '1A' }]))).status, 400);
  assert.equal((await preview('', oneWay(outbound, [adult()]))).status, 401);
  assert.equal((await preview(moderator, oneWay(outbound, [adult()]))).status, 403);
  assert.equal((await preview(traveler, oneWay(new Types.ObjectId().toHexString(), [adult()]))).status, 404);
});

test('FLT-22 hold reserves seats for exactly 10 minutes; the same key never extends it', async () => {
  const selection = oneWay(outbound, [adult({ extraBags: 1, bagWeightKg: 15 }), infant]);
  const quote = await previewed(traveler, selection);
  assert.equal(await errorCode(await hold(traveler, selection, quote.fingerprint, null)), 'IDEMPOTENCY_KEY_REQUIRED');
  const before = Date.now();
  const created = await hold(traveler, selection, quote.fingerprint, 'hold-1');
  assert.equal(created.status, 201);
  const booking = await created.json();
  assert.equal(booking.summary.status, 'PendingPayment'); assert.equal(booking.summary.reference, null);
  assert.equal(booking.summary.totalUsdMinor, 20000 + 3000 + 2000);
  const deadline = Date.parse(booking.summary.holdExpiresAt);
  assert.ok(deadline >= Math.floor(before / 1000) * 1000 + 600_000 && deadline <= Date.now() + 600_000);
  assert.deepEqual(booking.passengers.map(passenger => [passenger.fullName, passenger.extraBags, passenger.bagWeightKg]), [['Ada Adult', 1, 15], ['Ivo Infant', 0, 0]]);
  assert.equal((await flightDoc(outbound)).cabins[0].heldSeats, 1);
  const again = await hold(traveler, selection, quote.fingerprint, 'hold-1');
  assert.equal(again.status, 201);
  const replayed = await again.json();
  assert.equal(replayed.summary.id, booking.summary.id); assert.equal(replayed.summary.holdExpiresAt, booking.summary.holdExpiresAt);
  assert.equal((await flightDoc(outbound)).cabins[0].heldSeats, 1);
  assert.equal(await errorCode(await hold(traveler, oneWay(outbound, [adult()]), quote.fingerprint, 'hold-1')), 'IDEMPOTENCY_KEY_REUSED');
  const stored = await connection.collection('flightBookings').findOne({ _id: new Types.ObjectId(booking.summary.id) });
  assert.equal(stored.holdExpiresAtEpochSeconds - stored.holdCreatedAtEpochSeconds, 600);
  assert.equal(stored.inventoryClaims[0].disposition, 'Held');
});

test('FLT-22 a price change after the preview makes the hold stale', async () => {
  const selection = oneWay(small, [adult()]);
  const quote = await previewed(traveler, selection);
  assert.equal((await call('PATCH', `/flights/${small}/cabins/Economy`, moderator, { fareUsdMinor: 25000 })).status, 200);
  assert.equal(await errorCode(await hold(traveler, selection, quote.fingerprint, 'stale-1')), 'STALE_PREVIEW');
  assert.equal((await flightDoc(small)).cabins[0].heldSeats, 0);
});

test('FLT-22 two travelers racing for the last seat give exactly one hold', async () => {
  const selection = oneWay(single, [adult()]);
  const first = await previewed(traveler, selection);
  const second = await previewed(otherTraveler, selection);
  const results = await Promise.all([hold(traveler, selection, first.fingerprint, 'race-a'), hold(otherTraveler, selection, second.fingerprint, 'race-b')]);
  assert.deepEqual(results.map(response => response.status).sort(), [201, 409]);
  const stored = await flightDoc(single);
  assert.equal(stored.cabins[0].heldSeats, 1);
  assert.equal(await connection.collection('flightBookings').countDocuments({ 'segments.flightId': new Types.ObjectId(single) }), 1);
});

test('FLT-12/22 a round trip holds both legs or none', async () => {
  const selection = { segments: [{ flightId: roundOut, cabinClass: 'Economy' }, { flightId: roundBack, cabinClass: 'Economy' }], passengers: [adult()] };
  const quote = await previewed(traveler, selection);
  const created = await hold(traveler, selection, quote.fingerprint, 'round-1');
  assert.equal(created.status, 201);
  const booking = await created.json();
  assert.equal(booking.segments.length, 2);
  assert.equal((await flightDoc(roundOut)).cabins[0].heldSeats, 1); assert.equal((await flightDoc(roundBack)).cabins[0].heldSeats, 1);
  // The return leg is now full, so a second round trip cannot hold the outbound leg alone.
  const otherQuote = await preview(otherTraveler, selection);
  assert.equal(await errorCode(otherQuote), 'INSUFFICIENT_SEATS');
  assert.equal((await flightDoc(roundOut)).cabins[0].heldSeats, 1);
});

test('FLT-22/GEN-11 an overdue hold expires, releases its seats and is never revived by its key', async () => {
  const selection = oneWay(small, [adult()]);
  const quote = await previewed(traveler, selection);
  const booking = await (await hold(traveler, selection, quote.fingerprint, 'expire-1')).json();
  assert.equal((await flightDoc(small)).cabins[0].heldSeats, 1);
  const past = Math.floor(Date.now() / 1000) - 3600;
  await connection.collection('flightBookings').updateOne({ _id: new Types.ObjectId(booking.summary.id) }, { $set: { holdCreatedAtEpochSeconds: past, holdExpiresAtEpochSeconds: past + 600, holdExpiresAt: new Date((past + 600) * 1000) } });
  const replayed = await (await hold(traveler, selection, quote.fingerprint, 'expire-1')).json();
  assert.equal(replayed.summary.status, 'Expired'); assert.equal(replayed.summary.holdExpiresAt, null);
  const stored = await connection.collection('flightBookings').findOne({ _id: new Types.ObjectId(booking.summary.id) });
  assert.equal(stored.inventoryClaims[0].disposition, 'Released'); assert.ok(stored.inventoryReleasedAt instanceof Date);
  assert.equal(stored.flightMemberships[0].heldUntilRevision > stored.flightMemberships[0].heldFromRevision, true);
  assert.equal((await flightDoc(small)).cabins[0].heldSeats, 0);
});

test('FLT-19/22 impossible dates and missing nested input are 400 field errors at the DTO and the owning operation', async () => {
  const badBirth = oneWay(outbound, [adult({ birthDate: '1990-99-99' })]);
  const previewed400 = await preview(traveler, badBirth);
  assert.equal(previewed400.status, 400); assert.ok((await fieldsOf(previewed400)).includes('passengers.0.birthDate'));
  const leapless = await preview(traveler, oneWay(outbound, [adult({ birthDate: '1990-02-30' })]));
  assert.equal(leapless.status, 400);
  const badHold = await hold(traveler, badBirth, 'f'.repeat(64), 'bad-birth');
  assert.equal(badHold.status, 400); assert.ok((await fieldsOf(badHold)).includes('selection.passengers.0.birthDate'));
  const missing = await call('POST', '/flight-bookings/hold', traveler, { expectedPreviewFingerprint: 'f'.repeat(64) }, { 'Idempotency-Key': 'missing-selection' });
  assert.equal(missing.status, 400); assert.ok((await fieldsOf(missing)).includes('selection'));
  const holds = app.get(FlightHoldsService, { strict: false });
  const accountId = (await connection.collection('users').findOne({ emailNormalized: 'traveler@example.com' }))._id.toHexString();
  const actor = { id: accountId, name: 'Traveler', role: 'RegisteredUser', status: 'Active', preferredCurrency: 'USD', moderatorAssignment: null, mustChangePassword: false };
  const codeOf = promise => promise.then(() => null, error => error.response?.code);
  assert.equal(await codeOf(holds.preview(actor, badBirth, new Date())), 'INVALID_LOCAL_DATE');
  assert.equal(await codeOf(holds.hold(actor, { expectedPreviewFingerprint: 'x' }, 'direct-missing', { now: () => new Date() })), 'SELECTION_REQUIRED');
  assert.equal(await codeOf(holds.preview(actor, { segments: [], passengers: [adult()] }, new Date())), 'INVALID_SEGMENTS');
  assert.equal(await connection.collection('flightBookings').countDocuments({ clientRequestKey: { $in: ['bad-birth', 'missing-selection', 'direct-missing'] } }), 0);
});

test('FLT-12/22 when a round trip loses the race for the return leg, its outbound claim in the same transaction rolls back', async () => {
  const out = await scheduled('AT700', 'CAI', 'LHR', '2030-02-10', '10:00', '14:30', 5, 20000);
  const back = await scheduled('AT701', 'LHR', 'CAI', '2030-02-15', '09:00', '16:00', 1, 21000);
  const selection = { segments: [{ flightId: out, cabinClass: 'Economy' }, { flightId: back, cabinClass: 'Economy' }], passengers: [adult()] };
  // Both previews see one return seat, so both holds pass the quote; inside the transactions only one return claim can commit.
  const first = await previewed(traveler, selection);
  const second = await previewed(otherTraveler, selection);
  const results = await Promise.all([hold(traveler, selection, first.fingerprint, 'rollback-a'), hold(otherTraveler, selection, second.fingerprint, 'rollback-b')]);
  assert.deepEqual(results.map(response => response.status).sort(), [201, 409]);
  const loser = results.find(response => response.status === 409);
  assert.equal(await errorCode(loser), 'INSUFFICIENT_SEATS');
  assert.equal((await flightDoc(out)).cabins[0].heldSeats, 1, 'only the winner holds an outbound seat');
  assert.equal((await flightDoc(back)).cabins[0].heldSeats, 1);
  assert.equal(await connection.collection('flightBookings').countDocuments({ clientRequestKey: { $in: ['rollback-a', 'rollback-b'] } }), 1);
});

test('FLT-11..29 Swagger documents the Flights response shapes exactly as the API contract defines them', async () => {
  const openapi = await (await fetch(`${base}/api/openapi.json`)).json();
  const catalog = JSON.parse(readFileSync(fileURLToPath(new URL('../../../docs/api/foundation-contracts.json', import.meta.url)), 'utf8'));
  const pairs = [
    ['FlightPreview', 'FlightPreviewDto'], ['FlightBooking', 'FlightBookingDto'], ['BookingSummary', 'FlightBookingSummaryDto'], ['FlightSegmentQuote', 'FlightSegmentQuoteDto'],
    ['PassengerCharge', 'FlightPassengerChargeDto'], ['FlightBookingPage', 'FlightBookingPageDto'], ['CancellationQuote', 'FlightCancellationQuoteDto'], ['Refund', 'FlightRefundViewDto'],
    ['BookingRefundSummary', 'BookingRefundSummaryDto'], ['BookingCancellation', 'FlightBookingCancellationDto'], ['Author', 'FlightBookingOwnerDto'], ['Flight', 'FlightResponseDto'], ['Cabin', 'CabinViewDto'],
    ['FlightSearchResult', 'FlightSearchResultDto'], ['FlightPage', 'FlightPageDto'], ['Passenger', 'PassengerDto'], ['FlightSelection', 'FlightSelectionDto'], ['FlightHold', 'FlightHoldDto'],
  ];
  for (const [catalogShape, swaggerShape] of pairs) {
    const contract = catalog.$defs[catalogShape];
    const generated = openapi.components.schemas[swaggerShape];
    assert.ok(generated, `${swaggerShape} is in the Swagger document`);
    assert.deepEqual(Object.keys(generated.properties).sort(), Object.keys(contract.properties).sort(), `${swaggerShape} fields match catalog ${catalogShape}`);
    assert.deepEqual([...(generated.required ?? [])].sort(), [...contract.required].sort(), `${swaggerShape} required fields match catalog ${catalogShape}`);
  }
  const schemaOf = (path, method, status) => openapi.paths[path][method].responses[status].content['application/json'].schema.$ref;
  assert.equal(schemaOf('/api/flight-bookings', 'post', '200'), '#/components/schemas/FlightPreviewDto');
  assert.equal(schemaOf('/api/flight-bookings/hold', 'post', '201'), '#/components/schemas/FlightBookingDto');
  assert.equal(schemaOf('/api/flight-bookings', 'get', '200'), '#/components/schemas/FlightBookingPageDto');
  assert.equal(schemaOf('/api/flight-bookings/{id}', 'get', '200'), '#/components/schemas/FlightBookingDto');
  assert.equal(schemaOf('/api/flight-bookings/{id}/cancellation-quote', 'get', '200'), '#/components/schemas/FlightCancellationQuoteDto');
  assert.equal(schemaOf('/api/flight-bookings/{id}/cancel', 'post', '200'), '#/components/schemas/FlightBookingDto');
  assert.equal(schemaOf('/api/flights/{id}/bookings', 'get', '200'), '#/components/schemas/FlightBookingPageDto');
});

/** A server clock that returns the given instants in order, then keeps returning the last one. */
function scriptedClock(instants) {
  const remaining = [...instants];
  return { now: () => new Date((remaining.length > 1 ? remaining.shift() : remaining[0]).getTime()) };
}

test('FLT-22/GEN-11 each hold transaction attempt reads fresh server time: a delayed attempt cannot hold a departed flight or shorten the deadline', async () => {
  const holds = app.get(FlightHoldsService, { strict: false });
  const accountId = (await connection.collection('users').findOne({ emailNormalized: 'traveler@example.com' }))._id.toHexString();
  const actor = { id: accountId, name: 'Traveler', role: 'RegisteredUser', status: 'Active', preferredCurrency: 'USD', moderatorAssignment: null, mustChangePassword: false };
  const flightId = await scheduled('AT700', 'CAI', 'LHR', '2030-01-24', '10:00', '14:30', 3, 20000);
  const selection = oneWay(flightId, [adult()]);
  const quote = await previewed(traveler, selection);
  const departureAt = (await flightDoc(flightId)).departureAt;

  // The request is checked before departure, but its transaction attempt starts after departure.
  const departed = holds.hold(actor, { selection, expectedPreviewFingerprint: quote.fingerprint }, 'delayed-departed', scriptedClock([new Date(), new Date(departureAt.getTime() + 1000)]));
  await assert.rejects(departed, error => error.response?.code === 'FLIGHT_NOT_BOOKABLE');
  assert.equal(await connection.collection('flightBookings').countDocuments({ clientRequestKey: 'delayed-departed' }), 0);
  assert.equal((await flightDoc(flightId)).cabins[0].heldSeats, 0, 'a rejected attempt holds no seats');

  // A delayed attempt before departure gets the full 600 seconds from the attempt, not from the request.
  const requestedAt = new Date();
  const attemptAt = new Date(requestedAt.getTime() + 120_000);
  const created = await holds.hold(actor, { selection, expectedPreviewFingerprint: quote.fingerprint }, 'delayed-ok', scriptedClock([requestedAt, attemptAt]));
  const stored = await connection.collection('flightBookings').findOne({ clientRequestKey: 'delayed-ok' });
  assert.equal(stored.holdCreatedAtEpochSeconds, Math.floor(attemptAt.getTime() / 1000));
  assert.equal(stored.holdExpiresAt.getTime(), (Math.floor(attemptAt.getTime() / 1000) + 600) * 1000);
  assert.equal(created.summary.holdExpiresAt, stored.holdExpiresAt.toISOString());

  // A later replay with the same key returns the same hold and never extends it.
  const later = new Date(attemptAt.getTime() + 300_000);
  const replayed = await holds.hold(actor, { selection, expectedPreviewFingerprint: quote.fingerprint }, 'delayed-ok', scriptedClock([later]));
  assert.deepEqual([replayed.summary.id, replayed.summary.holdExpiresAt], [created.summary.id, created.summary.holdExpiresAt]);
  assert.equal(await connection.collection('flightBookings').countDocuments({ clientRequestKey: 'delayed-ok' }), 1);
});
