import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { before, after, test } from 'node:test';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { AccountsService } from '../dist/modules/accounts/accounts.service.js';
import { hashPassword } from '../dist/modules/accounts/passwords.js';
import { FavouritesService } from '../dist/modules/favourites/favourites.service.js';
import { PUBLIC_HOTEL_SUMMARIES } from '../dist/modules/hotels/contracts.js';
import { PUBLIC_ITINERARY_TITLES } from '../dist/modules/itineraries/public-itinerary-titles.js';
import { startTestDatabase, testEnvironment } from './helpers.mjs';

// BON-02 favourites: real cookies, guards, owning-domain reads and an isolated, disposable MongoDB replica set.
let database, app, base, connection, admin, owner, other, author;
const ORIGIN = 'http://localhost:3000';
const PASSWORD = 'travel12345';
const favouriteFields = ['createdAt', 'id', 'kind', 'targetId', 'title'];
const hotelProfile = { address: '1 Corniche', description: 'River hotel', cityId: 'CAI', countryCode: 'EG', starClass: 4, amenities: ['WiFi'] };

function cookies(response) { return response.headers.getSetCookie().map(value => value.split(';')[0]).join('; '); }

/** One HTTP call. `key` adds an Idempotency-Key; `origin: false` omits the browser Origin. */
async function call(method, path, options = {}) {
  const headers = {
    ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(options.origin === false ? {} : { Origin: ORIGIN }),
    ...(options.user ? { Cookie: options.user.cookie } : {}), ...(options.key === undefined ? {} : { 'Idempotency-Key': options.key }),
  };
  const response = await fetch(`${base}/api${path}`, { method, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null, text };
}
async function login(email) {
  const response = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN }, body: JSON.stringify({ email, password: PASSWORD }) });
  assert.equal(response.status, 200, `login ${email}`);
  return cookies(response);
}
async function traveller(name) {
  const email = `${name.toLowerCase().replaceAll(' ', '-')}-${randomUUID()}@example.com`;
  const registered = await call('POST', '/auth/register', { body: { name, email, password: PASSWORD, consent: true } });
  assert.equal(registered.status, 201);
  return { id: registered.body.id, email, cookie: await login(email) };
}
async function hotelModerator(hotelId) {
  const email = `moderator-${randomUUID()}@example.com`;
  const now = new Date();
  await connection.collection('users').insertOne({ name: 'Moderator', email, emailNormalized: email, passwordHash: await hashPassword(PASSWORD), phone: null, preferredCurrency: 'USD', role: 'HotelModerator', status: 'Active', moderatorAssignment: { kind: 'Hotel', providerId: new Types.ObjectId(hotelId) }, registrationConsent: null, mustChangePassword: false, failedLoginCount: 0, lockedUntil: null, revision: 0, eligibilityEpoch: 0, eligibilityChangedAt: now, createdAt: now, updatedAt: now });
  return { cookie: await login(email) };
}
const key = () => `fav-${randomUUID()}`;
async function hotel(name) {
  const created = await call('POST', '/hotels', { user: admin, key: key(), body: { ...hotelProfile, name } });
  assert.equal(created.status, 201, created.text);
  return created.body.id;
}
async function setHotelStatus(hotelId, action) {
  const response = await call('PATCH', `/admin/providers/Hotel/${hotelId}/${action}`, { user: admin, body: { confirmed: true, reason: 'BON-02 visibility check' } });
  assert.equal(response.status, 200, response.text);
}
async function itinerary(user, title, visibility) {
  const created = await call('POST', '/itineraries', { user, key: key(), body: { title, countryCodes: ['EG'], startDate: '2027-04-01' } });
  assert.equal(created.status, 201, created.text);
  if (visibility === 'Public') await setVisibility(user, created.body.id, 'Public');
  return created.body.id;
}
async function setVisibility(user, itineraryId, visibility) {
  const response = await call('PATCH', `/itineraries/${itineraryId}`, { user, body: { visibility } });
  assert.equal(response.status, 200, response.text);
}
const add = (user, body, requestKey) => call('POST', '/favourites', { user, key: requestKey ?? key(), body });
const list = (user, query = '') => call('GET', `/favourites${query}`, { user });
const remove = (user, id, body) => call('DELETE', `/favourites/${id}`, { user, body: body ?? { confirmed: true } });
async function added(user, kind, targetId) {
  const response = await add(user, { kind, targetId });
  assert.equal(response.status, 201, response.text);
  return response.body;
}
function assertCode(response, status, code) {
  assert.equal(response.status, status, response.text);
  assert.equal(response.body.code, code, response.text);
}
const favouriteRows = filter => connection.collection('favourites').countDocuments(filter);
const titlesOf = page => page.items.map(item => item.title);

