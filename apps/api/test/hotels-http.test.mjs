import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { AccountsService } from '../dist/modules/accounts/accounts.service.js';
import { hashPassword } from '../dist/modules/accounts/passwords.js';
import { HOTEL_SEARCH_OPERATIONS } from '../dist/modules/hotels/contracts.js';
import { HotelsService } from '../dist/modules/hotels/hotels.service.js';
import { policyRefundUsdMinor } from '../dist/modules/payments/settlement-rules.js';
import { hotelDefinitions } from '../dist/modules/hotels/persistence/hotels.schemas.js';
import { buildCollectionValidator } from '../dist/setup/collection-validator.js';
import { startTestDatabase, testEnvironment } from './helpers.mjs';

// HTL-CATALOG HTTP scenarios: real cookies, real guards and an isolated, disposable MongoDB replica set.
// Hold/confirmation rows are inserted directly because HTL-HOLD does not exist yet; they stand in for its output.
let database, app, base, connection, adminCookie, travellerCookie;
const ORIGIN = 'http://localhost:3000';
const PASSWORD = 'travel12345';
const profile = { name: 'Nile View', address: '1 Corniche', description: 'River hotel', cityId: 'CAI', countryCode: 'EG', starClass: 4, amenities: ['WiFi'] };
const policies = { checkInTime: '14:00', checkOutTime: '11:00', tiers: [{ daysBefore: 7, refundPercentage: 100 }] };

function cookies(response) { return response.headers.getSetCookie().map(value => value.split(';')[0]).join('; '); }

/** Every POST gets a fresh Idempotency-Key unless the test passes its own `key`, or `key: null` to send none. */
async function call(method, path, options = {}) {
  const key = options.key === undefined ? (method === 'POST' ? `key-${new Types.ObjectId()}` : undefined) : options.key;
  const headers = {
    ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(options.origin === false ? {} : { Origin: ORIGIN }),
    ...(options.cookie ? { Cookie: options.cookie } : {}), ...(key ? { 'Idempotency-Key': key } : {}),
  };
  const response = await fetch(`${base}/api${path}`, { method, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function login(email) {
  const response = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN }, body: JSON.stringify({ email, password: PASSWORD }) });
  assert.equal(response.status, 200, `login ${email}`);
  return cookies(response);
}

/** A logged-in moderator plus the user id, so a test can change the account state. */
async function moderatorAccount(hotelId) {
  const cookie = await moderatorFor(hotelId);
  const user = await connection.collection('users').find({ 'moderatorAssignment.providerId': new Types.ObjectId(hotelId) }).sort({ _id: -1 }).limit(1).next();
  return { cookie, userId: user._id };
}

async function moderatorFor(hotelId) {
  const email = `moderator-${new Types.ObjectId()}@example.com`;
  const now = new Date();
  await connection.collection('users').insertOne({ name: 'Moderator', email, emailNormalized: email, passwordHash: await hashPassword(PASSWORD), phone: null, preferredCurrency: 'USD', role: 'HotelModerator', status: 'Active', moderatorAssignment: { kind: 'Hotel', providerId: new Types.ObjectId(hotelId) }, registrationConsent: null, mustChangePassword: false, failedLoginCount: 0, lockedUntil: null, revision: 0, eligibilityEpoch: 0, eligibilityChangedAt: now, createdAt: now, updatedAt: now });
  return login(email);
}

/** Creates a hotel through the API and returns its id plus a cookie for its assigned moderator. */
async function hotelWithModerator(overrides, configure) {
  const created = await call('POST', '/hotels', { cookie: adminCookie, body: { ...profile, ...overrides } });
  assert.equal(created.status, 201);
  const moderator = await moderatorFor(created.body.id);
  if (configure) assert.equal((await call('PUT', `/hotels/${created.body.id}/policies`, { cookie: moderator, body: policies })).status, 200);
  return { id: created.body.id, moderator };
}

async function roomIn(hotel, body, ranges) {
  const created = await call('POST', `/hotels/${hotel.id}/rooms`, { cookie: hotel.moderator, body });
  assert.equal(created.status, 201);
  if (ranges.length > 0) assert.equal((await call('POST', `/hotels/${hotel.id}/rooms/${created.body.id}/availability`, { cookie: hotel.moderator, body: { ranges } })).status, 201);
  return created.body.id;
}

/** Stand-in for HTL-HOLD output: a booking plus its room-night claims. */
async function claim(roomId, status, state, nights, reference) {
  const bookingId = new Types.ObjectId();
  await connection.collection('hotelBookings').insertOne({ _id: bookingId, ownerId: new Types.ObjectId(), clientRequestKey: bookingId.toString(), status, ...(reference ? { reference } : {}), rooms: [{ roomId: new Types.ObjectId(roomId) }] });
  const holdExpiresAt = state === 'Held' ? new Date(Date.now() + 10 * 60 * 1000) : null;
  await connection.collection('roomNightInventory').insertMany(nights.map(stayDate => ({ roomId: new Types.ObjectId(roomId), bookingId, stayDate, state, holdExpiresAt })));
}

