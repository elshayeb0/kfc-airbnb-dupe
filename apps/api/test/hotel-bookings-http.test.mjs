import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { getConnectionToken } from '@nestjs/mongoose';
import mongoose, { Types } from 'mongoose';
import { createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { AccountsService } from '../dist/modules/accounts/accounts.service.js';
import { hashPassword } from '../dist/modules/accounts/passwords.js';
import { HotelBookingsService } from '../dist/modules/hotels/hotel-bookings.service.js';
import { startTestDatabase, testEnvironment } from './helpers.mjs';

// HTL-HOLD HTTP scenarios: real cookies, guards and transactions on an isolated, disposable MongoDB replica set.
let database, app, base, connection, adminCookie;
const ORIGIN = 'http://localhost:3000';
const PASSWORD = 'travel12345';
const profile = { name: 'Hold Hotel', address: '1 Corniche', description: 'River hotel', cityId: 'CAI', countryCode: 'EG', starClass: 4, amenities: ['WiFi'] };
const policies = { checkInTime: '14:00', checkOutTime: '11:00', tiers: [{ daysBefore: 7, refundPercentage: 100 }] };
const MARCH = [{ startDate: '2030-03-01', endDate: '2030-04-01' }];

function cookies(response) { return response.headers.getSetCookie().map(value => value.split(';')[0]).join('; '); }

/** Every POST gets a fresh Idempotency-Key unless the test passes its own `key`, or `key: null` to send none. */
async function call(method, path, options = {}) {
  const key = options.key === undefined ? (method === 'POST' ? `key-${new Types.ObjectId()}` : undefined) : options.key;
  const headers = {
    ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }), Origin: ORIGIN,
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

async function traveller() {
  const email = `traveller-${new Types.ObjectId()}@example.com`;
  const registered = await call('POST', '/auth/register', { body: { name: 'Traveller', email, password: PASSWORD, consent: true } });
  assert.equal(registered.status, 201);
  return login(email);
}

async function moderatorFor(hotelId) {
  const email = `moderator-${new Types.ObjectId()}@example.com`;
  const now = new Date();
  await connection.collection('users').insertOne({ name: 'Moderator', email, emailNormalized: email, passwordHash: await hashPassword(PASSWORD), phone: null, preferredCurrency: 'USD', role: 'HotelModerator', status: 'Active', moderatorAssignment: { kind: 'Hotel', providerId: new Types.ObjectId(hotelId) }, registrationConsent: null, mustChangePassword: false, failedLoginCount: 0, lockedUntil: null, revision: 0, eligibilityEpoch: 0, eligibilityChangedAt: now, createdAt: now, updatedAt: now });
  return login(email);
}

/** A configured hotel with rooms bookable through March 2030. Returns ids by room number. */
async function hotelWithRooms(rooms, configure) {
  const created = await call('POST', '/hotels', { cookie: adminCookie, body: profile });
  assert.equal(created.status, 201);
  const moderator = await moderatorFor(created.body.id);
  if (configure) assert.equal((await call('PUT', `/hotels/${created.body.id}/policies`, { cookie: moderator, body: policies })).status, 200);
  const ids = {};
  for (const room of rooms) {
    const added = await call('POST', `/hotels/${created.body.id}/rooms`, { cookie: moderator, body: room });
    assert.equal(added.status, 201);
    assert.equal((await call('POST', `/hotels/${created.body.id}/rooms/${added.body.id}/availability`, { cookie: moderator, body: { ranges: MARCH } })).status, 201);
    ids[room.roomNumber] = added.body.id;
  }
  return { id: created.body.id, moderator, rooms: ids };
}

const room = (roomNumber, maxOccupancy, nightlyPriceUsdMinor) => ({ roomNumber, type: 'Standard', bedCount: 1, maxOccupancy, nightlyPriceUsdMinor });
const selection = (hotel, checkInDate, checkOutDate, rooms) => ({ hotelId: hotel.id, checkInDate, checkOutDate, rooms });
const guests = (roomId, adultCount, childrenAges) => ({ roomId, adultCount, childrenAges });

async function previewAndHold(cookie, chosen, key) {
  const preview = await call('POST', '/hotel-bookings/preview', { cookie, body: chosen });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  return call('POST', '/hotel-bookings', { cookie, key, body: { selection: chosen, expectedPreviewFingerprint: preview.body.fingerprint } });
}

const claimsOf = filter => connection.collection('roomNightInventory').find(filter).toArray();

before(async () => {
  database = await startTestDatabase();
  app = await createApplication(readConfig(testEnvironment(database)));
  await app.listen(0, '127.0.0.1'); base = await app.getUrl();
  connection = app.get(getConnectionToken());
  for (const model of Object.values(connection.models)) await model.createIndexes();
  await connection.collection('countries').insertOne({ _id: 'EG', name: 'Egypt', currencyCode: 'EGP' });
  await connection.collection('cities').insertOne({ _id: 'CAI', name: 'Cairo', countryCode: 'EG' });
  await connection.collection('airports').insertOne({ _id: 'CAI', name: 'Cairo International', cityId: 'CAI', countryCode: 'EG', timeZone: 'Africa/Cairo' });
  await app.get(AccountsService).seedAdministrator('hold-admin@example.com', PASSWORD);
  adminCookie = await login('hold-admin@example.com');
});
after(async () => { if (app) await app.close(); if (database) await database.server.stop(); });

test('HTL-16/18 preview reserves nothing; the hold claims every room-night for exactly ten minutes and replays by key', async () => {
  const hotel = await hotelWithRooms([room('A1', 2, 10000), room('A2', 4, 25000)], true);
  const cookie = await traveller();
  const chosen = selection(hotel, '2030-03-10', '2030-03-13', [guests(hotel.rooms.A1, 2, []), guests(hotel.rooms.A2, 1, [5, 17])]);

  const preview = await call('POST', '/hotel-bookings/preview', { cookie, body: chosen });
  assert.equal(preview.status, 200);
  assert.deepEqual([preview.body.totalUsdMinor, preview.body.currency, preview.body.reservesInventory], [3 * 10000 + 3 * 25000, 'USD', false]);
  assert.deepEqual(preview.body.rooms.map(quote => [quote.room.roomNumber, quote.nightCount, quote.stayTotalUsdMinor]), [['A1', 3, 30000], ['A2', 3, 75000]]);
  assert.equal(preview.body.policies.checkInTime, '14:00');
  assert.equal((await claimsOf({ roomId: new Types.ObjectId(hotel.rooms.A1) })).length, 0);

  const before = Date.now();
  const held = await call('POST', '/hotel-bookings', { cookie, key: 'hold-key-1', body: { selection: chosen, expectedPreviewFingerprint: preview.body.fingerprint } });
  assert.equal(held.status, 201, JSON.stringify(held.body));
  assert.deepEqual([held.body.summary.status, held.body.summary.reference, held.body.summary.totalUsdMinor, held.body.summary.kind], ['PendingPayment', null, 105000, 'Hotel']);
  const deadline = Date.parse(held.body.summary.holdExpiresAt);
  assert.ok(deadline >= Math.floor(before / 1000) * 1000 + 600_000 && deadline <= Date.now() + 600_000, 'ten-minute deadline');
  const stored = await connection.collection('hotelBookings').findOne({ _id: new Types.ObjectId(held.body.summary.id) });
  assert.equal(stored.holdExpiresAtEpochSeconds - stored.holdCreatedAtEpochSeconds, 600);
  // Cairo is UTC+2 in March 2030: 14:00 local check-in and 11:00 local checkout.
  assert.equal(stored.effectiveCheckInAt.toISOString(), '2030-03-10T12:00:00.000Z');
  assert.equal(stored.effectiveCompletionAt.toISOString(), '2030-03-13T09:00:00.000Z');
  const claims = await claimsOf({ bookingId: stored._id });
  assert.equal(claims.length, 6);
  assert.ok(claims.every(claim => claim.state === 'Held' && claim.holdExpiresAt.getTime() === deadline));

  const replay = await call('POST', '/hotel-bookings', { cookie, key: 'hold-key-1', body: { selection: chosen, expectedPreviewFingerprint: preview.body.fingerprint } });
  assert.deepEqual([replay.status, replay.body.summary.id], [201, held.body.summary.id]);
  assert.equal((await claimsOf({ bookingId: stored._id })).length, 6);
  const reused = await call('POST', '/hotel-bookings', { cookie, key: 'hold-key-1', body: { selection: { ...chosen, checkOutDate: '2030-03-14' }, expectedPreviewFingerprint: preview.body.fingerprint } });
  assert.deepEqual([reused.status, reused.body.code], [409, 'IDEMPOTENCY_KEY_REUSED']);
  const noKey = await call('POST', '/hotel-bookings', { cookie, key: null, body: { selection: chosen, expectedPreviewFingerprint: preview.body.fingerprint } });
  assert.equal(noKey.status, 400); assert.ok(noKey.body.fieldErrors.some(error => error.field === 'Idempotency-Key'));

  const calendar = await call('GET', `/hotels/${hotel.id}/availability?startDate=2030-03-10&endDate=2030-03-11`, { cookie: hotel.moderator });
  assert.deepEqual(calendar.body.items.map(cell => [cell.status, cell.reservationReference]), [['Held', null], ['Held', null]]);
  assert.equal((await call('DELETE', `/hotels/${hotel.id}/rooms/${hotel.rooms.A1}`, { cookie: hotel.moderator, body: { confirmed: true } })).body.code, 'HOTEL_ROOM_HAS_RESERVATIONS');

  const past = new Date(1000 * Math.floor(Date.now() / 1000) - 60_000);
  await connection.collection('hotelBookings').updateOne({ _id: stored._id }, { $set: {
    holdExpiresAt: past, holdExpiresAtEpochSeconds: past.getTime() / 1000, holdCreatedAtEpochSeconds: past.getTime() / 1000 - 600,
  } });
  await connection.collection('roomNightInventory').updateMany({ bookingId: stored._id }, { $set: { holdExpiresAt: past } });
  const expiredReplay = await call('POST', '/hotel-bookings', { cookie, key: 'hold-key-1', body: { selection: chosen, expectedPreviewFingerprint: preview.body.fingerprint } });
  assert.equal(expiredReplay.status, 201);
  assert.deepEqual([expiredReplay.body.summary.id, expiredReplay.body.summary.status, expiredReplay.body.summary.holdExpiresAt], [held.body.summary.id, 'Expired', null]);
  assert.equal((await claimsOf({ bookingId: stored._id })).length, 0);
});

test('HTL-05/06/18 a calendar block and real hold cannot both commit on the same nights', async () => {
  const hotel = await hotelWithRooms([room('R1', 2, 10000)], true);
  const cookie = await traveller();
  const roomId = hotel.rooms.R1;
  const chosen = selection(hotel, '2030-03-10', '2030-03-12', [guests(roomId, 2, [])]);
  const preview = await call('POST', '/hotel-bookings/preview', { cookie, body: chosen });
  assert.equal(preview.status, 200);
  const [hold, block] = await Promise.all([
    call('POST', '/hotel-bookings', { cookie, body: { selection: chosen, expectedPreviewFingerprint: preview.body.fingerprint } }),
    call('PATCH', `/hotels/${hotel.id}/rooms/${roomId}/availability`, {
      cookie: hotel.moderator,
      body: { bookableRanges: MARCH, blockedRanges: [{ startDate: chosen.checkInDate, endDate: chosen.checkOutDate }] },
    }),
  ]);
  const calendar = await call('GET', `/hotels/${hotel.id}/availability?startDate=${chosen.checkInDate}&endDate=${chosen.checkOutDate}`, { cookie: hotel.moderator });
  assert.equal(calendar.status, 200);
  const claims = await claimsOf({ roomId: new Types.ObjectId(roomId) });
  if (hold.status === 201) {
    assert.deepEqual([block.status, block.body.code], [409, 'HOTEL_BLOCK_OVERLAPS_RESERVATION']);
    assert.deepEqual(calendar.body.items.map(cell => cell.status), ['Held', 'Held']);
    assert.equal(claims.length, 2);
    assert.ok(claims.every(claim => claim.state === 'Held' && claim.bookingId.toHexString() === hold.body.summary.id));
  } else {
    assert.deepEqual([block.status, hold.status, hold.body.code], [200, 409, 'INVENTORY_UNAVAILABLE']);
    assert.deepEqual(calendar.body.items.map(cell => cell.status), ['Blocked', 'Blocked']);
    assert.equal(claims.length, 0);
    assert.equal(await connection.collection('hotelBookings').countDocuments({ hotelId: new Types.ObjectId(hotel.id) }), 0);
  }
});

test('HTL-16/18 invalid parties, roles, stale previews and taken nights are rejected with nothing held', async () => {
  const hotel = await hotelWithRooms([room('B1', 2, 10000), room('B2', 2, 12000)], true);
  const cookie = await traveller();
  const preview = body => call('POST', '/hotel-bookings/preview', { cookie, body });
  const stay = rooms => selection(hotel, '2030-03-10', '2030-03-12', rooms);

  assert.equal((await preview(stay([guests(hotel.rooms.B1, 0, [3])]))).body.code, 'HOTEL_ADULT_REQUIRED');
  assert.equal((await preview(stay([guests(hotel.rooms.B1, 2, [4])]))).body.code, 'HOTEL_ROOM_OVER_CAPACITY');
  assert.equal((await preview(stay([guests(hotel.rooms.B1, 1, []), guests(hotel.rooms.B1, 1, [])]))).body.code, 'HOTEL_ROOM_SELECTED_TWICE');
  assert.equal((await preview(stay([guests(hotel.rooms.B1, 1, [18])]))).status, 400);
  assert.equal((await preview(stay([guests(new Types.ObjectId().toString(), 1, [])]))).body.code, 'HOTEL_ROOM_NOT_FOUND');
  assert.equal((await preview(selection(hotel, '2020-03-10', '2020-03-12', [guests(hotel.rooms.B1, 1, [])]))).body.code, 'HOTEL_STAY_IN_PAST');
  assert.equal((await preview(selection(hotel, '2030-03-12', '2030-03-12', [guests(hotel.rooms.B1, 1, [])]))).body.code, 'HOTEL_STAY_DATES_INVALID');
  assert.equal((await call('POST', '/hotel-bookings/preview', { body: stay([guests(hotel.rooms.B1, 1, [])]) })).status, 401);
  assert.equal((await call('POST', '/hotel-bookings/preview', { cookie: hotel.moderator, body: stay([guests(hotel.rooms.B1, 1, [])]) })).body.code, 'ROLE_FORBIDDEN');
  assert.equal((await call('POST', '/hotel-bookings/preview', { cookie: adminCookie, body: stay([guests(hotel.rooms.B1, 1, [])]) })).body.code, 'ROLE_FORBIDDEN');

  const unconfigured = await hotelWithRooms([room('U1', 2, 5000)], false);
  assert.equal((await preview(selection(unconfigured, '2030-03-10', '2030-03-12', [guests(unconfigured.rooms.U1, 1, [])]))).body.code, 'HOTEL_NOT_BOOKABLE');

  // A price change after the preview makes its fingerprint stale.
  const chosen = stay([guests(hotel.rooms.B1, 1, [])]);
  const stale = await preview(chosen);
  assert.equal((await call('PATCH', `/hotels/${hotel.id}/rooms/${hotel.rooms.B1}`, { cookie: hotel.moderator, body: { nightlyPriceUsdMinor: 11000 } })).status, 200);
  const changed = await call('POST', '/hotel-bookings', { cookie, key: 'stale-1', body: { selection: chosen, expectedPreviewFingerprint: stale.body.fingerprint } });
  assert.deepEqual([changed.status, changed.body.code], [409, 'PREVIEW_CHANGED']);

  // B1 is held for 10-12 March; a hold for B1+B2 overlapping it holds neither room.
  assert.equal((await previewAndHold(await traveller(), chosen, 'first-b1')).status, 201);
  const both = stay([guests(hotel.rooms.B1, 1, []), guests(hotel.rooms.B2, 1, [])]);
  const overlapPreview = await preview(both);
  assert.deepEqual([overlapPreview.status, overlapPreview.body.code], [409, 'INVENTORY_UNAVAILABLE']);
  assert.equal((await claimsOf({ roomId: new Types.ObjectId(hotel.rooms.B2) })).length, 0);

  // A blocked night anywhere in the stay rejects the whole selection.
  assert.equal((await call('PATCH', `/hotels/${hotel.id}/rooms/${hotel.rooms.B2}/availability`, { cookie: hotel.moderator, body: { bookableRanges: MARCH, blockedRanges: [{ startDate: '2030-03-20', endDate: '2030-03-21' }] } })).status, 200);
  assert.equal((await preview(selection(hotel, '2030-03-19', '2030-03-22', [guests(hotel.rooms.B2, 1, [])]))).body.code, 'INVENTORY_UNAVAILABLE');
});

test('HTL-18 concurrent overlapping holds: exactly one wins and the losers leave no booking and no claim', async () => {
  const hotel = await hotelWithRooms([room('C1', 2, 9000), room('C2', 2, 9000), room('C3', 2, 9000)], true);
  const travellers = await Promise.all([traveller(), traveller(), traveller(), traveller()]);
  const selections = [
    [hotel.rooms.C1, hotel.rooms.C2], [hotel.rooms.C2, hotel.rooms.C3], [hotel.rooms.C3, hotel.rooms.C1], [hotel.rooms.C1, hotel.rooms.C2, hotel.rooms.C3],
  ].map(ids => selection(hotel, '2030-03-05', '2030-03-08', ids.map(id => guests(id, 1, []))));
  const previews = await Promise.all(selections.map((chosen, index) => call('POST', '/hotel-bookings/preview', { cookie: travellers[index], body: chosen })));
  assert.ok(previews.every(preview => preview.status === 200));
  const results = await Promise.all(selections.map((chosen, index) => call('POST', '/hotel-bookings', {
    cookie: travellers[index], key: `race-${index}`, body: { selection: chosen, expectedPreviewFingerprint: previews[index].body.fingerprint },
  })));
  const winners = results.filter(result => result.status === 201);
  assert.equal(winners.length, 1, JSON.stringify(results.map(result => [result.status, result.body.code])));
  assert.ok(results.filter(result => result.status !== 201).every(result => result.status === 409 && result.body.code === 'INVENTORY_UNAVAILABLE'));
  const bookings = await connection.collection('hotelBookings').find({ hotelId: new Types.ObjectId(hotel.id) }).toArray();
  assert.equal(bookings.length, 1);
  const claims = await claimsOf({ roomId: { $in: Object.values(hotel.rooms).map(id => new Types.ObjectId(id)) } });
  assert.equal(claims.length, winners[0].body.rooms.length * 3);
  assert.ok(claims.every(claim => claim.bookingId.equals(bookings[0]._id)));
});

test('HTL-18 expiry releases only the expired booking\'s own claims, once, and frees the nights for a new hold', async () => {
  const hotel = await hotelWithRooms([room('D1', 2, 8000)], true);
  const first = await previewAndHold(await traveller(), selection(hotel, '2030-03-02', '2030-03-04', [guests(hotel.rooms.D1, 1, [])]), 'expire-1');
  const second = await previewAndHold(await traveller(), selection(hotel, '2030-03-04', '2030-03-06', [guests(hotel.rooms.D1, 1, [])]), 'expire-2');
  assert.deepEqual([first.status, second.status], [201, 201]);
  // Move only the first hold's deadline into the past (the server clock cannot be moved in an HTTP test).
  const firstId = new Types.ObjectId(first.body.summary.id);
  const past = new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000);
  await connection.collection('hotelBookings').updateOne({ _id: firstId }, { $set: { holdExpiresAt: past, holdExpiresAtEpochSeconds: past.getTime() / 1000, holdCreatedAtEpochSeconds: past.getTime() / 1000 - 600 } });
  await connection.collection('roomNightInventory').updateMany({ bookingId: firstId }, { $set: { holdExpiresAt: past } });

  const service = app.get(HotelBookingsService);
  assert.equal(await service.expireDueHolds(new Date(), 50), 1);
  assert.equal(await service.expireDueHolds(new Date(), 50), 0);
  const expired = await connection.collection('hotelBookings').findOne({ _id: firstId });
  assert.equal(expired.status, 'Expired'); assert.ok(expired.inventoryReleasedAt instanceof Date);
  assert.equal((await claimsOf({ bookingId: firstId })).length, 0);
  assert.equal((await claimsOf({ bookingId: new Types.ObjectId(second.body.summary.id) })).length, 2, 'the other booking keeps its claims');
  assert.equal((await connection.collection('hotelBookings').findOne({ _id: new Types.ObjectId(second.body.summary.id) })).status, 'PendingPayment');

  // A hold may also take nights whose expired claims were never swept: it expires that booking itself.
  const third = await previewAndHold(await traveller(), selection(hotel, '2030-03-10', '2030-03-11', [guests(hotel.rooms.D1, 1, [])]), 'expire-3');
  const thirdId = new Types.ObjectId(third.body.summary.id);
  await connection.collection('hotelBookings').updateOne({ _id: thirdId }, { $set: { holdExpiresAt: past, holdExpiresAtEpochSeconds: past.getTime() / 1000, holdCreatedAtEpochSeconds: past.getTime() / 1000 - 600 } });
  await connection.collection('roomNightInventory').updateMany({ bookingId: thirdId }, { $set: { holdExpiresAt: past } });
  const taker = await previewAndHold(await traveller(), selection(hotel, '2030-03-10', '2030-03-11', [guests(hotel.rooms.D1, 1, [])]), 'expire-4');
  assert.equal(taker.status, 201, JSON.stringify(taker.body));
  assert.equal((await connection.collection('hotelBookings').findOne({ _id: thirdId })).status, 'Expired');
  assert.equal((await claimsOf({ roomId: new Types.ObjectId(hotel.rooms.D1), stayDate: '2030-03-10' }))[0].bookingId.toString(), taker.body.summary.id);
});