before(async () => {
  database = await startTestDatabase();
  app = await createApplication(readConfig(testEnvironment(database)));
  await app.listen(0, '127.0.0.1'); base = await app.getUrl();
  connection = app.get(getConnectionToken());
  for (const model of Object.values(connection.models)) await model.createIndexes();
  await connection.collection('countries').insertOne({ _id: 'EG', name: 'Egypt', currencyCode: 'EGP' });
  await connection.collection('cities').insertOne({ _id: 'CAI', name: 'Cairo', countryCode: 'EG' });
  await connection.collection('airports').insertOne({ _id: 'CAI', name: 'Cairo International', cityId: 'CAI', countryCode: 'EG', timeZone: 'Africa/Cairo' });
  await app.get(AccountsService).seedAdministrator('favourites-admin@example.com', PASSWORD);
  admin = { cookie: await login('favourites-admin@example.com') };
  owner = await traveller('Owner');
  other = await traveller('Other');
  author = await traveller('Author');
});
after(async () => { if (app) await app.close(); if (database) await database.server.stop(); });

test('BON-02: a traveller saves an active hotel and a public itinerary; the list shows their current names', async () => {
  const user = await traveller('Saver');
  const hotelId = await hotel('Nile Saver Hotel');
  const tripId = await itinerary(author, 'Saver Public Trip', 'Public');
  const savedHotel = await added(user, 'Hotel', hotelId);
  assert.deepEqual(Object.keys(savedHotel).sort(), favouriteFields);
  assert.match(savedHotel.id, /^[0-9a-f]{24}$/);
  assert.deepEqual([savedHotel.kind, savedHotel.targetId, savedHotel.title], ['Hotel', hotelId, 'Nile Saver Hotel']);
  assert.ok(savedHotel.createdAt.endsWith('Z') && !Number.isNaN(Date.parse(savedHotel.createdAt)));
  const savedTrip = await added(user, 'Itinerary', tripId);
  assert.deepEqual([savedTrip.kind, savedTrip.targetId, savedTrip.title], ['Itinerary', tripId, 'Saver Public Trip']);
  const page = await list(user);
  assert.equal(page.status, 200);
  assert.deepEqual(Object.keys(page.body).sort(), ['items', 'page', 'pageSize', 'total']);
  assert.deepEqual([page.body.page, page.body.pageSize, page.body.total], [1, 10, 2]);
  assert.deepEqual(page.body.items, [savedTrip, savedHotel]);
  const stored = await connection.collection('favourites').findOne({ _id: new Types.ObjectId(savedHotel.id) });
  assert.deepEqual(Object.keys(stored).filter(field => field !== '__v').sort(), ['_id', 'createdAt', 'kind', 'ownerId', 'targetId']);
  assert.equal(stored.ownerId.toHexString(), user.id);
  assert.equal(stored.title, undefined);
});

test('BON-02: renaming the hotel or retitling the itinerary changes the saved title on the next read', async () => {
  const user = await traveller('Renamer');
  const hotelId = await hotel('Old Hotel Name');
  const moderator = await hotelModerator(hotelId);
  const tripId = await itinerary(author, 'Old Trip Title', 'Public');
  await added(user, 'Hotel', hotelId);
  await added(user, 'Itinerary', tripId);
  assert.equal((await call('PATCH', `/hotels/${hotelId}`, { user: moderator, body: { name: 'New Hotel Name' } })).status, 200);
  assert.equal((await call('PATCH', `/itineraries/${tripId}`, { user: author, body: { title: 'New Trip Title' } })).status, 200);
  assert.deepEqual(titlesOf((await list(user)).body).sort(), ['New Hotel Name', 'New Trip Title']);
});

