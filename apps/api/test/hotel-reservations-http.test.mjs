import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { AccountsService } from '../dist/modules/accounts/accounts.service.js';
import { hashPassword } from '../dist/modules/accounts/passwords.js';
import { HotelReservationsService } from '../dist/modules/hotels/hotel-reservations.service.js';
import { HotelMaintenanceWorker } from '../dist/modules/hotels/hotel-maintenance.worker.js';
import { HotelBookingsService } from '../dist/modules/hotels/hotel-bookings.service.js';
import { startTestDatabase, testEnvironment } from './helpers.mjs';

// HTL-SERVICE HTTP scenarios (reads, cancellation quote, completion, reviews) on an isolated, disposable MongoDB.
// Real holds are created through the API; confirmation is a stand-in update because PAY-SETTLE is not merged.
let database, app, base, connection, adminCookie;
const ORIGIN = 'http://localhost:3000';
const PASSWORD = 'travel12345';
const profile = { name: 'Service Hotel', address: '1 Corniche', description: 'River hotel', cityId: 'CAI', countryCode: 'EG', starClass: 4, amenities: ['WiFi'] };
const tiers = [{ daysBefore: 30, refundPercentage: 100 }, { daysBefore: 7, refundPercentage: 50 }, { daysBefore: 0, refundPercentage: 10 }];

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

async function traveller(name) {
  const email = `traveller-${new Types.ObjectId()}@example.com`;
  assert.equal((await call('POST', '/auth/register', { body: { name, email, password: PASSWORD, consent: true } })).status, 201);
  return login(email);
}

async function moderatorFor(hotelId) {
  const email = `moderator-${new Types.ObjectId()}@example.com`;
  const now = new Date();
  await connection.collection('users').insertOne({ name: 'Moderator', email, emailNormalized: email, passwordHash: await hashPassword(PASSWORD), phone: null, preferredCurrency: 'EGP', role: 'HotelModerator', status: 'Active', moderatorAssignment: { kind: 'Hotel', providerId: new Types.ObjectId(hotelId) }, registrationConsent: null, mustChangePassword: false, failedLoginCount: 0, lockedUntil: null, revision: 0, eligibilityEpoch: 0, eligibilityChangedAt: now, createdAt: now, updatedAt: now });
  return login(email);
}

