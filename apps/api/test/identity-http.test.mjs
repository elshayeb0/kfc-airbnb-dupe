import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { before, after, test } from 'node:test';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { AccountsService } from '../dist/modules/accounts/accounts.service.js';
import { hashPassword } from '../dist/modules/accounts/passwords.js';
import { EMAIL_WORKER_SETTINGS, EmailOutboxWorker } from '../dist/modules/shared/email-outbox.worker.js';
import { EMAIL_RECIPIENT_DIRECTORY, EMAIL_TRANSPORT } from '../dist/modules/shared/email-transport.js';
import { EmailOutboxWriter } from '../dist/modules/shared/email-outbox.writer.js';
import { openEmailPayloadRecord } from '../dist/modules/shared/email-payload-crypto.js';
import { runDatabaseTransaction } from '../dist/database/transaction.js';
import { startTestDatabase, testEnvironment } from './helpers.mjs';
import { startSmtpCapture, tokenFrom } from './smtp-capture.mjs';

// ACC-02 / ACC-07 / GEN-01-B: email verification, password recovery and the durable outbox over real HTTP, real
// transactions and a real nodemailer SMTP session against an in-process capture server (no network in CI).
let database, smtp, app, base, connection, worker, disabledApp, disabledBase, disabledConnection, adminCookie;
const ORIGIN = 'http://localhost:3000';
const PASSWORD = 'travel12345';
const profile = { name: 'Verified Stay', address: '1 Corniche', description: 'River hotel', cityId: 'CAI', countryCode: 'EG', starClass: 4, amenities: ['WiFi'] };
const policies = { checkInTime: '14:00', checkOutTime: '11:00', tiers: [{ daysBefore: 7, refundPercentage: 100 }] };

