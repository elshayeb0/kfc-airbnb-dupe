import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { startTestDatabase, testEnvironment } from './helpers.mjs';

let database, app, base, connection, author, suspended, deactivated, named;
const headers = { 'Content-Type': 'application/json', Origin: 'http://localhost:3000' };
const summaryKeys = ['author', 'commentCount', 'excerpt', 'id', 'likeCount', 'moderationState', 'publicationStatus', 'publishedAt', 'tags', 'title', 'updatedAt'];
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
async function post(user, title, tags, publicationStatus) {
  keyCounter += 1;
  const response = await fetch(`${base}/api/posts`, {
    method: 'POST',
    headers: { ...headers, 'Idempotency-Key': `feed-${keyCounter}`, Cookie: user.cookie },
    body: JSON.stringify({ title, body: `Story of ${title}.`, tags, publicationStatus }),
  });
  assert.equal(response.status, 201);
  return (await response.json()).summary.id;
}
function feed(query, cookie) {
  return fetch(`${base}/api/posts?${new URLSearchParams(query)}`, { headers: cookie ? { Cookie: cookie } : {} });
}
async function feedBody(query) {
  const response = await feed(query);
  assert.equal(response.status, 200);
  return response.json();
}
const objectId = id => new Types.ObjectId(id);
const setPost = (id, fields) => connection.collection('posts').updateOne({ _id: objectId(id) }, { $set: fields });
const setStatus = (user, status) => connection.collection('users').updateOne({ _id: objectId(user.id) }, { $set: { status } });
async function addLikes(postId, count) {
  for (let index = 0; index < count; index += 1) {
    await connection.collection('likes').insertOne({ postId: objectId(postId), userId: new Types.ObjectId(), createdAt: new Date() });
  }
}
async function addComment(postId, moderationState) {
  const now = new Date();
  await connection.collection('comments').insertOne({ postId: objectId(postId), authorId: objectId(author.id), body: 'Nice', moderationState, createdAt: now, updatedAt: now });
}

before(async () => {
  database = await startTestDatabase();
  app = await createApplication(readConfig(testEnvironment(database)));
  await app.listen(0, '127.0.0.1'); base = await app.getUrl();
  connection = app.get(getConnectionToken());
  for (const model of Object.values(connection.models)) await model.createIndexes();
  author = await signIn('Author', 'author@example.com');
  suspended = await signIn('Suspended Sam', 'suspended@example.com');
  deactivated = await signIn('Gone Gina', 'gone@example.com');
  named = await signIn('Qzx Traveller', 'named@example.com');
});
after(async () => { if (app) await app.close(); if (database) await database.server.stop(); });

test('BLG-02: an empty feed is a normal page with no items', async () => {
  const response = await feed({});
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { items: [], page: 1, pageSize: 10, total: 0 });
});

test('BLG-02: the public feed shows only published visible posts of eligible authors', async () => {
  const visible = await post(author, 'Visible trip', ['vis'], 'Published');
  await post(author, 'Draft trip', ['vis'], 'Draft');
  const hidden = await post(author, 'Hidden trip', ['vis'], 'Published');
  await setPost(hidden, { moderationState: 'Hidden' });
  const kept = await post(suspended, 'Suspended trip', ['vis'], 'Published');
  await post(deactivated, 'Deactivated trip', ['vis'], 'Published');
  await setStatus(suspended, 'Suspended');
  await setStatus(deactivated, 'Deactivated');

  const guest = await feedBody({ tag: 'vis' });
  assert.equal(guest.total, 2);
  assert.deepEqual(new Set(guest.items.map(item => item.id)), new Set([visible, kept]));
  const item = guest.items.find(entry => entry.id === visible);
  assert.deepEqual(Object.keys(item).sort(), summaryKeys);
  assert.deepEqual(item.author, { id: author.id, name: 'Author' });
  assert.equal(item.excerpt, 'Story of Visible trip.');
  assert.equal(item.publicationStatus, 'Published');
  assert.equal(item.moderationState, 'Visible');
  assert.match(item.publishedAt, /Z$/);

  const signedIn = await feed({ tag: 'vis' }, author.cookie);
  assert.equal(signedIn.status, 200);
  assert.deepEqual(await signedIn.json(), guest);
});