test('HTL-16 a hold without a selection is the standard 400 on selection, not a 500, and holds nothing', async () => {
  const hotel = await hotelWithRooms([room('M1', 2, 10000)], true);
  const cookie = await traveller();
  const bookingsBefore = await connection.collection('hotelBookings').countDocuments();
  for (const [label, body] of [['missing', { expectedPreviewFingerprint: 'missing-selection' }], ['null', { selection: null, expectedPreviewFingerprint: 'missing-selection' }]]) {
    const response = await call('POST', '/hotel-bookings', { cookie, key: `no-selection-${label}`, body });
    assert.equal(response.status, 400, `${label}: ${JSON.stringify(response.body)}`);
    assert.equal(response.body.code, 'HTTP_400', label);
    assert.ok(response.body.fieldErrors.some(error => error.field === 'selection'), `${label}: selection field error`);
  }
  assert.equal(await connection.collection('hotelBookings').countDocuments(), bookingsBefore, 'nothing was held');
  assert.equal(await connection.collection('hotelBookings').countDocuments({ clientRequestKey: { $in: ['no-selection-missing', 'no-selection-null'] } }), 0, 'no booking stores either key');

  // The valid hold still works.
  const chosen = selection(hotel, '2030-03-20', '2030-03-21', [guests(hotel.rooms.M1, 1, [])]);
  const preview = await call('POST', '/hotel-bookings/preview', { cookie, body: chosen });
  const held = await call('POST', '/hotel-bookings', { cookie, key: 'selection-valid', body: { selection: chosen, expectedPreviewFingerprint: preview.body.fingerprint } });
  assert.equal(held.status, 201, JSON.stringify(held.body));
});

