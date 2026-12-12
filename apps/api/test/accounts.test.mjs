import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { getConnectionToken } from '@nestjs/mongoose';
import { createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { startTestDatabase, testEnvironment } from './helpers.mjs';
let database, app, base, connection;
const headers = { 'Content-Type': 'application/json', Origin: 'http://localhost:3000' };
function cookies(response) { return response.headers.getSetCookie().map(value => value.split(';')[0]).join('; '); }
async function post(path, body, cookie) { return fetch(`${base}/api/auth/${path}`, { method: 'POST', headers: { ...headers, ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) }); }
before(async () => {
  database = await startTestDatabase();
  app = await createApplication(readConfig(testEnvironment(database)));
  await app.listen(0, '127.0.0.1'); base = await app.getUrl();
  connection = app.get(getConnectionToken());
  for (const model of Object.values(connection.models)) await model.createIndexes();
});
after(async () => { if (app) await app.close(); if (database) await database.server.stop(); });
test('ACC-01/04/19 rejects privileged inputs, registers uniquely and creates safe cookie sessions', async () => {
  const user = { name: 'Traveller', email: 'traveller@example.com', password: 'travel12345', consent: true };
  assert.equal((await post('register', { ...user, role: 'Administrator' }, '')).status, 400);
  assert.equal((await post('register', { ...user, consent: false }, '')).status, 400);
  const registered = await post('register', user, ''); assert.equal(registered.status, 201);
  const actor = await registered.json(); assert.equal(actor.preferredCurrency, 'EGP'); assert.equal(actor.role, 'RegisteredUser'); assert.equal(actor.passwordHash, undefined);
  assert.equal((await post('register', { ...user, email: 'TRAVELLER@example.com' }, '')).status, 409);
  const login = await post('login', { email: user.email, password: user.password }, ''); assert.equal(login.status, 200);
  assert.ok(login.headers.getSetCookie().every(value => value.includes('HttpOnly') && value.includes('Secure') && value.includes('SameSite=Strict')));
  // Retain both credentials beyond the latest possible sliding deadline under a five-minute access JWT.
  assert.ok(login.headers.getSetCookie().every(value => value.includes('Max-Age=3600')));
  const persistedSession = await connection.collection('authSessions').findOne({ userId: new (await import('mongoose')).Types.ObjectId(actor.id) });
  assert.ok(persistedSession.expiresAt.getTime() - Date.now() <= 30 * 60 * 1000);
  const session = cookies(login);
  const me = await fetch(`${base}/api/auth/me`, { headers: { Cookie: session } }); assert.equal(me.status, 200);
  assert.equal((await me.json()).email, undefined);
  assert.equal((await fetch(`${base}/api/admin/foundation`, { headers: { Cookie: session } })).status, 403);
  const rotated = await Promise.all([post('refresh', {}, session), post('refresh', {}, session)]);
  assert.deepEqual(rotated.map(r => r.status).sort(), [200, 401]);
  const next = rotated.find(r => r.status === 200); const fresh = cookies(next);
  assert.equal((await post('refresh', {}, session)).status, 401);
  assert.equal((await post('logout', {}, fresh)).status, 204);
  assert.equal((await fetch(`${base}/api/auth/me`, { headers: { Cookie: fresh } })).status, 401);
});
test('GEN-07 account audit participates in the caller transaction', async () => {
  const { AccountAuditWriter } = await import('../dist/modules/shared/account-audit.writer.js');
  const { runDatabaseTransaction } = await import('../dist/database/transaction.js');
  const { Types } = await import('mongoose');
  const writer = app.get(AccountAuditWriter);
  const actorId = new Types.ObjectId().toString(); const targetId = new Types.ObjectId().toString();
  const entry = { actorId, targetId, action: 'TemporaryPasswordIssued', correlationId: 'audit-test', occurredAt: new Date() };
  await assert.rejects(runDatabaseTransaction(connection, async scope => { await writer.append(entry, scope); throw new Error('abort'); }), /abort/);
  assert.equal(await connection.collection('auditRecords').countDocuments({ correlationId: 'audit-test' }), 0);
  await runDatabaseTransaction(connection, scope => writer.append(entry, scope));
  const stored = await connection.collection('auditRecords').findOne({ correlationId: 'audit-test' });
  assert.equal(stored.action, 'TemporaryPasswordIssued'); assert.equal(stored.targetId.toString(), targetId);
  assert.equal(JSON.stringify(stored).includes('passwordHash'), false);
});

test('GEN-07 shared AuditService commits and rolls back with the caller transaction', async () => {
  const { AuditService } = await import('../dist/modules/shared/audit.service.js');
  const { runDatabaseTransaction } = await import('../dist/database/transaction.js');
  const { Types } = await import('mongoose');

  const audit = app.get(AuditService);
  const actorId = new Types.ObjectId().toString();
  const targetId = new Types.ObjectId().toString();

  const rollbackCorrelationId = 'audit-service-rollback-test';

  await assert.rejects(
    runDatabaseTransaction(connection, async scope => {
      await audit.append({
        actorId,
        action: 'AccountSuspended',
        targetKind: 'User',
        targetId,
        occurredAt: new Date(),
        correlationId: rollbackCorrelationId,
        reason: 'Rollback verification',
      }, scope);

      throw new Error('abort audit transaction');
    }),
    /abort audit transaction/,
  );

  assert.equal(
    await connection.collection('auditRecords').countDocuments({
      correlationId: rollbackCorrelationId,
    }),
    0,
  );

  const commitCorrelationId = 'audit-service-commit-test';

  const committedId = await runDatabaseTransaction(connection, scope =>
    audit.append({
      actorId,
      action: 'AccountSuspended',
      targetKind: 'User',
      targetId,
      occurredAt: new Date(),
      correlationId: commitCorrelationId,
      reason: 'Commit verification',
    }, scope),
  );

  const stored = await connection.collection('auditRecords').findOne({
    correlationId: commitCorrelationId,
  });

  assert.ok(stored);
  assert.equal(stored._id.toString(), committedId);
  assert.equal(stored.action, 'AccountSuspended');
  assert.equal(stored.context.reason, 'Commit verification');
});

test('ACC-07a administrator reset revokes sessions, audits once and replays the same key', async () => {
  const { setupCollections } = await import('../dist/setup/model-registry.js');
  await setupCollections(connection);
  const { AccountsService } = await import('../dist/modules/accounts/accounts.service.js');
  await app.get(AccountsService).seedAdministrator('reset-admin@example.com', 'AdminPassword123');
  const user = { name: 'Reset user', email: 'reset-user@example.com', password: 'travel12345', consent: true };
  const actor = await (await post('register', user, '')).json();
  const old = cookies(await post('login', { email: user.email, password: user.password }, ''));
  const oldSecond = cookies(await post('login', { email: user.email, password: user.password }, ''));
  const admin = cookies(await post('login', { email: 'reset-admin@example.com', password: 'AdminPassword123' }, ''));
  const reset = (cookie, password) => fetch(`${base}/api/admin/users/${actor.id}/reset-password`, { method: 'POST', headers: { ...headers, Cookie: cookie, 'Idempotency-Key': 'reset-key-1' }, body: JSON.stringify({ temporaryPassword: password }) });
  assert.equal((await reset(old, 'temporary123')).status, 403);
  const firstResets = await Promise.all([reset(admin, 'temporary123'), reset(admin, 'temporary123')]);
  assert.deepEqual(firstResets.map(response => response.status), [200, 200]);
  assert.equal((await fetch(`${base}/api/auth/me`, { headers: { Cookie: old } })).status, 401);
  assert.equal((await post('refresh', {}, oldSecond)).status, 401);
  const temporary = cookies(await post('login', { email: user.email, password: 'temporary123' }, ''));
  assert.equal((await fetch(`${base}/api/admin/foundation`, { headers: { Cookie: temporary } })).status, 403);
  assert.equal((await fetch(`${base}/api/users/me`, { headers: { Cookie: temporary } })).status, 403);
  assert.equal((await reset(admin, 'temporary123')).status, 200);
  assert.equal((await fetch(`${base}/api/auth/me`, { headers: { Cookie: temporary } })).status, 200);
  assert.equal((await reset(admin, 'different123')).status, 409);
  assert.equal(await connection.collection('auditRecords').countDocuments({ targetId: new (await import('mongoose')).Types.ObjectId(actor.id), action: 'TemporaryPasswordIssued' }), 1);
  const request = await connection.collection('accountRequestKeys').findOne({ requestKey: 'reset-key-1' });
  assert.equal(JSON.stringify(request).includes('temporary123'), false);
  assert.match(request.passwordVerifier, /^scrypt-v1\$/);
  const { createHmac } = await import('node:crypto');
  const oldFastFingerprint = createHmac('sha256', testEnvironment(database).AUTH_SECRET).update(JSON.stringify(['ResetPassword', actor.id, 'temporary123'])).digest('hex');
  assert.equal(JSON.stringify(request).includes(oldFastFingerprint), false);
  const racing = await Promise.all([reset(admin, 'temporary123'), reset(admin, 'temporary123')]);
  assert.deepEqual(racing.map(response => response.status), [200, 200]);
  assert.equal(await connection.collection('auditRecords').countDocuments({ targetId: new (await import('mongoose')).Types.ObjectId(actor.id), action: 'TemporaryPasswordIssued' }), 1);
});
test('ACC-07a rolls back password, sessions and audit when audit validation fails', async () => {
  const { AccountsService } = await import('../dist/modules/accounts/accounts.service.js');
  const service = app.get(AccountsService);

  await service.seedAdministrator('rollback-admin@example.com', 'AdminPassword123');

  const user = {
    name: 'Rollback user',
    email: 'rollback-user@example.com',
    password: 'original123',
    consent: true,
  };

  const actor = await (await post('register', user, '')).json();
  const existingSession = cookies(
    await post('login', { email: user.email, password: user.password }, ''),
  );

  const admin = await connection.collection('users').findOne({
    emailNormalized: 'rollback-admin@example.com',
  });

  const targetObjectId = new (await import('mongoose')).Types.ObjectId(actor.id);

  await assert.rejects(
    service.resetPassword(
      admin._id.toString(),
      actor.id,
      { temporaryPassword: 'replacement123' },
      'rollback-reset-key',
      '',
    ),
    /Invalid account audit/,
  );

  // The password update must have rolled back.
  assert.equal(
    (await post('login', { email: user.email, password: 'original123' }, '')).status,
    200,
  );
  assert.equal(
    (await post('login', { email: user.email, password: 'replacement123' }, '')).status,
    401,
  );

  // The existing session must not have been revoked.
  assert.equal(
    (await fetch(`${base}/api/auth/me`, {
      headers: { Cookie: existingSession },
    })).status,
    200,
  );

  // Neither the audit entry nor the idempotency record may survive.
  assert.equal(
    await connection.collection('auditRecords').countDocuments({
      targetId: targetObjectId,
      action: 'TemporaryPasswordIssued',
    }),
    0,
  );

  assert.equal(
    await connection.collection('accountRequestKeys').countDocuments({
      actorId: admin._id,
      requestKey: 'rollback-reset-key',
    }),
    0,
  );
});
test('ACC-13 creates a moderator only for a matching provider and records audit once', async () => {
  const { setupCollections } = await import('../dist/setup/model-registry.js');
  await setupCollections(connection);
  const { AccountsService } = await import('../dist/modules/accounts/accounts.service.js');
  await app.get(AccountsService).seedAdministrator('moderator-admin@example.com', 'AdminPassword123');
  const admin = cookies(await post('login', { email: 'moderator-admin@example.com', password: 'AdminPassword123' }, ''));
  const now = new Date();
  const airline = await connection.model('Airline').create({ eligibilityEpoch: 0, eligibilityChangedAt: now, name: 'Moderator airline', code: 'MOD', status: 'Active', extraBaggagePolicy: null, cancellationPolicy: null, revision: 0 });
  const data = { name: 'Airline moderator', email: 'moderator@example.com', role: 'AirlineModerator', providerId: airline._id.toString(), temporaryPassword: 'temporary123' };
  const create = body => fetch(`${base}/api/admin/moderators`, { method: 'POST', headers: { ...headers, Cookie: admin, 'Idempotency-Key': 'moderator-key-1' }, body: JSON.stringify(body) });
  assert.equal((await create({ ...data, role: 'HotelModerator' })).status, 404);
  const created = await create(data); assert.equal(created.status, 201);
  const profile = await created.json(); assert.equal(profile.role, 'AirlineModerator');
  assert.equal((await create(data)).status, 201);
  assert.equal((await create({ ...data, name: 'Changed' })).status, 409);
  const airlineBefore = await connection.collection('airlines').findOne({ _id: airline._id });
  const duplicate = await fetch(`${base}/api/admin/moderators`, { method: 'POST', headers: { ...headers, Cookie: admin, 'Idempotency-Key': 'duplicate-email-key' }, body: JSON.stringify(data) });
  assert.equal(duplicate.status, 409);
  assert.equal((await connection.collection('airlines').findOne({ _id: airline._id })).revision, airlineBefore.revision);
  const adminRecord = await connection.collection('users').findOne({ emailNormalized: 'moderator-admin@example.com' });
  await assert.rejects(app.get(AccountsService).createModerator(adminRecord._id.toString(), { ...data, email: 'rolled-back@example.com' }, 'rollback-key', ''), /audit/i);
  assert.equal(await connection.collection('users').findOne({ emailNormalized: 'rolled-back@example.com' }), null);
  assert.equal((await connection.collection('airlines').findOne({ _id: airline._id })).revision, airlineBefore.revision);
  const login = await post('login', { email: data.email, password: data.temporaryPassword }, '');
  assert.equal((await login.json()).mustChangePassword, true);
  const moderatorSession = cookies(login);
  const changed = await fetch(`${base}/api/auth/change-password`, { method: 'PATCH', headers: { ...headers, Cookie: moderatorSession }, body: JSON.stringify({ currentPassword: data.temporaryPassword, newPassword: 'replacement123' }) });
  assert.equal(changed.status, 204);
  assert.equal((await fetch(`${base}/api/auth/me`, { headers: { Cookie: moderatorSession } })).status, 401);
  const freshLogin = await post('login', { email: data.email, password: 'replacement123' }, '');
  assert.equal((await freshLogin.json()).mustChangePassword, false);
  assert.equal((await fetch(`${base}/api/admin/audit-logs`, { headers: { Cookie: cookies(freshLogin) } })).status, 403);
  assert.equal(await connection.collection('auditRecords').countDocuments({ targetId: new (await import('mongoose')).Types.ObjectId(profile.id), action: 'AccountCreated' }), 1);
  const hotel = await connection.model('Hotel').create({ eligibilityEpoch: 0, eligibilityChangedAt: now, name: 'Moderator hotel', address: 'Address', description: 'Description', cityId: 'cairo', countryCode: 'EG', timeZone: 'Africa/Cairo', starClass: 3, amenities: [], photoAssetIds: [], status: 'Active', checkInTime: null, checkOutTime: null, cancellationPolicy: null, revision: 0 });
  const hotelResponse = await fetch(`${base}/api/admin/moderators`, { method: 'POST', headers: { ...headers, Cookie: admin, 'Idempotency-Key': 'hotel-moderator-key' }, body: JSON.stringify({ ...data, email: 'hotel-moderator@example.com', role: 'HotelModerator', providerId: hotel._id.toString() }) });
  assert.equal(hotelResponse.status, 201);
  const hotelProfile = await hotelResponse.json();
  const stored = await connection.collection('users').findOne({ _id: new (await import('mongoose')).Types.ObjectId(hotelProfile.id) });
  assert.equal(stored.moderatorAssignment.kind, 'Hotel'); assert.equal(stored.moderatorAssignment.providerId.toString(), hotel._id.toString());
});
test('ACC-09 validates and saves only the authenticated user profile', async () => {
  await connection.collection('supportedCurrencies').insertOne({ _id: 'USD', name: 'US Dollar', fractionDigits: 2 });
  const user = { name: 'Profile user', email: 'profile@example.com', password: 'travel12345', consent: true };
  await post('register', user, '');
  const cookie = cookies(await post('login', { email: user.email, password: user.password }, ''));
  const update = body => fetch(`${base}/api/users/me`, { method: 'PATCH', headers: { ...headers, Cookie: cookie }, body: JSON.stringify(body) });
  assert.equal((await update({ name: 'Updated', phone: null, preferredCurrency: 'ZZZ' })).status, 400);
  assert.equal((await update({ name: 'Updated', phone: null, preferredCurrency: 'USD', role: 'Administrator' })).status, 400);
  const changed = await update({ name: 'Updated', phone: '+20 12345678', preferredCurrency: 'USD' });
  assert.equal(changed.status, 200);
  const profile = await changed.json();
  assert.equal(profile.name, 'Updated'); assert.equal(profile.email, user.email); assert.equal(profile.phone, '+20 12345678');
  assert.equal(profile.passwordHash, undefined);
  assert.equal((await (await fetch(`${base}/api/users/me`, { headers: { Cookie: cookie } })).json()).name, 'Updated');
});
test('ACC-14 limits account search and filters to administrators', async () => {
  const { AccountsService } = await import('../dist/modules/accounts/accounts.service.js');
  await app.get(AccountsService).seedAdministrator('list-admin@example.com', 'AdminPassword123');
  await post('register', { name: 'List [acc14]', email: 'list-user@example.com', password: 'travel12345', consent: true }, '');
  const admin = cookies(await post('login', { email: 'list-admin@example.com', password: 'AdminPassword123' }, ''));
  const user = cookies(await post('login', { email: 'list-user@example.com', password: 'travel12345' }, ''));
  const list = (query, cookie) => fetch(`${base}/api/admin/accounts${query}`, { headers: { Cookie: cookie } });
  assert.equal((await list('', user)).status, 403);
  assert.equal((await list('?role=Invalid', admin)).status, 400);
  const result = await list('?keyword=%5Bacc14%5D&role=RegisteredUser&status=Active', admin);
  assert.equal(result.status, 200);
  const page = await result.json();
  assert.equal(page.total, 1); assert.equal(page.pageSize, 10); assert.equal(page.items[0].email, 'list-user@example.com');
  assert.equal(page.items[0].passwordHash, undefined);
  assert.equal((await (await list('?keyword=%5Bacc14%5D&role=Administrator', admin)).json()).total, 0);
});
test('GEN-07 audit reads reject other roles and filter sanitized records for administrators', async () => {
  const { AccountsService } = await import('../dist/modules/accounts/accounts.service.js');
  const { AccountAuditWriter } = await import('../dist/modules/shared/account-audit.writer.js');
  const { runDatabaseTransaction } = await import('../dist/database/transaction.js');
  const service = app.get(AccountsService);
  const adminActor = await service.seedAdministrator('audit-admin@example.com', 'AdminPassword123');
  const target = await (await post('register', { name: 'Audit reader', email: 'audit-reader@example.com', password: 'travel12345', consent: true }, '')).json();
  const admin = cookies(await post('login', { email: 'audit-admin@example.com', password: 'AdminPassword123' }, ''));
  const user = cookies(await post('login', { email: 'audit-reader@example.com', password: 'travel12345' }, ''));
  await runDatabaseTransaction(connection, scope => app.get(AccountAuditWriter).append({ actorId: adminActor.id, targetId: target.id, action: 'TemporaryPasswordIssued', occurredAt: new Date(), correlationId: 'audit-read-test' }, scope));
  const read = (cookie, query) => fetch(`${base}/api/admin/audit-logs${query}`, { headers: { Cookie: cookie } });
  assert.equal((await read(user, '')).status, 403);
  const { AuditReader } = await import('../dist/modules/shared/audit.reader.js');
  await assert.rejects(app.get(AuditReader).list(target.id, {}), /administrator/);
  assert.equal((await read(admin, '?from=invalid')).status, 400);
  const page = await (await read(admin, `?actorId=${adminActor.id}&action=TemporaryPasswordIssued`)).json();
  assert.equal(page.total, 1); assert.equal(page.items[0].targetId, target.id); assert.equal(page.items[0].correlationId, 'audit-read-test');
  assert.equal(page.items[0].context, undefined);
  // The targetKind filter folded in from #46 lives on this single read path.
  assert.equal((await (await read(admin, `?actorId=${adminActor.id}&targetKind=User`)).json()).total, 1);
  assert.equal((await (await read(admin, `?actorId=${adminActor.id}&targetKind=Post`)).json()).total, 0);
  assert.equal((await read(admin, '?targetKind=Bogus')).status, 400);
});
test('ACC-05 counts concurrent failed logins and locks at five failures', async () => {
  await post('register', { name: 'Lock test', email: 'lock@example.com', password: 'travel12345', consent: true }, '');
  await Promise.all(Array.from({ length: 5 }, () => post('login', { email: 'lock@example.com', password: 'incorrect123' }, '')));
  const stored = await connection.collection('users').findOne({ emailNormalized: 'lock@example.com' });
  assert.equal(stored.failedLoginCount, 5); assert.ok(stored.lockedUntil > new Date());
  assert.equal((await post('login', { email: 'lock@example.com', password: 'travel12345' }, '')).status, 423);
  await connection.collection('users').updateOne({ _id: stored._id }, { $set: { failedLoginCount: 4, lockedUntil: null } });
  const racingFailures = await Promise.all(Array.from({ length: 2 }, () => post('login', { email: 'lock@example.com', password: 'incorrect123' }, '')));
  assert.deepEqual(racingFailures.map(response => response.status), [423, 423]);
});
test('ACC-06 idle expiry and logout prevent refresh/session revival', async () => {
  await post('register', { name: 'Idle test', email: 'idle@example.com', password: 'travel12345', consent: true }, '');
  const login = await post('login', { email: 'idle@example.com', password: 'travel12345' }, '');
  const cookie = cookies(login);
  const actor = await login.json();
  await connection.collection('authSessions').updateMany({ userId: new (await import('mongoose')).Types.ObjectId(actor.id) }, { $set: { expiresAt: new Date(0) } });
  assert.equal((await fetch(`${base}/api/auth/me`, { headers: { Cookie: cookie } })).status, 401);
  assert.equal((await post('refresh', {}, cookie)).status, 401);
});
test('ACC-18 admin seed is idempotent and actor-based scope enforcement rejects foreign providers', async () => {
  const { AccountsService } = await import('../dist/modules/accounts/accounts.service.js');
  const { assertAirlineScope, assertHotelScope } = await import('../dist/modules/accounts/actor.js');
  const { Types } = await import('mongoose');
  const service = app.get(AccountsService);
  await service.seedAdministrator('admin@example.com', 'AdminPassword123');
  const initial = await connection.collection('users').findOne({ emailNormalized: 'admin@example.com' });
  await service.seedAdministrator('admin@example.com', 'DifferentPassword123');
  const repeated = await connection.collection('users').findOne({ _id: initial._id }); assert.equal(repeated.passwordHash, initial.passwordHash);
  const login = await post('login', { email: 'admin@example.com', password: 'AdminPassword123' }, ''); assert.equal(login.status, 200);
  assert.equal((await fetch(`${base}/api/admin/foundation`, { headers: { Cookie: cookies(login) } })).status, 200);
  const actor = { id: initial._id.toString(), name: 'Scoped actor', role: 'AirlineModerator', status: 'Active', preferredCurrency: 'USD', moderatorAssignment: { kind: 'Airline', providerId: new Types.ObjectId().toString() }, mustChangePassword: false };
  assert.doesNotThrow(() => assertAirlineScope(actor, actor.moderatorAssignment.providerId));
  assert.throws(() => assertAirlineScope(actor, new Types.ObjectId().toString()), /assigned airline/);
  assert.throws(() => assertHotelScope(actor, actor.moderatorAssignment.providerId), /assigned hotel/);
  assert.throws(() => assertAirlineScope({ ...actor, mustChangePassword: true }, actor.moderatorAssignment.providerId), /assigned airline/);
});
test('ACC-04 verifies credentials before disclosing suspended account status', async () => {
  const { hashPassword } = await import('../dist/modules/accounts/passwords.js');
  const now = new Date();
  await connection.collection('users').insertOne({ name: 'Suspended', email: 'suspended@example.com', emailNormalized: 'suspended@example.com', passwordHash: await hashPassword('travel12345'), phone: null, preferredCurrency: 'USD', role: 'RegisteredUser', status: 'Suspended', moderatorAssignment: null, registrationConsent: { acceptedAt: now, termsVersion: 'test', privacyVersion: 'test' }, mustChangePassword: false, failedLoginCount: 0, lockedUntil: null, emailVerifiedAt: null, revision: 0, eligibilityEpoch: 1, eligibilityChangedAt: now, createdAt: now, updatedAt: now });
  assert.equal((await post('login', { email: 'suspended@example.com', password: 'wrong12345' }, '')).status, 401);
  assert.equal((await post('login', { email: 'suspended@example.com', password: 'travel12345' }, '')).status, 403);
});
test('ACC-08 changes a temporary password and revokes every existing session', async () => {
  const user = { name: 'Password change', email: 'password-change@example.com', password: 'temporary123', consent: true };
  const registered = await post('register', user, '');
  const actor = await registered.json();
  await connection.collection('users').updateOne({ _id: new (await import('mongoose')).Types.ObjectId(actor.id) }, { $set: { mustChangePassword: true } });
  const first = cookies(await post('login', { email: user.email, password: user.password }, ''));
  const second = cookies(await post('login', { email: user.email, password: user.password }, ''));
  assert.equal((await fetch(`${base}/api/admin/foundation`, { headers: { Cookie: first } })).status, 403);
  const change = (currentPassword, newPassword) => fetch(`${base}/api/auth/change-password`, { method: 'PATCH', headers: { ...headers, Cookie: first }, body: JSON.stringify({ currentPassword, newPassword }) });
  assert.equal((await change('wrong123', 'replacement123')).status, 401);
  assert.equal((await change(user.password, 'weak')).status, 400);
  assert.equal((await change(user.password, 'replacement123')).status, 204);
  assert.equal((await fetch(`${base}/api/auth/me`, { headers: { Cookie: first } })).status, 401);
  assert.equal((await post('refresh', {}, second)).status, 401);
  assert.equal((await post('login', { email: user.email, password: user.password }, '')).status, 401);
  const next = await post('login', { email: user.email, password: 'replacement123' }, '');
  assert.equal(next.status, 200);
  assert.equal((await next.json()).mustChangePassword, false);
});
test('ACC-12/16 account read contracts return safe attribution and serialize captured eligibility in one transaction', async () => {
  const { AccountsService } = await import('../dist/modules/accounts/accounts.service.js');
  const { runDatabaseTransaction } = await import('../dist/database/transaction.js');
  const { Types } = await import('mongoose');
  const service = app.get(AccountsService);
  const actor = await service.register({ name: 'Source [literal]', email: 'contract-author@example.com', password: 'travel12345', consent: true });
  const original = await connection.collection('users').findOne({ _id: new Types.ObjectId(actor.id) });
  assert.equal(original.eligibilityEpoch, 0);
  assert.ok(original.eligibilityChangedAt instanceof Date);
  assert.deepEqual(await service.readBookingEligibility(actor.id), { accountId: actor.id, role: 'RegisteredUser', status: 'Active', eligibilityEpoch: 0, mustChangePassword: false, emailVerified: true });
  assert.deepEqual(await service.findPublicAuthorIdsByName('[literal]'), [actor.id]);
  assert.deepEqual(await service.readPublicAuthors([actor.id, actor.id]), [{ accountId: actor.id, displayName: 'Source [literal]', publicProfileVisible: true }]);
  let completedScope;
  await runDatabaseTransaction(connection, async scope => {
    completedScope = scope;
    const guarded = await service.guardBookingEligibility(actor.id, 0, scope);
    assert.equal(guarded.eligibilityEpoch, 0);
  });
  const guarded = await connection.collection('users').findOne({ _id: original._id });
  assert.equal(guarded.revision, original.revision + 1);
  assert.deepEqual(guarded.updatedAt, original.updatedAt);
  await assert.rejects(service.guardBookingEligibility(actor.id, 0, completedScope), /active transaction scope/);
  const administrator = await service.seedAdministrator('contract-admin@example.com', 'AdminPassword123');
  await assert.rejects(runDatabaseTransaction(connection, scope => service.guardBookingEligibility(administrator.id, 0, scope)), /eligible traveller/);
  await connection.collection('users').updateOne({ _id: original._id }, { $set: { status: 'Deactivated', eligibilityEpoch: 1, eligibilityChangedAt: new Date() } });
  assert.deepEqual(await service.readPublicAuthors([actor.id]), [{ accountId: actor.id, displayName: 'Deleted user', publicProfileVisible: false }]);
  assert.deepEqual(await service.findPublicAuthorIdsByName('[literal]'), []);
  await connection.collection('users').updateOne({ _id: original._id }, { $set: { status: 'Active', eligibilityEpoch: 2, eligibilityChangedAt: new Date() } });
  await assert.rejects(runDatabaseTransaction(connection, scope => service.guardBookingEligibility(actor.id, 0, scope)), /accepted epoch/);
});


test('ACC-15 admin suspend and reactivate routes revoke moderator sessions and record each effect once', async () => {
  const { AccountsService } = await import('../dist/modules/accounts/accounts.service.js');
  const { Types } = await import('mongoose');
  const accounts = app.get(AccountsService);
  const adminEmail = 'status-admin@example.com';
  const adminPassword = 'AdminPassword123';
  const admin = await accounts.seedAdministrator(adminEmail, adminPassword);
  const adminCookie = cookies(await post('login', { email: adminEmail, password: adminPassword }, ''));
  const airline = await connection.model('Airline').create({
    eligibilityEpoch: 0, eligibilityChangedAt: new Date(), name: 'Status airline', code: 'STA',
    status: 'Active', extraBaggagePolicy: null, cancellationPolicy: null, revision: 0,
  });
  const email = 'status-moderator@example.com';
  const temporaryPassword = 'temporary123';
  const password = 'replacement123';
  const moderator = await accounts.createModerator(admin.id, {
    name: 'Status moderator', email, role: 'AirlineModerator',
    providerId: airline.id, temporaryPassword,
  }, 'status-create', 'status-create');
  await accounts.changePassword(moderator.id, { currentPassword: temporaryPassword, newPassword: password });
  const oldCookie = cookies(await post('login', { email, password }, ''));
  const me = cookie => fetch(`${base}/api/auth/me`, { headers: { Cookie: cookie } });
  const changeStatus = (action, cookie) => fetch(`${base}/api/admin/accounts/${moderator.id}/${action}`, {
    method: 'PATCH',
    headers: { ...headers, Cookie: cookie },
    body: JSON.stringify({ confirmed: true, reason: 'Policy review' }),
  });
  assert.equal((await me(oldCookie)).status, 200);
  assert.equal((await changeStatus('suspend', oldCookie)).status, 403);

  const suspended = await changeStatus('suspend', adminCookie);
  assert.equal(suspended.status, 200);
  assert.deepEqual(await suspended.json(), { ...moderator, registeredAt: moderator.registeredAt.toISOString(), status: 'Suspended' });
  assert.equal((await changeStatus('suspend', adminCookie)).status, 200);
  assert.equal((await me(oldCookie)).ok, false);
  assert.equal((await post('login', { email, password }, '')).status, 403);
  assert.equal((await connection.collection('airlines').findOne({ _id: airline._id })).status, 'Active');

  const reactivated = await changeStatus('reactivate', adminCookie);
  assert.equal(reactivated.status, 200);
  assert.equal((await reactivated.json()).status, 'Active');
  assert.equal((await changeStatus('reactivate', adminCookie)).status, 200);
  assert.equal((await me(oldCookie)).status, 401);
  const fresh = await post('login', { email, password }, '');
  assert.equal(fresh.status, 200);
  const session = cookies(fresh);
  assert.equal((await me(session)).status, 200);

  const audit = await connection.collection('auditRecords').find({
    targetId: new Types.ObjectId(moderator.id),
    action: { $in: ['AccountSuspended', 'AccountReactivated'] },
  }).toArray();
  assert.deepEqual(audit.map(entry => entry.action).sort(), ['AccountReactivated', 'AccountSuspended']);
  assert.ok(audit.every(entry => entry.actorId.toString() === admin.id && entry.context.reason === 'Policy review'));
  const notifications = await fetch(`${base}/api/notifications`, { headers: { Cookie: session } });
  assert.equal(notifications.status, 200);
  assert.deepEqual((await notifications.json()).items.map(item => item.message).sort(), [
    'Your account status is now Active. Reason: Policy review',
    'Your account status is now Suspended. Reason: Policy review',
  ]);

  const openApi = await (await fetch(`${base}/api/openapi.json`)).json();
  for (const action of ['suspend', 'reactivate']) {
    const route = openApi.paths[`/api/admin/accounts/{id}/${action}`].patch;
    assert.equal(route.requestBody.content['application/json'].schema.$ref, '#/components/schemas/AccountStatusActionDto');
    assert.equal(route.responses['200'].content['application/json'].schema.$ref, '#/components/schemas/UserProfileDto');
  }
});
