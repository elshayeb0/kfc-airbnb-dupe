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
const confirmed = { confirmed: true };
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
function createRequest(user, key, body) {
  return fetch(`${base}/api/posts`, {
    method: 'POST',
    headers: { ...headers, 'Idempotency-Key': key, Cookie: user.cookie },
    body: JSON.stringify(body),
  });
}
async function createPost(user, title, publicationStatus) {
  keyCounter += 1;
  const key = `delete-${keyCounter}`;
  const body = { title, body: `Story of ${title}.`, tags: ['rome'], publicationStatus };
  const response = await createRequest(user, key, body);
  assert.equal(response.status, 201);
  return { id: (await response.json()).summary.id, key, body };
}
function remove(id, body, cookie) {
  return fetch(`${base}/api/posts/${id}`, {
    method: 'DELETE',
    headers: { ...headers, ...(cookie ? { Cookie: cookie } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
const objectId = id => new Types.ObjectId(id);
const postExists = async id => (await connection.collection('posts').countDocuments({ _id: objectId(id) })) === 1;
const countFor = (collection, postId) => connection.collection(collection).countDocuments({ postId: objectId(postId) });
async function addInteractions(postId) {
  const now = new Date();
  await connection.collection('likes').insertMany([
    { postId: objectId(postId), userId: objectId(other.id), createdAt: now },
    { postId: objectId(postId), userId: objectId(author.id), createdAt: now },
  ]);
  const comment = await connection.collection('comments').insertOne({
    postId: objectId(postId), authorId: objectId(other.id), body: 'Lovely', moderationState: 'Visible', createdAt: now, updatedAt: now,
  });
  return comment.insertedId;
}
async function addReport(targetKind, targetId) {
  const now = new Date();
  const report = await connection.collection('reports').insertOne({
    reporterId: objectId(other.id), targetKind, targetId: objectId(targetId.toString()), reason: 'Spam',
    status: 'Open', resolution: null, resolvedBy: null, resolvedAt: null, createdAt: now, updatedAt: now,
  });
  return report.insertedId;
}
async function listedIds(path, cookie) {
  const response = await fetch(`${base}${path}`, { headers: cookie ? { Cookie: cookie } : {} });
  assert.equal(response.status, 200);
  return (await response.json()).items.map(item => item.id);
}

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

test('BLG-04: the author deletes a post with its likes and comments, leaving other posts untouched', async () => {
  const target = await createPost(author, 'To delete', 'Published');
  const kept = await createPost(author, 'To keep', 'Published');
  await addInteractions(target.id);
  await addInteractions(kept.id);
  const response = await remove(target.id, confirmed, author.cookie);
  assert.equal(response.status, 204);
  assert.equal(await response.text(), '');
  assert.equal(await postExists(target.id), false);
  assert.equal(await countFor('likes', target.id), 0);
  assert.equal(await countFor('comments', target.id), 0);
  assert.equal(await postExists(kept.id), true);
  assert.equal(await countFor('likes', kept.id), 2);
  assert.equal(await countFor('comments', kept.id), 1);
});

test('BLG-04: reports on the post and on its comments are preserved', async () => {
  const target = await createPost(author, 'Reported post', 'Published');
  const commentId = await addInteractions(target.id);
  const postReport = await addReport('Post', target.id);
  const commentReport = await addReport('Comment', commentId);
  assert.equal((await remove(target.id, confirmed, author.cookie)).status, 204);
  const reports = connection.collection('reports');
  assert.equal(await reports.countDocuments({ _id: { $in: [postReport, commentReport] } }), 2);
  assert.equal((await reports.findOne({ _id: postReport })).targetId.toHexString(), target.id);
});

test('BLG-04: anonymous users, administrators and other users cannot delete; others see 404', async () => {
  const target = await createPost(author, 'Not yours', 'Published');
  assert.equal((await remove(target.id, confirmed)).status, 401);
  assert.equal((await remove(target.id, confirmed, admin.cookie)).status, 403);
  const foreign = await remove(target.id, confirmed, other.cookie);
  assert.equal(foreign.status, 404);
  assert.equal((await foreign.json()).code, 'NOT_FOUND');
  const missing = await remove(new Types.ObjectId().toHexString(), confirmed, author.cookie);
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).code, 'NOT_FOUND');
  assert.equal((await remove('not-an-id', confirmed, author.cookie)).status, 400);
  assert.equal(await postExists(target.id), true);
});

test('BLG-04: deletion requires explicit confirmation', async () => {
  const target = await createPost(author, 'Needs confirmation', 'Draft');
  const cases = [undefined, {}, { confirmed: false }, { confirmed: 'true' }, { confirmed: 1 }, { confirmed: true, force: true }];
  for (const [index, body] of cases.entries()) {
    assert.equal((await remove(target.id, body, author.cookie)).status, 400, `case ${index}`);
  }
  assert.equal(await postExists(target.id), true);
});

test('BLG-04: a deleted post disappears from every read and cannot be edited or deleted again', async () => {
  const target = await createPost(author, 'Vanishing post', 'Published');
  assert.ok((await listedIds('/api/posts')).includes(target.id));
  assert.equal((await remove(target.id, confirmed, author.cookie)).status, 204);
  assert.ok(!(await listedIds('/api/posts')).includes(target.id));
  assert.ok(!(await listedIds('/api/tags/rome/posts')).includes(target.id));
  assert.ok(!(await listedIds('/api/posts/mine', author.cookie)).includes(target.id));
  const edit = await fetch(`${base}/api/posts/${target.id}`, { method: 'PATCH', headers: { ...headers, Cookie: author.cookie }, body: JSON.stringify({ title: 'Back' }) });
  assert.equal(edit.status, 404);
  assert.equal((await remove(target.id, confirmed, author.cookie)).status, 404);
  assert.equal(await postExists(target.id), false);
});

test('BLG-04: the author can delete a hidden post and a draft', async () => {
  const hidden = await createPost(author, 'Hidden post', 'Published');
  await connection.collection('posts').updateOne({ _id: objectId(hidden.id) }, { $set: { moderationState: 'Hidden' } });
  const draft = await createPost(author, 'Draft post', 'Draft');
  assert.equal((await remove(hidden.id, confirmed, author.cookie)).status, 204);
  assert.equal((await remove(draft.id, confirmed, author.cookie)).status, 204);
  assert.equal(await postExists(hidden.id), false);
  assert.equal(await postExists(draft.id), false);
});

test('BLG-01/04: repeating the original create request after deletion returns 410 and creates nothing', async () => {
  const target = await createPost(author, 'Created then deleted', 'Draft');
  assert.equal((await remove(target.id, confirmed, author.cookie)).status, 204);
  const total = await connection.collection('posts').countDocuments({});
  const again = await createRequest(author, target.key, target.body);
  assert.equal(again.status, 410);
  assert.equal((await again.json()).code, 'GONE');
  assert.equal(await connection.collection('posts').countDocuments({}), total);
});