test('BON-02: unknown, deactivated, private, hidden and deactivated-author targets are 404 with no reason and store nothing', async () => {
  const user = await traveller('Rejected');
  const deactivatedHotel = await hotel('Closed Secret Hotel');
  await setHotelStatus(deactivatedHotel, 'deactivate');
  const privateTrip = await itinerary(author, 'Private Secret Trip', 'Private');
  const ownPrivateTrip = await itinerary(user, 'Own Private Secret Trip', 'Private');
  const hiddenTrip = await itinerary(author, 'Hidden Secret Trip', 'Public');
  assert.equal((await call('PATCH', `/admin/content/Itinerary/${hiddenTrip}/hide`, { user: admin, body: { confirmed: true, reason: 'Spam' } })).status, 200);
  const leaving = await traveller('Leaving Author');
  const leavingTrip = await itinerary(leaving, 'Departed Secret Trip', 'Public');
  assert.equal((await call('DELETE', '/users/me', { user: leaving, body: { confirmed: true } })).status, 204);
  const activeHotel = await hotel('Kind Mismatch Hotel');
  const publicTrip = await itinerary(author, 'Kind Mismatch Trip', 'Public');
  const unknown = new Types.ObjectId().toHexString();
  const rejected = [
    { kind: 'Hotel', targetId: unknown }, { kind: 'Itinerary', targetId: unknown }, { kind: 'Hotel', targetId: deactivatedHotel },
    { kind: 'Itinerary', targetId: privateTrip }, { kind: 'Itinerary', targetId: ownPrivateTrip }, { kind: 'Itinerary', targetId: hiddenTrip },
    { kind: 'Itinerary', targetId: leavingTrip }, { kind: 'Itinerary', targetId: activeHotel }, { kind: 'Hotel', targetId: publicTrip },
  ];
  const bodies = new Set();
  for (const body of rejected) {
    const response = await add(user, body);
    assertCode(response, 404, 'NOT_FOUND');
    assert.ok(!/Secret|Mismatch/.test(response.text), response.text);
    bodies.add(JSON.stringify({ code: response.body.code, message: response.body.message }));
  }
  assert.equal(bodies.size, 1, 'every rejected target gets the same answer');
  assert.equal(await favouriteRows({ ownerId: new Types.ObjectId(user.id) }), 0);
});

test('BON-02: the saved list rechecks visibility on every read and removes hidden targets from items and total', async () => {
  const user = await traveller('Watcher');
  const hotelId = await hotel('Watched Hotel');
  const privateLater = await itinerary(author, 'Becomes Private', 'Public');
  const hiddenLater = await itinerary(author, 'Becomes Hidden', 'Public');
  const deletedLater = await itinerary(author, 'Becomes Deleted', 'Public');
  const leaving = await traveller('Watched Author');
  const authorLeaves = await itinerary(leaving, 'Author Leaves', 'Public');
  const stays = await itinerary(author, 'Stays Public', 'Public');
  for (const [kind, id] of [['Hotel', hotelId], ['Itinerary', privateLater], ['Itinerary', hiddenLater], ['Itinerary', deletedLater], ['Itinerary', authorLeaves], ['Itinerary', stays]]) await added(user, kind, id);
  assert.equal((await list(user)).body.total, 6);

  await setHotelStatus(hotelId, 'deactivate');
  await setVisibility(author, privateLater, 'Private');
  assert.equal((await call('PATCH', `/admin/content/Itinerary/${hiddenLater}/hide`, { user: admin, body: { confirmed: true, reason: 'Spam' } })).status, 200);
  assert.equal((await call('DELETE', `/itineraries/${deletedLater}`, { user: author, body: { confirmed: true } })).status, 204);
  assert.equal((await call('DELETE', '/users/me', { user: leaving, body: { confirmed: true } })).status, 204);

  const page = await list(user);
  assert.equal(page.status, 200);
  assert.deepEqual([page.body.total, titlesOf(page.body)], [1, ['Stays Public']]);
  for (const secret of ['Watched Hotel', 'Becomes Private', 'Becomes Hidden', 'Becomes Deleted', 'Author Leaves']) assert.ok(!page.text.includes(secret), secret);
  assert.equal(await favouriteRows({ ownerId: new Types.ObjectId(user.id) }), 6, 'stored favourites are kept, only concealed');

  await setHotelStatus(hotelId, 'reactivate');
  await setVisibility(author, privateLater, 'Public');
  const restored = await list(user);
  assert.deepEqual([restored.body.total, titlesOf(restored.body)], [3, ['Stays Public', 'Becomes Private', 'Watched Hotel']]);
});

