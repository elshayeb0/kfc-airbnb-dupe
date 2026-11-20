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
const valid = { title: 'Rome in winter', body: 'Colosseum at dawn.', tags: ['rome', 'winter'], publicationStatus: 'Draft' };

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
function create(body, key, cookie) {
  return fetch(`${base}/api/posts`, {
    method: 'POST',
    headers: { ...headers, ...(key === null ? {} : { 'Idempotency-Key': key }), ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify(body),
  });
}
const postCount = filter => connection.collection('posts').countDocuments(filter);
const recordCount = filter => connection.collection('postCreationRecords').countDocuments(filter);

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

test('BLG-01: anonymous requests and non-traveller roles cannot create posts', async () => {
  const existing = await postCount({});
  assert.equal((await create(valid, 'auth-1')).status, 401);
  assert.equal((await create(valid, 'auth-1', admin.cookie)).status, 403);
  assert.equal(await postCount({}), existing);
});

test('BLG-01: an author creates a draft whose author comes from the session', async () => {
  const response = await create({ ...valid, title: '  Rome in winter  ', tags: [' Rome ', 'WINTER'] }, 'create-1', author.cookie);
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.match(body.summary.id, /^[0-9a-f]{24}$/);
  assert.deepEqual(body.summary.author, { id: author.id, name: 'Author' });
  assert.equal(body.summary.title, 'Rome in winter');
  assert.deepEqual(body.summary.tags, ['rome', 'winter']);
  assert.equal(body.summary.excerpt, 'Colosseum at dawn.');
  assert.equal(body.summary.publicationStatus, 'Draft');
  assert.equal(body.summary.moderationState, 'Visible');
  assert.equal(body.summary.publishedAt, null);
  assert.equal(body.summary.likeCount, 0);
  assert.equal(body.summary.commentCount, 0);
  assert.ok(!Number.isNaN(Date.parse(body.summary.updatedAt)));
  assert.equal(body.body, 'Colosseum at dawn.');
  assert.deepEqual(body.images, []);
  assert.deepEqual(body.comments, { items: [], page: 1, pageSize: 10, total: 0 });
  assert.equal(body.likedByMe, false);
  const stored = await connection.collection('posts').findOne({ _id: new Types.ObjectId(body.summary.id) });
  assert.equal(stored.authorId.toHexString(), author.id);
  assert.equal(stored.revision, 0);
  assert.equal(stored.publishedAt, null);
  assert.deepEqual(stored.imageAssetIds, []);
  assert.equal(await recordCount({ authorId: new Types.ObjectId(author.id), idempotencyKey: 'create-1' }), 1);
});

test('BLG-01: publishing on creation sets the first publication time', async () => {
  const response = await create({ ...valid, title: 'Published trip', publicationStatus: 'Published' }, 'publish-1', author.cookie);
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.equal(body.summary.publicationStatus, 'Published');
  assert.match(body.summary.publishedAt, /Z$/);
  const stored = await connection.collection('posts').findOne({ _id: new Types.ObjectId(body.summary.id) });
  assert.ok(stored.publishedAt instanceof Date);
});

test('BLG-01/08: invalid creation requests return 400 and create nothing', async () => {
  const existing = await postCount({});
  const cases = [
    { body: 'b', tags: [], publicationStatus: 'Draft' },
    { ...valid, title: '   ' },
    { ...valid, title: 'x'.repeat(151) },
    { ...valid, title: null },
    { ...valid, body: '   ' },
    { ...valid, body: 'x'.repeat(10001) },
    { ...valid, tags: 'rome' },
    { ...valid, tags: ['a', 'b', 'c', 'd', 'e', 'f'] },
    { ...valid, tags: ['x'.repeat(31)] },
    { ...valid, tags: ['   '] },
    { ...valid, publicationStatus: 'Hidden' },
    { title: valid.title, body: valid.body, tags: valid.tags },
    { ...valid, authorId: author.id },
    { ...valid, moderationState: 'Hidden' },
    { ...valid, publishedAt: '2026-01-01T00:00:00Z' },
    { ...valid, imageAssetIds: [] },
  ];
  for (const [index, body] of cases.entries()) {
    assert.equal((await create(body, `invalid-${index}`, author.cookie)).status, 400, `case ${index}`);
  }
  const duplicate = await create({ ...valid, tags: ['Beach', 'beach'] }, 'dup-tags', author.cookie);
  assert.equal(duplicate.status, 400);
  assert.deepEqual((await duplicate.json()).fieldErrors.map(error => error.field), ['tags.1']);
  const missing = await create(valid, null, author.cookie);
  assert.equal(missing.status, 400);
  assert.equal((await missing.json()).fieldErrors[0].field, 'Idempotency-Key');
  assert.equal((await create(valid, 'k'.repeat(129), author.cookie)).status, 400);
  assert.equal(await postCount({}), existing);
});

test('BLG-01: a repeated key returns the same post and never creates another', async () => {
  const first = await (await create(valid, 'retry-1', author.cookie)).json();
  const total = await postCount({});
  const same = await create({ ...valid, title: ' Rome in winter ', tags: ['winter', 'rome'] }, 'retry-1', author.cookie);
  assert.equal(same.status, 201);
  assert.equal((await same.json()).summary.id, first.summary.id);
  const changed = await create({ ...valid, title: 'Another title' }, 'retry-1', author.cookie);
  assert.equal(changed.status, 409);
  assert.equal((await changed.json()).code, 'STATE_CONFLICT');
  assert.equal((await create(valid, 'retry-1')).status, 401);
  assert.equal(await postCount({}), total);
});

test('BLG-01: the same key from another user is independent', async () => {
  const mine = await (await create(valid, 'shared-key', author.cookie)).json();
  const theirs = await create(valid, 'shared-key', other.cookie);
  assert.equal(theirs.status, 201);
  const theirsBody = await theirs.json();
  assert.notEqual(theirsBody.summary.id, mine.summary.id);
  assert.equal(theirsBody.summary.author.id, other.id);
});

test('BLG-01: simultaneous identical requests create exactly one post', async () => {
  const body = { ...valid, title: 'Race post' };
  const responses = await Promise.all(Array.from({ length: 4 }, () => create(body, 'race-1', author.cookie)));
  assert.deepEqual(responses.map(response => response.status), [201, 201, 201, 201]);
  const ids = new Set((await Promise.all(responses.map(response => response.json()))).map(item => item.summary.id));
  assert.equal(ids.size, 1);
  assert.equal(await postCount({ title: 'Race post' }), 1);
  assert.equal(await recordCount({ idempotencyKey: 'race-1' }), 1);
});

test('BLG-01: a repeat after the post is deleted returns 410 and creates nothing', async () => {
  const body = { ...valid, title: 'Deleted post' };
  const first = await (await create(body, 'gone-1', author.cookie)).json();
  await connection.collection('posts').deleteOne({ _id: new Types.ObjectId(first.summary.id) });
  const total = await postCount({});
  const gone = await create(body, 'gone-1', author.cookie);
  assert.equal(gone.status, 410);
  assert.equal((await gone.json()).code, 'GONE');
  assert.equal((await create({ ...body, title: 'Different' }, 'gone-1', author.cookie)).status, 409);
  assert.equal(await postCount({}), total);
});

test('BLG-01: an expired record no longer deduplicates and is replaced', async () => {
  const body = { ...valid, title: 'Expired key post' };
  const first = await (await create(body, 'expired-1', author.cookie)).json();
  await connection.collection('postCreationRecords').updateOne(
    { authorId: new Types.ObjectId(author.id), idempotencyKey: 'expired-1' },
    { $set: { expiresAt: new Date(Date.now() - 60000) } },
  );
  const again = await create(body, 'expired-1', author.cookie);
  assert.equal(again.status, 201);
  assert.notEqual((await again.json()).summary.id, first.summary.id);
  assert.equal(await recordCount({ idempotencyKey: 'expired-1' }), 1);
});