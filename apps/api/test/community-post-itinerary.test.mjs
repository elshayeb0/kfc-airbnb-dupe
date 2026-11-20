import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { AccountsService } from '../dist/modules/accounts/accounts.service.js';
import { startTestDatabase, testEnvironment } from './helpers.mjs';

/* BLG-13 on the real application: Community attaches itineraries that the real Itineraries module reports as public. */
let database, app, base, connection, author, other, admin;
const headers = { 'Content-Type': 'application/json', Origin: 'http://localhost:3000' };

function cookies(response) { return response.headers.getSetCookie().map(value => value.split(';')[0]).join('; '); }
function auth(path, body) { return fetch(`${base}/api/auth/${path}`, { method: 'POST', headers, body: JSON.stringify(body) }); }
function call(method, path, body, user, key) {
  return fetch(`${base}/api${path}`, { method, headers: { ...headers, ...(user ? { Cookie: user.cookie } : {}), ...(key ? { 'Idempotency-Key': key } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
}
async function signIn(name, email) {
  const registered = await auth('register', { name, email, password: 'travel12345', consent: true });
  assert.equal(registered.status, 201);
  const actor = await registered.json();
  const login = await auth('login', { email, password: 'travel12345' });
  assert.equal(login.status, 200);
  return { id: actor.id, cookie: cookies(login) };
}
async function createPost(user, publicationStatus) {
  const response = await call('POST', '/posts', { title: `Post ${randomUUID().slice(0, 6)}`, body: 'A trip story.', tags: ['cairo'], publicationStatus }, user, `post-${randomUUID()}`);
  assert.equal(response.status, 201);
  return (await response.json()).summary.id;
}
async function createItinerary(user, title, visibility) {
  const created = await call('POST', '/itineraries', { title, countryCodes: ['EG'], startDate: '2026-12-01' }, user, `trip-${randomUUID()}`);
  assert.equal(created.status, 201);
  const trip = await created.json();
  assert.equal((await call('POST', `/itineraries/${trip.id}/days`, { cityId: 'cairo', notes: `Secret notes of ${title}` }, user, `day-${randomUUID()}`)).status, 201);
  if (visibility === 'Public') assert.equal((await call('PATCH', `/itineraries/${trip.id}`, { visibility: 'Public' }, user)).status, 200);
  return trip.id;
}
const attach = (postId, itineraryId, user) => call('PATCH', `/posts/${postId}/itinerary`, { itineraryId }, user);
const readPost = async (postId, user) => { const response = await call('GET', `/posts/${postId}`, undefined, user); assert.equal(response.status, 200); return response.json(); };
const stored = postId => connection.collection('posts').findOne({ _id: new Types.ObjectId(postId) });

before(async () => {
  database = await startTestDatabase();
  app = await createApplication(readConfig(testEnvironment(database)));
  await app.listen(0, '127.0.0.1'); base = await app.getUrl();
  connection = app.get(getConnectionToken());
  for (const model of Object.values(connection.models)) await model.createIndexes();
  await connection.models.Country.collection.insertOne({ _id: 'EG', name: 'Egypt', currencyCode: 'EGP' });
  await connection.models.City.collection.insertOne({ _id: 'cairo', name: 'Cairo', countryCode: 'EG' });
  author = await signIn('Author', 'author@example.com');
  other = await signIn('Other', 'other@example.com');
  await app.get(AccountsService).seedAdministrator('admin@example.com', 'AdminPassword123');
  const login = await auth('login', { email: 'admin@example.com', password: 'AdminPassword123' });
  assert.equal(login.status, 200);
  admin = { cookie: cookies(login) };
});
after(async () => { if (app) await app.close(); if (database) await database.server.stop(); });

test('BLG-13: the author attaches one of their public itineraries; readers see only its public summary', async () => {
  const postId = await createPost(author, 'Published');
  const itineraryId = await createItinerary(author, 'Nile week', 'Public');
  const response = await attach(postId, itineraryId, author);
  assert.equal(response.status, 200);
  const post = await response.json();
  assert.deepEqual(post.itinerary, { id: itineraryId, title: 'Nile week', countryCodes: ['EG'], startDate: '2026-12-01', dayCount: 1 });
  assert.ok(!JSON.stringify(post).includes('Secret notes'), 'day notes are not copied into the post');
  assert.deepEqual((await readPost(postId, null)).itinerary, post.itinerary);
  assert.deepEqual((await readPost(postId, other)).itinerary, post.itinerary);
  assert.equal((await stored(postId)).attachedItineraryId.toHexString(), itineraryId);

  // Repeating the same attachment changes nothing; null detaches.
  const revision = (await stored(postId)).revision;
  assert.equal((await attach(postId, itineraryId, author)).status, 200);
  assert.equal((await stored(postId)).revision, revision);
  const detached = await attach(postId, null, author);
  assert.deepEqual([detached.status, (await detached.json()).itinerary], [200, null]);
  assert.equal((await stored(postId)).attachedItineraryId, undefined);
  assert.equal((await attach(postId, null, author)).status, 200);
});

test('BLG-13: only the post author, and only their own public itinerary, without revealing private ones', async () => {
  const postId = await createPost(author, 'Published');
  const privateId = await createItinerary(author, 'Private plan', 'Private');
  const othersPublic = await createItinerary(other, 'Not yours', 'Public');
  const ownPublic = await createItinerary(author, 'Shareable', 'Public');
  for (const itineraryId of [privateId, othersPublic, new Types.ObjectId().toHexString()]) {
    const response = await attach(postId, itineraryId, author);
    const body = await response.json();
    assert.deepEqual([response.status, body.code], [404, 'NOT_FOUND']);
    assert.ok(!JSON.stringify(body).includes('Private plan') && !JSON.stringify(body).includes('Not yours'));
  }
  assert.equal((await attach(postId, ownPublic, other)).status, 404);
  // Another user cannot attach even their own public itinerary to someone else's post.
  assert.equal((await attach(postId, othersPublic, other)).status, 404);
  assert.equal((await attach(postId, ownPublic, admin)).status, 403);
  assert.equal((await attach(postId, ownPublic, null)).status, 401);
  assert.equal((await call('PATCH', `/posts/${postId}/itinerary`, {}, author)).status, 400);
  assert.equal((await call('PATCH', `/posts/${postId}/itinerary`, { itineraryId: ownPublic, extra: true }, author)).status, 400);
  assert.equal((await attach(postId, 'not-an-id', author)).status, 400);
  assert.equal((await attach(new Types.ObjectId().toHexString(), ownPublic, author)).status, 404);
  assert.equal((await stored(postId)).attachedItineraryId, undefined);
  // Drafts can carry an attachment too (it is shown once the post is readable).
  const draftId = await createPost(author, 'Draft');
  assert.equal((await attach(draftId, ownPublic, author)).status, 200);
  assert.equal((await readPost(draftId, author)).itinerary.id, ownPublic);
});

test('BLG-13: later visibility changes of the source are respected on every read', async () => {
  const postId = await createPost(author, 'Published');
  const itineraryId = await createItinerary(author, 'Changing', 'Public');
  assert.equal((await attach(postId, itineraryId, author)).status, 200);

  assert.equal((await call('PATCH', `/itineraries/${itineraryId}`, { visibility: 'Private' }, author)).status, 200);
  for (const viewer of [null, other, author]) assert.equal((await readPost(postId, viewer)).itinerary, null);
  assert.ok(!JSON.stringify(await readPost(postId, null)).includes('Changing'));

  assert.equal((await call('PATCH', `/itineraries/${itineraryId}`, { visibility: 'Public' }, author)).status, 200);
  assert.equal((await readPost(postId, null)).itinerary.id, itineraryId);

  await connection.collection('itineraries').updateOne({ _id: new Types.ObjectId(itineraryId) }, { $set: { moderationState: 'Hidden' } });
  assert.equal((await readPost(postId, null)).itinerary, null);
  await connection.collection('itineraries').updateOne({ _id: new Types.ObjectId(itineraryId) }, { $set: { moderationState: 'Visible' } });

  assert.equal((await call('DELETE', `/itineraries/${itineraryId}`, { confirmed: true }, author)).status, 204);
  assert.equal((await readPost(postId, null)).itinerary, null);
  // The stale reference cannot be re-attached either.
  assert.equal((await attach(postId, itineraryId, author)).status, 404);
});

test('BLG-13: mandatory post workflows do not depend on an attachment and keep it', async () => {
  const postId = await createPost(author, 'Published');
  assert.equal((await readPost(postId, null)).itinerary, null);
  const itineraryId = await createItinerary(author, 'Kept', 'Public');
  assert.equal((await attach(postId, itineraryId, author)).status, 200);
  const edited = await call('PATCH', `/posts/${postId}`, { title: 'Edited title' }, author);
  assert.equal(edited.status, 200);
  assert.equal((await edited.json()).itinerary.id, itineraryId);
  const feed = await (await call('GET', '/posts', undefined, null)).json();
  const listed = feed.items.find(item => item.id === postId);
  assert.ok(listed && !('itinerary' in listed), 'feed summaries stay unchanged');
});

test('BLG-13: an older public itinerary beyond the first page of ten is still found and shown', async () => {
  const prolific = await signIn('Prolific', 'prolific@example.com');
  const oldest = await createItinerary(prolific, 'Oldest trip', 'Public');
  for (let index = 0; index < 10; index += 1) await createItinerary(prolific, `Trip ${index}`, 'Public');
  const postId = await createPost(prolific, 'Published');
  const response = await attach(postId, oldest, prolific);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).itinerary.title, 'Oldest trip');
  assert.equal((await readPost(postId, null)).itinerary.id, oldest);
});

test('BLG-13: Swagger documents the attachment route', async () => {
  const openapi = await (await fetch(`${base}/api/openapi.json`)).json();
  const operation = openapi.paths['/api/posts/{id}/itinerary'].patch;
  assert.ok(operation.responses['200'] && operation.responses['404']);
  assert.ok(openapi.components.schemas.PostItineraryDto.properties.itineraryId);
});
