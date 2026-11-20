import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { PostsService } from '../dist/modules/community/posts.service.js';
import { startTestDatabase, testEnvironment } from './helpers.mjs';

let database, app, base, connection, posts, author, other, suspended, deactivated;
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
    headers: { ...headers, 'Idempotency-Key': `author-${keyCounter}`, Cookie: user.cookie },
    body: JSON.stringify({ title, body: `Story of ${title}.`, tags: ['rome'], publicationStatus }),
  });
  assert.equal(response.status, 201);
  return (await response.json()).summary.id;
}
function editPost(user, id, body) {
  return fetch(`${base}/api/posts/${id}`, { method: 'PATCH', headers: { ...headers, Cookie: user.cookie }, body: JSON.stringify(body) });
}
async function assertStatus(promise, status) {
  await assert.rejects(promise, error => error.getStatus?.() === status);
}
async function assertNotFound(promise) {
  await assert.rejects(promise, error => error.getStatus?.() === 404 && error.getResponse?.().code === 'NOT_FOUND');
}
const objectId = id => new Types.ObjectId(id);
const setStatus = (user, status) => connection.collection('users').updateOne({ _id: objectId(user.id) }, { $set: { status } });
const titles = page => page.items.map(item => item.title);

before(async () => {
  database = await startTestDatabase();
  app = await createApplication(readConfig(testEnvironment(database)));
  await app.listen(0, '127.0.0.1'); base = await app.getUrl();
  connection = app.get(getConnectionToken());
  for (const model of Object.values(connection.models)) await model.createIndexes();
  posts = app.get(PostsService);
  author = await signIn('Author', 'author@example.com');
  other = await signIn('Other', 'other@example.com');
  suspended = await signIn('Suspended Sam', 'suspended@example.com');
  deactivated = await signIn('Gone Gina', 'gone@example.com');
});
after(async () => { if (app) await app.close(); if (database) await database.server.stop(); });

test('BLG-12: an author\'s public posts only, newest first publication, with counts', async () => {
  const first = await createPost(author, 'First trip', 'Published');
  await createPost(author, 'Private draft', 'Draft');
  const hidden = await createPost(author, 'Hidden trip', 'Published');
  await connection.collection('posts').updateOne({ _id: objectId(hidden) }, { $set: { moderationState: 'Hidden' } });
  const second = await createPost(author, 'Second trip', 'Published');
  await createPost(other, 'Someone else', 'Published');
  await connection.collection('likes').insertOne({ postId: objectId(first), userId: objectId(other.id), createdAt: new Date() });
  await connection.collection('comments').insertOne({ postId: objectId(first), authorId: objectId(other.id), body: 'Nice', moderationState: 'Visible', createdAt: new Date(), updatedAt: new Date() });

  const page = await posts.listPublicByAuthor(author.id, 1);
  assert.deepEqual(titles(page), ['Second trip', 'First trip']);
  assert.equal(page.page, 1);
  assert.equal(page.pageSize, 10);
  assert.equal(page.total, 2);
  assert.equal(page.items[0].id, second);
  assert.deepEqual(page.items[1].author, { id: author.id, name: 'Author' });
  assert.equal(page.items[1].likeCount, 1);
  assert.equal(page.items[1].commentCount, 1);
  assert.ok(page.items.every(item => item.publicationStatus === 'Published' && item.moderationState === 'Visible'));
});

test('BLG-12: order follows the first publication, which republishing never resets', async () => {
  const writer = await signIn('Writer', 'writer@example.com');
  const older = await createPost(writer, 'Older', 'Published');
  await createPost(writer, 'Newer', 'Published');
  assert.equal((await editPost(writer, older, { publicationStatus: 'Draft' })).status, 200);
  assert.equal((await editPost(writer, older, { publicationStatus: 'Published' })).status, 200);
  assert.deepEqual(titles(await posts.listPublicByAuthor(writer.id, 1)), ['Newer', 'Older']);
});

test('BLG-12: ten posts per page; a page beyond the end is empty with the same total', async () => {
  const prolific = await signIn('Prolific', 'prolific@example.com');
  for (let index = 1; index <= 12; index += 1) await createPost(prolific, `Trip ${String(index).padStart(2, '0')}`, 'Published');
  const first = await posts.listPublicByAuthor(prolific.id, 1);
  assert.equal(first.items.length, 10);
  assert.equal(first.items[0].title, 'Trip 12');
  assert.equal(first.total, 12);
  assert.deepEqual(titles(await posts.listPublicByAuthor(prolific.id, 2)), ['Trip 02', 'Trip 01']);
  const beyond = await posts.listPublicByAuthor(prolific.id, 3);
  assert.deepEqual(beyond.items, []);
  assert.equal(beyond.total, 12);
  for (const page of [0, -1, 1.5]) await assertStatus(posts.listPublicByAuthor(prolific.id, page), 400);
});

test('BLG-12, ACC-16: a suspended author keeps a public list; an author without public posts is an empty page', async () => {
  await createPost(suspended, 'Suspended trip', 'Published');
  await setStatus(suspended, 'Suspended');
  assert.deepEqual(titles(await posts.listPublicByAuthor(suspended.id, 1)), ['Suspended trip']);
  const quiet = await posts.listPublicByAuthor((await signIn('Quiet', 'quiet@example.com')).id, 1);
  assert.deepEqual(quiet, { items: [], page: 1, pageSize: 10, total: 0 });
});

test('BLG-12: a deactivated or unknown author is 404', async () => {
  await createPost(deactivated, 'Gone trip', 'Published');
  await setStatus(deactivated, 'Deactivated');
  await assertNotFound(posts.listPublicByAuthor(deactivated.id, 1));
  await assertNotFound(posts.listPublicByAuthor(new Types.ObjectId().toHexString(), 1));
});

test('BLG-12: author page combines independent public pages and conceals deactivated authors', async () => {
  const response = await fetch(`${base}/api/authors/${author.id}?postsPage=2&itinerariesPage=1`);
  assert.equal(response.status, 200);
  const page = await response.json();
  assert.deepEqual(page.author, { id: author.id, name: 'Author' });
  assert.ok(Number.isFinite(Date.parse(page.joinedAt)));
  assert.deepEqual([page.posts.page, page.itineraries.page], [2, 1]);
  assert.equal((await fetch(`${base}/api/authors/${deactivated.id}`)).status, 404);
  assert.equal((await fetch(`${base}/api/authors/${new Types.ObjectId().toHexString()}`)).status, 404);
  assert.equal((await fetch(`${base}/api/authors/${author.id}?postsPage=0`)).status, 400);
});
