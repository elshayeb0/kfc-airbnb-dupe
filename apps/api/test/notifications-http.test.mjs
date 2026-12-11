import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { getConnectionToken } from '@nestjs/mongoose';
import mongoose from 'mongoose';
import { createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { runDatabaseTransaction } from '../dist/database/transaction.js';
import { NotificationService } from '../dist/modules/shared/notification.service.js';
import { startTestDatabase, testEnvironment } from './helpers.mjs';

const origin = 'http://localhost:3000';
const contractKeys = ['createdAt', 'id', 'kind', 'message', 'readAt', 'subjectId', 'subjectKind'];
const instant = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
let database;
let app;
let base;
let connection;
let notifications;

function cookies(response) {
  return response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
}

async function signIn(email) {
  const registered = await fetch(`${base}/api/auth/register`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ name: 'Notification Reader', email, password: 'travel12345', consent: true }),
  });
  assert.equal(registered.status, 201, await registered.clone().text());
  const actor = await registered.json();
  const login = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ email, password: 'travel12345' }),
  });
  assert.equal(login.status, 200);
  return { id: actor.id, cookie: cookies(login) };
}

function append(recipientId, sourceEventId, subjectKind, message) {
  return runDatabaseTransaction(connection, scope => notifications.append({
    recipientId, sourceEventId, subjectKind, subjectId: new mongoose.Types.ObjectId().toHexString(), message,
  }, scope));
}

function get(path, cookie) {
  return fetch(`${base}${path}`, { headers: cookie ? { Cookie: cookie } : {} });
}

function markRead(id, cookie) {
  return fetch(`${base}/api/notifications/${id}/read`, { method: 'PATCH', headers: { Cookie: cookie, Origin: origin } });
}

before(async () => {
  database = await startTestDatabase();
  app = await createApplication(readConfig(testEnvironment(database)));
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
  connection = app.get(getConnectionToken());
  for (const model of Object.values(connection.models)) await model.createIndexes();
  notifications = app.get(NotificationService);
});

after(async () => {
  if (app) await app.close();
  if (database) await database.server.stop();
});

test('GEN-01 GET /api/notifications returns the contract NotificationPage, newest first, page size 10', async () => {
  const reader = await signIn('notification-page@example.com');
  const bookingId = new mongoose.Types.ObjectId().toHexString();
  await append(reader.id, 'refund:1', 'FlightBooking', {
    kind: 'Refund', bookingKind: 'Flight', bookingId, bookingReference: 'FLT-ABC123', refundId: new mongoose.Types.ObjectId().toHexString(),
    amountUsdMinor: 12550, status: 'Refunded', reason: 'UserCancellation', invalidationCause: null, providerStatusVerifiedAt: new Date('2030-01-01T00:00:00Z'),
  });
  await append(reader.id, 'schedule:1', 'Flight', { kind: 'FlightScheduleChange', flightNumber: 'KF101', departureAt: new Date('2030-02-01T08:00:00Z'), arrivalAt: new Date('2030-02-01T12:30:00Z') });
  await append(reader.id, 'status:1', 'User', { kind: 'AccountStatusChange', status: 'Suspended', reason: 'Policy review' });
  for (let index = 0; index < 9; index += 1) {
    await append(reader.id, `confirmed:${index}`, 'HotelBooking', { kind: 'BookingConfirmation', bookingReference: `HTL-${index}` });
  }

  const first = await get('/api/notifications', reader.cookie);
  assert.equal(first.status, 200, await first.clone().text());
  const page = await first.json();
  assert.deepEqual(Object.keys(page).sort(), ['items', 'page', 'pageSize', 'total']);
  assert.equal(page.page, 1);
  assert.equal(page.pageSize, 10);
  assert.equal(page.total, 12);
  assert.equal(page.items.length, 10);
  for (const item of page.items) {
    assert.deepEqual(Object.keys(item).sort(), contractKeys);
    assert.match(item.id, /^[a-f0-9]{24}$/);
    assert.match(item.subjectId, /^[a-f0-9]{24}$/);
    assert.match(item.createdAt, instant);
    assert.equal(item.readAt, null);
    assert.equal(typeof item.message, 'string');
    assert.ok(item.message.length > 0);
  }
  assert.deepEqual(page.items.slice(0, 2).map(item => [item.kind, item.subjectKind, item.message]), [
    ['BookingConfirmed', 'HotelBooking', 'Booking HTL-8 is confirmed.'],
    ['BookingConfirmed', 'HotelBooking', 'Booking HTL-7 is confirmed.'],
  ]);
  assert.deepEqual([page.items[9].kind, page.items[9].subjectKind, page.items[9].message],
    ['AccountStatusChanged', 'Account', 'Your account status is now Suspended. Reason: Policy review']);

  const second = await (await get('/api/notifications?page=2', reader.cookie)).json();
  assert.deepEqual({ page: second.page, pageSize: second.pageSize, total: second.total }, { page: 2, pageSize: 10, total: 12 });
  assert.deepEqual(second.items.map(item => [item.kind, item.subjectKind, item.message]), [
    ['FlightScheduleChanged', 'Flight', 'Flight KF101 now departs at 2030-02-01T08:00:00.000Z and arrives at 2030-02-01T12:30:00.000Z (UTC).'],
    ['RefundStatus', 'FlightBooking', 'Your refund of USD 125.50 for flight booking FLT-ABC123 was completed.'],
  ]);
  assert.equal(new Set([...page.items, ...second.items].map(item => item.id)).size, 12);
  const beyond = await (await get('/api/notifications?page=3', reader.cookie)).json();
  assert.deepEqual({ items: beyond.items, total: beyond.total }, { items: [], total: 12 });
});