test('BON-02: pages of ten are newest first with the id as a deterministic tie-breaker, and total counts every visible favourite', async () => {
  const user = await traveller('Pager');
  const saved = [];
  for (let index = 0; index < 12; index += 1) saved.push(await added(user, 'Hotel', await hotel(`Paged Hotel ${String(index).padStart(2, '0')}`)));
  const sameInstant = new Date('2026-11-27T10:00:00.000Z');
  await connection.collection('favourites').updateMany({ ownerId: new Types.ObjectId(user.id) }, { $set: { createdAt: sameInstant } });
  const expected = saved.map(item => item.id).sort().reverse();
  const first = await list(user);
  const second = await list(user, '?page=2');
  const beyond = await list(user, '?page=3');
  assert.deepEqual([first.body.page, first.body.total, first.body.items.length], [1, 12, 10]);
  assert.deepEqual([second.body.page, second.body.total, second.body.items.length], [2, 12, 2]);
  assert.deepEqual([beyond.body.page, beyond.body.total, beyond.body.items], [3, 12, []]);
  assert.deepEqual([...first.body.items, ...second.body.items].map(item => item.id), expected);
  assert.equal(first.body.items[0].createdAt, sameInstant.toISOString());

  await setHotelStatus(saved[11].targetId, 'deactivate');
  const filtered = await list(user, '?page=2');
  assert.deepEqual([filtered.body.total, filtered.body.items.length], [11, 1], 'visibility applies before the page is taken');
  assert.deepEqual((await list(user, '?page=1')).body.items.map(item => item.id), expected.filter(id => id !== saved[11].id).slice(0, 10));
});

test('BON-02: the list is owner-only; another traveller never sees or deletes my favourites', async () => {
  const mine = await added(owner, 'Hotel', await hotel('Owner Only Hotel'));
  const theirs = await list(other);
  assert.ok(!theirs.body.items.some(item => item.id === mine.id));
  assertCode(await remove(other, mine.id), 404, 'NOT_FOUND');
  assert.equal(await favouriteRows({ _id: new Types.ObjectId(mine.id) }), 1);
});

test('BON-02: the same Idempotency-Key replays the favourite; changed input with that key is 409', async () => {
  const user = await traveller('Replayer');
  const hotelId = await hotel('Replayed Hotel');
  const otherHotel = await hotel('Other Replayed Hotel');
  const first = await add(user, { kind: 'Hotel', targetId: hotelId }, 'replay-1');
  assert.equal(first.status, 201);
  const again = await add(user, { kind: 'Hotel', targetId: hotelId }, '  replay-1  ');
  assert.equal(again.status, 201);
  assert.deepEqual(again.body, first.body);
  assertCode(await add(user, { kind: 'Hotel', targetId: otherHotel }, 'replay-1'), 409, 'STATE_CONFLICT');
  assertCode(await add(user, { kind: 'Itinerary', targetId: hotelId }, 'replay-1'), 409, 'STATE_CONFLICT');
  assert.equal(await favouriteRows({ ownerId: new Types.ObjectId(user.id) }), 1);
  const otherOwner = await add(other, { kind: 'Hotel', targetId: hotelId }, 'replay-1');
  assert.equal(otherOwner.status, 201, 'keys are scoped to their owner');
  assert.notEqual(otherOwner.body.id, first.body.id);
});

test('BON-02: saving the same target again with a new key is 409 STATE_CONFLICT', async () => {
  const user = await traveller('Duplicator');
  const hotelId = await hotel('Duplicate Hotel');
  const tripId = await itinerary(author, 'Duplicate Trip', 'Public');
  await added(user, 'Hotel', hotelId);
  await added(user, 'Itinerary', tripId);
  assertCode(await add(user, { kind: 'Hotel', targetId: hotelId }), 409, 'STATE_CONFLICT');
  assertCode(await add(user, { kind: 'Itinerary', targetId: tripId }), 409, 'STATE_CONFLICT');
  assert.equal(await favouriteRows({ ownerId: new Types.ObjectId(user.id) }), 2);
});