test('HTL-16 preview and hold totals stay exact: a total beyond the safe-integer range is an actionable 400, never rounded', async () => {
  const maxSafe = Number.MAX_SAFE_INTEGER;
  const half = 2 ** 52;
  const hotel = await hotelWithRooms([room('X1', 2, maxSafe), room('X2', 2, half), room('X3', 2, half)], true);
  const cookie = await traveller();
  const preview = body => call('POST', '/hotel-bookings/preview', { cookie, body });
  const tooLarge = async (body, code, hint, label) => {
    const response = await preview(body);
    assert.equal(response.status, 400, `${label}: ${JSON.stringify(response.body)}`);
    assert.equal(response.body.code, code, label);
    assert.match(response.body.message, hint, label);
  };

  // One room whose own stay total is unsafe (two nights at Number.MAX_SAFE_INTEGER cents): the free-room search's exact rule and code.
  const unsafeRoom = selection(hotel, '2030-03-20', '2030-03-22', [guests(hotel.rooms.X1, 1, [])]);
  await tooLarge(unsafeRoom, 'HOTEL_STAY_TOTAL_TOO_LARGE', /room X1 .*shorter stay/, 'unsafe room total');
  const heldUnsafe = await call('POST', '/hotel-bookings', { cookie, key: 'unsafe-room-hold', body: { selection: unsafeRoom, expectedPreviewFingerprint: 'f'.repeat(64) } });
  assert.deepEqual([heldUnsafe.status, heldUnsafe.body.code], [400, 'HOTEL_STAY_TOTAL_TOO_LARGE'], 'the hold applies the same per-room rule');
  // Two safe room totals (2^52 each) whose sum is 2^53, one above the limit.
  await tooLarge(selection(hotel, '2030-03-20', '2030-03-21', [guests(hotel.rooms.X2, 1, []), guests(hotel.rooms.X3, 1, [])]), 'HOTEL_TOTAL_TOO_LARGE', /fewer rooms or a shorter stay/, 'unsafe booking total');

  // Exactly Number.MAX_SAFE_INTEGER is accepted, and the hold stores it exactly.
  const exact = selection(hotel, '2030-03-20', '2030-03-21', [guests(hotel.rooms.X1, 1, [])]);
  const quoted = await preview(exact);
  assert.equal(quoted.status, 200, JSON.stringify(quoted.body));
  assert.equal(quoted.body.totalUsdMinor, maxSafe);
  const held = await call('POST', '/hotel-bookings', { cookie, key: 'exact-max-total', body: { selection: exact, expectedPreviewFingerprint: quoted.body.fingerprint } });
  assert.equal(held.status, 201, JSON.stringify(held.body));
  assert.equal((await connection.collection('hotelBookings').findOne({ _id: new Types.ObjectId(held.body.summary.id) })).totalUsdMinor, maxSafe);
});

