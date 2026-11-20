import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { AccountsService } from '../dist/modules/accounts/accounts.service.js';
import { startTestDatabase, testEnvironment } from './helpers.mjs';

let database, app, base, connection, author, reader, commenter, suspended, deactivated, admin;
let published, draft, hidden, suspendedPost, deactivatedPost;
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
    headers: { ...headers, 'Idempotency-Key': `read-${keyCounter}`, Cookie: user.cookie },
    body: JSON.stringify({ title, body: `Story of ${title}.`, tags: ['rome', 'food'], publicationStatus }),
  });
  assert.equal(response.status, 201);
  return (await response.json()).summary.id;
}
function read(id, cookie) {
  return fetch(`${base}/api/posts/${id}`, { headers: cookie ? { Cookie: cookie } : {} });
}
async function readBody(id, cookie) {
  const response = await read(id, cookie);
  assert.equal(response.status, 200);
  return response.json();
}
async function assertNotFound(id, cookie) {
  const response = await read(id, cookie);
  assert.equal(response.status, 404);
  assert.equal((await response.json()).code, 'NOT_FOUND');
}
const objectId = id => new Types.ObjectId(id);
const setStatus = (user, status) => connection.collection('users').updateOne({ _id: objectId(user.id) }, { $set: { status } });
async function addComment(postId, user, body, moderationState, createdAt) {
  await connection.collection('comments').insertOne({ postId: objectId(postId), authorId: objectId(user.id), body, moderationState, createdAt, updatedAt: createdAt });
}

before(async () => {
  database = await startTestDatabase();
  app = await createApplication(readConfig(testEnvironment(database)));
  await app.listen(0, '127.0.0.1'); base = await app.getUrl();
  connection = app.get(getConnectionToken());
  for (const model of Object.values(connection.models)) await model.createIndexes();
  author = await signIn('Author', 'author@example.com');
  reader = await signIn('Reader', 'reader@example.com');
  commenter = await signIn('Gone Commenter', 'commenter@example.com');
  suspended = await signIn('Suspended Sam', 'suspended@example.com');
  deactivated = await signIn('Gone Gina', 'gone@example.com');
  await app.get(AccountsService).seedAdministrator('admin@example.com', 'AdminPassword123');
  const login = await auth('login', { email: 'admin@example.com', password: 'AdminPassword123' });
  assert.equal(login.status, 200);
  admin = { cookie: cookies(login) };

  published = await createPost(author, 'Rome in spring', 'Published');
  draft = await createPost(author, 'Unfinished draft', 'Draft');
  hidden = await createPost(author, 'Hidden story', 'Published');
  await connection.collection('posts').updateOne({ _id: objectId(hidden) }, { $set: { moderationState: 'Hidden' } });
  suspendedPost = await createPost(suspended, 'Suspended trip', 'Published');
  deactivatedPost = await createPost(deactivated, 'Deactivated trip', 'Published');

  await connection.collection('likes').insertMany([
    { postId: objectId(published), userId: objectId(reader.id), createdAt: new Date() },
    { postId: objectId(published), userId: new Types.ObjectId(), createdAt: new Date() },
  ]);
  await addComment(published, reader, 'Second comment', 'Visible', new Date('2026-11-02T10:00:00Z'));
  await addComment(published, commenter, 'First comment', 'Visible', new Date('2026-11-01T10:00:00Z'));
  await addComment(published, reader, 'Removed by moderation', 'Hidden', new Date('2026-11-01T12:00:00Z'));

  await setStatus(commenter, 'Deactivated');
  await setStatus(suspended, 'Suspended');
  await setStatus(deactivated, 'Deactivated');
});
after(async () => { if (app) await app.close(); if (database) await database.server.stop(); });

test('BLG-02: a guest opens a published post with title, author, date, body, tags, images, counts and comments', async () => {
  const body = await readBody(published);
  assert.equal(body.summary.id, published);
  assert.equal(body.summary.title, 'Rome in spring');
  assert.deepEqual(body.summary.author, { id: author.id, name: 'Author' });
  assert.match(body.summary.publishedAt, /Z$/);
  assert.deepEqual(body.summary.tags, ['rome', 'food']);
  assert.equal(body.summary.publicationStatus, 'Published');
  assert.equal(body.summary.moderationState, 'Visible');
  assert.equal(body.summary.likeCount, 2);
  assert.equal(body.summary.commentCount, 2);
  assert.equal(body.body, 'Story of Rome in spring.');
  assert.deepEqual(body.images, []);
  assert.equal(body.likedByMe, false);
});

test('BLG-02: comments are visible only, oldest first, and a deactivated commenter shows as Deleted user', async () => {
  const { comments } = await readBody(published);
  assert.equal(comments.page, 1);
  assert.equal(comments.pageSize, 10);
  assert.equal(comments.total, 2);
  assert.deepEqual(comments.items.map(item => item.body), ['First comment', 'Second comment']);
  assert.deepEqual(comments.items[0].author, { id: null, name: 'Deleted user' });
  assert.deepEqual(comments.items[1].author, { id: reader.id, name: 'Reader' });
  assert.ok(comments.items.every(item => item.postId === published));
});

test('BLG-02: likedByMe reflects the signed-in reader', async () => {
  assert.equal((await readBody(published, reader.cookie)).likedByMe, true);
  assert.equal((await readBody(published, author.cookie)).likedByMe, false);
});

test('BLG-02: guests and other users get 404 for drafts, hidden, deactivated-author, unknown and deleted posts', async () => {
  for (const cookie of [undefined, reader.cookie]) {
    await assertNotFound(draft, cookie);
    await assertNotFound(hidden, cookie);
    await assertNotFound(deactivatedPost, cookie);
    await assertNotFound(new Types.ObjectId().toHexString(), cookie);
  }
  const removed = await createPost(author, 'Soon deleted', 'Published');
  await connection.collection('posts').deleteOne({ _id: objectId(removed) });
  await assertNotFound(removed);
  assert.equal((await read('not-an-id')).status, 400);
});

test('BLG-02, ACC-16: a suspended author\'s published post stays public', async () => {
  const body = await readBody(suspendedPost);
  assert.deepEqual(body.summary.author, { id: suspended.id, name: 'Suspended Sam' });
});

test('BLG-02/03: the author reads their own draft and hidden post', async () => {
  const ownDraft = await readBody(draft, author.cookie);
  assert.equal(ownDraft.summary.publicationStatus, 'Draft');
  assert.equal(ownDraft.summary.publishedAt, null);
  assert.equal(ownDraft.body, 'Story of Unfinished draft.');
  const ownHidden = await readBody(hidden, author.cookie);
  assert.equal(ownHidden.summary.moderationState, 'Hidden');
  assert.deepEqual(ownHidden.summary.author, { id: author.id, name: 'Author' });
});

test('BLG-02, GEN-09: an administrator reads hidden and deactivated-author posts but not drafts', async () => {
  const hiddenView = await readBody(hidden, admin.cookie);
  assert.equal(hiddenView.summary.moderationState, 'Hidden');
  assert.deepEqual(hiddenView.summary.author, { id: author.id, name: 'Author' });
  const goneView = await readBody(deactivatedPost, admin.cookie);
  assert.deepEqual(goneView.summary.author, { id: null, name: 'Deleted user' });
  await assertNotFound(draft, admin.cookie);
});

test('BLG-02: no cookie is a guest, but a broken session cookie is 401', async () => {
  assert.equal((await read(published)).status, 200);
  const broken = await read(published, '__Host-travel_access=not-a-token');
  assert.equal(broken.status, 401);
});