test('BON-02: a replay re-checks the target; a target hidden after saving is 404, never its old title', async () => {
  const user = await traveller('Late Replayer');
  const tripId = await itinerary(author, 'Replay Then Private', 'Public');
  assert.equal((await add(user, { kind: 'Itinerary', targetId: tripId }, 'late-1')).status, 201);
  await setVisibility(author, tripId, 'Private');
  const replay = await add(user, { kind: 'Itinerary', targetId: tripId }, 'late-1');
  assertCode(replay, 404, 'NOT_FOUND');
  assert.ok(!replay.text.includes('Replay Then Private'));
});

test('BON-02: simultaneous identical requests create one favourite; simultaneous new keys for one target leave one winner', async () => {
  const user = await traveller('Racer');
  const hotelId = await hotel('Race Hotel');
  const sameKey = await Promise.all(Array.from({ length: 4 }, () => add(user, { kind: 'Hotel', targetId: hotelId }, 'race-same')));
  assert.deepEqual(sameKey.map(response => response.status), [201, 201, 201, 201]);
  assert.equal(new Set(sameKey.map(response => response.body.id)).size, 1);
  const tripId = await itinerary(author, 'Race Trip', 'Public');
  const newKeys = await Promise.all(Array.from({ length: 4 }, () => add(user, { kind: 'Itinerary', targetId: tripId })));
  assert.deepEqual(newKeys.map(response => response.status).sort(), [201, 409, 409, 409]);
  for (const response of newKeys.filter(item => item.status === 409)) assert.equal(response.body.code, 'STATE_CONFLICT');
  assert.equal(await favouriteRows({ ownerId: new Types.ObjectId(user.id) }), 2);
});

test('BON-02: DELETE removes the own favourite once after confirmation; the key cannot recreate it', async () => {
  const user = await traveller('Remover');
  const hotelId = await hotel('Removed Hotel');
  const saved = (await add(user, { kind: 'Hotel', targetId: hotelId }, 'remove-1')).body;
  const deleted = await remove(user, saved.id);
  assert.equal(deleted.status, 204);
  assert.equal(deleted.text, '');
  assert.equal((await list(user)).body.total, 0);
  assert.equal(await favouriteRows({ _id: new Types.ObjectId(saved.id) }), 0);
  assertCode(await remove(user, saved.id), 404, 'NOT_FOUND');
  assertCode(await remove(user, new Types.ObjectId().toHexString()), 404, 'NOT_FOUND');
  assertCode(await add(user, { kind: 'Hotel', targetId: hotelId }, 'remove-1'), 409, 'STATE_CONFLICT');
  const resaved = await add(user, { kind: 'Hotel', targetId: hotelId }, 'remove-2');
  assert.equal(resaved.status, 201, 'a new key may save the target again');
  assert.notEqual(resaved.body.id, saved.id);
});

test('BON-02: a favourite whose target is no longer public can still be removed', async () => {
  const user = await traveller('Cleaner');
  const tripId = await itinerary(author, 'Removed While Private', 'Public');
  const saved = await added(user, 'Itinerary', tripId);
  await setVisibility(author, tripId, 'Private');
  assert.equal((await remove(user, saved.id)).status, 204);
  assert.equal(await favouriteRows({ _id: new Types.ObjectId(saved.id) }), 0);
});

