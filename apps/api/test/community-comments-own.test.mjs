import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { AccountsService } from '../dist/modules/accounts/accounts.service.js';
import { startTestDatabase, testEnvironment } from './helpers.mjs';

let database, app, base, connection, author, commenter, other, leaver, admin;
const headers = { 'Content-Type': 'application/json', Origin: 'http://localhost:3000' };
const confirmed = { confirmed: true };
const commentFields = ['author', 'body', 'createdAt', 'id', 'postId', 'updatedAt'];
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
async function createPost(user, title) {
  keyCounter += 1;
  const response = await fetch(`${base}/api/posts`, {
    method: 'POST',
    headers: { ...headers, 'Idempotency-Key': `own-post-${keyCounter}`, Cookie: user.cookie },
    body: JSON.stringify({ title, body: `Secret story of ${title}.`, tags: ['rome'], publicationStatus: 'Published' }),
  });
  assert.equal(response.status, 201);
  return (await response.json()).summary.id;
}
async function addComment(postId, user, text) {
  keyCounter += 1;
  const key = `own-comment-${keyCounter}`;
  const response = await fetch(`${base}/api/posts/${postId}/comments`, {
    method: 'POST', headers: { ...headers, 'Idempotency-Key': key, Cookie: user.cookie }, body: JSON.stringify({ body: text }),
  });
  assert.equal(response.status, 201);
  return { ...(await response.json()), key };
}
function readMine(id, cookie) {
  return fetch(`${base}/api/comments/${id}/mine`, { headers: cookie ? { Cookie: cookie } : {} });
}
function edit(id, body, cookie) {
  return fetch(`${base}/api/comments/${id}`, { method: 'PATCH', headers: { ...headers, ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) });
}
function remove(id, body, cookie) {
  return fetch(`${base}/api/comments/${id}`, {
    method: 'DELETE', headers: { ...headers, ...(cookie ? { Cookie: cookie } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
async function ok(responsePromise) {
  const response = await responsePromise;
  assert.equal(response.status, 200);
  return response.json();
}
async function assertNotFound(responsePromise) {
  const response = await responsePromise;
  assert.equal(response.status, 404);
  assert.equal((await response.json()).code, 'NOT_FOUND');
}
const objectId = id => new Types.ObjectId(id);
const storedComment = id => connection.collection('comments').findOne({ _id: objectId(id) });
const setPost = (id, fields) => connection.collection('posts').updateOne({ _id: objectId(id) }, { $set: fields });
const setStatus = (user, status) => connection.collection('users').updateOne({ _id: objectId(user.id) }, { $set: { status } });

before(async () => {
  database = await startTestDatabase();
  app = await createApplication(readConfig(testEnvironment(database)));
  await app.listen(0, '127.0.0.1'); base = await app.getUrl();
  connection = app.get(getConnectionToken());
  for (const model of Object.values(connection.models)) await model.createIndexes();
  author = await signIn('Author', 'author@example.com');
  commenter = await signIn('Commenter', 'commenter@example.com');
  other = await signIn('Other', 'other@example.com');
  leaver = await signIn('Leaving Lee', 'leaver@example.com');
  await app.get(AccountsService).seedAdministrator('admin@example.com', 'AdminPassword123');
  const login = await auth('login', { email: 'admin@example.com', password: 'AdminPassword123' });
  assert.equal(login.status, 200);
  admin = { cookie: cookies(login) };
});
after(async () => { if (app) await app.close(); if (database) await database.server.stop(); });

test('BLG-07: the author reads their own comment with no post content', async () => {
  const postId = await createPost(author, 'Readable parent');
  const created = await addComment(postId, commenter, 'My thoughts');
  const body = await ok(readMine(created.id, commenter.cookie));
  assert.deepEqual(Object.keys(body).sort(), commentFields);
  assert.equal(body.id, created.id);
  assert.equal(body.postId, postId);
  assert.deepEqual(body.author, { id: commenter.id, name: 'Commenter' });
  assert.equal(body.body, 'My thoughts');
  assert.ok(!JSON.stringify(body).includes('Secret story'));
});

test('BLG-07: own comments stay readable, editable and deletable when the post becomes inaccessible', async () => {
  const hiddenPost = await createPost(author, 'Hidden parent');
  const draftPost = await createPost(author, 'Unpublished parent');
  const gonePost = await createPost(leaver, 'Deactivated parent');
  const onHidden = await addComment(hiddenPost, commenter, 'On hidden');
  const onDraft = await addComment(draftPost, commenter, 'On draft');
  const onGone = await addComment(gonePost, commenter, 'On gone');
  await setPost(hiddenPost, { moderationState: 'Hidden' });
  const unpublish = await fetch(`${base}/api/posts/${draftPost}`, { method: 'PATCH', headers: { ...headers, Cookie: author.cookie }, body: JSON.stringify({ publicationStatus: 'Draft' }) });
  assert.equal(unpublish.status, 200);
  await setStatus(leaver, 'Deactivated');
  for (const comment of [onHidden, onDraft, onGone]) {
    const read = await ok(readMine(comment.id, commenter.cookie));
    assert.deepEqual(Object.keys(read).sort(), commentFields);
    assert.ok(!JSON.stringify(read).includes('Secret story'));
    const edited = await ok(edit(comment.id, { body: `${comment.body} (edited)` }, commenter.cookie));
    assert.deepEqual(Object.keys(edited).sort(), commentFields);
    assert.equal(edited.body, `${comment.body} (edited)`);
  }
  assert.equal((await remove(onHidden.id, confirmed, commenter.cookie)).status, 204);
  assert.equal(await storedComment(onHidden.id), null);
});

test('BLG-07: anonymous users, administrators and other users cannot use another user\'s comment', async () => {
  const postId = await createPost(author, 'Guarded comments');
  const comment = await addComment(postId, commenter, 'Mine only');
  assert.equal((await readMine(comment.id)).status, 401);
  assert.equal((await edit(comment.id, { body: 'Hacked' })).status, 401);
  assert.equal((await remove(comment.id, confirmed)).status, 401);
  assert.equal((await readMine(comment.id, admin.cookie)).status, 403);
  assert.equal((await edit(comment.id, { body: 'Hacked' }, admin.cookie)).status, 403);
  assert.equal((await remove(comment.id, confirmed, admin.cookie)).status, 403);
  for (const cookie of [other.cookie, author.cookie]) {
    await assertNotFound(readMine(comment.id, cookie));
    await assertNotFound(edit(comment.id, { body: 'Hacked' }, cookie));
    await assertNotFound(remove(comment.id, confirmed, cookie));
  }
  const unknown = new Types.ObjectId().toHexString();
  await assertNotFound(readMine(unknown, commenter.cookie));
  await assertNotFound(edit(unknown, { body: 'Ghost' }, commenter.cookie));
  await assertNotFound(remove(unknown, confirmed, commenter.cookie));
  assert.equal((await readMine('not-an-id', commenter.cookie)).status, 400);
  assert.equal((await edit('not-an-id', { body: 'Bad' }, commenter.cookie)).status, 400);
  assert.equal((await remove('not-an-id', confirmed, commenter.cookie)).status, 400);
  const stored = await storedComment(comment.id);
  assert.equal(stored.body, 'Mine only');
});

test('BLG-07: editing trims the text, keeps createdAt and updates updatedAt', async () => {
  const postId = await createPost(author, 'Edited comments');
  const comment = await addComment(postId, commenter, 'First draft');
  const edited = await ok(edit(comment.id, { body: '  Second draft  ' }, commenter.cookie));
  assert.equal(edited.body, 'Second draft');
  assert.equal(edited.id, comment.id);
  assert.equal(edited.createdAt, comment.createdAt);
  assert.ok(Date.parse(edited.updatedAt) >= Date.parse(comment.updatedAt));
  assert.equal((await storedComment(comment.id)).body, 'Second draft');
  const page = await ok(fetch(`${base}/api/posts/${postId}/comments`));
  assert.equal(page.items[0].body, 'Second draft');
});

test('BLG-07: an edit with the same text writes nothing', async () => {
  const postId = await createPost(author, 'Unchanged comments');
  const comment = await addComment(postId, commenter, 'Stable');
  const before = await storedComment(comment.id);
  const edited = await ok(edit(comment.id, { body: ' Stable ' }, commenter.cookie));
  assert.equal(edited.body, 'Stable');
  assert.equal((await storedComment(comment.id)).updatedAt.toISOString(), before.updatedAt.toISOString());
});

test('BLG-07: invalid edits return 400 and change nothing', async () => {
  const postId = await createPost(author, 'Validated edits');
  const comment = await addComment(postId, commenter, 'Original');
  const cases = [{}, { body: '' }, { body: '   ' }, { body: null }, { body: 'x'.repeat(501) }, { body: 'ok', moderationState: 'Visible' }, { body: 'ok', postId }, { body: 'ok', authorId: other.id }];
  for (const [index, body] of cases.entries()) {
    assert.equal((await edit(comment.id, body, commenter.cookie)).status, 400, `case ${index}`);
  }
  assert.equal((await storedComment(comment.id)).body, 'Original');
  assert.equal((await ok(edit(comment.id, { body: 'x'.repeat(500) }, commenter.cookie))).body.length, 500);
});

test('BLG-07, GEN-09: editing a hidden comment never unhides it', async () => {
  const postId = await createPost(author, 'Moderated thread');
  const comment = await addComment(postId, commenter, 'Rude words');
  await connection.collection('comments').updateOne({ _id: objectId(comment.id) }, { $set: { moderationState: 'Hidden' } });
  assert.equal((await ok(readMine(comment.id, commenter.cookie))).body, 'Rude words');
  assert.equal((await ok(edit(comment.id, { body: 'Kind words' }, commenter.cookie))).body, 'Kind words');
  assert.equal((await storedComment(comment.id)).moderationState, 'Hidden');
  assert.equal((await ok(fetch(`${base}/api/posts/${postId}/comments`))).total, 0);
});

test('BLG-07: deleting requires explicit confirmation', async () => {
  const postId = await createPost(author, 'Confirm deletes');
  const comment = await addComment(postId, commenter, 'Keep me');
  for (const [index, body] of [undefined, {}, { confirmed: false }, { confirmed: 'true' }, { confirmed: true, force: true }].entries()) {
    assert.equal((await remove(comment.id, body, commenter.cookie)).status, 400, `case ${index}`);
  }
  assert.notEqual(await storedComment(comment.id), null);
});

test('BLG-07: deleting removes the comment and its count, keeps reports, and repeats are 404 or 410', async () => {
  const postId = await createPost(author, 'Deleted comments');
  const comment = await addComment(postId, commenter, 'Short-lived');
  const kept = await addComment(postId, other, 'Staying');
  const now = new Date();
  const report = await connection.collection('reports').insertOne({
    reporterId: objectId(other.id), targetKind: 'Comment', targetId: objectId(comment.id), reason: 'Spam',
    status: 'Open', resolution: null, resolvedBy: null, resolvedAt: null, createdAt: now, updatedAt: now,
  });
  const response = await remove(comment.id, confirmed, commenter.cookie);
  assert.equal(response.status, 204);
  assert.equal(await response.text(), '');
  assert.equal(await storedComment(comment.id), null);
  assert.notEqual(await storedComment(kept.id), null);
  assert.equal(await connection.collection('reports').countDocuments({ _id: report.insertedId }), 1);
  const post = await ok(fetch(`${base}/api/posts/${postId}`));
  assert.equal(post.summary.commentCount, 1);
  assert.deepEqual(post.comments.items.map(item => item.id), [kept.id]);
  await assertNotFound(remove(comment.id, confirmed, commenter.cookie));
  await assertNotFound(readMine(comment.id, commenter.cookie));
  await assertNotFound(edit(comment.id, { body: 'Back' }, commenter.cookie));
  const again = await fetch(`${base}/api/posts/${postId}/comments`, {
    method: 'POST', headers: { ...headers, 'Idempotency-Key': comment.key, Cookie: commenter.cookie }, body: JSON.stringify({ body: 'Short-lived' }),
  });
  assert.equal(again.status, 410);
});
