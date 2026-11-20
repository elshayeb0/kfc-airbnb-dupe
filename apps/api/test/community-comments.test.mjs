import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { AccountsService } from '../dist/modules/accounts/accounts.service.js';
import { startTestDatabase, testEnvironment } from './helpers.mjs';

let database, app, base, connection, author, reader, other, leaver, deactivated, admin;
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
    headers: { ...headers, 'Idempotency-Key': `comments-post-${keyCounter}`, Cookie: user.cookie },
    body: JSON.stringify({ title, body: `Story of ${title}.`, tags: ['rome'], publicationStatus }),
  });
  assert.equal(response.status, 201);
  return (await response.json()).summary.id;
}
function nextKey() { keyCounter += 1; return `comment-${keyCounter}`; }
function comment(postId, body, cookie, key) {
  return fetch(`${base}/api/posts/${postId}/comments`, {
    method: 'POST',
    headers: { ...headers, ...(key === null ? {} : { 'Idempotency-Key': key }), ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify(body),
  });
}
async function commentBody(postId, text, user) {
  const response = await comment(postId, { body: text }, user.cookie, nextKey());
  assert.equal(response.status, 201);
  return response.json();
}
function list(postId, query, cookie) {
  return fetch(`${base}/api/posts/${postId}/comments?${new URLSearchParams(query)}`, { headers: cookie ? { Cookie: cookie } : {} });
}
async function listBody(postId, query, cookie) {
  const response = await list(postId, query, cookie);
  assert.equal(response.status, 200);
  return response.json();
}
const objectId = id => new Types.ObjectId(id);
const commentRows = filter => connection.collection('comments').countDocuments(filter);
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
  leaver = await signIn('Leaving Lee', 'leaver@example.com');
  deactivated = await signIn('Gone Gina', 'gone@example.com');
  await app.get(AccountsService).seedAdministrator('admin@example.com', 'AdminPassword123');
  const login = await auth('login', { email: 'admin@example.com', password: 'AdminPassword123' });
  assert.equal(login.status, 200);
  admin = { cookie: cookies(login) };
});
after(async () => { if (app) await app.close(); if (database) await database.server.stop(); });

test('BLG-05: a user comments on a published post with trimmed plain text', async () => {
  const postId = await createPost(author, 'Commentable', 'Published');
  const response = await comment(postId, { body: '  Lovely trip!  ' }, reader.cookie, nextKey());
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.match(body.id, /^[0-9a-f]{24}$/);
  assert.equal(body.postId, postId);
  assert.deepEqual(body.author, { id: reader.id, name: 'Reader' });
  assert.equal(body.body, 'Lovely trip!');
  assert.ok(!Number.isNaN(Date.parse(body.createdAt)));
  assert.ok(!Number.isNaN(Date.parse(body.updatedAt)));
  assert.deepEqual(Object.keys(body).sort(), ['author', 'body', 'createdAt', 'id', 'postId', 'updatedAt']);
  const stored = await connection.collection('comments').findOne({ _id: objectId(body.id) });
  assert.equal(stored.authorId.toHexString(), reader.id);
  assert.equal(stored.moderationState, 'Visible');
  const post = await (await fetch(`${base}/api/posts/${postId}`)).json();
  assert.equal(post.summary.commentCount, 1);
  assert.equal(post.comments.items[0].id, body.id);
});

test('BLG-05: comment bodies must be non-empty plain text of at most 500 characters', async () => {
  const postId = await createPost(author, 'Validated comments', 'Published');
  const cases = [{}, { body: '' }, { body: '   ' }, { body: null }, { body: 5 }, { body: 'x'.repeat(501) }, { body: 'ok', authorId: other.id }, { body: 'ok', moderationState: 'Hidden' }];
  for (const [index, body] of cases.entries()) {
    assert.equal((await comment(postId, body, reader.cookie, nextKey())).status, 400, `case ${index}`);
  }
  assert.equal(await commentRows({ postId: objectId(postId) }), 0);
  const longest = await comment(postId, { body: 'x'.repeat(500) }, reader.cookie, nextKey());
  assert.equal(longest.status, 201);
});

test('BLG-05: anonymous users and administrators cannot comment', async () => {
  const postId = await createPost(author, 'Guarded comments', 'Published');
  assert.equal((await comment(postId, { body: 'Hi' }, undefined, nextKey())).status, 401);
  assert.equal((await comment(postId, { body: 'Hi' }, admin.cookie, nextKey())).status, 403);
  assert.equal(await commentRows({ postId: objectId(postId) }), 0);
});

test('BLG-05: drafts, hidden posts, deactivated authors\' posts and unknown posts accept no comments', async () => {
  const draft = await createPost(author, 'Draft', 'Draft');
  const hidden = await createPost(author, 'Hidden', 'Published');
  const gone = await createPost(deactivated, 'Gone author', 'Published');
  await connection.collection('posts').updateOne({ _id: objectId(hidden) }, { $set: { moderationState: 'Hidden' } });
  await setStatus(deactivated, 'Deactivated');
  for (const id of [draft, hidden, gone, new Types.ObjectId().toHexString()]) {
    const response = await comment(id, { body: 'Hi' }, reader.cookie, nextKey());
    assert.equal(response.status, 404, id);
    assert.equal((await response.json()).code, 'NOT_FOUND');
  }
  assert.equal((await comment(draft, { body: 'Own draft' }, author.cookie, nextKey())).status, 404);
  assert.equal((await comment('not-an-id', { body: 'Hi' }, reader.cookie, nextKey())).status, 400);
  assert.equal(await commentRows({ postId: { $in: [draft, hidden, gone].map(objectId) } }), 0);
});