test('BON-02: requests are validated; unknown fields, bad ids, missing keys and bad pages are 400', async () => {
  const hotelId = await hotel('Validation Hotel');
  const valid = { kind: 'Hotel', targetId: hotelId };
  const invalidBodies = [{ ...valid, title: 'Injected' }, { kind: 'Flight', targetId: hotelId }, { kind: 'Hotel', targetId: 'not-an-id' }, { kind: 'Hotel' }, { targetId: hotelId }, { kind: 'hotel', targetId: hotelId }];
  for (const body of invalidBodies) assertCode(await add(owner, body), 400, 'HTTP_400');
  const unknownField = await add(owner, { ...valid, ownerId: other.id });
  assert.ok(unknownField.body.fieldErrors.some(error => error.field === 'ownerId'), unknownField.text);
  assertCode(await call('POST', '/favourites', { user: owner, body: valid }), 400, 'HTTP_400');
  assertCode(await add(owner, valid, 'k'.repeat(129)), 400, 'HTTP_400');
  assertCode(await add(owner, valid, '   '), 400, 'HTTP_400');
  for (const query of ['?page=0', '?page=abc', '?page=1.5', '?page=9007199254740992', '?sort=title', '?page=1&pageSize=50']) assertCode(await list(owner, query), 400, 'HTTP_400');
  const saved = await added(owner, 'Hotel', hotelId);
  for (const body of [{}, { confirmed: false }, { confirmed: 'true' }, { confirmed: true, reason: 'extra' }]) assertCode(await remove(owner, saved.id, body), 400, 'HTTP_400');
  assertCode(await remove(owner, 'not-an-id'), 400, 'HTTP_400');
  assert.equal(await favouriteRows({ _id: new Types.ObjectId(saved.id) }), 1);
  assert.equal(await favouriteRows({ ownerId: new Types.ObjectId(owner.id), targetId: new Types.ObjectId(hotelId) }), 1);
});

test('BON-02: guests, staff, suspended and temporary-password sessions cannot use favourites; mutations need the Origin', async () => {
  const hotelId = await hotel('Guarded Hotel');
  const body = { kind: 'Hotel', targetId: hotelId };
  assertCode(await call('GET', '/favourites'), 401, 'AUTH_REQUIRED');
  assertCode(await call('POST', '/favourites', { key: key(), body }), 401, 'AUTH_REQUIRED');
  assertCode(await call('DELETE', `/favourites/${new Types.ObjectId()}`, { body: { confirmed: true } }), 401, 'AUTH_REQUIRED');
  const moderator = await hotelModerator(hotelId);
  for (const staff of [admin, moderator]) {
    assertCode(await list(staff), 403, 'ROLE_FORBIDDEN');
    assertCode(await add(staff, body), 403, 'ROLE_FORBIDDEN');
    assertCode(await remove(staff, new Types.ObjectId().toHexString()), 403, 'ROLE_FORBIDDEN');
  }
  assertCode(await call('POST', '/favourites', { user: owner, key: key(), body, origin: false }), 403, 'ORIGIN_REJECTED');
  assertCode(await call('DELETE', `/favourites/${new Types.ObjectId()}`, { user: owner, body: { confirmed: true }, origin: false }), 403, 'ORIGIN_REJECTED');

  const suspended = await traveller('Suspended');
  const kept = await added(suspended, 'Hotel', hotelId);
  assert.equal((await call('PATCH', `/admin/accounts/${suspended.id}/suspend`, { user: admin, body: { confirmed: true, reason: 'BON-02 check' } })).status, 200);
  // Suspension revokes every session, and a suspended account cannot sign in again.
  assertCode(await list(suspended), 401, 'SESSION_EXPIRED');
  assertCode(await add(suspended, { kind: 'Hotel', targetId: await hotel('Suspended Target') }), 401, 'SESSION_EXPIRED');
  assertCode(await remove(suspended, kept.id), 401, 'SESSION_EXPIRED');
  assertCode(await call('POST', '/auth/login', { body: { email: suspended.email, password: PASSWORD } }), 403, 'ACCOUNT_SUSPENDED');
  assert.equal(await favouriteRows({ _id: new Types.ObjectId(kept.id) }), 1);

  const temporary = await traveller('Temporary');
  await connection.collection('users').updateOne({ _id: new Types.ObjectId(temporary.id) }, { $set: { mustChangePassword: true } });
  assertCode(await list(temporary), 403, 'PASSWORD_CHANGE_REQUIRED');
  assertCode(await add(temporary, body), 403, 'PASSWORD_CHANGE_REQUIRED');
  assert.equal(await favouriteRows({ ownerId: new Types.ObjectId(temporary.id) }), 0);
});

