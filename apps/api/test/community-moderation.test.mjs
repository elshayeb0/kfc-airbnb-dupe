import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import sharp from 'sharp';
import { createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { AccountsService } from '../dist/modules/accounts/accounts.service.js';
import { startTestDatabase, testEnvironment } from './helpers.mjs';

let database, app, base, connection, author, reporterA, reporterB, admin, adminId;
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
function nextKey() { keyCounter += 1; return `moderation-${keyCounter}`; }
function call(method, path, cookie, body) {
  return fetch(`${base}${path}`, {
    method,
    headers: { ...headers, ...(cookie ? { Cookie: cookie } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
async function ok(responsePromise, status = 200) {
  const response = await responsePromise;
  assert.equal(response.status, status);
  return status === 204 ? null : response.json();
}
async function assertCode(responsePromise, status, code) {
  const response = await responsePromise;
  assert.equal(response.status, status);
  assert.equal((await response.json()).code, code);
}
async function createPost(title) {
  const response = await fetch(`${base}/api/posts`, {
    method: 'POST', headers: { ...headers, 'Idempotency-Key': nextKey(), Cookie: author.cookie },
    body: JSON.stringify({ title, body: `Story of ${title}.`, tags: ['rome'], publicationStatus: 'Published' }),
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
async function report(user, targetKind, targetId, reason) {
  const response = await fetch(`${base}/api/reports`, {
    method: 'POST', headers: { ...headers, 'Idempotency-Key': nextKey(), Cookie: user.cookie }, body: JSON.stringify({ targetKind, targetId, reason }),
  });
  assert.equal(response.status, 201);
  return (await response.json()).id;
}
const objectId = id => new Types.ObjectId(id);
const audits = filter => connection.collection('auditRecords').find(filter).toArray();
const storedReport = id => connection.collection('reports').findOne({ _id: objectId(id) });
const storedPost = id => connection.collection('posts').findOne({ _id: objectId(id) });
const storedComment = id => connection.collection('comments').findOne({ _id: objectId(id) });
const resolve = (id, body) => call('PATCH', `/api/admin/reports/${id}`, admin.cookie, body);
const hide = (type, id, body) => call('PATCH', `/api/admin/content/${type}/${id}/hide`, admin.cookie, body);
const remove = (type, id, body) => call('DELETE', `/api/admin/content/${type}/${id}`, admin.cookie, body);
const evidence = (type, id) => call('GET', `/api/admin/content/${type}/${id}`, admin.cookie);

before(async () => {
  database = await startTestDatabase();
  app = await createApplication(readConfig(testEnvironment(database)));
  await app.listen(0, '127.0.0.1'); base = await app.getUrl();
  connection = app.get(getConnectionToken());
  for (const model of Object.values(connection.models)) await model.createIndexes();
  author = await signIn('Author', 'author@example.com');
  reporterA = await signIn('Reporter A', 'a@example.com');
  reporterB = await signIn('Reporter B', 'b@example.com');
  await app.get(AccountsService).seedAdministrator('admin@example.com', 'AdminPassword123');
  const login = await auth('login', { email: 'admin@example.com', password: 'AdminPassword123' });
  assert.equal(login.status, 200);
  admin = { cookie: cookies(login) };
  adminId = (await (await call('GET', '/api/auth/me', admin.cookie)).json()).id;
});
after(async () => { if (app) await app.close(); if (database) await database.server.stop(); });

test('GEN-10: every moderation route is for administrators only', async () => {
  const postId = await createPost('Guarded');
  const reportId = await report(reporterA, 'Post', postId, 'Spam');
  const routes = [
    ['GET', '/api/admin/reports', undefined],
    ['PATCH', `/api/admin/reports/${reportId}`, { resolution: 'Dismissed', reason: 'No' }],
    ['GET', `/api/admin/content/Post/${postId}`, undefined],
    ['PATCH', `/api/admin/content/Post/${postId}/hide`, { confirmed: true, reason: 'No' }],
    ['DELETE', `/api/admin/content/Post/${postId}`, { confirmed: true, reason: 'No' }],
  ];
  for (const [method, path, body] of routes) {
    assert.equal((await call(method, path, undefined, body)).status, 401, `${method} ${path}`);
    assert.equal((await call(method, path, reporterA.cookie, body)).status, 403, `${method} ${path}`);
  }
  assert.equal((await storedReport(reportId)).status, 'Open');
  assert.equal((await storedPost(postId)).moderationState, 'Visible');
  assert.equal((await audits({})).length, 0);
});

test('GEN-09/10: the queue lists Open reports oldest first, ten per page, and filters by status', async () => {
  await connection.collection('reports').deleteMany({});
  const postId = await createPost('Queued');
  const commentId = await addComment(postId, reporterB, 'Queued comment');
  const first = await report(reporterA, 'Post', postId, 'First');
  const second = await report(reporterB, 'Post', postId, 'Second');
  const third = await report(reporterA, 'Comment', commentId, 'Third');
  const page = await ok(call('GET', '/api/admin/reports', admin.cookie));
  assert.deepEqual(page.items.map(item => item.id), [first, second, third]);
  assert.equal(page.page, 1);
  assert.equal(page.pageSize, 10);
  assert.equal(page.total, 3);
  assert.deepEqual(Object.keys(page.items[0]).sort(), ['createdAt', 'id', 'reason', 'reporterId', 'resolution', 'resolvedAt', 'status', 'targetId', 'targetKind']);
  assert.equal((await ok(call('GET', '/api/admin/reports?status=Open', admin.cookie))).total, 3);
  assert.equal((await ok(call('GET', '/api/admin/reports?status=Resolved', admin.cookie))).total, 0);
  for (const query of ['status=Closed', 'page=0', 'extra=1']) assert.equal((await call('GET', `/api/admin/reports?${query}`, admin.cookie)).status, 400, query);
});

test('GEN-10: dismissing resolves only that report, keeps the content and writes one audit record', async () => {
  const postId = await createPost('Dismissed');
  const dismissed = await report(reporterA, 'Post', postId, 'Spam');
  const stillOpen = await report(reporterB, 'Post', postId, 'Spam too');
  const body = await ok(resolve(dismissed, { resolution: 'Dismissed', reason: '  Not spam  ' }));
  assert.equal(body.status, 'Resolved');
  assert.equal(body.resolution, 'Dismissed');
  assert.ok(!Number.isNaN(Date.parse(body.resolvedAt)));
  const stored = await storedReport(dismissed);
  assert.equal(stored.resolvedBy.toHexString(), adminId);
  assert.equal((await storedReport(stillOpen)).status, 'Open');
  assert.equal((await storedPost(postId)).moderationState, 'Visible');
  const records = await audits({ targetId: objectId(dismissed) });
  assert.equal(records.length, 1);
  assert.equal(records[0].action, 'ReportDismissed');
  assert.equal(records[0].targetKind, 'Report');
  assert.equal(records[0].actorId.toHexString(), adminId);
  assert.equal(records[0].context.reason, 'Not spam');
  assert.ok(records[0].occurredAt instanceof Date);
  assert.ok(records[0].correlationId.length > 0);
  const again = await ok(resolve(dismissed, { resolution: 'Dismissed', reason: 'Not spam' }));
  assert.equal(again.resolvedAt, body.resolvedAt);
  assert.equal((await audits({ targetId: objectId(dismissed) })).length, 1);
  await assertCode(resolve(dismissed, { resolution: 'Hidden', reason: 'Changed my mind' }), 409, 'STATE_CONFLICT');
});

test('GEN-10: resolving as Hidden hides the post for the public, keeps it for its author and resolves its other reports', async () => {
  const postId = await createPost('Hidden by report');
  const one = await report(reporterA, 'Post', postId, 'Offensive');
  const two = await report(reporterB, 'Post', postId, 'Offensive too');
  const body = await ok(resolve(one, { resolution: 'Hidden', reason: 'Offensive language' }));
  assert.equal(body.resolution, 'Hidden');
  assert.equal((await storedPost(postId)).moderationState, 'Hidden');
  assert.equal((await call('GET', `/api/posts/${postId}`)).status, 404);
  assert.equal((await ok(call('GET', `/api/posts/${postId}`, author.cookie))).summary.moderationState, 'Hidden');
  const other = await storedReport(two);
  assert.equal(other.status, 'Resolved');
  assert.equal(other.resolution, 'Hidden');
  const records = await audits({ targetId: objectId(postId) });
  assert.equal(records.length, 1);
  assert.equal(records[0].action, 'ContentHidden');
  assert.equal(records[0].targetKind, 'Post');
  assert.equal(records[0].context.reason, 'Offensive language');
});

test('GEN-10: resolving as Deleted removes the comment and keeps its report as evidence', async () => {
  const postId = await createPost('Comment deleted by report');
  const commentId = await addComment(postId, reporterB, 'Rude words');
  const reportId = await report(reporterA, 'Comment', commentId, 'Rude');
  const body = await ok(resolve(reportId, { resolution: 'Deleted', reason: 'Harassment' }));
  assert.equal(body.resolution, 'Deleted');
  assert.equal(await storedComment(commentId), null);
  assert.equal((await storedReport(reportId)).status, 'Resolved');
  assert.notEqual(await storedPost(postId), null);
  const records = await audits({ targetId: objectId(commentId) });
  assert.deepEqual(records.map(record => [record.action, record.targetKind]), [['ContentDeleted', 'Comment']]);
  assert.equal((await ok(call('GET', `/api/posts/${postId}`))).summary.commentCount, 0);
});

test('GEN-10: an administrator hides a comment directly; hiding again writes nothing new', async () => {
  const postId = await createPost('Direct hide');
  const commentId = await addComment(postId, reporterB, 'Borderline');
  const openReport = await report(reporterA, 'Comment', commentId, 'Borderline');
  for (const body of [undefined, {}, { reason: 'x' }, { confirmed: false, reason: 'x' }, { confirmed: true }, { confirmed: true, reason: '   ' }, { confirmed: true, reason: 'x'.repeat(251) }, { confirmed: true, reason: 'x', extra: 1 }]) {
    assert.equal((await hide('Comment', commentId, body)).status, 400, JSON.stringify(body));
  }
  const shown = await ok(hide('Comment', commentId, { confirmed: true, reason: 'Borderline insult' }));
  assert.deepEqual(Object.keys(shown).sort(), ['author', 'media', 'moderationState', 'plainText', 'reportIds', 'targetId', 'targetKind']);
  assert.equal(shown.moderationState, 'Hidden');
  assert.equal(shown.plainText, 'Borderline');
  assert.deepEqual(shown.reportIds, [openReport]);
  assert.equal((await storedComment(commentId)).moderationState, 'Hidden');
  assert.equal((await storedReport(openReport)).resolution, 'Hidden');
  assert.equal((await ok(call('GET', `/api/posts/${postId}/comments`))).total, 0);
  assert.equal((await ok(call('GET', `/api/comments/${commentId}/mine`, reporterB.cookie))).body, 'Borderline');
  await ok(hide('Comment', commentId, { confirmed: true, reason: 'Again' }));
  assert.equal((await audits({ targetId: objectId(commentId) })).length, 1);
});

test('GEN-10: an administrator deletes a post directly with its likes and comments; reports are kept', async () => {
  const postId = await createPost('Direct delete');
  const commentId = await addComment(postId, reporterB, 'On a doomed post');
  await connection.collection('likes').insertOne({ postId: objectId(postId), userId: objectId(reporterA.id), createdAt: new Date() });
  const reportId = await report(reporterA, 'Post', postId, 'Scam');
  assert.equal((await remove('Post', postId, { confirmed: true })).status, 400);
  await ok(remove('Post', postId, { confirmed: true, reason: 'Scam link' }), 204);
  assert.equal(await storedPost(postId), null);
  assert.equal(await storedComment(commentId), null);
  assert.equal(await connection.collection('likes').countDocuments({ postId: objectId(postId) }), 0);
  const stored = await storedReport(reportId);
  assert.equal(stored.status, 'Resolved');
  assert.equal(stored.resolution, 'Deleted');
  assert.deepEqual((await audits({ targetId: objectId(postId) })).map(record => record.action), ['ContentDeleted']);
  await assertCode(remove('Post', postId, { confirmed: true, reason: 'Again' }), 404, 'NOT_FOUND');
  await assertCode(evidence('Post', postId), 404, 'NOT_FOUND');
});

test('GEN-10: moderation evidence shows hidden content, its author, its media and its reports', async () => {
  const postId = await createPost('Evidence');
  const reportId = await report(reporterA, 'Post', postId, 'Check this');
  const png = await sharp({ create: { width: 1, height: 1, channels: 3, background: '#203040' } }).png().toBuffer();
  const form = new FormData();
  form.append('file', new Blob([png], { type: 'image/png' }), 'evidence.png');
  const image = await ok(fetch(`${base}/api/posts/${postId}/images`, {
    method: 'POST', headers: { Origin: headers.Origin, Cookie: author.cookie }, body: form,
  }), 201);
  await connection.collection('posts').updateOne({ _id: objectId(postId) }, { $set: { moderationState: 'Hidden' } });
  const body = await ok(evidence('Post', postId));
  assert.equal(body.targetKind, 'Post');
  assert.equal(body.targetId, postId);
  assert.deepEqual(body.author, { id: author.id, name: 'Author' });
  assert.equal(body.plainText, 'Evidence\n\nStory of Evidence.');
  assert.deepEqual(body.media, [image]);
  const adminMedia = await call('GET', image.url, admin.cookie);
  assert.equal(adminMedia.status, 200);
  assert.deepEqual(Buffer.from(await adminMedia.arrayBuffer()), png);
  assert.equal((await call('GET', image.url, reporterA.cookie)).status, 404);
  assert.equal((await call('GET', image.url)).status, 404);
  assert.equal(body.moderationState, 'Hidden');
  assert.deepEqual(body.reportIds, [reportId]);
  await assertCode(evidence('Post', new Types.ObjectId().toHexString()), 404, 'NOT_FOUND');
  for (const type of ['Review', 'Itinerary']) {
    const target = new Types.ObjectId().toHexString();
    await assertCode(evidence(type, target), 404, 'NOT_FOUND');
    await assertCode(hide(type, target, { confirmed: true, reason: 'x' }), 404, 'NOT_FOUND');
    await assertCode(remove(type, target, { confirmed: true, reason: 'x' }), 404, 'NOT_FOUND');
  }
  for (const path of [`/api/admin/content/User/${postId}`, `/api/admin/content/Post/not-an-id`, '/api/admin/reports/not-an-id']) {
    assert.equal((await call('GET', path, admin.cookie)).status, path.includes('reports') ? 404 : 400, path);
  }
  assert.equal((await resolve('not-an-id', { resolution: 'Dismissed', reason: 'x' })).status, 400);
  await assertCode(resolve(new Types.ObjectId().toHexString(), { resolution: 'Dismissed', reason: 'x' }), 404, 'NOT_FOUND');
  for (const body of [{}, { resolution: 'Ignored', reason: 'x' }, { resolution: 'Dismissed' }, { resolution: 'Dismissed', reason: '' }]) {
    assert.equal((await resolve(reportId, body)).status, 400, JSON.stringify(body));
  }
});

test('GEN-10: newly resolving reports on already-hidden content is audited; a pure retry is not', async () => {
  const postId = await createPost('Hidden twice');
  await ok(hide('Post', postId, { confirmed: true, reason: 'First hide' }));
  const before = (await audits({ targetId: objectId(postId) })).length;
  const late = await report(author, 'Post', postId, 'Late report');
  const body = await ok(resolve(late, { resolution: 'Hidden', reason: 'Still offensive' }));
  assert.equal(body.resolution, 'Hidden');
  let records = await audits({ targetId: objectId(postId) });
  assert.equal(records.length, before + 1);
  assert.equal(records.at(-1).action, 'ContentHidden');
  assert.equal(records.at(-1).context.reason, 'Still offensive');
  await ok(resolve(late, { resolution: 'Hidden', reason: 'Still offensive' }));
  assert.equal((await audits({ targetId: objectId(postId) })).length, before + 1);
  // One report per reporter and item, and only the author can still see a hidden post, so the direct path uses a second post.
  const secondId = await createPost('Hidden twice, directly');
  await ok(hide('Post', secondId, { confirmed: true, reason: 'First hide' }));
  const later = await report(author, 'Post', secondId, 'Late report on the second post');
  await ok(hide('Post', secondId, { confirmed: true, reason: 'Hide again' }));
  assert.equal((await storedReport(later)).resolution, 'Hidden');
  records = await audits({ targetId: objectId(secondId) });
  assert.equal(records.length, 2);
  assert.equal(records.at(-1).context.reason, 'Hide again');
  await ok(hide('Post', secondId, { confirmed: true, reason: 'Nothing new' }));
  assert.equal((await audits({ targetId: objectId(secondId) })).length, 2);
});

test('GEN-10: the queue filters by target, and reports on content its author deleted can still be dismissed', async () => {
  const postId = await createPost('Filtered');
  const elsewhere = await createPost('Elsewhere');
  const one = await report(reporterA, 'Post', postId, 'One');
  const two = await report(reporterB, 'Post', postId, 'Two');
  await report(reporterA, 'Post', elsewhere, 'Other post');
  const filtered = `/api/admin/reports?targetKind=Post&targetId=${postId}`;
  const page = await ok(call('GET', filtered, admin.cookie));
  assert.deepEqual(page.items.map(item => item.id), [one, two]);
  assert.equal(page.total, 2);
  const deleted = await call('DELETE', `/api/posts/${postId}`, author.cookie, { confirmed: true });
  assert.equal(deleted.status, 204);
  assert.equal((await ok(call('GET', filtered, admin.cookie))).total, 2);
  await assertCode(evidence('Post', postId), 404, 'NOT_FOUND');
  const dismissed = await ok(resolve(one, { resolution: 'Dismissed', reason: 'Content already gone' }));
  assert.equal(dismissed.resolution, 'Dismissed');
  assert.deepEqual((await ok(call('GET', `${filtered}&status=Resolved`, admin.cookie))).items.map(item => item.id), [one]);
  assert.deepEqual((await ok(call('GET', filtered, admin.cookie))).items.map(item => item.id), [two]);
  for (const query of [`targetKind=Post`, `targetId=${postId}`, `targetKind=User&targetId=${postId}`, 'targetKind=Post&targetId=not-an-id']) {
    assert.equal((await call('GET', `/api/admin/reports?${query}`, admin.cookie)).status, 400, query);
  }
  assert.equal((await call('GET', filtered, reporterA.cookie)).status, 403);
});

test('GEN-10: when the audit record cannot be written, nothing changes', async () => {
  const postId = await createPost('Atomic');
  const reportId = await report(reporterA, 'Post', postId, 'Atomic check');
  const hiddenId = await createPost('Atomic hidden');
  await ok(hide('Post', hiddenId, { confirmed: true, reason: 'Hidden before' }));
  const lateId = await report(author, 'Post', hiddenId, 'Late atomic report');
  await connection.db.command({ collMod: 'auditRecords', validator: { $expr: false }, validationLevel: 'strict', validationAction: 'error' });
  try {
    const response = await resolve(reportId, { resolution: 'Hidden', reason: 'Should roll back' });
    assert.ok(response.status >= 500, `status ${response.status}`);
    const direct = await hide('Post', postId, { confirmed: true, reason: 'Should roll back' });
    assert.ok(direct.status >= 500, `status ${direct.status}`);
    const late = await resolve(lateId, { resolution: 'Hidden', reason: 'Should roll back too' });
    assert.ok(late.status >= 500, `status ${late.status}`);
  } finally {
    await connection.db.command({ collMod: 'auditRecords', validator: {}, validationLevel: 'off' });
  }
  assert.equal((await storedReport(reportId)).status, 'Open');
  assert.equal((await storedPost(postId)).moderationState, 'Visible');
  assert.equal((await audits({ targetId: { $in: [objectId(reportId), objectId(postId)] } })).length, 0);
  assert.equal((await storedReport(lateId)).status, 'Open');
});

test('GEN-09/10: report and moderate itineraries through their owner domain', async () => {
  await connection.collection('countries').insertOne({ _id: 'EG', name: 'Egypt', currencyCode: 'EGP' });
  await connection.collection('cities').insertOne({ _id: 'CAI', name: 'Cairo', countryCode: 'EG' });
  const post = (path, body) => fetch(`${base}${path}`, {
    method: 'POST', headers: { ...headers, 'Idempotency-Key': nextKey(), Cookie: author.cookie },
    body: JSON.stringify(body),
  });
  const trip = await ok(post('/api/itineraries', { title: 'Reportable trip', countryCodes: ['EG'], startDate: '2030-04-01' }), 201);
  const itineraryPath = `/api/itineraries/${trip.id}`;
  const publicPath = `/api/itineraries/public/${trip.id}`;
  await assertCode(evidence('Itinerary', trip.id), 404, 'NOT_FOUND');
  const direct = { confirmed: true, reason: 'Guessed a private itinerary id' };
  await assertCode(hide('Itinerary', trip.id, direct), 404, 'NOT_FOUND');
  await assertCode(remove('Itinerary', trip.id, direct), 404, 'NOT_FOUND');
  const privateTrip = await ok(call('GET', itineraryPath, author.cookie));
  assert.deepEqual([privateTrip.visibility, privateTrip.moderationState], ['Private', 'Visible']);
  assert.equal((await audits({ targetId: objectId(trip.id) })).length, 0);
  await assertCode(call('GET', itineraryPath, admin.cookie), 403, 'ROLE_FORBIDDEN');
  const tryReport = user => fetch(`${base}/api/reports`, {
    method: 'POST', headers: { ...headers, 'Idempotency-Key': nextKey(), Cookie: user.cookie },
    body: JSON.stringify({ targetKind: 'Itinerary', targetId: trip.id, reason: 'Check this trip' }),
  });
  await assertCode(tryReport(reporterA), 404, 'NOT_FOUND');
  const day = await ok(post(`${itineraryPath}/days`, { cityId: 'CAI' }), 201);
  await ok(post(`${itineraryPath}/days/${day.id}/activities`, { name: 'A museum', description: 'Visit the museum.' }), 201);
  await ok(call('PATCH', itineraryPath, author.cookie, { visibility: 'Public' }));
  const dismissed = await report(reporterA, 'Itinerary', trip.id, 'First report');
  const hidden = await report(reporterB, 'Itinerary', trip.id, 'Second report');
  await ok(call('PATCH', itineraryPath, author.cookie, { visibility: 'Private' }));
  assert.deepEqual(new Set((await ok(evidence('Itinerary', trip.id))).reportIds), new Set([dismissed, hidden]));
  await ok(call('PATCH', itineraryPath, author.cookie, { visibility: 'Public' }));
  assert.equal((await ok(resolve(dismissed, { resolution: 'Dismissed', reason: 'Dismiss this report' }))).resolution, 'Dismissed');
  await assertCode(tryReport(reporterA), 409, 'STATE_CONFLICT');
  await connection.db.command({ collMod: 'auditRecords', validator: { $expr: false }, validationLevel: 'strict', validationAction: 'error' });
  try {
    assert.equal((await resolve(hidden, { resolution: 'Hidden', reason: 'Roll back' })).status, 500);
    assert.equal((await storedReport(hidden)).status, 'Open');
    assert.equal((await call('GET', publicPath)).status, 200);
  } finally {
    await connection.db.command({ collMod: 'auditRecords', validator: {} });
  }
  assert.equal((await ok(resolve(hidden, { resolution: 'Hidden', reason: 'Hide the trip' }))).resolution, 'Hidden');
  await assertCode(call('GET', publicPath, reporterB.cookie), 404, 'NOT_FOUND');
  await assertCode(tryReport(reporterA), 404, 'NOT_FOUND');
  assert.equal((await ok(call('GET', itineraryPath, author.cookie))).moderationState, 'Hidden');
  const content = await ok(evidence('Itinerary', trip.id));
  assert.equal(content.plainText, 'Reportable trip');
  assert.deepEqual(new Set(content.reportIds), new Set([dismissed, hidden]));
  assert.equal(content.moderationState, 'Hidden');
  await ok(remove('Itinerary', trip.id, { confirmed: true, reason: 'Remove the trip' }), 204);
  assert.equal(await connection.collection('activities').countDocuments({ itineraryId: objectId(trip.id) }), 0);
  await assertCode(call('GET', itineraryPath, author.cookie), 404, 'NOT_FOUND');
  assert.deepEqual((await audits({ targetId: objectId(trip.id) })).map(row => row.action).sort(), ['ContentDeleted', 'ContentHidden']);
});
