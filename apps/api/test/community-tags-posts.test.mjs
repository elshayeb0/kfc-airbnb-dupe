import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { startTestDatabase, testEnvironment } from './helpers.mjs';

let database, app, base, connection, author, deactivated;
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
async function post(user, title, tags, publicationStatus) {
  keyCounter += 1;
  const response = await fetch(`${base}/api/posts`, {
    method: 'POST',
    headers: { ...headers, 'Idempotency-Key': `tags-${keyCounter}`, Cookie: user.cookie },
    body: JSON.stringify({ title, body: `Story of ${title}.`, tags, publicationStatus }),
  });
  assert.equal(response.status, 201);
  return (await response.json()).summary.id;
}
function byTag(tag, query, cookie) {
  return fetch(`${base}/api/tags/${encodeURIComponent(tag)}/posts?${new URLSearchParams(query)}`, { headers: cookie ? { Cookie: cookie } : {} });
}
async function byTagBody(tag, query) {
  const response = await byTag(tag, query);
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

before(async () => {
  database = await startTestDatabase();
  app = await createApplication(readConfig(testEnvironment(database)));
  await app.listen(0, '127.0.0.1'); base = await app.getUrl();
  connection = app.get(getConnectionToken());
  for (const model of Object.values(connection.models)) await model.createIndexes();
  author = await signIn('Author', 'author@example.com');
  deactivated = await signIn('Gone Gina', 'gone@example.com');
});
after(async () => { if (app) await app.close(); if (database) await database.server.stop(); });

test('BLG-08: an unknown tag is a normal empty page', async () => {
  assert.deepEqual(await byTagBody('nothing-here', {}), { items: [], page: 1, pageSize: 10, total: 0 });
});

test('BLG-08: a tag page matches the normalized tag exactly and shows only public posts', async () => {
  const exact = await post(author, 'Rome exact', ['rome'], 'Published');
  await post(author, 'Rome longer tag', ['rome-trip'], 'Published');
  await post(author, 'Rome draft', ['rome'], 'Draft');
  const hidden = await post(author, 'Rome hidden', ['rome'], 'Published');
  await setPost(hidden, { moderationState: 'Hidden' });
  await post(deactivated, 'Rome by gone author', ['rome'], 'Published');
  await connection.collection('users').updateOne({ _id: objectId(deactivated.id) }, { $set: { status: 'Deactivated' } });

  const page = await byTagBody(' ROME ', {});
  assert.deepEqual(page.items.map(item => item.id), [exact]);
  assert.equal(page.total, 1);
  assert.deepEqual(page.items[0].author, { id: author.id, name: 'Author' });

  const signedIn = await byTag('rome', {}, author.cookie);
  assert.equal(signedIn.status, 200);
  assert.deepEqual(await signedIn.json(), page);
});

test('BLG-08: a tag page ranks exactly like the public feed filtered by the same tag', async () => {
  const liked = await post(author, 'Liked', ['ranked'], 'Published');
  const newer = await post(author, 'Newer', ['ranked'], 'Published');
  const older = await post(author, 'Older', ['ranked'], 'Published');
  await setPost(liked, { publishedAt: new Date('2026-01-01T00:00:00Z') });
  await setPost(newer, { publishedAt: new Date('2026-03-01T00:00:00Z') });
  await setPost(older, { publishedAt: new Date('2026-02-01T00:00:00Z') });
  await addLikes(liked, 3);

  const page = await byTagBody('ranked', {});
  assert.deepEqual(page.items.map(item => item.id), [liked, newer, older]);
  assert.equal(page.items[0].likeCount, 3);
  const feed = await fetch(`${base}/api/posts?tag=ranked`);
  assert.equal(feed.status, 200);
  assert.deepEqual(await feed.json(), page);
});

test('BLG-08: tag pages hold ten posts and a page past the end is empty', async () => {
  const ids = [];
  for (let index = 0; index < 12; index += 1) {
    const id = await post(author, `Paged ${index}`, ['paged'], 'Published');
    await setPost(id, { publishedAt: new Date(Date.UTC(2025, 0, index + 1)) });
    ids.push(id);
  }
  const newestFirst = [...ids].reverse();
  const first = await byTagBody('paged', {});
  assert.equal(first.total, 12);
  assert.deepEqual(first.items.map(item => item.id), newestFirst.slice(0, 10));
  const second = await byTagBody('paged', { page: '2' });
  assert.equal(second.page, 2);
  assert.deepEqual(second.items.map(item => item.id), newestFirst.slice(10));
  assert.deepEqual(await byTagBody('paged', { page: '3' }), { items: [], page: 3, pageSize: 10, total: 12 });
});

test('BLG-08: invalid tag-page requests return 400', async () => {
  const cases = [
    ['x'.repeat(31), {}], ['   ', {}], ['rome', { page: '0' }], ['rome', { page: 'abc' }],
    ['rome', { page: '214748365' }], ['rome', { keyword: 'x' }], ['rome', { tag: 'rome' }],
  ];
  for (const [tag, query] of cases) {
    assert.equal((await byTag(tag, query)).status, 400, `${JSON.stringify(tag)} ${JSON.stringify(query)}`);
  }
});
