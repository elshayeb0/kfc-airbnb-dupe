import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { AccountsService } from '../dist/modules/accounts/accounts.service.js';
import { startTestDatabase, testEnvironment } from './helpers.mjs';

let database, app, base, connection, author, reader, other, suspended, deactivated, admin;
const headers = { 'Content-Type': 'application/json', Origin: 'http://localhost:3000' };
let keyCounter = 0;

function cookies(response) { return response.headers.getSetCookie().map(value => value.split(';')[0]).join('; '); }
function auth(path, body) { return fetch(`${base}/api/auth/${path}`, { method: 'POST', headers, body: JSON.stringify(body) }); }
async function signIn(name, email) {
  const registered = await auth('register', { name, email, password: 'travel12345', consent: true });
  assert.equal(registered.status, 201);
  const actor = await registered.json();
  const login = await auth('login', { email, password: 'travel12345' });
  assert.equal(login.status, 200);
  return { id: actor.id, cookie: cookies(login) };
}
async function createPost(user, title, publicationStatus) {
  keyCounter += 1;
  const response = await fetch(`${base}/api/posts`, {
    method: 'POST',
    headers: { ...headers, 'Idempotency-Key': `likes-post-${keyCounter}`, Cookie: user.cookie },
    body: JSON.stringify({ title, body: `Story of ${title}.`, tags: ['rome'], publicationStatus }),
  });
  assert.equal(response.status, 201);
  return (await response.json()).summary.id;
}
function nextKey() { keyCounter += 1; return `like-${keyCounter}`; }
function like(id, cookie, key) {
  const idempotency = key === undefined ? { 'Idempotency-Key': nextKey() } : key === null ? {} : { 'Idempotency-Key': key };
  return fetch(`${base}/api/posts/${id}/like`, { method: 'POST', headers: { ...headers, ...idempotency, ...(cookie ? { Cookie: cookie } : {}) } });
}
function unlike(id, cookie) {
  return fetch(`${base}/api/posts/${id}/like`, { method: 'DELETE', headers: { ...headers, ...(cookie ? { Cookie: cookie } : {}) } });
}
async function resultOf(responsePromise) {
  const response = await responsePromise;
  assert.equal(response.status, 200);
  return response.json();
}
const objectId = id => new Types.ObjectId(id);
const likeRows = (postId, user) => connection.collection('likes').countDocuments({ postId: objectId(postId), ...(user ? { userId: objectId(user.id) } : {}) });
const setStatus = (user, status) => connection.collection('users').updateOne({ _id: objectId(user.id) }, { $set: { status } });

before(async () => {
  database = await startTestDatabase();
  app = await createApplication(readConfig(testEnvironment(database)));
  await app.listen(0, '127.0.0.1'); base = await app.getUrl();
  connection = app.get(getConnectionToken());
  for (const model of Object.values(connection.models)) await model.createIndexes();
  author = await signIn('Author', 'author@example.com');
  reader = await signIn('Reader', 'reader@example.com');
  other = await signIn('Other', 'other@example.com');
  suspended = await signIn('Suspended Sam', 'suspended@example.com');
  deactivated = await signIn('Gone Gina', 'gone@example.com');
  await app.get(AccountsService).seedAdministrator('admin@example.com', 'AdminPassword123');
  const login = await auth('login', { email: 'admin@example.com', password: 'AdminPassword123' });
  assert.equal(login.status, 200);
  admin = { cookie: cookies(login) };
});
after(async () => { if (app) await app.close(); if (database) await database.server.stop(); });

test('BLG-06: a user likes a published post once; repeating the like keeps one like', async () => {
  const id = await createPost(author, 'Likeable', 'Published');
  assert.deepEqual(await resultOf(like(id, reader.cookie)), { liked: true, likeCount: 1 });
  assert.deepEqual(await resultOf(like(id, reader.cookie)), { liked: true, likeCount: 1 });
  assert.deepEqual(await resultOf(like(id, reader.cookie, 'same-key')), { liked: true, likeCount: 1 });
  assert.deepEqual(await resultOf(like(id, reader.cookie, 'same-key')), { liked: true, likeCount: 1 });
  assert.equal(await likeRows(id, reader), 1);
  assert.equal((await resultOf(fetch(`${base}/api/posts/${id}`, { headers: { Cookie: reader.cookie } }))).likedByMe, true);
});