test('BON-02: the owning operation rejects staff, suspended and temporary-password actors for non-HTTP callers too', async () => {
  const service = app.get(FavouritesService);
  const hotelId = await hotel('Direct Call Hotel');
  const base = { id: owner.id, name: 'Owner', role: 'RegisteredUser', status: 'Active', preferredCurrency: 'USD', moderatorAssignment: null, mustChangePassword: false };
  const forbidden = [{ ...base, role: 'Administrator' }, { ...base, status: 'Suspended' }, { ...base, status: 'Deactivated' }, { ...base, mustChangePassword: true }];
  for (const actor of forbidden) {
    await assert.rejects(service.list(actor, 1), error => error.getStatus() === 403);
    await assert.rejects(service.add(actor, { kind: 'Hotel', targetId: hotelId }, key()), error => error.getStatus() === 403);
    await assert.rejects(service.remove(actor, new Types.ObjectId().toHexString(), { confirmed: true }), error => error.getStatus() === 403);
  }
  await assert.rejects(service.remove(base, new Types.ObjectId().toHexString(), { confirmed: false }), error => error.getStatus() === 400);
  await assert.rejects(service.list(base, 0), error => error.getStatus() === 400);
});

test('BON-02: owning-domain exports return only current public targets and expose names or titles alone', async () => {
  const hotels = app.get(PUBLIC_HOTEL_SUMMARIES);
  const itineraries = app.get(PUBLIC_ITINERARY_TITLES);
  const active = await hotel('Export Active Hotel');
  const inactive = await hotel('Export Inactive Hotel');
  await setHotelStatus(inactive, 'deactivate');
  const unknown = new Types.ObjectId().toHexString();
  assert.deepEqual(await hotels.readPublicHotelSummaries([active, inactive, unknown]), [{ hotelId: active, name: 'Export Active Hotel' }]);
  assert.deepEqual(await hotels.readPublicHotelSummaries([]), []);
  const visible = await itinerary(author, 'Export Visible Trip', 'Public');
  const hidden = await itinerary(author, 'Export Private Trip', 'Private');
  assert.deepEqual(await itineraries.readPublicItineraryTitles([visible, hidden, unknown]), [{ itineraryId: visible, title: 'Export Visible Trip' }]);
  await assert.rejects(hotels.readPublicHotelSummaries(['not-an-id']), /hotel id/i);
  await assert.rejects(itineraries.readPublicItineraryTitles(['not-an-id']), /itinerary id/i);
});

test('BON-02: an expired key record no longer deduplicates; the key then saves anew', async () => {
  const user = await traveller('Expirer');
  const hotelId = await hotel('Expiring Key Hotel');
  const first = (await add(user, { kind: 'Hotel', targetId: hotelId }, 'expire-1')).body;
  assert.equal((await remove(user, first.id)).status, 204);
  assertCode(await add(user, { kind: 'Hotel', targetId: hotelId }, 'expire-1'), 409, 'STATE_CONFLICT');
  await connection.collection('favouriteCreationRecords').updateOne({ ownerId: new Types.ObjectId(user.id), idempotencyKey: 'expire-1' }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
  const again = await add(user, { kind: 'Hotel', targetId: hotelId }, 'expire-1');
  assert.equal(again.status, 201, again.text);
  assert.notEqual(again.body.id, first.id);
  assert.equal(await connection.collection('favouriteCreationRecords').countDocuments({ ownerId: new Types.ObjectId(user.id), idempotencyKey: 'expire-1' }), 1);
});

test('BON-02: the database itself rejects a second favourite for one owner and target', async () => {
  const user = await traveller('Backstop');
  const hotelId = await hotel('Backstop Hotel');
  await added(user, 'Hotel', hotelId);
  await assert.rejects(
    connection.collection('favourites').insertOne({ ownerId: new Types.ObjectId(user.id), kind: 'Hotel', targetId: new Types.ObjectId(hotelId), createdAt: new Date() }),
    error => error.code === 11000,
  );
  const otherKind = await connection.collection('favourites').insertOne({ ownerId: new Types.ObjectId(user.id), kind: 'Itinerary', targetId: new Types.ObjectId(hotelId), createdAt: new Date() });
  assert.ok(otherKind.insertedId, 'uniqueness is per owner, kind and target');
});