test('BLG-09: posts rank by visible likes plus comments, then newest first publication, then id', async () => {
  const top = await post(author, 'Top', ['rank'], 'Published');
  const newer = await post(author, 'Newer tie', ['rank'], 'Published');
  const older = await post(author, 'Older tie', ['rank'], 'Published');
  const quiet = await post(author, 'Quiet', ['rank'], 'Published');
  const sameA = await post(author, 'Same time A', ['rank'], 'Published');
  const sameB = await post(author, 'Same time B', ['rank'], 'Published');
  await setPost(top, { publishedAt: new Date('2026-03-01T00:00:00Z') });
  await setPost(newer, { publishedAt: new Date('2026-05-01T00:00:00Z') });
  await setPost(older, { publishedAt: new Date('2026-04-01T00:00:00Z') });
  await setPost(quiet, { publishedAt: new Date('2026-06-01T00:00:00Z') });
  await setPost(sameA, { publishedAt: new Date('2026-01-01T00:00:00Z') });
  await setPost(sameB, { publishedAt: new Date('2026-01-01T00:00:00Z') });
  await addLikes(top, 2);
  await addComment(top, 'Visible');
  await addComment(top, 'Hidden');
  await addLikes(newer, 1);
  await addComment(older, 'Visible');

  const page = await feedBody({ tag: 'rank' });
  const [higherId, lowerId] = [sameA, sameB].sort().reverse();
  assert.deepEqual(page.items.map(item => item.id), [top, newer, older, quiet, higherId, lowerId]);
  const first = page.items[0];
  assert.equal(first.likeCount, 2);
  assert.equal(first.commentCount, 1);
});

test('BLG-09: keyword is a literal case-insensitive substring of title, tags or author name', async () => {
  const inTitle = await post(author, 'Sailing QZX fjords', ['sea'], 'Published');
  const inTag = await post(author, 'Mountains', ['hiking-qzx'], 'Published');
  const byName = await post(named, 'City break', ['city'], 'Published');
  await post(author, 'Unrelated', ['other'], 'Published');
  await post(author, 'Draft qzx', ['other'], 'Draft');

  const expected = new Set([inTitle, inTag, byName]);
  for (const keyword of ['qzx', '  QZX ']) {
    const page = await feedBody({ keyword });
    assert.equal(page.total, 3, keyword);
    assert.deepEqual(new Set(page.items.map(item => item.id)), expected, keyword);
  }
  assert.deepEqual(await feedBody({ keyword: 'q.x' }), { items: [], page: 1, pageSize: 10, total: 0 });
  const combined = await feedBody({ keyword: 'qzx', tag: 'sea' });
  assert.deepEqual(combined.items.map(item => item.id), [inTitle]);
});

test('BLG-02: the tag filter is exact after trimming and lowercasing', async () => {
  const tagged = await post(author, 'Tagged', ['exacttag'], 'Published');
  assert.deepEqual((await feedBody({ tag: ' EXACTTAG ' })).items.map(item => item.id), [tagged]);
  assert.equal((await feedBody({ tag: 'exact' })).total, 0);
  assert.equal((await feedBody({ tag: '   ' })).total, (await feedBody({})).total);
});

test('BLG-02: pages hold ten posts and a page past the end is empty', async () => {
  const ids = [];
  for (let index = 0; index < 12; index += 1) {
    const id = await post(author, `Page post ${index}`, ['pages'], 'Published');
    await setPost(id, { publishedAt: new Date(Date.UTC(2025, 0, index + 1)) });
    ids.push(id);
  }
  const newestFirst = [...ids].reverse();
  const first = await feedBody({ tag: 'pages' });
  assert.equal(first.page, 1);
  assert.equal(first.pageSize, 10);
  assert.equal(first.total, 12);
  assert.deepEqual(first.items.map(item => item.id), newestFirst.slice(0, 10));
  const second = await feedBody({ tag: 'pages', page: '2' });
  assert.equal(second.page, 2);
  assert.deepEqual(second.items.map(item => item.id), newestFirst.slice(10));
  assert.deepEqual(await feedBody({ tag: 'pages', page: '3' }), { items: [], page: 3, pageSize: 10, total: 12 });
});

test('BLG-02/09: invalid feed queries return 400', async () => {
  const cases = [
    { page: '0' }, { page: '-1' }, { page: '1.5' }, { page: 'abc' }, { page: '214748365' },
    { tag: 'x'.repeat(31) }, { keyword: 'x'.repeat(101) }, { author: 'Author' },
  ];
  for (const query of cases) {
    assert.equal((await feed(query)).status, 400, JSON.stringify(query));
  }
});