function cookies(response) { return response.headers.getSetCookie().map(value => value.split(';')[0]).join('; '); }
async function request(target, method, path, options = {}) {
  const headers = {
    ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(options.origin === false ? {} : { Origin: ORIGIN }),
    ...(options.cookie ? { Cookie: options.cookie } : {}), ...(options.key ? { 'Idempotency-Key': options.key } : {}),
  };
  const started = Date.now();
  const response = await fetch(`${target}/api${path}`, { method, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null, text, elapsed: Date.now() - started, headers: response.headers };
}
const call = (method, path, options) => request(base, method, path, options);
function assertCode(response, status, code) {
  assert.equal(response.status, status, response.text);
  assert.equal(response.body.code, code, response.text);
}
async function login(email, password = PASSWORD, target = base) {
  const response = await fetch(`${target}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN }, body: JSON.stringify({ email, password }) });
  assert.equal(response.status, 200, `login ${email}`);
  return cookies(response);
}
async function register(target = base) {
  const email = `traveller-${randomUUID()}@example.com`;
  const created = await request(target, 'POST', '/auth/register', { body: { name: 'Tia <Traveller>', email, password: PASSWORD, consent: true } });
  assert.equal(created.status, 201, created.text);
  return { id: created.body.id, email };
}
const users = () => connection.collection('users');
const outbox = () => connection.collection('emailOutbox');
const tokens = () => connection.collection('identityTokens');
const deliver = () => worker.runOnce(() => new Date(), 50);
function lastMessageTo(email) {
  const found = [...smtp.messages].reverse().find(message => message.to.some(address => address.includes(email)));
  assert.ok(found, `no captured email to ${email}`);
  return found;
}
async function verifiedTraveller() {
  const user = await register();
  await deliver();
  assert.equal((await call('GET', `/auth/verify-email?token=${tokenFrom(lastMessageTo(user.email), 'verify-email')}`)).status, 200);
  return user;
}
/** A real bookable hotel (policies, one room, March 2030 availability) for the booking-eligibility checks. */
async function bookableRoom() {
  const created = await call('POST', '/hotels', { cookie: adminCookie, key: randomUUID(), body: profile });
  assert.equal(created.status, 201, created.text);
  const email = `moderator-${randomUUID()}@example.com`;
  const now = new Date();
  await users().insertOne({ name: 'Moderator', email, emailNormalized: email, passwordHash: await hashPassword(PASSWORD), phone: null, preferredCurrency: 'USD', role: 'HotelModerator', status: 'Active', moderatorAssignment: { kind: 'Hotel', providerId: new Types.ObjectId(created.body.id) }, registrationConsent: null, mustChangePassword: false, failedLoginCount: 0, lockedUntil: null, emailVerifiedAt: null, revision: 0, eligibilityEpoch: 0, eligibilityChangedAt: now, createdAt: now, updatedAt: now });
  const moderator = await login(email);
  assert.equal((await call('PUT', `/hotels/${created.body.id}/policies`, { cookie: moderator, body: policies })).status, 200);
  const room = await call('POST', `/hotels/${created.body.id}/rooms`, { cookie: moderator, key: randomUUID(), body: { roomNumber: 'V1', type: 'Standard', bedCount: 1, maxOccupancy: 2, nightlyPriceUsdMinor: 10000 } });
  assert.equal(room.status, 201, room.text);
  assert.equal((await call('POST', `/hotels/${created.body.id}/rooms/${room.body.id}/availability`, { cookie: moderator, key: randomUUID(), body: { ranges: [{ startDate: '2030-03-01', endDate: '2030-04-01' }] } })).status, 201);
  return { hotelId: created.body.id, roomId: room.body.id };
}
async function holdRoom(cookie, stay, checkInDate) {
  const chosen = { hotelId: stay.hotelId, checkInDate, checkOutDate: `2030-03-${String(Number(checkInDate.slice(8)) + 1).padStart(2, '0')}`, rooms: [{ roomId: stay.roomId, adultCount: 1, childrenAges: [] }] };
  const preview = await call('POST', '/hotel-bookings/preview', { cookie, body: chosen });
  if (preview.status !== 200) return preview;
  return call('POST', '/hotel-bookings', { cookie, key: randomUUID(), body: { selection: chosen, expectedPreviewFingerprint: preview.body.fingerprint } });
}
async function seedReferences(target) {
  await target.collection('countries').insertOne({ _id: 'EG', name: 'Egypt', currencyCode: 'EGP' });
  await target.collection('cities').insertOne({ _id: 'CAI', name: 'Cairo', countryCode: 'EG' });
  await target.collection('airports').insertOne({ _id: 'CAI', name: 'Cairo International', cityId: 'CAI', countryCode: 'EG', timeZone: 'Africa/Cairo' });
}

before(async () => {
  database = await startTestDatabase();
  smtp = await startSmtpCapture();
  const enabled = {
    ...testEnvironment(database), BONUS_IDENTITY_ENABLED: 'true', SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtp.port), SMTP_SECURE: 'false',
    SMTP_FROM: 'no-reply@giu-airbnb.test', EMAIL_PAYLOAD_KEY: randomBytes(32).toString('base64'),
  };
  app = await createApplication(readConfig(enabled));
  await app.listen(0, '127.0.0.1'); base = await app.getUrl();
  connection = app.get(getConnectionToken());
  for (const model of Object.values(connection.models)) await model.createIndexes();
  worker = app.get(EmailOutboxWorker);
  await seedReferences(connection);
  await app.get(AccountsService).seedAdministrator('identity-admin@example.com', PASSWORD);
  adminCookie = await login('identity-admin@example.com');

  const disabledName = `giu_airbnb_test_${randomUUID().replaceAll('-', '')}`;
  disabledApp = await createApplication(readConfig(testEnvironment({ ...database, databaseName: disabledName })));
  await disabledApp.listen(0, '127.0.0.1'); disabledBase = await disabledApp.getUrl();
  disabledConnection = disabledApp.get(getConnectionToken());
  for (const model of Object.values(disabledConnection.models)) await model.createIndexes();
});
after(async () => {
  if (app) await app.close();
  if (disabledApp) await disabledApp.close();
  if (smtp) await smtp.close();
  if (database) await database.server.stop();
});

test('ACC-02: registration queues one sealed verification email; the inbox link verifies once and unlocks booking', async () => {
  const user = await register();
  const stored = await users().findOne({ _id: new Types.ObjectId(user.id) });
  assert.equal(stored.emailVerifiedAt, null);
  const queued = await outbox().find({ recipientId: new Types.ObjectId(user.id) }).toArray();
  assert.equal(queued.length, 1);
  assert.deepEqual([queued[0].template, queued[0].state, queued[0].payload.protection], ['EmailVerification', 'Pending', 'Sealed']);
  assert.ok(!JSON.stringify(queued[0]).includes('token='), 'the link is encrypted at rest');
  const token = await tokens().findOne({ userId: new Types.ObjectId(user.id) });
  assert.equal(token.expiresAt.getTime() - token.createdAt.getTime(), 24 * 60 * 60 * 1000);
  assert.match(token.digest, /^[0-9a-f]{64}$/);

  const stay = await bookableRoom();
  const cookie = await login(user.email);
  assertCode(await holdRoom(cookie, stay, '2030-03-02'), 403, 'EMAIL_NOT_VERIFIED');

  assert.deepEqual(await deliver(), { sent: 1, retried: 0, failed: 0 });
  const message = lastMessageTo(user.email);
  assert.match(message.raw, /Subject: Verify your GIU Airbnb email/);
  assert.match(message.text, /Tia &lt;Traveller&gt;/, 'names are escaped in HTML');
  const link = tokenFrom(message, 'verify-email');
  assert.notEqual(link, token.digest);
  const sent = await outbox().findOne({ _id: queued[0]._id });
  assert.deepEqual([sent.state, sent.payload, sent.attempts], ['Sent', null, 1], 'the payload is scrubbed once sent');

  const verified = await call('GET', `/auth/verify-email?token=${link}`);
  assert.equal(verified.status, 200, verified.text);
  assert.deepEqual(verified.body, { accepted: true });
  assert.ok((await users().findOne({ _id: new Types.ObjectId(user.id) })).emailVerifiedAt instanceof Date);
  assertCode(await call('GET', `/auth/verify-email?token=${link}`), 404, 'NOT_FOUND');
  const held = await holdRoom(cookie, stay, '2030-03-03');
  assert.equal(held.status, 201, held.text);
});

test('ACC-02: a resend within a minute is 429; after it, the new link supersedes the old one', async () => {
  const user = await register();
  const cookie = await login(user.email);
  await deliver();
  const first = tokenFrom(lastMessageTo(user.email), 'verify-email');
  assertCode(await call('POST', '/auth/resend-verification', { cookie, body: {} }), 429, 'RESEND_COOLDOWN');
  await tokens().updateMany({ userId: new Types.ObjectId(user.id) }, { $set: { createdAt: new Date(Date.now() - 61_000) } });
  const resent = await call('POST', '/auth/resend-verification', { cookie, body: {} });
  assert.equal(resent.status, 202, resent.text);
  assert.deepEqual(resent.body, { accepted: true });
  await deliver();
  const second = tokenFrom(lastMessageTo(user.email), 'verify-email');
  assert.notEqual(second, first);
  assertCode(await call('GET', `/auth/verify-email?token=${first}`), 404, 'NOT_FOUND');
  assert.equal((await call('GET', `/auth/verify-email?token=${second}`)).status, 200);
  assertCode(await call('POST', '/auth/resend-verification', { cookie, body: {} }), 409, 'EMAIL_ALREADY_VERIFIED');
  assertCode(await call('POST', '/auth/resend-verification', { body: {} }), 401, 'AUTH_REQUIRED');
});

test('ACC-02: an expired verification link is 404 and leaves the email unverified; concurrent redemption has one winner', async () => {
  const expired = await register();
  await deliver();
  const stale = tokenFrom(lastMessageTo(expired.email), 'verify-email');
  await tokens().updateOne({ userId: new Types.ObjectId(expired.id) }, { $set: { expiresAt: new Date(Date.now() - 1) } });
  assertCode(await call('GET', `/auth/verify-email?token=${stale}`), 404, 'NOT_FOUND');
  assert.equal((await users().findOne({ _id: new Types.ObjectId(expired.id) })).emailVerifiedAt, null);

  const raced = await register();
  await deliver();
  const token = tokenFrom(lastMessageTo(raced.email), 'verify-email');
  const results = await Promise.all(Array.from({ length: 6 }, () => call('GET', `/auth/verify-email?token=${token}`)));
  assert.deepEqual(results.map(result => result.status).sort(), [200, 404, 404, 404, 404, 404]);
  assert.equal(await tokens().countDocuments({ userId: new Types.ObjectId(raced.id), consumedAt: { $ne: null } }), 1);
});

test('ACC-02: a verification link of a deactivated account is 404 and verifies nothing', async () => {
  const user = await register();
  await deliver();
  const token = tokenFrom(lastMessageTo(user.email), 'verify-email');
  await users().updateOne({ _id: new Types.ObjectId(user.id) }, { $set: { status: 'Deactivated' } });
  assertCode(await call('GET', `/auth/verify-email?token=${token}`), 404, 'NOT_FOUND');
  assert.equal((await users().findOne({ _id: new Types.ObjectId(user.id) })).emailVerifiedAt, null);
  assert.equal(await tokens().countDocuments({ userId: new Types.ObjectId(user.id), consumedAt: null }), 1, 'the token stays unused');
});

test('ACC-02/ACC-07: tokens must look like real tokens; unknown fields are 400 and malformed tokens get the same 404', async () => {
  assertCode(await call('GET', '/auth/verify-email'), 400, 'HTTP_400');
  assertCode(await call('GET', '/auth/verify-email?token=short'), 400, 'HTTP_400');
  assertCode(await call('GET', `/auth/verify-email?token=${'a'.repeat(43)}&extra=1`), 400, 'HTTP_400');
  assertCode(await call('GET', `/auth/verify-email?token=${'a'.repeat(43)}`), 404, 'NOT_FOUND');
  assertCode(await call('POST', '/auth/forgot-password', { body: { email: 'not-an-email' } }), 400, 'HTTP_400');
  assertCode(await call('POST', '/auth/forgot-password', { body: { email: 'a@example.com', role: 'Administrator' } }), 400, 'HTTP_400');
  assertCode(await call('POST', '/auth/reset-password', { body: { token: 'a'.repeat(43), newPassword: 'short1' } }), 400, 'HTTP_400');
  assertCode(await call('POST', '/auth/reset-password', { body: { token: 'a'.repeat(43), newPassword: 'onlyletters' } }), 400, 'HTTP_400');
  assertCode(await call('POST', '/auth/reset-password', { body: { token: 'a'.repeat(43), newPassword: 'NewPass123', extra: true } }), 400, 'HTTP_400');
  assertCode(await call('POST', '/auth/reset-password', { body: { token: 'a'.repeat(43), newPassword: 'NewPass123' } }), 404, 'NOT_FOUND');
  assertCode(await call('POST', '/auth/forgot-password', { body: { email: 'a@example.com' }, origin: false }), 403, 'ORIGIN_REJECTED');
  assertCode(await call('POST', '/auth/reset-password', { body: { token: 'a'.repeat(43), newPassword: 'NewPass123' }, origin: false }), 403, 'ORIGIN_REJECTED');
});

test('ACC-07: forgot-password answers the same for known, unknown, suspended and deactivated emails, after the same minimum time', async () => {
  const known = await verifiedTraveller();
  const suspended = await register();
  await users().updateOne({ _id: new Types.ObjectId(suspended.id) }, { $set: { status: 'Suspended' } });
  const deactivated = await register();
  await users().updateOne({ _id: new Types.ObjectId(deactivated.id) }, { $set: { status: 'Deactivated' } });
  const admin = 'identity-admin@example.com';
  const before = await tokens().countDocuments({ purpose: 'PasswordReset' });
  const answers = [];
  for (const email of [known.email, `nobody-${randomUUID()}@example.com`, suspended.email, deactivated.email, admin, `  ${known.email.toUpperCase()}  `]) {
    answers.push(await call('POST', '/auth/forgot-password', { body: { email } }));
  }
  for (const answer of answers) {
    assert.equal(answer.status, 202, answer.text);
    assert.deepEqual(answer.body, { accepted: true });
    assert.ok(answer.elapsed >= 380, `answer took ${answer.elapsed} ms`);
  }
  assert.equal(new Set(answers.map(answer => answer.text)).size, 1);
  assert.equal(await tokens().countDocuments({ purpose: 'PasswordReset' }) - before, 1, 'only the active traveller gets a token, once within the minute');
  const token = await tokens().findOne({ purpose: 'PasswordReset', userId: new Types.ObjectId(known.id) });
  assert.equal(token.expiresAt.getTime() - token.createdAt.getTime(), 30 * 60 * 1000, 'exactly 30 minutes');
});

test('ACC-07: reset consumes the token once, replaces the password, clears lock counters and revokes every session', async () => {
  const user = await verifiedTraveller();
  const firstSession = await login(user.email);
  const secondSession = await login(user.email);
  await users().updateOne({ _id: new Types.ObjectId(user.id) }, { $set: { failedLoginCount: 4, lockedUntil: new Date(Date.now() - 1000), mustChangePassword: true } });
  assert.equal((await call('POST', '/auth/forgot-password', { body: { email: user.email } })).status, 202);
  await deliver();
  const message = lastMessageTo(user.email);
  assert.match(message.raw, /Subject: Reset your GIU Airbnb password/);
  const token = tokenFrom(message, 'reset-password');
  const reset = await call('POST', '/auth/reset-password', { body: { token, newPassword: 'BrandNew123' } });
  assert.equal(reset.status, 204, reset.text);
  assert.equal(reset.text, '');
  assertCode(await call('GET', '/auth/me', { cookie: firstSession }), 401, 'SESSION_EXPIRED');
  assertCode(await call('GET', '/auth/me', { cookie: secondSession }), 401, 'SESSION_EXPIRED');
  const stored = await users().findOne({ _id: new Types.ObjectId(user.id) });
  assert.deepEqual([stored.failedLoginCount, stored.lockedUntil, stored.mustChangePassword], [0, null, false]);
  assertCode(await request(base, 'POST', '/auth/login', { body: { email: user.email, password: PASSWORD } }), 401, 'INVALID_CREDENTIALS');
  assert.equal((await request(base, 'POST', '/auth/login', { body: { email: user.email, password: 'BrandNew123' } })).status, 200);
  assertCode(await call('POST', '/auth/reset-password', { body: { token, newPassword: 'Another123' } }), 404, 'NOT_FOUND');
});

test('ACC-07: a reset link expires after 30 minutes, a newer request invalidates the older link, and concurrent resets have one winner', async () => {
  const user = await verifiedTraveller();
  await call('POST', '/auth/forgot-password', { body: { email: user.email } });
  await deliver();
  const older = tokenFrom(lastMessageTo(user.email), 'reset-password');
  assert.equal((await call('POST', '/auth/forgot-password', { body: { email: user.email } })).status, 202);
  assert.equal(await tokens().countDocuments({ userId: new Types.ObjectId(user.id), purpose: 'PasswordReset' }), 1, 'a second request inside a minute sends nothing');
  await tokens().updateMany({ userId: new Types.ObjectId(user.id), purpose: 'PasswordReset' }, { $set: { createdAt: new Date(Date.now() - 61_000) } });
  await call('POST', '/auth/forgot-password', { body: { email: user.email } });
  await deliver();
  const newer = tokenFrom(lastMessageTo(user.email), 'reset-password');
  assert.notEqual(newer, older);
  assertCode(await call('POST', '/auth/reset-password', { body: { token: older, newPassword: 'Older1234' } }), 404, 'NOT_FOUND');

  await tokens().updateOne({ userId: new Types.ObjectId(user.id), purpose: 'PasswordReset', supersededAt: null }, { $set: { expiresAt: new Date(Date.now() - 1) } });
  assertCode(await call('POST', '/auth/reset-password', { body: { token: newer, newPassword: 'Expired123' } }), 404, 'NOT_FOUND');

  await tokens().updateMany({ userId: new Types.ObjectId(user.id) }, { $set: { createdAt: new Date(Date.now() - 61_000) } });
  await call('POST', '/auth/forgot-password', { body: { email: user.email } });
  await deliver();
  const raced = tokenFrom(lastMessageTo(user.email), 'reset-password');
  const results = await Promise.all(['Winner1234', 'Winner5678', 'Winner9012', 'Winner3456'].map(newPassword => call('POST', '/auth/reset-password', { body: { token: raced, newPassword } })));
  assert.deepEqual(results.map(result => result.status).sort(), [204, 404, 404, 404]);
});

test('ACC-07: a suspended account cannot reset with a link issued earlier; the token stays unused and the password unchanged', async () => {
  const user = await verifiedTraveller();
  await call('POST', '/auth/forgot-password', { body: { email: user.email } });
  await deliver();
  const token = tokenFrom(lastMessageTo(user.email), 'reset-password');
  const before = (await users().findOne({ _id: new Types.ObjectId(user.id) }, { projection: { passwordHash: 1 } })).passwordHash;
  await users().updateOne({ _id: new Types.ObjectId(user.id) }, { $set: { status: 'Suspended' } });
  assertCode(await call('POST', '/auth/reset-password', { body: { token, newPassword: 'Bypass1234' } }), 409, 'ACCOUNT_NOT_ELIGIBLE');
  assert.equal((await users().findOne({ _id: new Types.ObjectId(user.id) }, { projection: { passwordHash: 1 } })).passwordHash, before);
  assert.equal(await tokens().countDocuments({ userId: new Types.ObjectId(user.id), purpose: 'PasswordReset', consumedAt: null }), 1);
});

test('GEN-01-B: replaying a source event queues one message; transient failures retry with backoff and keep one Message-ID', async () => {
  const user = await register();
  await deliver();
  smtp.clear();
  const writer = app.get(EmailOutboxWriter);
  const key = `Notification:test:${randomUUID()}`;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await runDatabaseTransaction(connection, scope => writer.enqueue({ deliveryKey: key, recipientId: user.id, template: 'Notification', payload: openEmailPayloadRecord({ subject: 'Booking confirmed', message: 'Your booking <FLT-1> is confirmed.' }), payloadExpiresAt: null, now: new Date() }, scope));
  }
  assert.equal(await outbox().countDocuments({ deliveryKey: key }), 1);
  smtp.failNext(['451', '451']);
  const start = Date.now();
  assert.deepEqual(await worker.runOnce(() => new Date(start), 50), { sent: 0, retried: 1, failed: 0 });
  let row = await outbox().findOne({ deliveryKey: key });
  assert.deepEqual([row.state, row.attempts, row.lastErrorCode, row.leaseOwner], ['Pending', 1, 'SMTP_451', null]);
  assert.equal(row.nextAttemptAt.getTime() - start, 30_000);
  assert.deepEqual(await worker.runOnce(() => new Date(start + 1_000), 50), { sent: 0, retried: 0, failed: 0 }, 'not due before the backoff');
  assert.deepEqual(await worker.runOnce(() => new Date(start + 30_000), 50), { sent: 0, retried: 1, failed: 0 });
  row = await outbox().findOne({ deliveryKey: key });
  assert.equal(row.nextAttemptAt.getTime() - (start + 30_000), 120_000);
  assert.deepEqual(await worker.runOnce(() => new Date(start + 150_000), 50), { sent: 1, retried: 0, failed: 0 });
  row = await outbox().findOne({ deliveryKey: key });
  assert.deepEqual([row.state, row.attempts, row.payload], ['Sent', 3, null]);
  assert.equal(smtp.messages.length, 1);
  assert.ok(smtp.messages[0].raw.replace(/\r\n[ \t]+/g, ' ').includes(`Message-ID: ${row.messageId}`), 'the stored Message-ID is the one sent (headers unfolded)');
  assert.match(smtp.messages[0].text, /&lt;FLT-1&gt;/);
});

test('GEN-01-B: a slow batch refreshes leases, expiry checks and outcome timestamps for each email', async () => {
  const user = await register();
  await deliver();
  smtp.clear();
  const start = Date.now();
  let current = start;
  const writer = app.get(EmailOutboxWriter);
  const keys = ['slow-first', 'slow-second', 'expires-during-batch'].map(name => `${name}:${randomUUID()}`);
  for (const [index, deliveryKey] of keys.entries()) {
    await runDatabaseTransaction(connection, scope => writer.enqueue({
      deliveryKey, recipientId: user.id, template: 'Notification',
      payload: openEmailPayloadRecord({ subject: 'Batch delivery', message: deliveryKey }),
      payloadExpiresAt: index === 2 ? new Date(start + 30_000) : null, now: new Date(start),
    }, scope));
  }
  const claimedLeases = [];
  const transport = app.get(EMAIL_TRANSPORT);
  const slowTransport = {
    async send(email) {
      const row = await outbox().findOne({ messageId: email.messageId });
      claimedLeases.push(row.leaseUntil.getTime());
      const response = await transport.send(email);
      current = start + 61_000;
      return response;
    },
  };
  const slowWorker = new EmailOutboxWorker(connection.model('EmailOutbox'), slowTransport, app.get(EMAIL_RECIPIENT_DIRECTORY), app.get(EMAIL_WORKER_SETTINGS));
  assert.deepEqual(await slowWorker.runOnce(() => new Date(current), 3), { sent: 2, retried: 0, failed: 1 });
  assert.deepEqual(claimedLeases, [start + 60_000, current + 60_000], 'the second message receives a full live lease');
  const first = await outbox().findOne({ deliveryKey: keys[0] });
  assert.equal(first.sentAt.getTime(), current, 'completion records the actual send time');
  const expired = await outbox().findOne({ deliveryKey: keys[2] });
  assert.deepEqual([expired.state, expired.lastErrorCode, expired.payload], ['Failed', 'PAYLOAD_EXPIRED', null]);
  assert.equal(smtp.messages.length, 2, 'a link that expires during the earlier sends is not delivered');
});

test('GEN-01-B: permanent failures and the last attempt fail with a sanitized code; stale links are scrubbed without sending', async () => {
  const user = await register();
  await deliver();
  smtp.clear();
  const writer = app.get(EmailOutboxWriter);
  const enqueue = (key, payloadExpiresAt) => runDatabaseTransaction(connection, scope => writer.enqueue({ deliveryKey: key, recipientId: user.id, template: 'Notification', payload: openEmailPayloadRecord({ subject: 'S', message: 'M' }), payloadExpiresAt, now: new Date('2026-01-01T00:00:00Z') }, scope));
  await enqueue('perm-1', null);
  smtp.failNext(['550']);
  assert.deepEqual(await worker.runOnce(() => new Date(), 50), { sent: 0, retried: 0, failed: 1 });
  const permanent = await outbox().findOne({ deliveryKey: 'perm-1' });
  assert.deepEqual([permanent.state, permanent.lastErrorCode, permanent.payload], ['Failed', 'SMTP_550', null]);

  await enqueue('last-1', null);
  await outbox().updateOne({ deliveryKey: 'last-1' }, { $set: { attempts: 4 } });
  smtp.failNext(['451']);
  assert.deepEqual(await worker.runOnce(() => new Date(), 50), { sent: 0, retried: 0, failed: 1 });
  assert.deepEqual([(await outbox().findOne({ deliveryKey: 'last-1' })).state, (await outbox().findOne({ deliveryKey: 'last-1' })).attempts], ['Failed', 5]);

  await enqueue('stale-1', new Date(Date.now() - 1));
  assert.deepEqual(await worker.runOnce(() => new Date(), 50), { sent: 0, retried: 0, failed: 1 });
  const stale = await outbox().findOne({ deliveryKey: 'stale-1' });
  assert.deepEqual([stale.state, stale.lastErrorCode, stale.payload], ['Failed', 'PAYLOAD_EXPIRED', null]);
  assert.equal(smtp.messages.length, 0);
  for (const row of [permanent, stale]) assert.ok(!/@|pass|user/i.test(row.lastErrorCode), 'no addresses or credentials in error codes');
});

test('GEN-01-B: a row leased by a crashed worker is recovered after the lease expires; a live lease is respected', async () => {
  const user = await register();
  await deliver();
  smtp.clear();
  const writer = app.get(EmailOutboxWriter);
  await runDatabaseTransaction(connection, scope => writer.enqueue({ deliveryKey: 'crash-1', recipientId: user.id, template: 'Notification', payload: openEmailPayloadRecord({ subject: 'S', message: 'Recovered' }), payloadExpiresAt: null, now: new Date() }, scope));
  const now = Date.now();
  await outbox().updateOne({ deliveryKey: 'crash-1' }, { $set: { leaseOwner: 'worker-crashed', leaseUntil: new Date(now + 60_000), attempts: 1 } });
  assert.deepEqual(await worker.runOnce(() => new Date(now), 50), { sent: 0, retried: 0, failed: 0 }, 'a live lease is not stolen');
  assert.deepEqual(await worker.runOnce(() => new Date(now + 61_000), 50), { sent: 1, retried: 0, failed: 0 });
  const row = await outbox().findOne({ deliveryKey: 'crash-1' });
  assert.deepEqual([row.state, row.attempts, row.leaseOwner], ['Sent', 2, null]);
  assert.equal(smtp.messages.length, 1);
});

test('GEN-01-B: a deactivated recipient is not emailed; a tampered sealed payload fails closed', async () => {
  await deliver();
  const gone = await register();
  await users().updateOne({ _id: new Types.ObjectId(gone.id) }, { $set: { status: 'Deactivated' } });
  smtp.clear();
  assert.equal((await worker.runOnce(() => new Date(), 50)).failed, 1);
  assert.equal((await outbox().findOne({ recipientId: new Types.ObjectId(gone.id) })).lastErrorCode, 'RECIPIENT_UNAVAILABLE');
  const tampered = await register();
  await outbox().updateOne({ recipientId: new Types.ObjectId(tampered.id) }, { $set: { 'payload.data': Buffer.from('forged').toString('base64') } });
  assert.equal((await worker.runOnce(() => new Date(), 50)).failed, 1);
  assert.equal((await outbox().findOne({ recipientId: new Types.ObjectId(tampered.id) })).lastErrorCode, 'PAYLOAD_INTEGRITY');
  assert.equal(smtp.messages.length, 0);
});

test('ACC-02: verification is enforced by the transactional guard too, not only by the read', async () => {
  const user = await register();
  const accounts = app.get(AccountsService);
  const eligibility = await accounts.readBookingEligibility(user.id);
  assert.equal(eligibility.emailVerified, false);
  await assert.rejects(runDatabaseTransaction(connection, scope => accounts.guardNewBookingEligibility(user.id, eligibility.eligibilityEpoch, scope)), error => error.getResponse().code === 'BOOKING_ACCOUNT_INELIGIBLE');
  const existingHold = await runDatabaseTransaction(connection, scope => accounts.guardBookingEligibility(user.id, eligibility.eligibilityEpoch, scope));
  assert.equal(existingHold.accountId, user.id, 'confirming an existing hold keeps the previous guard');
  await deliver();
  await call('GET', `/auth/verify-email?token=${tokenFrom(lastMessageTo(user.email), 'verify-email')}`);
  const guarded = await runDatabaseTransaction(connection, scope => accounts.guardNewBookingEligibility(user.id, eligibility.eligibilityEpoch, scope));
  assert.equal(guarded.emailVerified, true);
});

test('ACC-02/ACC-07: disabled mode keeps registration, login and booking unchanged, queues no email and hides the identity routes', async () => {
  const user = await register(disabledBase);
  assert.equal(await disabledConnection.collection('emailOutbox').countDocuments({}), 0);
  assert.equal(await disabledConnection.collection('identityTokens').countDocuments({}), 0);
  const cookie = await login(user.email, PASSWORD, disabledBase);
  assert.ok(cookie.includes('__Host-travel_access'));
  const eligibility = await disabledApp.get(AccountsService).readBookingEligibility(user.id);
  assert.equal(eligibility.emailVerified, true, 'no verification is required while the bonus is disabled');
  for (const response of [
    await request(disabledBase, 'GET', `/auth/verify-email?token=${'a'.repeat(43)}`),
    await request(disabledBase, 'POST', '/auth/forgot-password', { body: { email: user.email } }),
    await request(disabledBase, 'POST', '/auth/reset-password', { body: { token: 'a'.repeat(43), newPassword: 'NewPass123' } }),
    await request(disabledBase, 'POST', '/auth/resend-verification', { cookie, body: {} }),
  ]) assertCode(response, 404, 'NOT_FOUND');
  assert.deepEqual(await disabledApp.get(EmailOutboxWorker).runOnce(() => new Date(), 10), { sent: 0, retried: 0, failed: 0 });
});

test('ACC-02/ACC-07/GEN-01-B: configuration requires complete SMTP settings and a 32-byte key only when enabled', () => {
  const base = testEnvironment(database);
  const enabled = { ...base, BONUS_IDENTITY_ENABLED: 'true', SMTP_HOST: 'smtp.example.com', SMTP_PORT: '587', SMTP_FROM: 'no-reply@example.com', EMAIL_PAYLOAD_KEY: randomBytes(32).toString('base64') };
  assert.equal(readConfig(base).identity.enabled, false);
  assert.equal(readConfig({ ...base, SMTP_HOST: '' }).identity.smtp, null, 'SMTP values are ignored when disabled');
  const config = readConfig(enabled);
  assert.deepEqual([config.identity.enabled, config.identity.smtp.port, config.identity.smtp.secure, config.identity.smtp.user, config.identity.payloadKey.length], [true, 587, false, null, 32]);
  assert.throws(() => readConfig({ ...base, BONUS_IDENTITY_ENABLED: 'yes' }), /BONUS_IDENTITY_ENABLED/);
  for (const key of ['SMTP_HOST', 'SMTP_PORT', 'SMTP_FROM', 'EMAIL_PAYLOAD_KEY']) assert.throws(() => readConfig({ ...enabled, [key]: '' }), new RegExp(key));
  assert.throws(() => readConfig({ ...enabled, EMAIL_PAYLOAD_KEY: randomBytes(16).toString('base64') }), /EMAIL_PAYLOAD_KEY/);
  assert.throws(() => readConfig({ ...enabled, SMTP_USER: 'only-user' }), /SMTP_USER and SMTP_PASS/);
  assert.throws(() => readConfig({ ...enabled, SMTP_PORT: '70000' }), /SMTP_PORT/);
  assert.throws(() => readConfig({ ...enabled, SMTP_FROM: 'Name <a@b.c>' }), /SMTP_FROM/);
  assert.throws(() => readConfig({ ...enabled, DATABASE_ENABLED: 'false' }), /BONUS_IDENTITY_ENABLED requires/);
  const withAuth = readConfig({ ...enabled, SMTP_USER: 'user@example.com', SMTP_PASS: 'secret-value' });
  assert.equal(withAuth.identity.smtp.user, 'user@example.com');
});
