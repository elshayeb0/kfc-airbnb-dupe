import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { AccountsService } from '../dist/modules/accounts/accounts.service.js';
import { hashPassword } from '../dist/modules/accounts/passwords.js';
import { hotelDefinitions } from '../dist/modules/hotels/persistence/hotels.schemas.js';
import { buildCollectionValidator } from '../dist/setup/collection-validator.js';
import { startTestDatabase, testEnvironment } from './helpers.mjs';

// HTL-26 acceptance (deferred bonus): real HTTP with cookies on an isolated, disposable MongoDB replica set.
// Stays are real API holds; confirmation and completion are stand-in updates because PAY-SETTLE is not merged.
let database, app, base, connection, adminCookie, hotel, owner;
const ORIGIN = 'http://localhost:3000';
const PASSWORD = 'travel12345';
const profile = { name: 'Reply Hotel', address: '1 Corniche', description: 'River hotel', cityId: 'CAI', countryCode: 'EG', starClass: 4, amenities: ['WiFi'] };
let night = 20;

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

async function traveller(name) {
  const email = `traveller-${new Types.ObjectId()}@example.com`;
  assert.equal((await call('POST', '/auth/register', { body: { name, email, password: PASSWORD, consent: true } })).status, 201);
  return login(email);
}

/** A logged-in hotel moderator; returns the cookie and the user id so tests can change the account state. */
async function moderatorFor(hotelId) {
  const email = `moderator-${new Types.ObjectId()}@example.com`;
  const now = new Date();
  const { insertedId } = await connection.collection('users').insertOne({ name: 'Moderator', email, emailNormalized: email, passwordHash: await hashPassword(PASSWORD), phone: null, preferredCurrency: 'USD', role: 'HotelModerator', status: 'Active', moderatorAssignment: { kind: 'Hotel', providerId: new Types.ObjectId(hotelId) }, registrationConsent: null, mustChangePassword: false, failedLoginCount: 0, lockedUntil: null, revision: 0, eligibilityEpoch: 0, eligibilityChangedAt: now, createdAt: now, updatedAt: now });
  return { cookie: await login(email), userId: insertedId };
}