test('GEN-01 the refund notice renders a safe text message with amount, booking and verified outcome', async () => {
  const reader = await signIn('notification-refund@example.com');
  await append(reader.id, 'refund:failed', 'HotelBooking', {
    kind: 'Refund', bookingKind: 'Hotel', bookingId: new mongoose.Types.ObjectId().toHexString(), bookingReference: null, refundId: new mongoose.Types.ObjectId().toHexString(),
    amountUsdMinor: 9900, status: 'Failed', reason: 'ExpiredBookingPayment', invalidationCause: null, providerStatusVerifiedAt: new Date('2030-01-01T00:00:00Z'),
  });
  const page = await (await get('/api/notifications', reader.cookie)).json();
  assert.equal(page.items.length, 1);
  assert.equal(page.items[0].kind, 'RefundStatus');
  assert.equal(page.items[0].message, 'Your refund of USD 99.00 for a hotel booking failed.');
});

test('GEN-01 PATCH /api/notifications/:id/read returns the Notification and keeps the first readAt', async () => {
  const reader = await signIn('notification-read@example.com');
  const id = await append(reader.id, 'cancelled:1', 'FlightBooking', { kind: 'BookingCancellation', bookingReference: 'FLT-XYZ789' });
  const first = await markRead(id, reader.cookie);
  assert.equal(first.status, 200, await first.clone().text());
  const read = await first.json();
  assert.deepEqual(Object.keys(read).sort(), contractKeys);
  assert.equal(read.id, id);
  assert.equal(read.kind, 'BookingCancelled');
  assert.equal(read.message, 'Booking FLT-XYZ789 was cancelled.');
  assert.match(read.readAt, instant);
  const again = await (await markRead(id, reader.cookie)).json();
  assert.equal(again.readAt, read.readAt);
  const unread = await (await get('/api/notifications/unread-count', reader.cookie)).json();
  assert.deepEqual(unread, { unreadCount: 0 });
});

test('GEN-01 notification paging rejects an invalid page and non-contract query fields', async () => {
  const reader = await signIn('notification-query@example.com');
  for (const query of ['page=0', 'page=abc', 'limit=5', 'beforeId=507f1f77bcf86cd799439011']) {
    const response = await get(`/api/notifications?${query}`, reader.cookie);
    assert.equal(response.status, 400, `${query}: ${await response.clone().text()}`);
  }
});