/** Today's date in Cairo plus `days`, as YYYY-MM-DD. */
function cairoDate(days) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
  const get = type => parts.find(part => part.type === type).value;
  return new Date(Date.parse(`${get('year')}-${get('month')}-${get('day')}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** A configured hotel with one room bookable from today for a year. */
async function hotelWithRoom(nightlyPriceMinor) {
  const created = await call('POST', '/hotels', { cookie: adminCookie, body: profile });
  const moderator = await moderatorFor(created.body.id);
  assert.equal((await call('PUT', `/hotels/${created.body.id}/policies`, { cookie: moderator, body: { checkInTime: '14:00', checkOutTime: '11:00', tiers } })).status, 200);
  const room = await call('POST', `/hotels/${created.body.id}/rooms`, { cookie: moderator, body: { roomNumber: '101', type: 'Double', bedCount: 1, maxOccupancy: 2, nightlyPriceMinor } });
  assert.equal((await call('POST', `/hotels/${created.body.id}/rooms/${room.body.id}/availability`, { cookie: moderator, body: { ranges: [{ startDate: cairoDate(0), endDate: cairoDate(365) }] } })).status, 201);
  return { id: created.body.id, roomId: room.body.id, moderator };
}

async function hold(cookie, hotel, checkInDate, checkOutDate) {
  const selection = { hotelId: hotel.id, checkInDate, checkOutDate, rooms: [{ roomId: hotel.roomId, adultCount: 1, childrenAges: [] }] };
  const preview = await call('POST', '/hotel-bookings/preview', { cookie, body: selection });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  const held = await call('POST', '/hotel-bookings', { cookie, key: `key-${new Types.ObjectId()}`, body: { selection, expectedPreviewFingerprint: preview.body.fingerprint } });
  assert.equal(held.status, 201, JSON.stringify(held.body));
  return new Types.ObjectId(held.body.summary.id);
}

/** Stand-in for PAY-SETTLE: confirm a held reservation with a reference and Booked claims. */
async function confirm(bookingId, reference) {
  await connection.collection('hotelBookings').updateOne({ _id: bookingId }, { $set: { status: 'Confirmed', reference, confirmedAt: new Date() } });
  await connection.collection('roomNightInventory').updateMany({ bookingId }, { $set: { state: 'Booked', holdExpiresAt: null } });
}
const setBooking = (bookingId, fields) => connection.collection('hotelBookings').updateOne({ _id: bookingId }, { $set: fields });
const past = () => new Date(Date.now() - 60_000);

before(async () => {
  database = await startTestDatabase();
  app = await createApplication(readConfig(testEnvironment(database)));
  await app.listen(0, '127.0.0.1'); base = await app.getUrl();
  connection = app.get(getConnectionToken());
  for (const model of Object.values(connection.models)) await model.createIndexes();
  await connection.collection('countries').insertOne({ _id: 'EG', name: 'Egypt', currencyCode: 'EGP' });
  await connection.collection('cities').insertOne({ _id: 'CAI', name: 'Cairo', countryCode: 'EG' });
  await connection.collection('airports').insertOne({ _id: 'CAI', name: 'Cairo International', cityId: 'CAI', countryCode: 'EG', timeZone: 'Africa/Cairo' });
  await app.get(AccountsService).seedAdministrator('service-admin@example.com', PASSWORD);
  adminCookie = await login('service-admin@example.com');
});
after(async () => { if (app) await app.close(); if (database) await database.server.stop(); });

test('HTL-20/22 owner groups, scoped details and the moderator list reconcile expiry and completion', async () => {
  const hotel = await hotelWithRoom(10000);
  const owner = await traveller('Owner One');
  const upcoming = await hold(owner, hotel, cairoDate(40), cairoDate(42));
  const finished = await hold(owner, hotel, cairoDate(50), cairoDate(51));
  const pending = await hold(owner, hotel, cairoDate(60), cairoDate(61));
  const overdue = await hold(owner, hotel, cairoDate(70), cairoDate(71));
  const cancelled = await hold(owner, hotel, cairoDate(80), cairoDate(81));
  await confirm(upcoming, 'HTL-UP-0001');
  await confirm(finished, 'HTL-PAST-0001');
  await setBooking(finished, { effectiveCompletionAt: past() });
  await setBooking(overdue, { holdExpiresAt: past() });
  await setBooking(cancelled, { status: 'Cancelled', cancelledAt: new Date() });

  const group = async name => (await call('GET', `/hotel-bookings?group=${name}`, { cookie: owner })).body;
  const ids = page => page.items.map(item => item.summary.id);
  assert.deepEqual(ids(await group('Upcoming')), [upcoming.toString()]);
  const pastPage = await group('Past');
  assert.deepEqual([ids(pastPage), pastPage.items[0].summary.status, pastPage.items[0].summary.reference], [[finished.toString()], 'Completed', 'HTL-PAST-0001']);
  assert.deepEqual(ids(await group('PendingPayment')), [pending.toString()]);
  const expiredPage = await group('Expired');
  assert.deepEqual([ids(expiredPage), expiredPage.items[0].summary.status, expiredPage.items[0].summary.holdExpiresAt], [[overdue.toString()], 'Expired', null]);
  assert.deepEqual(ids(await group('Cancelled')), [cancelled.toString()]);
  const all = (await call('GET', '/hotel-bookings', { cookie: owner })).body;
  assert.deepEqual([all.total, all.pageSize], [5, 10]);
  assert.equal(all.items[0].summary.travelStartDate, cairoDate(80), 'newest check-in first');
  assert.equal((await call('GET', '/hotel-bookings?group=Later', { cookie: owner })).status, 400);

  const stranger = await traveller('Stranger');
  assert.equal((await call('GET', '/hotel-bookings', { cookie: stranger })).body.total, 0);
  assert.equal((await call('GET', `/hotel-bookings/${upcoming}`, { cookie: stranger })).body.code, 'HOTEL_BOOKING_NOT_FOUND');
  const details = await call('GET', `/hotel-bookings/${upcoming}`, { cookie: owner });
  assert.deepEqual([details.status, details.body.summary.reference, details.body.summary.owner.name, details.body.rooms[0].stayTotalMinor], [200, 'HTL-UP-0001', 'Owner One', 20000]);
  assert.equal((await call('GET', `/hotel-bookings/${upcoming}`, { cookie: adminCookie })).status, 200);
  assert.equal((await call('GET', `/hotel-bookings/${upcoming}`, { cookie: hotel.moderator })).status, 200);
  const otherModerator = await moderatorFor(new Types.ObjectId().toString());
  assert.equal((await call('GET', `/hotel-bookings/${upcoming}`, { cookie: otherModerator })).status, 404);

  const forHotel = await call('GET', `/hotels/${hotel.id}/reservations`, { cookie: hotel.moderator });
  assert.equal(forHotel.body.total, 5);
  assert.equal((await call('GET', `/hotels/${hotel.id}/reservations?group=Upcoming`, { cookie: hotel.moderator })).body.items[0].summary.owner.name, 'Owner One');
  assert.equal((await call('GET', `/hotels/${hotel.id}/reservations`, { cookie: otherModerator })).body.code, 'PROVIDER_FORBIDDEN');
  assert.equal((await call('GET', `/hotels/${hotel.id}/reservations`, { cookie: owner })).body.code, 'ROLE_FORBIDDEN');

  const service = app.get(HotelReservationsService);
  assert.ok(await service.completeDueStays(new Date(), 50) >= 1);
  assert.equal(await service.completeDueStays(new Date(), 50), 0);
  assert.equal((await connection.collection('hotelBookings').findOne({ _id: finished })).status, 'Completed');
});

test('HTL-21 cancellation quote uses the accepted tier, local calendar days and half-up cents', async () => {
  const hotel = await hotelWithRoom(3333);
  const owner = await traveller('Quoter');
  const tenDays = await hold(owner, hotel, cairoDate(10), cairoDate(11));
  await confirm(tenDays, 'HTL-Q-0001');
  const quote = await call('GET', `/hotel-bookings/${tenDays}/cancellation-quote`, { cookie: owner });
  assert.equal(quote.status, 200, JSON.stringify(quote.body));
  // 10 days before check-in selects the 7-day tier (50%): 3333 x 50% = 1666.5, rounded half-up to 1667.
  assert.deepEqual([quote.body.refundMinor, quote.body.currency, quote.body.policyVersion, quote.body.status], [1667, 'EGP', 1, 'Confirmed']);
  const deadline = Date.parse(quote.body.eligibleUntil);
  const checkInUtcMidnight = Date.parse(`${cairoDate(10)}T00:00:00Z`);
  assert.ok(deadline < checkInUtcMidnight && deadline >= checkInUtcMidnight - 3 * 3_600_000, 'local midnight of the check-in date in Cairo');
  assert.equal((await call('GET', `/hotel-bookings/${tenDays}/cancellation-quote`, { cookie: owner })).body.fingerprint, quote.body.fingerprint);

  const farAway = await hold(owner, hotel, cairoDate(45), cairoDate(46));
  await confirm(farAway, 'HTL-Q-0002');
  assert.equal((await call('GET', `/hotel-bookings/${farAway}/cancellation-quote`, { cookie: owner })).body.refundMinor, 3333, '100% keeps the exact total');

  const pendingId = await hold(owner, hotel, cairoDate(20), cairoDate(21));
  assert.equal((await call('GET', `/hotel-bookings/${pendingId}/cancellation-quote`, { cookie: owner })).body.code, 'CANCELLATION_NOT_ALLOWED');
  await setBooking(tenDays, { checkInDate: cairoDate(0) });
  assert.equal((await call('GET', `/hotel-bookings/${tenDays}/cancellation-quote`, { cookie: owner })).body.code, 'CANCELLATION_CLOSED');
  assert.equal((await call('GET', `/hotel-bookings/${farAway}/cancellation-quote`, { cookie: await traveller('Other') })).status, 404);
  assert.equal((await call('GET', `/hotel-bookings/${farAway}/cancellation-quote`, { cookie: adminCookie })).body.code, 'ROLE_FORBIDDEN');
});

test('HTL-23/24 one lifetime review per completed stay, edits and tombstoned deletes update the public rating', async () => {
  const hotel = await hotelWithRoom(9000);
  const owner = await traveller('Reviewer Rana');
  const stay = await hold(owner, hotel, cairoDate(30), cairoDate(31));
  const notYet = await hold(owner, hotel, cairoDate(90), cairoDate(91));
  await confirm(stay, 'HTL-R-0001');
  await confirm(notYet, 'HTL-R-0002');
  await setBooking(stay, { effectiveCompletionAt: past() });
  const review = body => call('POST', `/hotel-bookings/${stay}/review`, { cookie: owner, key: 'review-1', body });

  assert.equal((await call('POST', `/hotel-bookings/${stay}/review`, { cookie: owner, key: null, body: { rating: 4 } })).status, 400, 'Idempotency-Key required');
  assert.equal((await call('POST', `/hotel-bookings/${notYet}/review`, { cookie: owner, key: 'review-0', body: { rating: 4 } })).body.code, 'REVIEW_STAY_NOT_COMPLETED');
  assert.equal((await review({ rating: 6 })).status, 400);
  assert.equal((await review({ rating: 4, body: 'x'.repeat(1001) })).status, 400);
  assert.equal((await call('POST', `/hotel-bookings/${stay}/review`, { cookie: await traveller('Intruder'), key: 'review-x', body: { rating: 1 } })).body.code, 'HOTEL_BOOKING_NOT_FOUND');
  const created = await review({ rating: 4, body: 'Great river view' });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.deepEqual([created.body.rating, created.body.body, created.body.author.name, created.body.bookingId], [4, 'Great river view', 'Reviewer Rana', stay.toString()]);
  const replay = await review({ rating: 4, body: 'Great river view' });
  assert.deepEqual([replay.status, replay.body.id], [201, created.body.id]);
  assert.equal((await review({ rating: 5 })).body.code, 'STATE_CONFLICT', 'same key, other input');
  assert.equal((await call('POST', `/hotel-bookings/${stay}/review`, { cookie: owner, key: 'review-2', body: { rating: 5 } })).body.code, 'REVIEW_ALREADY_EXISTS', 'new key, one lifetime review');
  // The persisted key record catches reuse of a key on another reservation, which content replay could not.
  await setBooking(notYet, { effectiveCompletionAt: past() });
  const reused = await call('POST', `/hotel-bookings/${notYet}/review`, { cookie: owner, key: 'review-1', body: { rating: 4, body: 'Great river view' } });
  assert.deepEqual([reused.status, reused.body.code], [409, 'STATE_CONFLICT']);
  assert.equal(await connection.collection('reviews').countDocuments({ hotelBookingId: notYet }), 0);

  // A hidden review of another stay never counts publicly.
  await connection.collection('reviews').insertOne({ hotelBookingId: new Types.ObjectId(), hotelId: new Types.ObjectId(hotel.id), authorId: new Types.ObjectId(), rating: 1, moderationState: 'Hidden', deletedAt: null, createdAt: new Date(), updatedAt: new Date() });
  const publicPage = await call('GET', `/hotels/${hotel.id}/reviews`);
  assert.deepEqual([publicPage.status, publicPage.body.total, publicPage.body.items[0].id], [200, 1, created.body.id]);
  assert.deepEqual([(await call('GET', `/hotels/${hotel.id}`)).body.averageRating, (await call('GET', `/hotels/${hotel.id}`)).body.ratingCount], [4, 1]);

  const reviewPath = `/reviews/${created.body.id}`;
  assert.equal((await call('PATCH', reviewPath, { cookie: await traveller('Not author'), body: { rating: 1 } })).body.code, 'REVIEW_NOT_FOUND');
  assert.equal((await call('PATCH', reviewPath, { cookie: owner, body: {} })).body.code, 'REVIEW_PATCH_EMPTY');
  const edited = await call('PATCH', reviewPath, { cookie: owner, body: { rating: 2 } });
  assert.deepEqual([edited.status, edited.body.rating, edited.body.body], [200, 2, 'Great river view']);
  assert.equal((await call('GET', `/hotels/${hotel.id}`)).body.averageRating, 2);

  assert.equal((await call('DELETE', reviewPath, { cookie: owner, body: { confirmed: false } })).status, 400);
  assert.equal((await call('DELETE', reviewPath, { cookie: owner, body: { confirmed: true } })).status, 204);
  assert.equal((await call('DELETE', reviewPath, { cookie: owner, body: { confirmed: true } })).status, 204, 'repeat changes nothing');
  assert.equal((await call('GET', `/hotels/${hotel.id}/reviews`)).body.total, 0);
  assert.deepEqual([(await call('GET', `/hotels/${hotel.id}`)).body.averageRating, (await call('GET', `/hotels/${hotel.id}`)).body.ratingCount], [null, 0]);
  assert.equal((await review({ rating: 4, body: 'Great river view' })).body.code, 'REVIEW_DELETED');
  assert.equal((await call('PATCH', reviewPath, { cookie: owner, body: { rating: 5 } })).body.code, 'REVIEW_NOT_FOUND');
  assert.equal((await connection.collection('reviews').countDocuments({ hotelBookingId: stay })), 1, 'tombstone kept');
});

test('HTL-23/24 reviews list newest first, ten per page, and the average is the mean of the visible ratings', async () => {
  const hotel = await hotelWithRoom(9000);
  const owner = await traveller('Reviewer Many');
  const ratings = [5, 4, 3, 5, 4, 2, 5, 4, 3, 1, 4];
  const created = [];
  for (const [index, rating] of ratings.entries()) {
    const stay = await hold(owner, hotel, cairoDate(30 + 3 * index), cairoDate(31 + 3 * index));
    await confirm(stay, `HTL-RV-${String(index).padStart(4, '0')}`);
    await setBooking(stay, { effectiveCompletionAt: past() });
    const review = await call('POST', `/hotel-bookings/${stay}/review`, { cookie: owner, body: { rating, body: `Stay ${index}` } });
    assert.equal(review.status, 201, JSON.stringify(review.body));
    created.push(review.body.id);
  }
  // A hidden review never appears in the list, the total or the average.
  await connection.collection('reviews').insertOne({ hotelBookingId: new Types.ObjectId(), hotelId: new Types.ObjectId(hotel.id), authorId: new Types.ObjectId(), rating: 1, moderationState: 'Hidden', deletedAt: null, createdAt: new Date(), updatedAt: new Date() });

  const newestFirst = [...created].reverse();
  const ids = page => page.body.items.map(item => item.id);
  const first = await call('GET', `/hotels/${hotel.id}/reviews`);
  assert.deepEqual([first.status, first.body.total, first.body.page, first.body.pageSize], [200, 11, 1, 10]);
  assert.deepEqual(ids(first), newestFirst.slice(0, 10), 'page 1 holds the ten newest reviews, newest first');
  const second = await call('GET', `/hotels/${hotel.id}/reviews?page=2`);
  assert.deepEqual([second.body.total, second.body.page], [11, 2]);
  assert.deepEqual(ids(second), newestFirst.slice(10), 'page 2 holds only the oldest review');
  assert.deepEqual(ids(await call('GET', `/hotels/${hotel.id}/reviews?page=3`)), []);

  const summary = async () => { const details = (await call('GET', `/hotels/${hotel.id}`)).body; return [details.averageRating, details.ratingCount]; };
  const [mean, count] = await summary();
  assert.equal(count, 11);
  assert.ok(Math.abs(mean - 40 / 11) < 1e-9, `the average is the mean of the eleven visible ratings, got ${mean}`);

  // Deleting the newest review recalculates the average and shifts the pages.
  assert.equal((await call('DELETE', `/reviews/${created[10]}`, { cookie: owner, body: { confirmed: true } })).status, 204);
  const [meanAfter, countAfter] = await summary();
  assert.equal(countAfter, 10);
  assert.ok(Math.abs(meanAfter - 3.6) < 1e-9, `the average is recalculated over the remaining ten, got ${meanAfter}`);
  const afterFirst = await call('GET', `/hotels/${hotel.id}/reviews`);
  assert.deepEqual([afterFirst.body.total, ids(afterFirst)], [10, newestFirst.slice(1)]);
  assert.deepEqual(ids(await call('GET', `/hotels/${hotel.id}/reviews?page=2`)), []);
});

test('HTL-18/23 the maintenance worker expires holds and completes stays in bounded, repeatable passes', async () => {
  const hotel = await hotelWithRoom(7000);
  const owner = await traveller('Worker Owner');
  const overdue = [];
  for (const day of [120, 121, 122]) {
    const id = await hold(owner, hotel, cairoDate(day), cairoDate(day + 1));
    const deadline = past();
    await setBooking(id, { holdExpiresAt: deadline });
    await connection.collection('roomNightInventory').updateMany({ bookingId: id }, { $set: { holdExpiresAt: deadline } });
    overdue.push(id);
  }
  const finished = await hold(owner, hotel, cairoDate(130), cairoDate(131));
  await confirm(finished, 'HTL-WORKER-0001');
  await setBooking(finished, { effectiveCompletionAt: past() });

  const service = app.get(HotelReservationsService);
  const holds = app.get(HotelMaintenanceWorker);
  assert.equal(await app.get(HotelBookingsService).expireDueHolds(new Date(), 2), 2, 'a pass is bounded');
  const pass = await holds.runOnce(new Date());
  // Earlier tests in this database also left overdue holds, so the pass may expire more than this test's one.
  assert.deepEqual([pass.expiredHolds >= 1, pass.completedStays >= 1], [true, true]);
  assert.deepEqual(await holds.runOnce(new Date()), { expiredHolds: 0, completedStays: 0 }, 'a repeat changes nothing');
  for (const id of overdue) assert.equal((await connection.collection('hotelBookings').findOne({ _id: id })).status, 'Expired');
  assert.equal((await connection.collection('hotelBookings').findOne({ _id: finished })).status, 'Completed');
  assert.equal(await connection.collection('roomNightInventory').countDocuments({ bookingId: { $in: overdue } }), 0, 'expired holds released their claims');
  assert.equal(await service.completeDueStays(new Date(), 50), 0);
});

test('HTL-20/21/22/23/24 routes are documented in Swagger with requirement IDs', async () => {
  const document = await (await fetch(`${base}/api/openapi.json`)).json();
  const expected = [
    ['/api/hotel-bookings', 'get', 'HTL-20'], ['/api/hotel-bookings/{id}', 'get', 'HTL-20'], ['/api/hotel-bookings/{id}/cancellation-quote', 'get', 'HTL-21'],
    ['/api/hotels/{id}/reservations', 'get', 'HTL-22'], ['/api/hotel-bookings/{id}/review', 'post', 'HTL-23'], ['/api/reviews/{id}', 'patch', 'HTL-23'],
    ['/api/reviews/{id}', 'delete', 'HTL-23'], ['/api/hotels/{id}/reviews', 'get', 'HTL-24'],
  ];
  for (const [path, method, requirement] of expected) assert.ok(document.paths[path]?.[method]?.summary.includes(requirement), `${method} ${path}`);
});

test('GEN-09/10 reporting and moderating a review preserves its lifetime identity and updates the rating', async () => {
  const hotel = await hotelWithRoom(12000);
  const owner = await traveller('Review author');
  const reporter = await traveller('Review reporter');
  const booking = await hold(owner, hotel, cairoDate(40), cairoDate(41));
  await confirm(booking, 'HTL-MODERATION-1');
  await setBooking(booking, { effectiveCompletionAt: past() });
  const route = `/hotel-bookings/${booking}/review`;
  const review = await call('POST', route, { cookie: owner, body: { rating: 4, body: 'Review under moderation' } });
  assert.equal(review.status, 201);
  const id = review.body.id;
  const reportInput = { targetKind: 'Review', targetId: id, reason: 'Please review this' };
  const report = await call('POST', '/reports', { cookie: reporter, body: reportInput });
  assert.equal(report.status, 201);
  assert.equal((await call('POST', '/reports', { cookie: reporter, body: reportInput })).status, 409);
  const getHotel = () => call('GET', `/hotels/${hotel.id}`);
  assert.equal((await getHotel()).body.ratingCount, 1);
  const target = `/admin/content/Review/${id}`;
  assert.equal((await call('PATCH', `${target}/hide`, { cookie: reporter, body: { confirmed: true, reason: 'No privilege' } })).status, 403);
  const hidden = await call('PATCH', `${target}/hide`, { cookie: adminCookie, body: { confirmed: true, reason: 'Hide this review' } });
  assert.equal(hidden.status, 200);
  assert.equal(hidden.body.plainText, 'Review under moderation');
  assert.deepEqual(hidden.body.reportIds, [report.body.id]);
  assert.equal(hidden.body.moderationState, 'Hidden');
  assert.equal((await getHotel()).body.ratingCount, 0);
  assert.equal((await call('GET', `/hotels/${hotel.id}/reviews`)).body.total, 0);
  const ownHiddenPath = `/hotels/${hotel.id}/reviews/mine-hidden`;
  assert.equal((await call('GET', ownHiddenPath)).status, 401);
  assert.equal((await call('GET', ownHiddenPath, { cookie: hotel.moderator })).status, 403);
  assert.equal((await call('GET', ownHiddenPath, { cookie: adminCookie })).status, 403);
  const otherHidden = await call('GET', ownHiddenPath, { cookie: reporter });
  assert.deepEqual([otherHidden.status, otherHidden.body.total, otherHidden.body.items], [200, 0, []]);
  const authorHidden = await call('GET', ownHiddenPath, { cookie: owner });
  assert.deepEqual([authorHidden.status, authorHidden.body.pageSize, authorHidden.body.total, authorHidden.body.items.map(item => item.id)], [200, 10, 1, [id]]);
  assert.equal(authorHidden.body.items[0].body, 'Review under moderation');
  assert.deepEqual((await call('GET', `${ownHiddenPath}?page=2`, { cookie: owner })).body.items, []);
  assert.equal((await call('GET', `/hotels/${hotel.id}/reviews`, { cookie: owner })).body.total, 0);
  assert.equal((await call('POST', '/reports', { cookie: reporter, body: reportInput })).status, 404);
  assert.equal((await call('PATCH', `/reviews/${id}`, { cookie: owner, body: { rating: 3 } })).status, 200);
  assert.equal((await getHotel()).body.ratingCount, 0, 'an author edit does not unhide a review');
  assert.equal((await call('GET', ownHiddenPath, { cookie: owner })).body.items[0].rating, 3);
  assert.equal((await call('DELETE', target, { cookie: adminCookie, body: { confirmed: true, reason: 'Delete this review' } })).status, 204);
  assert.equal((await call('GET', target, { cookie: adminCookie })).status, 404);
  assert.equal((await call('GET', ownHiddenPath, { cookie: owner })).body.total, 0);
  assert.equal((await call('POST', route, { cookie: owner, body: { rating: 4 } })).body.code, 'REVIEW_DELETED');
  assert.ok((await connection.collection('reviews').findOne({ _id: new Types.ObjectId(id) })).deletedAt instanceof Date);
  assert.deepEqual((await connection.collection('auditRecords').find({ targetKind: 'Review', targetId: new Types.ObjectId(id) }).toArray()).map(row => row.action).sort(), ['ContentDeleted', 'ContentHidden']);
});