before(async () => {
  database = await startTestDatabase();
  app = await createApplication(readConfig(testEnvironment(database)));
  await app.listen(0, '127.0.0.1'); base = await app.getUrl();
  connection = app.get(getConnectionToken());
  for (const model of Object.values(connection.models)) await model.createIndexes();
  await connection.collection('countries').insertOne({ _id: 'EG', name: 'Egypt', currencyCode: 'EGP' });
  await connection.collection('cities').insertMany([{ _id: 'CAI', name: 'Cairo', countryCode: 'EG' }, { _id: 'ALX', name: 'Alexandria', countryCode: 'EG' }]);
  await connection.collection('airports').insertOne({ _id: 'CAI', name: 'Cairo International', cityId: 'CAI', countryCode: 'EG', timeZone: 'Africa/Cairo' });
  await app.get(AccountsService).seedAdministrator('hotel-admin@example.com', PASSWORD);
  adminCookie = await login('hotel-admin@example.com');
  const registered = await fetch(`${base}/api/auth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN }, body: JSON.stringify({ name: 'Traveller', email: 'hotel-traveller@example.com', password: PASSWORD, consent: true }) });
  assert.equal(registered.status, 201);
  travellerCookie = await login('hotel-traveller@example.com');
});
after(async () => { if (app) await app.close(); if (database) await database.server.stop(); });

test('HTL-01/02/09/10 hotel profile and policies over HTTP with guards and public reads', async () => {
  assert.equal((await call('POST', '/hotels', { body: profile })).status, 401);
  const noOrigin = await call('POST', '/hotels', { cookie: adminCookie, body: profile, origin: false });
  assert.deepEqual([noOrigin.status, noOrigin.body.code], [403, 'ORIGIN_REJECTED']);
  const traveller = await call('POST', '/hotels', { cookie: travellerCookie, body: profile });
  assert.deepEqual([traveller.status, traveller.body.code], [403, 'ROLE_FORBIDDEN']);
  const unknownField = await call('POST', '/hotels', { cookie: adminCookie, body: { ...profile, status: 'Deactivated' } });
  assert.equal(unknownField.status, 400); assert.ok(unknownField.body.fieldErrors.some(error => error.field === 'status'));
  const created = await call('POST', '/hotels', { cookie: adminCookie, body: profile });
  assert.equal(created.status, 201); assert.equal(created.body.policies, null); assert.equal(created.body.bookable, false);
  const hotelId = created.body.id;

  const publicRead = await call('GET', `/hotels/${hotelId}`);
  assert.equal(publicRead.status, 200); assert.equal(publicRead.body.name, 'Nile View'); assert.equal(publicRead.body.averageRating, null);
  assert.deepEqual([(await call('GET', '/hotels/not-an-id')).status, (await call('GET', '/hotels/not-an-id')).body.code], [404, 'HOTEL_NOT_FOUND']);

  const moderator = await moderatorFor(hotelId);
  const other = await moderatorFor(new Types.ObjectId().toString());
  assert.equal((await call('PATCH', `/hotels/${hotelId}`, { cookie: moderator, body: { name: 'Renamed' } })).body.name, 'Renamed');
  assert.equal((await call('PATCH', `/hotels/${hotelId}`, { cookie: other, body: { name: 'Stolen' } })).body.code, 'PROVIDER_FORBIDDEN');
  assert.equal((await call('PATCH', `/hotels/${hotelId}`, { cookie: adminCookie, body: { name: 'Admin' } })).body.code, 'ROLE_FORBIDDEN');
  assert.equal((await call('PATCH', `/hotels/${hotelId}`, { cookie: moderator, body: {} })).body.code, 'HOTEL_PATCH_EMPTY');

  const configured = await call('PUT', `/hotels/${hotelId}/policies`, { cookie: moderator, body: policies });
  assert.equal(configured.status, 200); assert.equal(configured.body.policies.version, 1); assert.equal(configured.body.bookable, true);
  assert.equal((await call('PUT', `/hotels/${hotelId}/policies`, { cookie: moderator, body: policies })).body.policies.version, 1);
  const badTime = await call('PUT', `/hotels/${hotelId}/policies`, { cookie: moderator, body: { ...policies, checkInTime: '25:00' } });
  assert.equal(badTime.status, 400); assert.ok(badTime.body.fieldErrors.some(error => error.field === 'checkInTime'));

  await connection.collection('reviews').insertMany([
    { hotelId: new Types.ObjectId(hotelId), hotelBookingId: new Types.ObjectId(), authorId: new Types.ObjectId(), rating: 4, moderationState: 'Visible', deletedAt: null },
    { hotelId: new Types.ObjectId(hotelId), hotelBookingId: new Types.ObjectId(), authorId: new Types.ObjectId(), rating: 5, moderationState: 'Visible', deletedAt: null },
    { hotelId: new Types.ObjectId(hotelId), hotelBookingId: new Types.ObjectId(), authorId: new Types.ObjectId(), rating: 1, moderationState: 'Hidden', deletedAt: null },
  ]);
  const rated = (await call('GET', `/hotels/${hotelId}`)).body;
  assert.deepEqual([rated.averageRating, rated.ratingCount], [4.5, 2]);

  await connection.collection('hotels').updateOne({ _id: new Types.ObjectId(hotelId) }, { $set: { status: 'Deactivated' } });
  assert.equal((await call('GET', `/hotels/${hotelId}`)).status, 404);
});

test('HTL-03/04/05/06/08 rooms, calendar ranges and the moderator calendar respect reservations', async () => {
  const hotel = await hotelWithModerator({ name: 'Calendar Inn' }, true);
  const roomId = await roomIn(hotel, { roomNumber: '101', type: 'Double', bedCount: 1, maxOccupancy: 2, nightlyPriceUsdMinor: 10000 }, [{ startDate: '2030-01-01', endDate: '2030-01-11' }]);
  const duplicate = await call('POST', `/hotels/${hotel.id}/rooms`, { cookie: hotel.moderator, body: { roomNumber: '101', type: 'Single', bedCount: 1, maxOccupancy: 1, nightlyPriceUsdMinor: 5000 } });
  assert.deepEqual([duplicate.status, duplicate.body.code], [409, 'HOTEL_ROOM_NUMBER_TAKEN']);
  assert.equal((await call('POST', `/hotels/${hotel.id}/rooms`, { cookie: hotel.moderator, body: { roomNumber: '102', type: 'Single', bedCount: 1, maxOccupancy: 1, nightlyPriceUsdMinor: 0 } })).status, 400);
  assert.equal((await call('POST', `/hotels/${hotel.id}/rooms`, { cookie: travellerCookie, body: { roomNumber: '103', type: 'Single', bedCount: 1, maxOccupancy: 1, nightlyPriceUsdMinor: 100 } })).body.code, 'ROLE_FORBIDDEN');

  const rangePath = `/hotels/${hotel.id}/rooms/${roomId}/availability`;
  const overlap = await call('POST', rangePath, { cookie: hotel.moderator, body: { ranges: [{ startDate: '2030-01-10', endDate: '2030-01-12' }] } });
  assert.deepEqual([overlap.status, overlap.body.code], [409, 'HOTEL_AVAILABILITY_OVERLAP']);
  assert.equal((await call('POST', rangePath, { cookie: hotel.moderator, body: { ranges: [{ startDate: '2030-01-12', endDate: '2030-01-12' }] } })).body.code, 'HOTEL_DATE_RANGE_INVALID');
  assert.equal((await call('POST', rangePath, { cookie: hotel.moderator, body: { ranges: [{ startDate: '2030-02-30', endDate: '2030-03-02' }] } })).status, 400);
  const touching = await call('POST', rangePath, { cookie: hotel.moderator, body: { ranges: [{ startDate: '2030-01-11', endDate: '2030-01-13' }] } });
  assert.equal(touching.status, 201); assert.equal(touching.body.bookableRanges.length, 2);

  await claim(roomId, 'Confirmed', 'Booked', ['2030-01-03', '2030-01-04'], 'HTL-TEST-0001');
  await claim(roomId, 'PendingPayment', 'Held', ['2030-01-06'], null);
  const removeConfirmed = await call('PATCH', rangePath, { cookie: hotel.moderator, body: { bookableRanges: [{ startDate: '2030-01-05', endDate: '2030-01-13' }], blockedRanges: [] } });
  assert.deepEqual([removeConfirmed.status, removeConfirmed.body.code], [409, 'HOTEL_AVAILABILITY_CONFIRMED_REMOVAL']);
  const blockHeld = await call('PATCH', rangePath, { cookie: hotel.moderator, body: { bookableRanges: [{ startDate: '2030-01-01', endDate: '2030-01-13' }], blockedRanges: [{ startDate: '2030-01-06', endDate: '2030-01-07' }] } });
  assert.deepEqual([blockHeld.status, blockHeld.body.code], [409, 'HOTEL_BLOCK_OVERLAPS_RESERVATION']);
  // Removing bookability under the live hold is allowed; the hold itself stays.
  const replaced = await call('PATCH', rangePath, { cookie: hotel.moderator, body: { bookableRanges: [{ startDate: '2030-01-01', endDate: '2030-01-06' }, { startDate: '2030-01-07', endDate: '2030-01-11' }], blockedRanges: [{ startDate: '2030-01-09', endDate: '2030-01-10' }] } });
  assert.equal(replaced.status, 200);
  assert.deepEqual(replaced.body.blockedRanges, [{ startDate: '2030-01-09', endDate: '2030-01-10' }]);

  const calendar = await call('GET', `/hotels/${hotel.id}/availability?startDate=2030-01-03&endDate=2030-01-11`, { cookie: hotel.moderator });
  assert.equal(calendar.status, 200); assert.equal(calendar.body.total, 8); assert.equal(calendar.body.pageSize, 10);
  assert.deepEqual(calendar.body.items.map(cell => cell.status), ['Booked', 'Booked', 'Available', 'Held', 'Available', 'Available', 'Blocked', 'Available']);
  assert.ok(calendar.body.items.every(cell => cell.roomId === roomId && cell.roomNumber === '101'), 'calendar identifies the room by id and human-readable number');
  assert.equal(calendar.body.items[0].reservationReference, 'HTL-TEST-0001');
  assert.equal(calendar.body.items[3].reservationReference, null); assert.ok(calendar.body.items[3].holdExpiresAt);
  const outside = await call('GET', `/hotels/${hotel.id}/availability?startDate=2030-01-13&endDate=2030-01-14`, { cookie: hotel.moderator });
  assert.equal(outside.body.items[0].status, 'Unavailable');
  assert.equal((await call('GET', `/hotels/${hotel.id}/availability?startDate=2030-01-03&endDate=2030-01-11`)).status, 401);
  assert.equal((await call('GET', `/hotels/${hotel.id}/availability?startDate=2030-01-03&endDate=2030-01-11`, { cookie: await moderatorFor(new Types.ObjectId().toString()) })).body.code, 'PROVIDER_FORBIDDEN');

  const roomPath = `/hotels/${hotel.id}/rooms/${roomId}`;
  assert.equal((await call('PATCH', roomPath, { cookie: hotel.moderator, body: { status: 'Deactivated' } })).body.code, 'HOTEL_ROOM_RESERVED');
  assert.equal((await call('DELETE', roomPath, { cookie: hotel.moderator, body: { confirmed: true } })).body.code, 'HOTEL_ROOM_HAS_RESERVATIONS');
  const repriced = await call('PATCH', roomPath, { cookie: hotel.moderator, body: { nightlyPriceUsdMinor: 12000, maxOccupancy: 3 } });
  assert.deepEqual([repriced.status, repriced.body.nightlyPriceUsdMinor, repriced.body.maxOccupancy], [200, 12000, 3]);
  assert.equal((await connection.collection('rooms').findOne({ _id: new Types.ObjectId(roomId) })).priceVersion, 1);
  assert.equal((await call('PATCH', roomPath, { cookie: hotel.moderator, body: {} })).body.code, 'HOTEL_ROOM_PATCH_EMPTY');

  const spareId = await roomIn(hotel, { roomNumber: '102', type: 'Single', bedCount: 1, maxOccupancy: 1, nightlyPriceUsdMinor: 5000 }, [{ startDate: '2030-01-01', endDate: '2030-01-05' }]);
  assert.equal((await call('DELETE', `/hotels/${hotel.id}/rooms/${spareId}`, { cookie: hotel.moderator, body: { confirmed: false } })).status, 400);
  assert.equal((await call('DELETE', `/hotels/${hotel.id}/rooms/${spareId}`, { cookie: hotel.moderator, body: { confirmed: true } })).status, 204);
  assert.equal(await connection.collection('roomAvailabilityRanges').countDocuments({ roomId: new Types.ObjectId(spareId) }), 0);
  assert.equal((await call('PATCH', `/hotels/${hotel.id}/rooms/${spareId}`, { cookie: hotel.moderator, body: { type: 'Gone' } })).status, 404);
});

test('HTL-11/12/15 search counts whole-stay free rooms, capacity, price, rating and sorting', async () => {
  const nile = await hotelWithModerator({ name: 'Search Nile', cityId: 'CAI' }, true);
  const twin = await roomIn(nile, { roomNumber: 'A1', type: 'Twin', bedCount: 2, maxOccupancy: 2, nightlyPriceUsdMinor: 10000 }, [{ startDate: '2030-02-01', endDate: '2030-03-01' }]);
  await roomIn(nile, { roomNumber: 'A2', type: 'Family', bedCount: 3, maxOccupancy: 4, nightlyPriceUsdMinor: 25000 }, [{ startDate: '2030-02-01', endDate: '2030-03-01' }]);
  const budget = await hotelWithModerator({ name: 'Search Budget', cityId: 'CAI' }, true);
  const budgetRoom = await roomIn(budget, { roomNumber: 'B1', type: 'Double', bedCount: 1, maxOccupancy: 2, nightlyPriceUsdMinor: 8000 }, [{ startDate: '2030-02-01', endDate: '2030-02-10' }]);
  assert.equal((await call('PATCH', `/hotels/${budget.id}/rooms/${budgetRoom}/availability`, { cookie: budget.moderator, body: { bookableRanges: [{ startDate: '2030-02-01', endDate: '2030-02-10' }], blockedRanges: [{ startDate: '2030-02-05', endDate: '2030-02-06' }] } })).status, 200);
  const unconfigured = await hotelWithModerator({ name: 'Search Unconfigured', cityId: 'CAI' }, false);
  await roomIn(unconfigured, { roomNumber: 'C1', type: 'Double', bedCount: 1, maxOccupancy: 2, nightlyPriceUsdMinor: 1000 }, [{ startDate: '2030-02-01', endDate: '2030-03-01' }]);
  await connection.collection('reviews').insertOne({ hotelId: new Types.ObjectId(nile.id), hotelBookingId: new Types.ObjectId(), authorId: new Types.ObjectId(), rating: 5, moderationState: 'Visible', deletedAt: null });

  const search = async query => call('GET', `/hotels/search?${new URLSearchParams(query)}`);
  const stay = { cityId: 'CAI', checkInDate: '2030-02-02', checkOutDate: '2030-02-04' };
  const names = page => page.body.items.map(hotel => hotel.name);

  const byPrice = await search({ ...stay, guests: '2', sort: 'PriceAsc' });
  assert.equal(byPrice.status, 200); assert.deepEqual(names(byPrice), ['Search Budget', 'Search Nile']);
  assert.deepEqual(byPrice.body.items.map(hotel => hotel.cheapestQualifyingNightlyPriceUsdMinor), [8000, 10000]);
  assert.deepEqual(names(await search({ ...stay, guests: '2', sort: 'PriceDesc' })), ['Search Nile', 'Search Budget']);
  assert.deepEqual(names(await search({ ...stay, guests: '5' })), []);
  assert.deepEqual(names(await search({ ...stay, guests: '5', rooms: '2' })), ['Search Nile']);
  assert.deepEqual(names(await search({ cityId: 'CAI', checkInDate: '2030-02-04', checkOutDate: '2030-02-07', guests: '1' })), ['Search Nile']);
  assert.deepEqual(names(await search({ ...stay, guests: '1', minNightlyPriceUsdMinor: '9000' })), ['Search Nile']);
  assert.deepEqual(names(await search({ ...stay, guests: '1', maxNightlyPriceUsdMinor: '8000' })), ['Search Budget']);
  assert.deepEqual(names(await search({ ...stay, guests: '1', minRating: '4' })), ['Search Nile']);
  assert.deepEqual(names(await search({ countryCode: 'EG', checkInDate: '2030-02-02', checkOutDate: '2030-02-04', guests: '1', sort: 'RatingDesc' })), ['Search Nile', 'Search Budget']);

  assert.equal((await search({ checkInDate: '2030-02-02', checkOutDate: '2030-02-04', guests: '1' })).body.code, 'HOTEL_SEARCH_LOCATION_REQUIRED');
  assert.equal((await search({ ...stay, checkOutDate: '2030-02-02', guests: '1' })).body.code, 'HOTEL_STAY_DATES_INVALID');
  assert.equal((await search({ ...stay, checkInDate: '2020-01-01', guests: '1' })).body.code, 'HOTEL_STAY_IN_PAST');
  assert.equal((await search({ ...stay, guests: '1', minNightlyPriceUsdMinor: '9000', maxNightlyPriceUsdMinor: '100' })).body.code, 'HOTEL_SEARCH_PRICE_RANGE_INVALID');
  assert.equal((await search({ ...stay, checkInDate: '2030-02-30', guests: '1' })).status, 400);
  assert.equal((await search({ ...stay, guests: '1', unexpected: 'x' })).status, 400);

  // ITN-25: the exported operation gives other domains the same results as the HTTP search, through the token only.
  const exported = app.get(HOTEL_SEARCH_OPERATIONS, { strict: false });
  const crossDomain = await exported.searchStays({ cityId: 'CAI', checkInDate: '2030-02-02', checkOutDate: '2030-02-04', guests: 2, rooms: 1, page: 1 }, new Date());
  assert.deepEqual(crossDomain, (await search({ ...stay, guests: '2' })).body);
  await assert.rejects(exported.searchStays({ cityId: 'CAI', checkInDate: '2020-02-02', checkOutDate: '2020-02-04', guests: 1, rooms: 1, page: 1 }, new Date()),
    error => error.getResponse().code === 'HOTEL_STAY_IN_PAST');

  const listed = await call('GET', `/hotels/${nile.id}/rooms/available?checkInDate=2030-02-02&checkOutDate=2030-02-04`);
  assert.equal(listed.status, 200); assert.equal(listed.body.total, 2);
  assert.deepEqual(listed.body.items.map(room => [room.roomNumber, room.stayTotalUsdMinor]), [['A1', 20000], ['A2', 50000]]);

  // A live hold on one night of A1 makes it unavailable for the whole stay; A2 now sets the cheapest price.
  await claim(twin, 'PendingPayment', 'Held', ['2030-02-03'], null);
  const afterHold = await call('GET', `/hotels/${nile.id}/rooms/available?checkInDate=2030-02-02&checkOutDate=2030-02-04`);
  assert.deepEqual(afterHold.body.items.map(room => room.roomNumber), ['A2']);
  const detail = await call('GET', `/hotels/${nile.id}?checkInDate=2030-02-02&checkOutDate=2030-02-04&guests=2`);
  assert.equal(detail.body.cheapestQualifyingNightlyPriceUsdMinor, 25000);
  assert.equal((await call('GET', `/hotels/${nile.id}?checkInDate=2030-02-02`)).status, 400);
  assert.equal((await call('GET', `/hotels/${unconfigured.id}/rooms/available?checkInDate=2030-02-02&checkOutDate=2030-02-04`)).body.total, 0);
  assert.equal((await call('GET', `/hotels/${nile.id}/rooms/available?checkInDate=2020-02-02&checkOutDate=2020-02-04`)).body.code, 'HOTEL_STAY_IN_PAST');
});

test('HTL-05/06 concurrent calendar replacements serialize on the room guard and never mix ranges', async () => {
  const hotel = await hotelWithModerator({ name: 'Race Inn' }, true);
  const roomId = await roomIn(hotel, { roomNumber: 'R1', type: 'Double', bedCount: 1, maxOccupancy: 2, nightlyPriceUsdMinor: 9000 }, [{ startDate: '2030-04-01', endDate: '2030-04-30' }]);
  await claim(roomId, 'Confirmed', 'Booked', ['2030-04-10'], 'HTL-RACE-0001');
  const path = `/hotels/${hotel.id}/rooms/${roomId}/availability`;
  const first = { bookableRanges: [{ startDate: '2030-04-01', endDate: '2030-04-15' }], blockedRanges: [{ startDate: '2030-04-02', endDate: '2030-04-03' }] };
  const second = { bookableRanges: [{ startDate: '2030-04-05', endDate: '2030-04-20' }, { startDate: '2030-05-01', endDate: '2030-05-05' }], blockedRanges: [] };
  const results = await Promise.all([call('PATCH', path, { cookie: hotel.moderator, body: first }), call('PATCH', path, { cookie: hotel.moderator, body: second })]);
  assert.deepEqual(results.map(result => result.status), [200, 200]);
  const stored = await connection.collection('roomAvailabilityRanges').find({ roomId: new Types.ObjectId(roomId) }).sort({ kind: 1, startDate: 1 }).toArray();
  const shape = stored.map(range => ({ kind: range.kind, startDate: range.startDate, endDate: range.endDate }));
  const asStored = change => [...change.blockedRanges.map(range => ({ kind: 'Blocked', ...range })), ...change.bookableRanges.map(range => ({ kind: 'Bookable', ...range }))];
  assert.ok([JSON.stringify(asStored(first)), JSON.stringify(asStored(second))].includes(JSON.stringify(shape)), `ranges are exactly one request's calendar: ${JSON.stringify(shape)}`);
  // Whichever request won, the confirmed night is still bookable.
  assert.ok(stored.some(range => range.kind === 'Bookable' && range.startDate <= '2030-04-10' && '2030-04-10' < range.endDate));
});

test('HTL-12 price is the cheapest room that can join a feasible selection; price filters are inclusive', async () => {
  const hotel = await hotelWithModerator({ name: 'Feasible Price', cityId: 'CAI' }, true);
  const window = [{ startDate: '2031-05-01', endDate: '2031-06-01' }];
  for (const room of [{ roomNumber: 'S1', maxOccupancy: 1, nightlyPriceUsdMinor: 1000 }, { roomNumber: 'F4', maxOccupancy: 4, nightlyPriceUsdMinor: 10000 }]) {
    const created = await call('POST', `/hotels/${hotel.id}/rooms`, { cookie: hotel.moderator, body: { ...room, type: 'Standard', bedCount: 1 } });
    assert.equal((await call('POST', `/hotels/${hotel.id}/rooms/${created.body.id}/availability`, { cookie: hotel.moderator, body: { ranges: window } })).status, 201);
  }
  const search = async query => (await call('GET', `/hotels/search?${new URLSearchParams({ cityId: 'CAI', checkInDate: '2031-05-02', checkOutDate: '2031-05-04', ...query })}`)).body.items
    .filter(item => item.id === hotel.id);
  // Four guests in one room: only the $100 four-person room fits, so the $10 single never sets the price.
  assert.deepEqual((await search({ guests: '4' })).map(item => item.cheapestQualifyingNightlyPriceUsdMinor), [10000]);
  assert.deepEqual(await search({ guests: '4', maxNightlyPriceUsdMinor: '2000' }), [], 'a $20 maximum must not pass');
  assert.equal((await search({ guests: '4', maxNightlyPriceUsdMinor: '10000' })).length, 1, 'maximum is inclusive');
  assert.equal((await search({ guests: '4', minNightlyPriceUsdMinor: '10000' })).length, 1, 'minimum is inclusive');
  assert.deepEqual(await search({ guests: '4', minNightlyPriceUsdMinor: '10001' }), []);
  // Two guests in two rooms: the single plus the four-person room is feasible, so the single qualifies.
  assert.deepEqual((await search({ guests: '2', rooms: '2' })).map(item => item.cheapestQualifyingNightlyPriceUsdMinor), [1000]);
  assert.equal((await call('GET', `/hotels/${hotel.id}?checkInDate=2031-05-02&checkOutDate=2031-05-04&guests=4`)).body.cheapestQualifyingNightlyPriceUsdMinor, 10000);
  assert.equal((await call('GET', `/hotels/${hotel.id}/rooms/available?checkInDate=2031-05-02&checkOutDate=2031-05-04&guests=4`)).body.total, 2, 'free-room list is not filtered by the party');
});

test('HTL-01/03/04 Idempotency-Key replays the same result, conflicts on changed input and survives races', async () => {
  const body = { ...profile, name: 'Keyed Hotel' };
  const first = await call('POST', '/hotels', { cookie: adminCookie, key: 'hotel-key-1', body });
  assert.equal(first.status, 201);
  const replay = await call('POST', '/hotels', { cookie: adminCookie, key: 'hotel-key-1', body });
  assert.deepEqual([replay.status, replay.body.id], [201, first.body.id]);
  assert.equal(await connection.collection('hotels').countDocuments({ name: 'Keyed Hotel' }), 1);
  const changed = await call('POST', '/hotels', { cookie: adminCookie, key: 'hotel-key-1', body: { ...body, starClass: 5 } });
  assert.deepEqual([changed.status, changed.body.code], [409, 'STATE_CONFLICT']);
  const missing = await call('POST', '/hotels', { cookie: adminCookie, key: null, body });
  assert.equal(missing.status, 400); assert.ok(missing.body.fieldErrors.some(error => error.field === 'Idempotency-Key'));
  const raced = await Promise.all([1, 2, 3].map(() => call('POST', '/hotels', { cookie: adminCookie, key: 'hotel-race', body: { ...profile, name: 'Raced Hotel' } })));
  assert.deepEqual(raced.map(result => result.status), [201, 201, 201]);
  assert.equal(new Set(raced.map(result => result.body.id)).size, 1);
  assert.equal(await connection.collection('hotels').countDocuments({ name: 'Raced Hotel' }), 1);

  const hotel = await hotelWithModerator({ name: 'Keyed Rooms' }, true);
  const room = { roomNumber: 'K1', type: 'Double', bedCount: 1, maxOccupancy: 2, nightlyPriceUsdMinor: 5000 };
  const roomFirst = await call('POST', `/hotels/${hotel.id}/rooms`, { cookie: hotel.moderator, key: 'room-key', body: room });
  const roomReplay = await call('POST', `/hotels/${hotel.id}/rooms`, { cookie: hotel.moderator, key: 'room-key', body: room });
  assert.deepEqual([roomFirst.status, roomReplay.status, roomReplay.body.id], [201, 201, roomFirst.body.id]);
  assert.equal((await call('POST', `/hotels/${hotel.id}/rooms`, { cookie: hotel.moderator, key: 'room-key', body: { ...room, roomNumber: 'K2' } })).body.code, 'STATE_CONFLICT');
  const colleague = await moderatorFor(hotel.id);
  assert.equal((await call('POST', `/hotels/${hotel.id}/rooms`, { cookie: colleague, key: 'room-key', body: { ...room, roomNumber: 'K3' } })).status, 201, 'keys are scoped to the actor');
  const racedRooms = await Promise.all([1, 2].map(() => call('POST', `/hotels/${hotel.id}/rooms`, { cookie: hotel.moderator, key: 'room-race', body: { ...room, roomNumber: 'K4' } })));
  assert.deepEqual(racedRooms.map(result => result.status), [201, 201]);
  assert.equal(await connection.collection('rooms').countDocuments({ hotelId: new Types.ObjectId(hotel.id), roomNumber: 'K4' }), 1);

  const rangePath = `/hotels/${hotel.id}/rooms/${roomFirst.body.id}/availability`;
  const ranges = [{ startDate: '2031-07-10', endDate: '2031-07-12' }, { startDate: '2031-07-01', endDate: '2031-07-05' }];
  assert.equal((await call('POST', rangePath, { cookie: hotel.moderator, key: 'ranges-key', body: { ranges } })).status, 201);
  const rangeReplay = await call('POST', rangePath, { cookie: hotel.moderator, key: 'ranges-key', body: { ranges: [...ranges].reverse() } });
  assert.deepEqual([rangeReplay.status, rangeReplay.body.bookableRanges.length], [201, 2], 'the same ranges in another order replay');
  assert.equal(await connection.collection('roomAvailabilityRanges').countDocuments({ roomId: new Types.ObjectId(roomFirst.body.id) }), 2);
  assert.equal((await call('POST', rangePath, { cookie: hotel.moderator, key: 'ranges-key', body: { ranges: [{ startDate: '2031-08-01', endDate: '2031-08-02' }] } })).body.code, 'STATE_CONFLICT');
});

test('HTL-02 optional authentication: guests and others never see a deactivated hotel; its moderator can', async () => {
  const hotel = await hotelWithModerator({ name: 'Optional Auth' }, true);
  const path = `/hotels/${hotel.id}`;
  const withCookie = cookie => fetch(`${base}/api${path}`, { headers: { Cookie: cookie } }).then(async response => ({ status: response.status, body: await response.json() }));
  assert.equal((await withCookie('__Host-travel_access=not-a-real-token')).status, 401, 'an invalid cookie is not silently a guest');
  await connection.collection('hotels').updateOne({ _id: new Types.ObjectId(hotel.id) }, { $set: { status: 'Deactivated' } });
  assert.equal((await call('GET', path)).status, 404);
  const own = await withCookie(hotel.moderator);
  assert.deepEqual([own.status, own.body.status], [200, 'Deactivated']);
  assert.equal((await withCookie(await moderatorFor(new Types.ObjectId().toString()))).status, 404);
  assert.equal((await withCookie(travellerCookie)).status, 404);
  assert.equal((await withCookie('__Host-travel_access=not-a-real-token')).status, 401);
});

test('HTL-01 invalid city references are the catalog 400 with fieldErrors; an empty description is allowed', async () => {
  const create = async overrides => call('POST', '/hotels', { cookie: adminCookie, body: { ...profile, ...overrides } });
  const field = response => [response.status, response.body.code, response.body.fieldErrors?.map(error => error.field)];
  assert.deepEqual(field(await create({ cityId: 'NOPE' })), [400, 'HTTP_400', ['cityId']], 'unknown city');
  assert.deepEqual(field(await create({ cityId: 'ALX' })), [400, 'HTTP_400', ['cityId']], 'city without a time zone');
  assert.deepEqual(field(await create({ countryCode: 'US' })), [400, 'HTTP_400', ['countryCode']], 'city in another country');
  const empty = await create({ name: 'No Description', description: '' });
  assert.deepEqual([empty.status, empty.body.description], [201, '']);
  const moderator = await moderatorFor(empty.body.id);
  assert.equal((await call('PATCH', `/hotels/${empty.body.id}`, { cookie: moderator, body: { description: '   ' } })).body.description, '');
  assert.deepEqual(field(await call('PATCH', `/hotels/${empty.body.id}`, { cookie: moderator, body: { cityId: 'ALX' } })), [400, 'HTTP_400', ['cityId']]);
  // A stored city that can no longer be resolved is a state conflict when nothing about it was submitted.
  await connection.collection('hotels').updateOne({ _id: new Types.ObjectId(empty.body.id) }, { $set: { cityId: 'ALX' } });
  assert.equal((await call('PUT', `/hotels/${empty.body.id}/policies`, { cookie: moderator, body: policies })).body.code, 'STATE_CONFLICT');
});

test('HTL-02 optional auth: absent cookie is a guest; empty, invalid and temporary-password cookies are not', async () => {
  const hotel = await hotelWithModerator({ name: 'Cookie Cases' }, true);
  const read = cookie => fetch(`${base}/api/hotels/${hotel.id}`, cookie === undefined ? {} : { headers: { Cookie: cookie } })
    .then(async response => ({ status: response.status, code: (await response.json()).code }));
  assert.equal((await read(undefined)).status, 200, 'absent cookie: guest');
  assert.deepEqual(await read('__Host-travel_access='), { status: 401, code: 'AUTH_REQUIRED' }, 'present but empty is not a guest');
  assert.equal((await read('__Host-travel_access=not-a-real-token')).status, 401, 'present but invalid');
  const temporary = await moderatorAccount(hotel.id);
  await connection.collection('users').updateOne({ _id: temporary.userId }, { $set: { mustChangePassword: true } });
  assert.deepEqual(await read(temporary.cookie), { status: 403, code: 'PASSWORD_CHANGE_REQUIRED' }, 'temporary credentials change the password first');
  assert.equal((await read(hotel.moderator)).status, 200, 'a normal session still reads');
});

test('HTL-01/05 null patch fields are a 400 field error, also with the real collection validators installed', async () => {
  const hotel = await hotelWithModerator({ name: 'Null Patch' }, true);
  const room = await call('POST', `/hotels/${hotel.id}/rooms`, { cookie: hotel.moderator, body: { roomNumber: 'N1', type: 'Double', bedCount: 1, maxOccupancy: 2, nightlyPriceUsdMinor: 4000 } });
  const install = async (collection, name) => connection.db.command({ collMod: collection, validator: buildCollectionValidator(hotelDefinitions.find(item => item.name === name)), validationLevel: 'strict', validationAction: 'error' });
  await install('hotels', 'Hotel');
  await install('rooms', 'Room');
  try {
    // One field can fail several rules (null name is neither a string nor non-empty); compare the set of fields.
    const fieldsOf = response => [response.status, [...new Set(response.body.fieldErrors?.map(error => error.field))]];
    assert.deepEqual(fieldsOf(await call('PATCH', `/hotels/${hotel.id}`, { cookie: hotel.moderator, body: { description: null } })), [400, ['description']]);
    assert.deepEqual(fieldsOf(await call('PATCH', `/hotels/${hotel.id}`, { cookie: hotel.moderator, body: { name: null } })), [400, ['name']]);
    assert.deepEqual(fieldsOf(await call('PATCH', `/hotels/${hotel.id}/rooms/${room.body.id}`, { cookie: hotel.moderator, body: { roomNumber: null } })), [400, ['roomNumber']]);
    const empty = await call('PATCH', `/hotels/${hotel.id}`, { cookie: hotel.moderator, body: { description: '' } });
    assert.deepEqual([empty.status, empty.body.description], [200, ''], 'an empty description passes the installed validator');
    const stored = await connection.collection('hotels').findOne({ _id: new Types.ObjectId(hotel.id) });
    assert.equal(stored.description, '');
    // The owning operation rejects null for non-HTTP callers too.
    const actor = { id: new Types.ObjectId().toString(), name: 'Moderator', role: 'HotelModerator', status: 'Active', preferredCurrency: 'USD', mustChangePassword: false, moderatorAssignment: { kind: 'Hotel', providerId: hotel.id } };
    await assert.rejects(app.get(HotelsService).updateHotel(actor, hotel.id, { description: null }),
      error => error.getStatus() === 400 && error.getResponse().fieldErrors.some(item => item.field === 'description'));
  } finally {
    for (const collection of ['hotels', 'rooms']) await connection.db.command({ collMod: collection, validator: {}, validationLevel: 'off' });
  }
});

test('HTL-04 an availability replay after the room was deleted is HOTEL_ROOM_NOT_FOUND, not an empty calendar', async () => {
  const hotel = await hotelWithModerator({ name: 'Deleted Room Replay' }, true);
  const room = await call('POST', `/hotels/${hotel.id}/rooms`, { cookie: hotel.moderator, body: { roomNumber: 'D1', type: 'Double', bedCount: 1, maxOccupancy: 2, nightlyPriceUsdMinor: 4000 } });
  const path = `/hotels/${hotel.id}/rooms/${room.body.id}/availability`;
  const body = { ranges: [{ startDate: '2031-09-01', endDate: '2031-09-05' }] };
  assert.equal((await call('POST', path, { cookie: hotel.moderator, key: 'deleted-room-ranges', body })).status, 201);
  assert.equal((await call('DELETE', `/hotels/${hotel.id}/rooms/${room.body.id}`, { cookie: hotel.moderator, body: { confirmed: true } })).status, 204);
  const replay = await call('POST', path, { cookie: hotel.moderator, key: 'deleted-room-ranges', body });
  assert.deepEqual([replay.status, replay.body.code], [404, 'HOTEL_ROOM_NOT_FOUND']);
});

test('HTL-01 a hotel creation replay returns the committed hotel even after its city zone mapping changed', async () => {
  await connection.collection('cities').insertOne({ _id: 'GIZ', name: 'Giza', countryCode: 'EG' });
  await connection.collection('airports').insertOne({ _id: 'GIZ', name: 'Giza Field', cityId: 'GIZ', countryCode: 'EG', timeZone: 'Africa/Cairo' });
  const body = { ...profile, name: 'Pyramid View', cityId: 'GIZ' };
  const first = await call('POST', '/hotels', { cookie: adminCookie, key: 'giza-hotel', body });
  assert.equal(first.status, 201);
  await connection.collection('airports').deleteOne({ _id: 'GIZ' });
  const replay = await call('POST', '/hotels', { cookie: adminCookie, key: 'giza-hotel', body });
  assert.deepEqual([replay.status, replay.body.id], [201, first.body.id], 'the committed hotel is returned');
  const fresh = await call('POST', '/hotels', { cookie: adminCookie, key: 'giza-hotel-2', body });
  assert.deepEqual([fresh.status, fresh.body.fieldErrors?.[0]?.field], [400, 'cityId'], 'a new request still validates the reference');
  assert.equal((await call('POST', '/hotels', { cookie: (await moderatorFor(first.body.id)), key: 'giza-hotel', body })).body.code, 'ROLE_FORBIDDEN', 'authorization is still checked on replay');
});

test('HTL-15 stay totals stay exact: an unsafe total is an actionable 400, never a rounded amount', async () => {
  const maxSafe = Number.MAX_SAFE_INTEGER;
  const free = async (hotel, checkOutDate) => call('GET', `/hotels/${hotel.id}/rooms/available?checkInDate=2032-03-01&checkOutDate=${checkOutDate}`);
  const window = [{ startDate: '2032-03-01', endDate: '2032-04-01' }];

  // The reviewer's probe: 3,002,399,751,580,331 cents for three nights is 9,007,199,254,740,993 exactly.
  const probe = await hotelWithModerator({ name: 'Unsafe Total Probe', cityId: 'CAI' }, true);
  await roomIn(probe, { roomNumber: 'P1', type: 'Suite', bedCount: 1, maxOccupancy: 2, nightlyPriceUsdMinor: 3002399751580331 }, window);
  const threeNights = await free(probe, '2032-03-04');
  assert.equal(threeNights.status, 400, JSON.stringify(threeNights.body));
  assert.equal(threeNights.body.code, 'HOTEL_STAY_TOTAL_TOO_LARGE');
  assert.match(threeNights.body.message, /room P1.*shorter stay/);
  const twoNights = await free(probe, '2032-03-03');
  assert.equal(twoNights.status, 200);
  assert.equal(twoNights.body.items[0].stayTotalUsdMinor, 6004799503160662, 'two nights are exact');

  // The boundary: a total of exactly Number.MAX_SAFE_INTEGER is allowed; one cent-night more is rejected.
  const edge = await hotelWithModerator({ name: 'Safe Total Edge', cityId: 'CAI' }, true);
  await roomIn(edge, { roomNumber: 'E1', type: 'Suite', bedCount: 1, maxOccupancy: 2, nightlyPriceUsdMinor: maxSafe }, window);
  const oneNight = await free(edge, '2032-03-02');
  assert.equal(oneNight.status, 200);
  assert.equal(oneNight.body.items[0].stayTotalUsdMinor, maxSafe);
  assert.equal((await free(edge, '2032-03-03')).body.code, 'HOTEL_STAY_TOTAL_TOO_LARGE');
});

test('HTL-11/ITN-25 the exported search operation itself rejects invalid numbers for every caller', async () => {
  const exported = app.get(HOTEL_SEARCH_OPERATIONS, { strict: false });
  const stay = { cityId: 'CAI', checkInDate: '2030-02-02', checkOutDate: '2030-02-04' };
  const fieldsOf = error => error.getStatus() === 400 ? error.getResponse().fieldErrors.map(item => item.field).sort() : null;
  const rejected = async (input, fields, label) => {
    let caught = null;
    await exported.searchStays({ ...stay, ...input }, new Date()).catch(error => { caught = error; });
    assert.ok(caught, `${label}: rejected`);
    assert.deepEqual(fieldsOf(caught), fields, label);
  };
  await rejected({ guests: 0, rooms: 0, page: 0 }, ['guests', 'page', 'rooms'], 'the reviewer probe: all three zero');
  await rejected({ guests: -1, rooms: 1, page: 1 }, ['guests'], 'negative guests');
  await rejected({ guests: 1.5, rooms: 1, page: 1 }, ['guests'], 'fractional guests');
  await rejected({ guests: 2, rooms: Number.NaN, page: 1 }, ['rooms'], 'NaN rooms');
  await rejected({ guests: 2, rooms: 1, page: Number.MAX_SAFE_INTEGER + 1 }, ['page'], 'unsafe page');
  const valid = await exported.searchStays({ ...stay, guests: 1, rooms: 1, page: 1 }, new Date());
  assert.equal(valid.page, 1);
  assert.equal(valid.pageSize, 10);
  // The HTTP route keeps its DTO 400 for the same input.
  assert.equal((await call('GET', '/hotels/search?cityId=CAI&checkInDate=2030-02-02&checkOutDate=2030-02-04&guests=0&rooms=0&page=0')).status, 400);
});

test('HTL catalog routes are documented in Swagger with requirement IDs', async () => {
  const document = await (await fetch(`${base}/api/openapi.json`)).json();
  const expected = {
    '/api/hotels': ['post', 'HTL-01'], '/api/hotels/search': ['get', 'HTL-11'], '/api/hotels/{id}': ['get', 'HTL-02'],
    '/api/hotels/{id}/policies': ['put', 'HTL-09'], '/api/hotels/{id}/rooms': ['post', 'HTL-03'], '/api/hotels/{id}/rooms/{roomId}': ['patch', 'HTL-05'],
    '/api/hotels/{id}/rooms/available': ['get', 'HTL-15'], '/api/hotels/{id}/rooms/{roomId}/availability': ['post', 'HTL-04'], '/api/hotels/{id}/availability': ['get', 'HTL-08'],
  };
  for (const [path, [method, requirement]] of Object.entries(expected)) {
    assert.ok(document.paths[path]?.[method]?.summary.includes(requirement), `${method.toUpperCase()} ${path} documents ${requirement}`);
  }
  assert.ok(document.paths['/api/hotels/{id}'].patch.summary.includes('HTL-01'));
  // Create-hotel errors match the implemented behavior: reference problems are 400s and the key conflict is 409.
  const create = document.paths['/api/hotels'].post.responses;
  assert.deepEqual([create['404'], create['422']], [undefined, undefined]);
  assert.match(create['400'].description, /cityId/);
  assert.match(create['409'].description, /STATE_CONFLICT/);
  assert.ok(!/CITY_NOT_FOUND/.test(JSON.stringify(document.paths['/api/hotels/{id}'])));
  assert.ok(document.paths['/api/hotels/{id}/rooms/{roomId}'].delete.summary.includes('HTL-06'));
});

test('HTL-10 accepted refund percentages match Payments and reject excess precision for every caller', async () => {
  const hotel = await hotelWithModerator({ name: 'Precision Hotel' }, true);
  const input = percentage => ({ ...policies, tiers: [{ daysBefore: 7, refundPercentage: percentage }] });
  const valid = await call('PUT', `/hotels/${hotel.id}/policies`, { cookie: hotel.moderator, body: input(33.33) });
  assert.equal(valid.status, 200);
  assert.equal(policyRefundUsdMinor(10000, valid.body.policies.tiers[0].refundPercentage), 3333);
  assert.equal((await call('PUT', `/hotels/${hotel.id}/policies`, { cookie: hotel.moderator, body: input(0.29) })).status, 200);
  assert.equal((await call('PUT', `/hotels/${hotel.id}/policies`, { cookie: hotel.moderator, body: input(33.330000000001) })).status, 400);
  const invalid = await call('PUT', `/hotels/${hotel.id}/policies`, { cookie: hotel.moderator, body: input(33.333) });
  assert.equal(invalid.status, 400);
  assert.ok(invalid.body.fieldErrors.some(error => error.field.includes('refundPercentage')));
  const actor = { id: new Types.ObjectId().toString(), name: 'Moderator', role: 'HotelModerator', status: 'Active', preferredCurrency: 'USD', mustChangePassword: false, moderatorAssignment: { kind: 'Hotel', providerId: hotel.id } };
  await assert.rejects(app.get(HotelsService).setPolicies(actor, hotel.id, input(33.333)), error => error.getStatus() === 400);
  await connection.db.command({ collMod: 'hotels', validator: buildCollectionValidator(hotelDefinitions.find(item => item.name === 'Hotel')), validationLevel: 'strict', validationAction: 'error' });
  try {
    await assert.rejects(connection.collection('hotels').updateOne({ _id: new Types.ObjectId(hotel.id) }, { $set: { 'cancellationPolicy.tiers.0.refundPercentage': 33.333 } }), /validation/i);
    await assert.rejects(connection.collection('hotels').updateOne({ _id: new Types.ObjectId(hotel.id) }, { $set: { 'cancellationPolicy.tiers.0.refundPercentage': 33.330000000001 } }), /validation/i);
    await connection.collection('hotels').updateOne({ _id: new Types.ObjectId(hotel.id) }, { $set: { 'cancellationPolicy.tiers.0.refundPercentage': 0.29 } });
  } finally {
    await connection.db.command({ collMod: 'hotels', validator: {}, validationLevel: 'off' });
  }
});