/** A labelled transient error makes the driver rerun the whole transaction callback, as after a real write conflict. */
function transientConflict() {
  const error = new mongoose.mongo.MongoError('Simulated write conflict before the hold commits');
  error.addErrorLabel('TransientTransactionError');
  return error;
}
/** Test clock: returns (or throws) the scripted steps in order, then keeps returning the last instant. */
function steppingClock(steps) {
  let last = null;
  return {
    now: () => {
      const step = steps.length > 0 ? steps.shift() : last;
      if (step instanceof Error) throw step;
      last = step;
      return new Date(step.getTime());
    },
  };
}

test('HTL-18 every hold transaction attempt uses fresh time: a retried attempt sets its own deadline and day, and a replay never extends it', async () => {
  const hotel = await hotelWithRooms([room('T1', 2, 10_000), room('T2', 2, 10_000)], true);
  const email = `clock-${new Types.ObjectId()}@example.com`;
  assert.equal((await call('POST', '/auth/register', { body: { name: 'Clock Traveller', email, password: PASSWORD, consent: true } })).status, 201);
  const cookie = await login(email);
  const user = await connection.collection('users').findOne({ emailNormalized: email });
  const actor = { id: user._id.toHexString(), name: 'Clock Traveller', role: 'RegisteredUser', status: 'Active', preferredCurrency: 'USD', moderatorAssignment: null, mustChangePassword: false };
  const service = app.get(HotelBookingsService);
  const previewed = async chosen => {
    const response = await call('POST', '/hotel-bookings/preview', { cookie, body: chosen });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    return { selection: chosen, expectedPreviewFingerprint: response.body.fingerprint };
  };

  // (a) The first attempt hits a write conflict; the retry two minutes later sets the deadline from its own time.
  const delayed = await previewed(selection(hotel, '2030-03-10', '2030-03-12', [guests(hotel.rooms.T1, 1, [])]));
  const attemptAt = new Date(Date.now() + 120_000);
  const created = await service.holdSelection(actor, delayed, 'clock-delayed', steppingClock([transientConflict(), attemptAt]));
  const stored = await connection.collection('hotelBookings').findOne({ clientRequestKey: 'clock-delayed' });
  assert.equal(stored.holdCreatedAtEpochSeconds, Math.floor(attemptAt.getTime() / 1000), 'created at the committing attempt');
  assert.equal(stored.holdExpiresAtEpochSeconds, Math.floor(attemptAt.getTime() / 1000) + 600, 'a full ten minutes from the committing attempt');
  const claims = await claimsOf({ bookingId: stored._id });
  assert.equal(claims.length, 2);
  assert.ok(claims.every(claim => claim.holdExpiresAt.getTime() === stored.holdExpiresAt.getTime()), 'the claims share the attempt deadline');

  // (c) A later replay of the same key returns the same reservation and never extends its deadline or claims more.
  const replayed = await service.holdSelection(actor, delayed, 'clock-delayed', steppingClock([new Date(attemptAt.getTime() + 400_000)]));
  assert.equal(replayed.summary.id, created.summary.id);
  const afterReplay = await connection.collection('hotelBookings').findOne({ _id: stored._id });
  assert.equal(afterReplay.holdExpiresAt.getTime(), stored.holdExpiresAt.getTime(), 'a replay never extends the deadline');
  assert.equal((await claimsOf({ bookingId: stored._id })).length, 2);

  // (b) The retry runs just after local midnight in Cairo: check-in is validated against the attempt's new day.
  const lateNight = await previewed(selection(hotel, '2030-03-20', '2030-03-21', [guests(hotel.rooms.T2, 1, [])]));
  const justAfterMidnight = new Date('2030-03-20T22:00:10Z'); // 2030-03-21 00:00:10 in Africa/Cairo (UTC+2)
  await assert.rejects(service.holdSelection(actor, lateNight, 'clock-midnight', steppingClock([transientConflict(), justAfterMidnight])),
    error => error.getStatus?.() === 400 && error.getResponse().code === 'HOTEL_STAY_IN_PAST');
  assert.equal(await connection.collection('hotelBookings').countDocuments({ clientRequestKey: 'clock-midnight' }), 0, 'no booking');
  assert.equal((await claimsOf({ roomId: new Types.ObjectId(hotel.rooms.T2) })).length, 0, 'no claims');
});