function cairoDate(days) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
  const get = type => parts.find(part => part.type === type).value;
  return new Date(Date.parse(`${get('year')}-${get('month')}-${get('day')}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** A completed stay reviewed by `owner` through the API; returns the review id. */
async function reviewedStay(rating) {
  night += 1;
  const selection = { hotelId: hotel.id, checkInDate: cairoDate(night), checkOutDate: cairoDate(night + 1), rooms: [{ roomId: hotel.roomId, adultCount: 1, childrenAges: [] }] };
  const preview = await call('POST', '/hotel-bookings/preview', { cookie: owner, body: selection });
  const held = await call('POST', '/hotel-bookings', { cookie: owner, key: `hold-${night}`, body: { selection, expectedPreviewFingerprint: preview.body.fingerprint } });
  assert.equal(held.status, 201, JSON.stringify(held.body));
  const bookingId = new Types.ObjectId(held.body.summary.id);
  await connection.collection('hotelBookings').updateOne({ _id: bookingId }, { $set: { status: 'Completed', reference: `HTL-RP-${night}`, effectiveCompletionAt: new Date(Date.now() - 60_000) } });
  await connection.collection('roomNightInventory').updateMany({ bookingId }, { $set: { state: 'Booked', holdExpiresAt: null } });
  const review = await call('POST', `/hotel-bookings/${bookingId}/review`, { cookie: owner, key: `review-${night}`, body: { rating, body: 'Lovely stay' } });
  assert.equal(review.status, 201, JSON.stringify(review.body));
  return review.body.id;
}

const reply = (reviewId, cookie, key, body) => call('POST', `/reviews/${reviewId}/reply`, { cookie, key, body: body === undefined ? {} : { body } });
const storedReply = async reviewId => (await connection.collection('reviews').findOne({ _id: new Types.ObjectId(reviewId) })).reply;
const publicReview = async reviewId => (await call('GET', `/hotels/${hotel.id}/reviews`)).body.items.find(item => item.id === reviewId);

before(async () => {
  database = await startTestDatabase();
  app = await createApplication(readConfig(testEnvironment(database)));
  await app.listen(0, '127.0.0.1'); base = await app.getUrl();
  connection = app.get(getConnectionToken());
  for (const model of Object.values(connection.models)) await model.createIndexes();
  await connection.collection('countries').insertOne({ _id: 'EG', name: 'Egypt', currencyCode: 'EGP' });
  await connection.collection('cities').insertOne({ _id: 'CAI', name: 'Cairo', countryCode: 'EG' });
  await connection.collection('airports').insertOne({ _id: 'CAI', name: 'Cairo International', cityId: 'CAI', countryCode: 'EG', timeZone: 'Africa/Cairo' });
  await app.get(AccountsService).seedAdministrator('reply-admin@example.com', PASSWORD);
  adminCookie = await login('reply-admin@example.com');
  const created = await call('POST', '/hotels', { cookie: adminCookie, body: profile });
  const setup = await moderatorFor(created.body.id);
  assert.equal((await call('PUT', `/hotels/${created.body.id}/policies`, { cookie: setup.cookie, body: { checkInTime: '14:00', checkOutTime: '11:00', tiers: [{ daysBefore: 7, refundPercentage: 100 }] } })).status, 200);
  const room = await call('POST', `/hotels/${created.body.id}/rooms`, { cookie: setup.cookie, body: { roomNumber: '1', type: 'Double', bedCount: 1, maxOccupancy: 2, nightlyPriceUsdMinor: 9000 } });
  assert.equal((await call('POST', `/hotels/${created.body.id}/rooms/${room.body.id}/availability`, { cookie: setup.cookie, body: { ranges: [{ startDate: cairoDate(0), endDate: cairoDate(365) }] } })).status, 201);
  hotel = { id: created.body.id, roomId: room.body.id, moderator: setup.cookie, moderatorId: setup.userId };
  owner = await traveller('Guest Gamal');
});
after(async () => { if (app) await app.close(); if (database) await database.server.stop(); });

test('HTL-26 the assigned moderator replies as the hotel; ratings and the review are unchanged', async () => {
  const reviewId = await reviewedStay(4);
  const before = await connection.collection('reviews').findOne({ _id: new Types.ObjectId(reviewId) });
  const ratingBefore = (await call('GET', `/hotels/${hotel.id}`)).body;
  const created = await reply(reviewId, hotel.moderator, 'reply-1', '  Thank you for staying with us!  ');
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.deepEqual(Object.keys(created.body.reply).sort(), ['body', 'createdAt', 'updatedAt']);
  assert.equal(created.body.reply.body, 'Thank you for staying with us!', 'surrounding whitespace trimmed');
  assert.ok(!JSON.stringify(created.body).includes(hotel.moderatorId.toString()), 'moderator identity never exposed');
  const listed = await publicReview(reviewId);
  assert.deepEqual(listed.reply, created.body.reply);
  assert.ok(!JSON.stringify(await call('GET', `/hotels/${hotel.id}/reviews`)).includes(hotel.moderatorId.toString()));
  const ratingAfter = (await call('GET', `/hotels/${hotel.id}`)).body;
  assert.deepEqual([ratingAfter.averageRating, ratingAfter.ratingCount], [ratingBefore.averageRating, ratingBefore.ratingCount]);
  const after = await connection.collection('reviews').findOne({ _id: new Types.ObjectId(reviewId) });
  assert.deepEqual([after.rating, after.updatedAt.getTime()], [before.rating, before.updatedAt.getTime()], 'review itself untouched');
});

test('HTL-26 authentication and authorization follow the existing mappings', async () => {
  const reviewId = await reviewedStay(5);
  const expect = async (cookie, status, code, options = {}) => {
    const response = await call('POST', `/reviews/${reviewId}/reply`, { cookie, key: `auth-${status}-${code}`, body: { body: 'Hello' }, ...options });
    assert.deepEqual([response.status, response.body.code], [status, code], `${code}: ${JSON.stringify(response.body)}`);
  };
  await expect(undefined, 401, 'AUTH_REQUIRED');
  await expect(hotel.moderator, 403, 'ORIGIN_REJECTED', { origin: false });
  await expect(owner, 403, 'ROLE_FORBIDDEN');
  await expect(adminCookie, 403, 'ROLE_FORBIDDEN');
  await expect((await moderatorFor(new Types.ObjectId().toString())).cookie, 403, 'PROVIDER_FORBIDDEN');
  const temporary = await moderatorFor(hotel.id);
  await connection.collection('users').updateOne({ _id: temporary.userId }, { $set: { mustChangePassword: true } });
  await expect(temporary.cookie, 403, 'PASSWORD_CHANGE_REQUIRED');
  const suspended = await moderatorFor(hotel.id);
  await connection.collection('users').updateOne({ _id: suspended.userId }, { $set: { status: 'Suspended' } });
  await expect(suspended.cookie, 403, 'ACCOUNT_SUSPENDED');
  const deactivated = await moderatorFor(hotel.id);
  await connection.collection('users').updateOne({ _id: deactivated.userId }, { $set: { status: 'Deactivated' } });
  await expect(deactivated.cookie, 401, 'INVALID_CREDENTIALS');
  assert.equal(await storedReply(reviewId), null, 'no rejected request stored a reply');
});

test('HTL-26 missing, hidden and deleted reviews are concealed and nothing is stored', async () => {
  for (const missing of [new Types.ObjectId().toString(), 'not-an-id']) {
    const response = await reply(missing, hotel.moderator, `missing-${missing}`, 'Hello');
    assert.deepEqual([response.status, response.body.code], [404, 'REVIEW_NOT_FOUND']);
  }
  const hidden = await reviewedStay(3);
  await connection.collection('reviews').updateOne({ _id: new Types.ObjectId(hidden) }, { $set: { moderationState: 'Hidden' } });
  assert.deepEqual([(await reply(hidden, hotel.moderator, 'hidden-1', 'Hello')).status, await storedReply(hidden)], [404, null]);
  const deleted = await reviewedStay(2);
  assert.equal((await call('DELETE', `/reviews/${deleted}`, { cookie: owner, body: { confirmed: true } })).status, 204);
  assert.deepEqual([(await reply(deleted, hotel.moderator, 'deleted-1', 'Hello')).status, await storedReply(deleted)], [404, null]);
});

test('HTL-26 idempotency: same key and body replay, changed input and a different existing reply conflict', async () => {
  const reviewId = await reviewedStay(5);
  const first = await reply(reviewId, hotel.moderator, 'idem-1', 'Thanks!');
  assert.equal(first.status, 201);
  const replay = await reply(reviewId, hotel.moderator, 'idem-1', '   Thanks!   ');
  assert.deepEqual([replay.status, replay.body.reply], [201, first.body.reply], 'same canonical body under the same key replays');
  const changed = await reply(reviewId, hotel.moderator, 'idem-1', 'Something else');
  assert.deepEqual([changed.status, changed.body.code], [409, 'STATE_CONFLICT']);
  const otherKey = await reply(reviewId, hotel.moderator, 'idem-2', 'Something else');
  assert.deepEqual([otherKey.status, otherKey.body.code], [409, 'STATE_CONFLICT'], 'existing reply with different content');
  const otherReview = await reviewedStay(4);
  const reusedKey = await reply(otherReview, hotel.moderator, 'idem-1', 'Welcome back');
  assert.deepEqual([reusedKey.status, reusedKey.body.code, await storedReply(otherReview)], [409, 'STATE_CONFLICT', null], 'key reused for another review');
  assert.equal((await storedReply(reviewId)).body, 'Thanks!');

  const racing = await reviewedStay(5);
  const results = await Promise.all([reply(racing, hotel.moderator, 'race-a', 'First'), reply(racing, hotel.moderator, 'race-b', 'Second')]);
  assert.deepEqual(results.map(result => result.status).sort(), [201, 409]);
  const winner = results.find(result => result.status === 201).body.reply.body;
  assert.equal((await storedReply(racing)).body, winner);
});

test('HTL-26 the same key on two different reviews at the same moment stores one reply and conflicts once', async () => {
  const first = await reviewedStay(5);
  const second = await reviewedStay(4);
  const results = await Promise.all([
    reply(first, hotel.moderator, 'race-cross-review', 'Thank you!'),
    reply(second, hotel.moderator, 'race-cross-review', 'Thank you!'),
  ]);
  assert.deepEqual(results.map(result => result.status).sort(), [201, 409], JSON.stringify(results.map(result => result.body.code ?? result.status)));
  assert.equal(results.find(result => result.status === 409).body.code, 'STATE_CONFLICT');
  const stored = [await storedReply(first), await storedReply(second)].filter(item => item !== null);
  assert.equal(stored.length, 1, 'the unique key record lets only one reply commit');
  // The winner replays under its key; the key stays bound to the winning review.
  const winner = results[0].status === 201 ? first : second;
  const replay = await reply(winner, hotel.moderator, 'race-cross-review', 'Thank you!');
  assert.deepEqual([replay.status, replay.body.reply.body], [201, 'Thank you!']);
});

test('HTL-26 blank, too long and missing bodies or keys give the standard 400', async () => {
  const reviewId = await reviewedStay(4);
  for (const body of [undefined, '   ', 'x'.repeat(1001)]) {
    const response = await reply(reviewId, hotel.moderator, `invalid-${String(body).length}`, body);
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.ok(response.body.fieldErrors.some(error => error.field === 'body'), JSON.stringify(response.body));
  }
  const noKey = await call('POST', `/reviews/${reviewId}/reply`, { cookie: hotel.moderator, key: null, body: { body: 'Hello' } });
  assert.equal(noKey.status, 400); assert.ok(noKey.body.fieldErrors.some(error => error.field === 'Idempotency-Key'));
  assert.equal((await reply(reviewId, hotel.moderator, 'exact-1000', 'y'.repeat(1000))).status, 201, '1000 characters accepted');
});

test('HTL-26 hiding or deleting the review removes the reply; guest edits keep it', async () => {
  const edited = await reviewedStay(3);
  const created = await reply(edited, hotel.moderator, 'life-1', 'We hope to see you again');
  assert.equal((await call('PATCH', `/reviews/${edited}`, { cookie: owner, body: { rating: 5, body: 'Even better on reflection' } })).status, 200);
  assert.deepEqual((await publicReview(edited)).reply, created.body.reply);

  const hidden = await reviewedStay(4);
  assert.equal((await reply(hidden, hotel.moderator, 'life-2', 'Thanks')).status, 201);
  await connection.collection('reviews').updateOne({ _id: new Types.ObjectId(hidden) }, { $set: { moderationState: 'Hidden' } });
  assert.equal(await publicReview(hidden), undefined);

  const deleted = await reviewedStay(4);
  assert.equal((await reply(deleted, hotel.moderator, 'life-3', 'Thanks')).status, 201);
  assert.equal((await call('DELETE', `/reviews/${deleted}`, { cookie: owner, body: { confirmed: true } })).status, 204);
  assert.equal(await publicReview(deleted), undefined);
});

test('HTL-26 server validation backs the reply shape', async () => {
  const definition = hotelDefinitions.find(item => item.name === 'Review');
  await connection.db.createCollection('reviewReplyValidatorCheck', { validator: buildCollectionValidator(definition), validationAction: 'error', validationLevel: 'strict' });
  const collection = connection.db.collection('reviewReplyValidatorCheck');
  const now = new Date();
  const review = { hotelBookingId: new Types.ObjectId(), hotelId: new Types.ObjectId(), authorId: new Types.ObjectId(), rating: 4, moderationState: 'Visible', deletedAt: null, createdAt: now, updatedAt: now, __v: 0 };
  const replyFields = { body: 'Thanks', authorId: new Types.ObjectId(), createdAt: now, updatedAt: now };
  await collection.insertOne({ ...review, reply: null });
  await collection.insertOne({ ...review, hotelBookingId: new Types.ObjectId(), reply: replyFields });
  await assert.rejects(collection.insertOne({ ...review, hotelBookingId: new Types.ObjectId() }), /validation/i, 'reply must be present (null after migration)');
  await assert.rejects(collection.insertOne({ ...review, hotelBookingId: new Types.ObjectId(), reply: { ...replyFields, body: 'z'.repeat(1001) } }), /validation/i);
  const { body: _body, ...withoutBody } = replyFields;
  await assert.rejects(collection.insertOne({ ...review, hotelBookingId: new Types.ObjectId(), reply: withoutBody }), /validation/i);
});

test('HTL-26 Swagger documents the reply route, header, body, response and errors', async () => {
  const document = await (await fetch(`${base}/api/openapi.json`)).json();
  const operation = document.paths['/api/reviews/{id}/reply']?.post;
  assert.ok(operation?.summary.includes('HTL-26'));
  assert.ok(operation.parameters.some(parameter => parameter.name === 'Idempotency-Key' && parameter.required));
  assert.ok(operation.requestBody);
  for (const status of ['201', '400', '401', '403', '404', '409']) assert.ok(operation.responses[status], `response ${status}`);
  assert.ok(document.components.schemas.ReviewView.properties.reply);
});
