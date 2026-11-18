import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { AccountsService } from '../dist/modules/accounts/accounts.service.js';
import { startTestDatabase, testEnvironment } from './helpers.mjs';

let database, app, base, connection, author, other, admin;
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
    headers: { ...headers, 'Idempotency-Key': `edit-${keyCounter}`, Cookie: user.cookie },
    body: JSON.stringify({ title, body: `Story of ${title}.`, tags: ['rome'], publicationStatus }),
  });
  assert.equal(response.status, 201);
  return (await response.json()).summary.id;
}
function edit(id, body, cookie) {
  return fetch(`${base}/api/posts/${id}`, { method: 'PATCH', headers: { ...headers, ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) });
}
async function editBody(id, body) {
  const response = await edit(id, body, author.cookie);
  assert.equal(response.status, 200);
  return response.json();
}
const objectId = id => new Types.ObjectId(id);
const stored = id => connection.collection('posts').findOne({ _id: objectId(id) });
const setPost = (id, fields) => connection.collection('posts').updateOne({ _id: objectId(id) }, { $set: fields });

before(async () => {
  database = await startTestDatabase();
  app = await createApplication(readConfig(testEnvironment(database)));
  await app.listen(0, '127.0.0.1'); base = await app.getUrl();
  connection = app.get(getConnectionToken());
  for (const model of Object.values(connection.models)) await model.createIndexes();
  author = await signIn('Author', 'author@example.com');
  other = await signIn('Other', 'other@example.com');
  await app.get(AccountsService).seedAdministrator('admin@example.com', 'AdminPassword123');
  const login = await auth('login', { email: 'admin@example.com', password: 'AdminPassword123' });
  assert.equal(login.status, 200);
  admin = { cookie: cookies(login) };
});
after(async () => { if (app) await app.close(); if (database) await database.server.stop(); });

test('BLG-04: the author edits title, body and tags with the create normalization', async () => {
  const id = await createPost(author, 'Original title', 'Draft');
  const body = await editBody(id, { title: '  New title  ', body: '  New story.  ', tags: [' Paris ', 'FOOD'] });
  assert.equal(body.summary.id, id);
  assert.equal(body.summary.title, 'New title');
  assert.equal(body.body, 'New story.');
  assert.deepEqual(body.summary.tags, ['paris', 'food']);
  assert.deepEqual(body.summary.author, { id: author.id, name: 'Author' });
  assert.equal(body.summary.publicationStatus, 'Draft');
  assert.deepEqual(body.images, []);
  assert.deepEqual(body.comments, { items: [], page: 1, pageSize: 10, total: 0 });
  assert.equal(body.likedByMe, false);
  const record = await stored(id);
  assert.equal(record.title, 'New title');
  assert.equal(record.revision, 1);
  assert.equal(record.authorId.toHexString(), author.id);
});

test('BLG-04: a field that is not supplied stays unchanged', async () => {
  const id = await createPost(author, 'Partial edit', 'Draft');
  const body = await editBody(id, { title: 'Only the title' });
  assert.equal(body.summary.title, 'Only the title');
  assert.equal(body.body, 'Story of Partial edit.');
  assert.deepEqual(body.summary.tags, ['rome']);
});

test('BLG-04: anonymous users, other users and administrators cannot edit; others see 404', async () => {
  const id = await createPost(author, 'Not yours', 'Published');
  assert.equal((await edit(id, { title: 'Hacked' })).status, 401);
  assert.equal((await edit(id, { title: 'Hacked' }, admin.cookie)).status, 403);
  const foreign = await edit(id, { title: 'Hacked' }, other.cookie);
  assert.equal(foreign.status, 404);
  assert.equal((await foreign.json()).code, 'NOT_FOUND');
  const missing = await edit(new Types.ObjectId().toHexString(), { title: 'Ghost' }, author.cookie);
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).code, 'NOT_FOUND');
  assert.equal((await edit('not-an-id', { title: 'Bad' }, author.cookie)).status, 400);
  const record = await stored(id);
  assert.equal(record.title, 'Not yours');
  assert.equal(record.revision, 0);
});