test('GEN-01 notifications are recipient-only: no session is 401, another recipient sees nothing and gets 404', async () => {
  const owner = await signIn('notification-owner@example.com');
  const other = await signIn('notification-other@example.com');
  const id = await append(owner.id, 'confirmed:owner', 'FlightBooking', { kind: 'BookingConfirmation', bookingReference: 'FLT-OWN001' });

  assert.equal((await get('/api/notifications')).status, 401);
  assert.equal((await get('/api/notifications/unread-count')).status, 401);
  assert.equal((await fetch(`${base}/api/notifications/${id}/read`, { method: 'PATCH', headers: { Origin: origin } })).status, 401);

  const othersPage = await (await get('/api/notifications', other.cookie)).json();
  assert.deepEqual({ items: othersPage.items, total: othersPage.total }, { items: [], total: 0 });
  assert.deepEqual(await (await get('/api/notifications/unread-count', other.cookie)).json(), { unreadCount: 0 });
  const foreign = await markRead(id, other.cookie);
  assert.equal(foreign.status, 404);
  assert.equal((await foreign.json()).code, 'NOTIFICATION_NOT_FOUND');

  const ownersPage = await (await get('/api/notifications', owner.cookie)).json();
  assert.equal(ownersPage.total, 1);
  assert.equal(ownersPage.items[0].readAt, null, 'a foreign PATCH must not mark the notification read');
  assert.deepEqual(await (await get('/api/notifications/unread-count', owner.cookie)).json(), { unreadCount: 1 });
});

test('GEN-05/GEN-01 exactly 10 notifications fit one page; the 11th opens page 2, and mark-read persists and lowers the unread count by one', async () => {
  const reader = await signIn('notification-boundary@example.com');
  const messages = page => page.items.map(item => item.message);
  for (let index = 0; index < 10; index += 1) {
    await append(reader.id, `boundary:${index}`, 'HotelBooking', { kind: 'BookingConfirmation', bookingReference: `HTL-B${index}` });
  }

  const ten = await (await get('/api/notifications', reader.cookie)).json();
  assert.deepEqual({ total: ten.total, length: ten.items.length }, { total: 10, length: 10 });
  const tenNext = await (await get('/api/notifications?page=2', reader.cookie)).json();
  assert.deepEqual({ page: tenNext.page, items: tenNext.items, total: tenNext.total }, { page: 2, items: [], total: 10 });

  await append(reader.id, 'boundary:10', 'HotelBooking', { kind: 'BookingConfirmation', bookingReference: 'HTL-B10' });
  const first = await (await get('/api/notifications', reader.cookie)).json();
  const second = await (await get('/api/notifications?page=2', reader.cookie)).json();
  assert.deepEqual({ total: first.total, length: first.items.length }, { total: 11, length: 10 });
  assert.equal(first.items[0].message, 'Booking HTL-B10 is confirmed.');
  assert.deepEqual({ page: second.page, pageSize: second.pageSize, total: second.total }, { page: 2, pageSize: 10, total: 11 });
  assert.deepEqual(messages(second), ['Booking HTL-B0 is confirmed.']);
  assert.ok(!messages(first).includes('Booking HTL-B0 is confirmed.'), 'the oldest notice appears on page 2 only');
  assert.deepEqual(await (await get('/api/notifications/unread-count', reader.cookie)).json(), { unreadCount: 11 });

  const oldest = second.items[0];
  const marked = await markRead(oldest.id, reader.cookie);
  assert.equal(marked.status, 200, await marked.clone().text());
  const { readAt } = await marked.json();
  assert.deepEqual(await (await get('/api/notifications/unread-count', reader.cookie)).json(), { unreadCount: 10 });
  assert.equal((await markRead(oldest.id, reader.cookie)).status, 200);
  assert.deepEqual(await (await get('/api/notifications/unread-count', reader.cookie)).json(), { unreadCount: 10 }, 'a repeated mark-read must not count twice');

  const reread = await (await get('/api/notifications?page=2', reader.cookie)).json();
  assert.deepEqual(reread.items.map(item => [item.id, item.readAt]), [[oldest.id, readAt]], 'readAt persists on a fresh list read');
  const rereadFirst = await (await get('/api/notifications', reader.cookie)).json();
  assert.ok(rereadFirst.items.every(item => item.readAt === null), 'other notifications stay unread');
});