test('BLG-06: likeCount counts every user, and unliking removes only the own like', async () => {
  const id = await createPost(author, 'Shared likes', 'Published');
  assert.deepEqual(await resultOf(like(id, reader.cookie)), { liked: true, likeCount: 1 });
  assert.deepEqual(await resultOf(like(id, other.cookie)), { liked: true, likeCount: 2 });
  assert.deepEqual(await resultOf(like(id, author.cookie)), { liked: true, likeCount: 3 });
  assert.deepEqual(await resultOf(unlike(id, reader.cookie)), { liked: false, likeCount: 2 });
  assert.equal(await likeRows(id, reader), 0);
  assert.equal(await likeRows(id, other), 1);
});

test('BLG-06: unliking again, or without having liked, returns liked false', async () => {
  const id = await createPost(author, 'Unlike twice', 'Published');
  await resultOf(like(id, reader.cookie));
  assert.deepEqual(await resultOf(unlike(id, reader.cookie)), { liked: false, likeCount: 0 });
  assert.deepEqual(await resultOf(unlike(id, reader.cookie)), { liked: false, likeCount: 0 });
  assert.deepEqual(await resultOf(unlike(id, other.cookie)), { liked: false, likeCount: 0 });
  assert.equal((await resultOf(fetch(`${base}/api/posts/${id}`, { headers: { Cookie: reader.cookie } }))).likedByMe, false);
});

test('BLG-06: anonymous users and administrators cannot like or unlike', async () => {
  const id = await createPost(author, 'Guarded likes', 'Published');
  assert.equal((await like(id)).status, 401);
  assert.equal((await unlike(id)).status, 401);
  assert.equal((await like(id, admin.cookie)).status, 403);
  assert.equal((await unlike(id, admin.cookie)).status, 403);
  assert.equal(await likeRows(id), 0);
});

test('BLG-06: liking requires a valid Idempotency-Key', async () => {
  const id = await createPost(author, 'Keyed likes', 'Published');
  for (const key of [null, '   ', 'k'.repeat(129)]) {
    const response = await like(id, reader.cookie, key);
    assert.equal(response.status, 400, `key ${JSON.stringify(key)}`);
    assert.equal((await response.json()).fieldErrors[0].field, 'Idempotency-Key');
  }
  assert.equal(await likeRows(id), 0);
});

test('BLG-06: drafts, hidden posts, deactivated authors\' posts and unknown posts cannot be liked or unliked', async () => {
  const draft = await createPost(author, 'Draft', 'Draft');
  const hidden = await createPost(author, 'Hidden', 'Published');
  const gone = await createPost(deactivated, 'Gone author', 'Published');
  await resultOf(like(hidden, reader.cookie));
  await resultOf(like(gone, reader.cookie));
  await connection.collection('posts').updateOne({ _id: objectId(hidden) }, { $set: { moderationState: 'Hidden' } });
  await setStatus(deactivated, 'Deactivated');
  for (const id of [draft, hidden, gone, new Types.ObjectId().toHexString()]) {
    for (const response of [await like(id, other.cookie), await unlike(id, reader.cookie)]) {
      assert.equal(response.status, 404, id);
      assert.equal((await response.json()).code, 'NOT_FOUND');
    }
  }
  assert.equal((await like(draft, author.cookie)).status, 404);
  assert.equal((await like('not-an-id', reader.cookie)).status, 400);
  assert.equal((await unlike('not-an-id', reader.cookie)).status, 400);
  assert.equal(await likeRows(draft), 0);
  assert.equal(await likeRows(hidden, reader), 1);
  assert.equal(await likeRows(gone, other), 0);
});

test('BLG-06, ACC-16: a suspended author\'s published post can still be liked', async () => {
  const id = await createPost(suspended, 'Suspended trip', 'Published');
  await setStatus(suspended, 'Suspended');
  assert.deepEqual(await resultOf(like(id, reader.cookie)), { liked: true, likeCount: 1 });
});

test('BLG-06: simultaneous likes by one user create exactly one like', async () => {
  const id = await createPost(author, 'Race like', 'Published');
  const responses = await Promise.all(Array.from({ length: 5 }, () => like(id, reader.cookie)));
  assert.deepEqual(responses.map(response => response.status), [200, 200, 200, 200, 200]);
  for (const response of responses) assert.deepEqual(await response.json(), { liked: true, likeCount: 1 });
  assert.equal(await likeRows(id, reader), 1);
});