test('BLG-04/08: invalid edits return 400 with the create field errors and change nothing', async () => {
  const id = await createPost(author, 'Validated', 'Draft');
  const cases = [
    {},
    { title: '   ' },
    { title: 'x'.repeat(151) },
    { title: null },
    { body: '   ' },
    { body: 'x'.repeat(10001) },
    { tags: 'rome' },
    { tags: ['a', 'b', 'c', 'd', 'e', 'f'] },
    { tags: ['x'.repeat(31)] },
    { tags: ['   '] },
    { publicationStatus: 'Hidden' },
    { moderationState: 'Visible' },
    { publishedAt: '2026-01-01T00:00:00Z' },
    { authorId: other.id },
    { revision: 7 },
    { imageAssetIds: [] },
  ];
  for (const [index, body] of cases.entries()) {
    assert.equal((await edit(id, body, author.cookie)).status, 400, `case ${index}`);
  }
  const duplicate = await edit(id, { tags: ['Beach', 'beach'] }, author.cookie);
  assert.equal(duplicate.status, 400);
  assert.deepEqual((await duplicate.json()).fieldErrors.map(error => error.field), ['tags.1']);
  const record = await stored(id);
  assert.equal(record.title, 'Validated');
  assert.deepEqual(record.tags, ['rome']);
  assert.equal(record.revision, 0);
});

test('BLG-04: first publication sets publishedAt; unpublish and republish keep it', async () => {
  const id = await createPost(author, 'Publish cycle', 'Draft');
  const published = await editBody(id, { publicationStatus: 'Published' });
  assert.equal(published.summary.publicationStatus, 'Published');
  assert.match(published.summary.publishedAt, /Z$/);
  const firstPublishedAt = published.summary.publishedAt;
  const unpublished = await editBody(id, { publicationStatus: 'Draft' });
  assert.equal(unpublished.summary.publicationStatus, 'Draft');
  assert.equal(unpublished.summary.publishedAt, firstPublishedAt);
  assert.equal((await stored(id)).publishedAt.toISOString(), firstPublishedAt);
  const republished = await editBody(id, { publicationStatus: 'Published' });
  assert.equal(republished.summary.publishedAt, firstPublishedAt);
  assert.equal((await stored(id)).revision, 3);
});

test('BLG-04: unpublishing keeps likes and comments, which count again after republishing', async () => {
  const id = await createPost(author, 'Popular post', 'Published');
  await connection.collection('likes').insertMany([
    { postId: objectId(id), userId: objectId(other.id), createdAt: new Date() },
    { postId: objectId(id), userId: objectId(author.id), createdAt: new Date() },
  ]);
  await connection.collection('comments').insertOne({
    postId: objectId(id), authorId: objectId(other.id), body: 'Lovely', moderationState: 'Visible', createdAt: new Date(), updatedAt: new Date(),
  });
  const unpublished = await editBody(id, { publicationStatus: 'Draft' });
  assert.equal(unpublished.summary.likeCount, 2);
  assert.equal(unpublished.summary.commentCount, 1);
  assert.equal(unpublished.likedByMe, true);
  assert.equal(await connection.collection('likes').countDocuments({ postId: objectId(id) }), 2);
  assert.equal(await connection.collection('comments').countDocuments({ postId: objectId(id) }), 1);
  const republished = await editBody(id, { publicationStatus: 'Published' });
  assert.equal(republished.summary.likeCount, 2);
  assert.equal(republished.summary.commentCount, 1);
});

test('BLG-04: editing a hidden post never unhides it', async () => {
  const id = await createPost(author, 'Hidden post', 'Published');
  await setPost(id, { moderationState: 'Hidden' });
  const body = await editBody(id, { title: 'Cleaned up', publicationStatus: 'Draft' });
  assert.equal(body.summary.moderationState, 'Hidden');
  const again = await editBody(id, { publicationStatus: 'Published' });
  assert.equal(again.summary.moderationState, 'Hidden');
  assert.equal((await stored(id)).moderationState, 'Hidden');
});

test('BLG-04: an edit that changes nothing writes nothing', async () => {
  const id = await createPost(author, 'Same values', 'Published');
  const before = await stored(id);
  const body = await editBody(id, { title: ' Same values ', tags: ['ROME'], publicationStatus: 'Published' });
  assert.equal(body.summary.title, 'Same values');
  const after = await stored(id);
  assert.equal(after.revision, 0);
  assert.equal(after.updatedAt.toISOString(), before.updatedAt.toISOString());
  assert.equal(after.publishedAt.toISOString(), before.publishedAt.toISOString());
});

test('BLG-04: simultaneous edits never lose a revision increment; a stale write is 409', async () => {
  const id = await createPost(author, 'Race edit', 'Draft');
  const responses = await Promise.all(Array.from({ length: 4 }, (_, index) => edit(id, { title: `Racer ${index}` }, author.cookie)));
  const statuses = responses.map(response => response.status);
  assert.ok(statuses.every(status => status === 200 || status === 409), `statuses ${statuses}`);
  const succeeded = statuses.filter(status => status === 200).length;
  assert.ok(succeeded >= 1);
  for (const response of responses.filter(item => item.status === 409)) {
    assert.equal((await response.json()).code, 'STATE_CONFLICT');
  }
  assert.equal((await stored(id)).revision, succeeded);
});