test('HTL-16 the preview fingerprint covers the displayed room number, type and beds: a change before the hold is a stale preview', async () => {
  const hotel = await hotelWithRooms([room('F1', 2, 12_000)], true);
  const cookie = await traveller();
  const chosen = selection(hotel, '2030-03-15', '2030-03-16', [guests(hotel.rooms.F1, 1, [])]);
  const roomDoc = () => connection.collection('rooms').findOne({ _id: new Types.ObjectId(hotel.rooms.F1) });
  const priceVersion = (await roomDoc()).priceVersion;
  for (const [index, patch] of [{ type: 'Suite' }, { roomNumber: 'F1-B' }, { bedCount: 2 }].entries()) {
    const preview = await call('POST', '/hotel-bookings/preview', { cookie, body: chosen });
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.equal((await call('PATCH', `/hotels/${hotel.id}/rooms/${hotel.rooms.F1}`, { cookie: hotel.moderator, body: patch })).status, 200, JSON.stringify(patch));
    assert.equal((await roomDoc()).priceVersion, priceVersion, 'no price change, so only the displayed details differ');
    const key = `room-details-${index}`;
    const held = await call('POST', '/hotel-bookings', { cookie, key, body: { selection: chosen, expectedPreviewFingerprint: preview.body.fingerprint } });
    assert.equal(held.status, 409, `${JSON.stringify(patch)}: ${JSON.stringify(held.body)}`);
    assert.equal(held.body.code, 'PREVIEW_CHANGED');
    assert.equal(await connection.collection('hotelBookings').countDocuments({ clientRequestKey: key }), 0, 'no booking');
    assert.equal((await claimsOf({ roomId: new Types.ObjectId(hotel.rooms.F1) })).length, 0, 'no claims');
  }
  // A fresh preview of the changed room holds normally and snapshots what the traveller saw.
  const fresh = await previewAndHold(cookie, chosen, 'room-details-fresh');
  assert.equal(fresh.status, 201, JSON.stringify(fresh.body));
  const booked = await connection.collection('hotelBookings').findOne({ clientRequestKey: 'room-details-fresh' });
  assert.deepEqual([booked.rooms[0].roomNumber, booked.rooms[0].type, booked.rooms[0].bedCount], ['F1-B', 'Suite', 2]);
});

