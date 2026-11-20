import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { AccountsService } from '../dist/modules/accounts/accounts.service.js';
import { startTestDatabase, testEnvironment } from './helpers.mjs';

let database, app, base, connection, author, reporter, other, leaver, admin;
const headers = { 'Content-Type': 'application/json', Origin: 'http://localhost:3000' };
const reportFields = ['createdAt', 'id', 'reason', 'reporterId', 'resolution', 'resolvedAt', 'status', 'targetId', 'targetKind'];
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
function nextKey() { keyCounter += 1; return `report-${keyCounter}`; }
async function createPost(user, title, publicationStatus) {
  const response = await fetch(`${base}/api/posts`, {
    method: 'POST', headers: { ...headers, 'Idempotency-Key': nextKey(), Cookie: user.cookie },
    body: JSON.stringify({ title, body: `Secret story of ${title}.`, tags: ['rome'], publicationStatus }),
  });
  assert.equal(response.status, 201);
  return (await response.json()).summary.id;
}
async function addComment(postId, user, text) {
  const response = await fetch(`${base}/api/posts/${postId}/comments`, {
    method: 'POST', headers: { ...headers, 'Idempotency-Key': nextKey(), Cookie: user.cookie }, body: JSON.stringify({ body: text }),
  });
  assert.equal(response.status, 201);
  return (await response.json()).id;
}
function report(body, cookie, key) {
  return fetch(`${base}/api/reports`, {
    method: 'POST',
    headers: { ...headers, ...(key === null ? {} : { 'Idempotency-Key': key ?? nextKey() }), ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify(body),
  });
}
async function assertCode(responsePromise, status, code) {
  const response = await responsePromise;
  assert.equal(response.status, status);
  assert.equal((await response.json()).code, code);
}
const objectId = id => new Types.ObjectId(id);
const reportRows = filter => connection.collection('reports').countDocuments(filter);
const setStatus = (user, status) => connection.collection('users').updateOne({ _id: objectId(user.id) }, { $set: { status } });

before(async () => {
  database = await startTestDatabase();
  app = await createApplication(readConfig(testEnvironment(database)));
  await app.listen(0, '127.0.0.1'); base = await app.getUrl();
  connection = app.get(getConnectionToken());
  for (const model of Object.values(connection.models)) await model.createIndexes();
  author = await signIn('Author', 'author@example.com');
  reporter = await signIn('Reporter', 'reporter@example.com');
  other = await signIn('Other', 'other@example.com');
  leaver = await signIn('Leaving Lee', 'leaver@example.com');
  await app.get(AccountsService).seedAdministrator('admin@example.com', 'AdminPassword123');
  const login = await auth('login', { email: 'admin@example.com', password: 'AdminPassword123' });
  assert.equal(login.status, 200);
  admin = { cookie: cookies(login) };
});
after(async () => { if (app) await app.close(); if (database) await database.server.stop(); });

test('GEN-09: a user reports a public post with a trimmed reason; the report is Open', async () => {
  const postId = await createPost(author, 'Reportable post', 'Published');
  const response = await report({ targetKind: 'Post', targetId: postId, reason: '  Spam link  ' }, reporter.cookie);
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.deepEqual(Object.keys(body).sort(), reportFields);
  assert.match(body.id, /^[0-9a-f]{24}$/);
  assert.equal(body.reporterId, reporter.id);
  assert.equal(body.targetKind, 'Post');
  assert.equal(body.targetId, postId);
  assert.equal(body.reason, 'Spam link');
  assert.equal(body.status, 'Open');
  assert.equal(body.resolution, null);
  assert.equal(body.resolvedAt, null);
  assert.ok(!Number.isNaN(Date.parse(body.createdAt)));
  const stored = await connection.collection('reports').findOne({ _id: objectId(body.id) });
  assert.equal(stored.status, 'Open');
  assert.equal(stored.resolvedBy, null);
});

test('GEN-09: a visible comment can be reported without disclosing its post', async () => {
  const postId = await createPost(author, 'Commented post', 'Published');
  const commentId = await addComment(postId, other, 'Rude words');
  const response = await report({ targetKind: 'Comment', targetId: commentId, reason: 'Abusive' }, reporter.cookie);
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.equal(body.targetKind, 'Comment');
  assert.equal(body.targetId, commentId);
  assert.deepEqual(Object.keys(body).sort(), reportFields);
  assert.ok(!JSON.stringify(body).includes('Secret story'));
});

test('GEN-09: each user reports an item at most once; another user may report it too', async () => {
  const postId = await createPost(author, 'Reported twice', 'Published');
  const first = await report({ targetKind: 'Post', targetId: postId, reason: 'Spam' }, reporter.cookie, 'once-1');
  assert.equal(first.status, 201);
  const firstId = (await first.json()).id;
  await assertCode(report({ targetKind: 'Post', targetId: postId, reason: 'Spam' }, reporter.cookie, 'once-2'), 409, 'STATE_CONFLICT');
  await assertCode(report({ targetKind: 'Post', targetId: postId, reason: 'Other reason' }, reporter.cookie, 'once-3'), 409, 'STATE_CONFLICT');
  const theirs = await report({ targetKind: 'Post', targetId: postId, reason: 'Spam' }, other.cookie, 'once-1');
  assert.equal(theirs.status, 201);
  assert.notEqual((await theirs.json()).id, firstId);
  assert.equal(await reportRows({ targetId: objectId(postId) }), 2);
});

test('GEN-09: the same Idempotency-Key returns the same report; changed input is 409', async () => {
  const postId = await createPost(author, 'Retried report', 'Published');
  const otherPost = await createPost(author, 'Another post', 'Published');
  const first = await (await report({ targetKind: 'Post', targetId: postId, reason: 'Spam' }, reporter.cookie, 'retry-1')).json();
  const same = await report({ targetKind: 'Post', targetId: postId, reason: ' Spam ' }, reporter.cookie, 'retry-1');
  assert.equal(same.status, 201);
  assert.equal((await same.json()).id, first.id);
  await assertCode(report({ targetKind: 'Post', targetId: postId, reason: 'Different' }, reporter.cookie, 'retry-1'), 409, 'STATE_CONFLICT');
  await assertCode(report({ targetKind: 'Post', targetId: otherPost, reason: 'Spam' }, reporter.cookie, 'retry-1'), 409, 'STATE_CONFLICT');
  assert.equal(await reportRows({ reporterId: objectId(reporter.id), targetId: { $in: [objectId(postId), objectId(otherPost)] } }), 1);
});

test('GEN-09: simultaneous identical reports create exactly one report', async () => {
  const postId = await createPost(author, 'Race report', 'Published');
  const responses = await Promise.all(Array.from({ length: 4 }, () => report({ targetKind: 'Post', targetId: postId, reason: 'Spam' }, reporter.cookie, 'race-1')));
  assert.deepEqual(responses.map(response => response.status), [201, 201, 201, 201]);
  const ids = new Set((await Promise.all(responses.map(response => response.json()))).map(item => item.id));
  assert.equal(ids.size, 1);
  assert.equal(await reportRows({ targetId: objectId(postId) }), 1);
});

test('GEN-09: anonymous users and administrators cannot report', async () => {
  const postId = await createPost(author, 'Guarded report', 'Published');
  assert.equal((await report({ targetKind: 'Post', targetId: postId, reason: 'Spam' })).status, 401);
  assert.equal((await report({ targetKind: 'Post', targetId: postId, reason: 'Spam' }, admin.cookie)).status, 403);
  assert.equal(await reportRows({ targetId: objectId(postId) }), 0);
});

test('GEN-09: invalid report input returns 400 and stores nothing', async () => {
  const postId = await createPost(author, 'Validated report', 'Published');
  const valid = { targetKind: 'Post', targetId: postId, reason: 'Spam' };
  const cases = [
    {}, { ...valid, reason: '' }, { ...valid, reason: '   ' }, { ...valid, reason: null }, { ...valid, reason: 'x'.repeat(1001) },
    { ...valid, targetKind: 'User' }, { ...valid, targetKind: 'post' }, { ...valid, targetId: 'not-an-id' },
    { targetId: postId, reason: 'Spam' }, { ...valid, status: 'Resolved' }, { ...valid, reporterId: other.id },
  ];
  for (const [index, body] of cases.entries()) {
    assert.equal((await report(body, reporter.cookie)).status, 400, `case ${index}`);
  }
  for (const key of [null, '   ', 'k'.repeat(129)]) {
    const response = await report(valid, reporter.cookie, key);
    assert.equal(response.status, 400, `key ${JSON.stringify(key)}`);
    assert.equal((await response.json()).fieldErrors[0].field, 'Idempotency-Key');
  }
  assert.equal(await reportRows({ targetId: objectId(postId) }), 0);
  assert.equal((await report({ ...valid, reason: 'x'.repeat(1000) }, reporter.cookie)).status, 201);
});

test('GEN-09: items the reporter cannot currently see are 404', async () => {
  const draft = await createPost(author, 'Draft', 'Draft');
  const hidden = await createPost(author, 'Hidden', 'Published');
  const gone = await createPost(leaver, 'Gone author', 'Published');
  const openPost = await createPost(author, 'Open post', 'Published');
  const hiddenComment = await addComment(openPost, other, 'Moderated');
  const commentOnHidden = await addComment(hidden, other, 'Under a hidden post');
  await connection.collection('posts').updateOne({ _id: objectId(hidden) }, { $set: { moderationState: 'Hidden' } });
  await connection.collection('comments').updateOne({ _id: objectId(hiddenComment) }, { $set: { moderationState: 'Hidden' } });
  await setStatus(leaver, 'Deactivated');
  const unknown = new Types.ObjectId().toHexString();
  const targets = [['Post', draft], ['Post', hidden], ['Post', gone], ['Post', unknown], ['Comment', hiddenComment], ['Comment', commentOnHidden], ['Comment', unknown], ['Comment', openPost]];
  for (const [targetKind, targetId] of targets) {
    await assertCode(report({ targetKind, targetId, reason: 'Spam' }, reporter.cookie), 404, 'NOT_FOUND');
  }
  assert.equal(await reportRows({ reporterId: objectId(reporter.id), targetId: { $in: [draft, hidden, gone, hiddenComment, commentOnHidden].map(objectId) } }), 0);
});

test('GEN-09: the author can report their own hidden post, which they can still open', async () => {
  const hidden = await createPost(author, 'Own hidden', 'Published');
  await connection.collection('posts').updateOne({ _id: objectId(hidden) }, { $set: { moderationState: 'Hidden' } });
  assert.equal((await report({ targetKind: 'Post', targetId: hidden, reason: 'Please review again' }, author.cookie)).status, 201);
});

test('GEN-09: review and itinerary reports are not available yet and store nothing', async () => {
  for (const targetKind of ['Review', 'Itinerary']) {
    await assertCode(report({ targetKind, targetId: new Types.ObjectId().toHexString(), reason: 'Spam' }, reporter.cookie), 409, 'STATE_CONFLICT');
  }
  assert.equal(await reportRows({ targetKind: { $in: ['Review', 'Itinerary'] } }), 0);
});