test('BLG-05: a repeated Idempotency-Key returns the same comment; changed input is 409', async () => {
  const postId = await createPost(author, 'Retried comments', 'Published');
  const otherPost = await createPost(author, 'Other post', 'Published');
  const first = await (await comment(postId, { body: 'Once only' }, reader.cookie, 'retry-1')).json();
  const same = await comment(postId, { body: '  Once only ' }, reader.cookie, 'retry-1');
  assert.equal(same.status, 201);
  assert.equal((await same.json()).id, first.id);
  const changed = await comment(postId, { body: 'Different text' }, reader.cookie, 'retry-1');
  assert.equal(changed.status, 409);
  assert.equal((await changed.json()).code, 'STATE_CONFLICT');
  assert.equal((await comment(otherPost, { body: 'Once only' }, reader.cookie, 'retry-1')).status, 409);
  const theirs = await comment(postId, { body: 'Once only' }, other.cookie, 'retry-1');
  assert.equal(theirs.status, 201);
  assert.notEqual((await theirs.json()).id, first.id);
  assert.equal(await commentRows({ postId: objectId(postId) }), 2);
});

test('BLG-05: the Idempotency-Key is required and limited to 128 characters', async () => {
  const postId = await createPost(author, 'Keyed comments', 'Published');
  for (const key of [null, '   ', 'k'.repeat(129)]) {
    const response = await comment(postId, { body: 'Hi' }, reader.cookie, key);
    assert.equal(response.status, 400, `key ${JSON.stringify(key)}`);
    assert.equal((await response.json()).fieldErrors[0].field, 'Idempotency-Key');
  }
  assert.equal(await commentRows({ postId: objectId(postId) }), 0);
});

test('BLG-05: simultaneous identical requests create exactly one comment', async () => {
  const postId = await createPost(author, 'Race comments', 'Published');
  const responses = await Promise.all(Array.from({ length: 4 }, () => comment(postId, { body: 'Race' }, reader.cookie, 'race-1')));
  assert.deepEqual(responses.map(response => response.status), [201, 201, 201, 201]);
  const ids = new Set((await Promise.all(responses.map(response => response.json()))).map(item => item.id));
  assert.equal(ids.size, 1);
  assert.equal(await commentRows({ postId: objectId(postId) }), 1);
});

test('BLG-05: a repeat after the comment was deleted returns 410 and creates nothing', async () => {
  const postId = await createPost(author, 'Deleted comment', 'Published');
  const first = await (await comment(postId, { body: 'Gone soon' }, reader.cookie, 'gone-1')).json();
  await connection.collection('comments').deleteOne({ _id: objectId(first.id) });
  const again = await comment(postId, { body: 'Gone soon' }, reader.cookie, 'gone-1');
  assert.equal(again.status, 410);
  assert.equal((await again.json()).code, 'GONE');
  assert.equal(await commentRows({ postId: objectId(postId) }), 0);
});

test('BLG-05, GEN-05: comment pages are visible-only, oldest first, ten per page, with Deleted user labels', async () => {
  const postId = await createPost(author, 'Busy thread', 'Published');
  const leaverComment = await commentBody(postId, 'Comment 01', leaver);
  for (let index = 2; index <= 12; index += 1) await commentBody(postId, `Comment ${String(index).padStart(2, '0')}`, reader);
  const hiddenComment = await commentBody(postId, 'Hidden by moderation', other);
  await connection.collection('comments').updateOne({ _id: objectId(hiddenComment.id) }, { $set: { moderationState: 'Hidden' } });
  await setStatus(leaver, 'Deactivated');

  const first = await listBody(postId, {});
  assert.equal(first.page, 1);
  assert.equal(first.pageSize, 10);
  assert.equal(first.total, 12);
  assert.deepEqual(first.items.map(item => item.body), Array.from({ length: 10 }, (_, index) => `Comment ${String(index + 1).padStart(2, '0')}`));
  assert.equal(first.items[0].id, leaverComment.id);
  assert.deepEqual(first.items[0].author, { id: null, name: 'Deleted user' });
  assert.deepEqual(first.items[1].author, { id: reader.id, name: 'Reader' });
  const second = await listBody(postId, { page: '2' });
  assert.deepEqual(second.items.map(item => item.body), ['Comment 11', 'Comment 12']);
  assert.equal(second.total, 12);
  const beyond = await listBody(postId, { page: '3' });
  assert.deepEqual(beyond.items, []);
  assert.equal(beyond.total, 12);
  for (const page of ['0', '-1', 'abc', '1.5']) assert.equal((await list(postId, { page })).status, 400, `page ${page}`);
  assert.equal((await list(postId, { page: '1', extra: 'x' })).status, 400);
});

test('BLG-05: only readers of the post can page its comments', async () => {
  const draft = await createPost(author, 'Draft thread', 'Draft');
  const hidden = await createPost(author, 'Hidden thread', 'Published');
  await commentBody(hidden, 'Before hiding', reader);
  await connection.collection('posts').updateOne({ _id: objectId(hidden) }, { $set: { moderationState: 'Hidden' } });
  for (const cookie of [undefined, reader.cookie]) {
    for (const id of [draft, hidden, new Types.ObjectId().toHexString()]) {
      const response = await list(id, {}, cookie);
      assert.equal(response.status, 404, id);
      assert.equal((await response.json()).code, 'NOT_FOUND');
    }
  }
  assert.equal((await listBody(hidden, {}, author.cookie)).total, 1);
  assert.equal((await listBody(hidden, {}, admin.cookie)).total, 1);
  assert.equal((await listBody(draft, {}, author.cookie)).total, 0);
  assert.equal((await list(draft, {}, admin.cookie)).status, 404);
  assert.equal((await list('not-an-id', {})).status, 400);
});