test('HTL-05/16 a room price change leaves held and confirmed reservations at their accepted price and applies to new holds', async () => {
  const hotel = await hotelWithRooms([room('P1', 2, 12_000), room('P2', 2, 9_000)], true);
  const cookie = await traveller();
  const held = await previewAndHold(cookie, selection(hotel, '2030-03-20', '2030-03-22', [guests(hotel.rooms.P1, 1, [])]), 'price-held');
  assert.equal(held.status, 201, JSON.stringify(held.body));
  const confirmed = await previewAndHold(cookie, selection(hotel, '2030-03-25', '2030-03-27', [guests(hotel.rooms.P2, 1, [])]), 'price-confirmed');
  assert.equal(confirmed.status, 201, JSON.stringify(confirmed.body));
  const confirmedId = new Types.ObjectId(confirmed.body.summary.id);
  // Stand-in for payment settlement: confirmation itself is covered in hotel-settlement-http; this test needs a Confirmed booking.
  await connection.collection('hotelBookings').updateOne({ _id: confirmedId }, { $set: { status: 'Confirmed', reference: 'HTL-PRICE-0001', confirmedAt: new Date() } });
  await connection.collection('roomNightInventory').updateMany({ bookingId: confirmedId }, { $set: { state: 'Booked', holdExpiresAt: null } });
  const accepted = [
    { bookingId: held.body.summary.id, nightly: 12_000, total: 24_000 },
    { bookingId: confirmed.body.summary.id, nightly: 9_000, total: 18_000 },
  ];

  for (const roomId of [hotel.rooms.P1, hotel.rooms.P2]) {
    const repriced = await call('PATCH', `/hotels/${hotel.id}/rooms/${roomId}`, { cookie: hotel.moderator, body: { nightlyPriceUsdMinor: 30_000 } });
    assert.equal(repriced.status, 200, JSON.stringify(repriced.body));
    assert.equal(repriced.body.nightlyPriceUsdMinor, 30_000);
  }
  for (const { bookingId, nightly, total } of accepted) {
    const detail = await call('GET', `/hotel-bookings/${bookingId}`, { cookie });
    assert.equal(detail.status, 200, JSON.stringify(detail.body));
    assert.equal(detail.body.summary.totalUsdMinor, total, 'the reservation total is the accepted total');
    assert.deepEqual([detail.body.rooms[0].nightlyPriceUsdMinor, detail.body.rooms[0].stayTotalUsdMinor], [nightly, total], 'the accepted room snapshot is unchanged');
    const stored = await connection.collection('hotelBookings').findOne({ _id: new Types.ObjectId(bookingId) });
    assert.deepEqual([stored.totalUsdMinor, stored.rooms[0].nightlyPriceUsdMinor], [total, nightly]);
  }
  assert.equal((await call('GET', `/hotel-bookings/${confirmed.body.summary.id}`, { cookie })).body.summary.status, 'Confirmed');

  // New reservations use the new price.
  const fresh = await previewAndHold(cookie, selection(hotel, '2030-03-10', '2030-03-12', [guests(hotel.rooms.P1, 1, [])]), 'price-new');
  assert.equal(fresh.status, 201, JSON.stringify(fresh.body));
  assert.deepEqual([fresh.body.summary.totalUsdMinor, fresh.body.rooms[0].nightlyPriceUsdMinor], [60_000, 30_000]);
});

test('HTL-16/18 booking routes are documented in Swagger with requirement IDs and the Idempotency-Key header', async () => {
  const document = await (await fetch(`${base}/api/openapi.json`)).json();
  assert.ok(document.paths['/api/hotel-bookings/preview'].post.summary.includes('HTL-16'));
  const hold = document.paths['/api/hotel-bookings'].post;
  assert.ok(hold.summary.includes('HTL-16/18'));
  assert.ok(hold.parameters.some(parameter => parameter.name === 'Idempotency-Key' && parameter.required));
});
