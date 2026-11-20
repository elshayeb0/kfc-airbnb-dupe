import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { AccountsService } from '../dist/modules/accounts/accounts.service.js';
import { startTestDatabase, testEnvironment } from './helpers.mjs';

let database, app, base, connection, author, other, fresh, admin;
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
async function post(user, title, publicationStatus) {
  keyCounter += 1;
  const response = await fetch(`${base}/api/posts`, {
    method: 'POST',
    headers: { ...headers, 'Idempotency-Key': `mine-${keyCounter}`, Cookie: user.cookie },
    body: JSON.stringify({ title, body: `Story of ${title}.`, tags: ['mine'], publicationStatus }),
  });
  assert.equal(response.status, 201);
  return (await response.json()).summary.id;
}
function mine(query, cookie) {
  return fetch(`${base}/api/posts/mine?${new URLSearchParams(query)}`, { headers: cookie ? { Cookie: cookie } : {} });
}
async function mineBody(query, user) {
  const response = await mine(query, user.cookie);
  assert.equal(response.status, 200);
  return response.json();
}
const objectId = id => new Types.ObjectId(id);
const setPost = (id, fields) => connection.collection('posts').updateOne({ _id: objectId(id) }, { $set: fields });
async function addLikes(postId, count) {
  for (let index = 0; index < count; index += 1) {
    await connection.collection('likes').insertOne({ postId: objectId(postId), userId: new Types.ObjectId(), createdAt: new Date() });
  }
}
async function addComment(postId, moderationState) {
  const now = new Date();
  await connection.collection('comments').insertOne({ postId: objectId(postId), authorId: objectId(other.id), body: 'Nice', moderationState, createdAt: now, updatedAt: now });
}

before(async () => {
  database = await startTestDatabase();
  app = await createApplication(readConfig(testEnvironment(database)));
  await app.listen(0, '127.0.0.1'); base = await app.getUrl();
  connection = app.get(getConnectionToken());
  for (const model of Object.values(connection.models)) await model.createIndexes();
  author = await signIn('Author', 'author@example.com');
  other = await signIn('Other', 'other@example.com');
  fresh = await signIn('Fresh', 'fresh@example.com');
  await app.get(AccountsService).seedAdministrator('admin@example.com', 'AdminPassword123');
  const login = await auth('login', { email: 'admin@example.com', password: 'AdminPassword123' });
  assert.equal(login.status, 200);
  admin = { cookie: cookies(login) };
});
after(async () => { if (app) await app.close(); if (database) await database.server.stop(); });

test('BLG-03: anonymous requests and administrators cannot list own posts', async () => {
  assert.equal((await mine({})).status, 401);
  assert.equal((await mine({}, admin.cookie)).status, 403);
});

test('BLG-03: a user without posts gets an empty page', async () => {
  assert.deepEqual(await mineBody({}, fresh), { items: [], page: 1, pageSize: 10, total: 0 });
});

test('BLG-03: an author sees own drafts, published and hidden posts with visible counts, and nobody else does', async () => {
  const draft = await post(author, 'My draft', 'Draft');
  const published = await post(author, 'My published', 'Published');
  const hidden = await post(author, 'My hidden', 'Published');
  await setPost(hidden, { moderationState: 'Hidden' });
  const theirs = await post(other, 'Their draft', 'Draft');
  await addLikes(published, 2);
  await addComment(published, 'Visible');
  await addComment(published, 'Hidden');

  const page = await mineBody({}, author);
  assert.equal(page.total, 3);
  const byId = new Map(page.items.map(item => [item.id, item]));
  assert.deepEqual(new Set(byId.keys()), new Set([draft, published, hidden]));
  assert.equal(byId.get(draft).publicationStatus, 'Draft');
  assert.equal(byId.get(draft).publishedAt, null);
  assert.equal(byId.get(published).publicationStatus, 'Published');
  assert.match(byId.get(published).publishedAt, /Z$/);
  assert.equal(byId.get(published).likeCount, 2);
  assert.equal(byId.get(published).commentCount, 1);
  assert.equal(byId.get(hidden).moderationState, 'Hidden');
  assert.deepEqual(byId.get(draft).author, { id: author.id, name: 'Author' });
  assert.equal(byId.get(draft).excerpt, 'Story of My draft.');

  const otherPage = await mineBody({}, other);
  assert.deepEqual(otherPage.items.map(item => item.id), [theirs]);
  assert.equal(otherPage.total, 1);
});

test('BLG-03: own posts are newest-updated first, ten per page, and a page past the end is empty', async () => {
  const ids = [];
  for (let index = 0; index < 12; index += 1) {
    const id = await post(fresh, `Fresh post ${index}`, index % 2 === 0 ? 'Draft' : 'Published');
    await setPost(id, { updatedAt: new Date(Date.UTC(2025, 0, index + 1)) });
    ids.push(id);
  }
  const newestFirst = [...ids].reverse();
  const first = await mineBody({}, fresh);
  assert.equal(first.total, 12);
  assert.deepEqual(first.items.map(item => item.id), newestFirst.slice(0, 10));
  const second = await mineBody({ page: '2' }, fresh);
  assert.equal(second.page, 2);
  assert.deepEqual(second.items.map(item => item.id), newestFirst.slice(10));
  assert.deepEqual(await mineBody({ page: '3' }, fresh), { items: [], page: 3, pageSize: 10, total: 12 });
});

test('BLG-03: invalid own-post queries return 400', async () => {
  const cases = [{ page: '0' }, { page: 'abc' }, { page: '1.5' }, { page: '214748365' }, { keyword: 'x' }, { tag: 'mine' }];
  for (const query of cases) {
    assert.equal((await mine(query, author.cookie)).status, 400, JSON.stringify(query));
  }
});
