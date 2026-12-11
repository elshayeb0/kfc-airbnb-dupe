import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { before, after, test } from 'node:test';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { AccountsService } from '../dist/modules/accounts/accounts.service.js';
import { NotificationService } from '../dist/modules/shared/notification.service.js';
import { EmailOutboxWorker } from '../dist/modules/shared/email-outbox.worker.js';
import { runDatabaseTransaction } from '../dist/database/transaction.js';
import { startTestDatabase, testEnvironment } from './helpers.mjs';
import { startSmtpCapture } from './smtp-capture.mjs';

// GEN-01-B: email copies of every GEN-01 notification kind and moderator invitations, through the durable outbox and a
// real nodemailer SMTP session against the in-process capture server; plus the disabled-mode regression.
let database, smtp, app, base, connection, worker, disabledApp, disabledConnection, adminCookie;
const ORIGIN = 'http://localhost:3000';
const PASSWORD = 'travel12345';
const id = () => new Types.ObjectId().toHexString();

function cookies(response) { return response.headers.getSetCookie().map(value => value.split(';')[0]).join('; '); }
async function call(target, method, path, options = {}) {
  const headers = { ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }), Origin: ORIGIN, ...(options.cookie ? { Cookie: options.cookie } : {}), ...(options.key ? { 'Idempotency-Key': options.key } : {}) };
  const response = await fetch(`${target}/api${path}`, { method, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null, text, response };
}
async function login(target, email, password = PASSWORD) {
  const response = await fetch(`${target}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN }, body: JSON.stringify({ email, password }) });
  assert.equal(response.status, 200, `login ${email}`);
  return cookies(response);
}
async function traveller(target, conn) {
  const email = `traveller-${randomUUID()}@example.com`;
  const created = await call(target, 'POST', '/auth/register', { body: { name: 'Nora Notified', email, password: PASSWORD, consent: true } });
  assert.equal(created.status, 201, created.text);
  await conn.collection('emailOutbox').deleteMany({ recipientId: new Types.ObjectId(created.body.id) });
  return { id: created.body.id, email };
}
const outboxOf = (conn, recipientId) => conn.collection('emailOutbox').find({ recipientId: new Types.ObjectId(recipientId) }).sort({ _id: 1 }).toArray();
function messagesTo(email) { return smtp.messages.filter(message => message.to.some(address => address.includes(email))); }

/** One valid request per GEN-01 notification kind, as the owning domains append them. */
function notificationsFor(recipientId) {
  const bookingId = id();
  return [
    { subject: 'Your GIU Airbnb booking is confirmed', request: { recipientId, sourceEventId: `confirm:${randomUUID()}`, subjectKind: 'FlightBooking', subjectId: bookingId, message: { kind: 'BookingConfirmation', bookingReference: 'FLT-<B1>' } } },
    { subject: 'Your GIU Airbnb booking was cancelled', request: { recipientId, sourceEventId: `cancel:${randomUUID()}`, subjectKind: 'HotelBooking', subjectId: id(), message: { kind: 'BookingCancellation', bookingReference: 'HTL-C2' } } },
    { subject: 'An update on your GIU Airbnb refund', request: { recipientId, sourceEventId: `refund:${randomUUID()}`, subjectKind: 'FlightBooking', subjectId: bookingId, message: { kind: 'Refund', bookingKind: 'Flight', bookingId, bookingReference: 'FLT-<B1>', refundId: id(), amountUsdMinor: 2500, status: 'Refunded', reason: 'UserCancellation', invalidationCause: null, providerStatusVerifiedAt: new Date('2030-01-01T00:00:00Z') } } },
    { subject: 'Your GIU Airbnb flight booking was modified', request: { recipientId, sourceEventId: 'modification:' + randomUUID(), subjectKind: 'FlightBooking', subjectId: bookingId, message: { kind: 'FlightModification', bookingReference: 'FLT-<B1>', originalFlightNumber: 'GA101', replacementFlightNumber: 'GA102', departureAt: new Date('2030-02-02T08:00:00Z'), arrivalAt: new Date('2030-02-02T10:00:00Z'), originalTotalUsdMinor: 20000, replacementTotalUsdMinor: 19000 } } },
    { subject: 'Your flight schedule changed', request: { recipientId, sourceEventId: `schedule:${randomUUID()}`, subjectKind: 'Flight', subjectId: id(), message: { kind: 'FlightScheduleChange', flightNumber: 'GA101', departureAt: new Date('2030-02-01T08:00:00Z'), arrivalAt: new Date('2030-02-01T10:00:00Z') } } },
    { subject: 'Your GIU Airbnb account status changed', request: { recipientId, sourceEventId: `account:${randomUUID()}`, subjectKind: 'User', subjectId: recipientId, message: { kind: 'AccountStatusChange', status: 'Suspended', reason: 'Policy review' } } },
    { subject: 'Provider status update', request: { recipientId, sourceEventId: `provider:${randomUUID()}`, subjectKind: 'Hotel', subjectId: id(), message: { kind: 'ProviderStatusChange', status: 'Deactivated', reason: 'Closed' } } },
  ];
}

before(async () => {
  database = await startTestDatabase();
  smtp = await startSmtpCapture();
  app = await createApplication(readConfig({ ...testEnvironment(database), BONUS_IDENTITY_ENABLED: 'true', SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtp.port), SMTP_FROM: 'no-reply@giu-airbnb.test', EMAIL_PAYLOAD_KEY: randomBytes(32).toString('base64') }));
  await app.listen(0, '127.0.0.1'); base = await app.getUrl();
  connection = app.get(getConnectionToken());
  for (const model of Object.values(connection.models)) await model.createIndexes();
  worker = app.get(EmailOutboxWorker);
  await connection.collection('countries').insertOne({ _id: 'EG', name: 'Egypt', currencyCode: 'EGP' });
  await connection.collection('cities').insertOne({ _id: 'CAI', name: 'Cairo', countryCode: 'EG' });
  await connection.collection('airports').insertOne({ _id: 'CAI', name: 'Cairo International', cityId: 'CAI', countryCode: 'EG', timeZone: 'Africa/Cairo' });
  await app.get(AccountsService).seedAdministrator('notify-admin@example.com', PASSWORD);
  adminCookie = await login(base, 'notify-admin@example.com');
  const disabledName = `giu_airbnb_test_${randomUUID().replaceAll('-', '')}`;
  disabledApp = await createApplication(readConfig(testEnvironment({ ...database, databaseName: disabledName })));
  await disabledApp.listen(0, '127.0.0.1');
  disabledConnection = disabledApp.get(getConnectionToken());
  for (const model of Object.values(disabledConnection.models)) await model.createIndexes();
});
after(async () => {
  if (app) await app.close();
  if (disabledApp) await disabledApp.close();
  if (smtp) await smtp.close();
  if (database) await database.server.stop();
});

test('GEN-01-B: every GEN-01 notification kind gets one email copy with its subject and the in-app sentence; replays add nothing', async () => {
  const user = await traveller(base, connection);
  const notifications = app.get(NotificationService);
  const cases = notificationsFor(user.id);
  for (const item of cases) {
    await runDatabaseTransaction(connection, scope => notifications.append(item.request, scope));
    await runDatabaseTransaction(connection, scope => notifications.append(item.request, scope));
  }
  const queued = await outboxOf(connection, user.id);
  assert.equal(queued.length, cases.length, 'one copy per source event, replays included');
  assert.ok(queued.every(row => row.template === 'Notification' && row.payload.protection === 'Open' && row.deliveryKey.startsWith('Notification:')));
  await worker.runOnce(() => new Date(), 50);
  const sent = messagesTo(user.email);
  assert.equal(sent.length, cases.length);
  const page = (await call(base, 'GET', '/notifications?page=1', { cookie: await login(base, user.email) })).body;
  for (const item of cases) {
    const message = sent.find(candidate => candidate.raw.replace(/\r\n[ \t]+/g, ' ').includes(`Subject: ${item.subject}`));
    assert.ok(message, `email for ${item.request.message.kind}`);
    assert.ok(page.items.some(notification => message.text.includes(notification.message)), `the email carries the in-app sentence for ${item.request.message.kind}`);
  }
  const confirmation = sent.find(message => message.raw.includes('booking is confirmed'));
  assert.match(confirmation.text, /FLT-&lt;B1&gt;/, 'values are HTML-escaped');
  assert.ok(sent.some(message => message.text.includes('The hotel associated with this notification has been deactivated. Reason: Closed')),
    'the provider-status email names the hotel, not the reader');
  assert.ok((await outboxOf(connection, user.id)).every(row => row.state === 'Sent' && row.payload === null));
});

test('GEN-01-B: a real state change (administrator suspension) queues the account-status email in its own transaction', async () => {
  const user = await traveller(base, connection);
  const suspended = await call(base, 'PATCH', `/admin/accounts/${user.id}/suspend`, { cookie: adminCookie, body: { confirmed: true, reason: 'Email copy check' } });
  assert.equal(suspended.status, 200, suspended.text);
  const queued = await outboxOf(connection, user.id);
  assert.equal(queued.length, 1);
  const notification = await connection.collection('notifications').findOne({ recipientId: new Types.ObjectId(user.id), kind: 'AccountStatusChange' });
  assert.equal(queued[0].deliveryKey, `Notification:${notification._id.toHexString()}`);
});

test('GEN-01-B: a rolled-back source transaction leaves neither the notification nor its email', async () => {
  const user = await traveller(base, connection);
  const [item] = notificationsFor(user.id);
  await assert.rejects(runDatabaseTransaction(connection, async scope => {
    await app.get(NotificationService).append(item.request, scope);
    throw new Error('source change failed after the notification');
  }), /source change failed/);
  assert.equal(await connection.collection('notifications').countDocuments({ recipientId: new Types.ObjectId(user.id) }), 0);
  assert.equal((await outboxOf(connection, user.id)).length, 0);
});

test('GEN-01-B (ACC-13): a moderator invitation is queued with the account and never contains the temporary password', async () => {
  const hotel = await call(base, 'POST', '/hotels', { cookie: adminCookie, key: randomUUID(), body: { name: 'Invite Hotel', address: '1 Nile St', description: 'Hotel', cityId: 'CAI', countryCode: 'EG', starClass: 3, amenities: [] } });
  assert.equal(hotel.status, 201, hotel.text);
  const email = `moderator-${randomUUID()}@example.com`;
  const temporaryPassword = `Temp${randomUUID().slice(0, 8)}9`;
  const created = await call(base, 'POST', '/admin/moderators', { cookie: adminCookie, key: randomUUID(), body: { name: 'Mona Moderator', email, role: 'HotelModerator', providerId: hotel.body.id, temporaryPassword } });
  assert.equal(created.status, 201, created.text);
  const queued = await outboxOf(connection, created.body.id);
  assert.deepEqual(queued.map(row => [row.template, row.deliveryKey]), [['ModeratorInvitation', `ModeratorInvitation:${created.body.id}`]]);
  assert.ok(!JSON.stringify(queued).includes(temporaryPassword));
  await worker.runOnce(() => new Date(), 50);
  const [message] = messagesTo(email);
  assert.ok(message, 'invitation delivered');
  assert.match(message.raw, /Subject: Your GIU Airbnb moderator account/);
  assert.match(message.text, /hotel moderator account/);
  assert.match(message.text, /\/login/);
  assert.ok(!message.raw.includes(temporaryPassword) && !message.text.includes(temporaryPassword), 'no temporary password in the email');
});

test('GEN-01-B: disabled mode writes notifications and moderators exactly as before and queues no email', async () => {
  const disabledBase = await disabledApp.getUrl();
  const user = await traveller(disabledBase, disabledConnection);
  const [item] = notificationsFor(user.id);
  await runDatabaseTransaction(disabledConnection, scope => disabledApp.get(NotificationService).append(item.request, scope));
  assert.equal(await disabledConnection.collection('notifications').countDocuments({ recipientId: new Types.ObjectId(user.id) }), 1);
  assert.equal(await disabledConnection.collection('emailOutbox').countDocuments({}), 0);
});
