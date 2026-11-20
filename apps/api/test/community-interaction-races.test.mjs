import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { startTestDatabase, testEnvironment } from './helpers.mjs';

let database, app, base, connection, author, reader;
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
function nextKey() { keyCounter += 1; return `race-${keyCounter}`; }
async function createPost(user, title) {
  const response = await fetch(`${base}/api/posts`, {
    method: 'POST', headers: { ...headers, 'Idempotency-Key': nextKey(), Cookie: user.cookie },
    body: JSON.stringify({ title, body: `Story of ${title}.`, tags: ['rome'], publicationStatus: 'Published' }),
  });
  assert.equal(response.status, 201);
  return (await response.json()).summary.id;
}
const like = (postId, user) => fetch(`${base}/api/posts/${postId}/like`, { method: 'POST', headers: { ...headers, 'Idempotency-Key': nextKey(), Cookie: user.cookie } });
const comment = (postId, user, text) => fetch(`${base}/api/posts/${postId}/comments`, {
  method: 'POST', headers: { ...headers, 'Idempotency-Key': nextKey(), Cookie: user.cookie }, body: JSON.stringify({ body: text }),
});
const objectId = id => new Types.ObjectId(id);

/**
 * Holds a competing change open in its own uncommitted transaction while the request runs, then commits it.
 * Without a guard the request reads the old committed parent and writes; with a guard it conflicts, retries after the
 * commit and sees the new state.
 */
async function racing(change, request) {
  const session = await connection.startSession();
  session.startTransaction({ readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } });
  try {
    await change(session);
    const pending = request();
    await delay(400);
    await session.commitTransaction();
    return await pending;
  } finally {
    await session.endSession();
  }
}
async function assertConcealed(response) {
  assert.equal(response.status, 404);
  const body = await response.json();
  assert.equal(body.code, 'NOT_FOUND');
  assert.equal(body.message, 'Post not found');
}

before(async () => {
  database = await startTestDatabase();
  app = await createApplication(readConfig(testEnvironment(database)));
  await app.listen(0, '127.0.0.1'); base = await app.getUrl();
  connection = app.get(getConnectionToken());
  for (const model of Object.values(connection.models)) await model.createIndexes();
  author = await signIn('Author', 'author@example.com');
  reader = await signIn('Reader', 'reader@example.com');
});
after(async () => { if (app) await app.close(); if (database) await database.server.stop(); });

test('BLG-05: a comment racing the post deletion never leaves an orphan comment', async () => {
  const postId = await createPost(author, 'Deleted while commenting');
  const response = await racing(
    session => connection.collection('posts').deleteOne({ _id: objectId(postId) }, { session }),
    () => comment(postId, reader, 'Too late'),
  );
  await assertConcealed(response);
  assert.equal(await connection.collection('comments').countDocuments({ postId: objectId(postId) }), 0);
});

test('BLG-05: a comment racing a moderation hide is refused', async () => {
  const postId = await createPost(author, 'Hidden while commenting');
  const response = await racing(
    session => connection.collection('posts').updateOne({ _id: objectId(postId) }, { $set: { moderationState: 'Hidden' }, $inc: { revision: 1 } }, { session }),
    () => comment(postId, reader, 'On hidden content'),
  );
  await assertConcealed(response);
  assert.equal(await connection.collection('comments').countDocuments({ postId: objectId(postId) }), 0);
});

test('BLG-06: a like racing a moderation hide is not accepted on hidden content', async () => {
  const postId = await createPost(author, 'Hidden while liking');
  const response = await racing(
    session => connection.collection('posts').updateOne({ _id: objectId(postId) }, { $set: { moderationState: 'Hidden' }, $inc: { revision: 1 } }, { session }),
    () => like(postId, reader),
  );
  await assertConcealed(response);
  assert.equal(await connection.collection('likes').countDocuments({ postId: objectId(postId) }), 0);
});

test('BLG-06: a like racing the post deletion leaves no like behind', async () => {
  const postId = await createPost(author, 'Deleted while liking');
  const response = await racing(
    session => connection.collection('posts').deleteOne({ _id: objectId(postId) }, { session }),
    () => like(postId, reader),
  );
  await assertConcealed(response);
  assert.equal(await connection.collection('likes').countDocuments({ postId: objectId(postId) }), 0);
});

test('BLG-05/06, ACC-16: likes and comments racing the author\'s deactivation are refused', async () => {
  const writer = await signIn('Leaving Writer', 'leaving@example.com');
  const postId = await createPost(writer, 'Author leaving');
  const deactivate = session => connection.collection('users').updateOne({ _id: objectId(writer.id) }, { $set: { status: 'Deactivated' }, $inc: { revision: 1 } }, { session });
  await assertConcealed(await racing(deactivate, () => like(postId, reader)));
  await connection.collection('users').updateOne({ _id: objectId(writer.id) }, { $set: { status: 'Active' } });
  await assertConcealed(await racing(deactivate, () => comment(postId, reader, 'After leaving')));
  assert.equal(await connection.collection('likes').countDocuments({ postId: objectId(postId) }), 0);
  assert.equal(await connection.collection('comments').countDocuments({ postId: objectId(postId) }), 0);
});

test('BLG-05/06: likes and comments do not change the post\'s last edited time', async () => {
  const postId = await createPost(author, 'Popular post');
  const before = (await connection.collection('posts').findOne({ _id: objectId(postId) })).updatedAt;
  assert.equal((await like(postId, reader)).status, 200);
  assert.equal((await comment(postId, reader, 'Nice')).status, 201);
  const after = (await connection.collection('posts').findOne({ _id: objectId(postId) })).updatedAt;
  assert.equal(after.toISOString(), before.toISOString());
});
