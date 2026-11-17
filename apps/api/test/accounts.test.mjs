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
  const actor = await registered.json(); assert.equal(actor.role, 'RegisteredUser'); assert.equal(actor.passwordHash, undefined);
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
  await connection.collection('users').insertOne({ name: 'Suspended', email: 'suspended@example.com', emailNormalized: 'suspended@example.com', passwordHash: await hashPassword('travel12345'), phone: null, preferredCurrency: 'USD', role: 'RegisteredUser', status: 'Suspended', moderatorAssignment: null, registrationConsent: { acceptedAt: now, termsVersion: 'test', privacyVersion: 'test' }, mustChangePassword: false, failedLoginCount: 0, lockedUntil: null, revision: 0, eligibilityEpoch: 1, eligibilityChangedAt: now, createdAt: now, updatedAt: now });
  assert.equal((await post('login', { email: 'suspended@example.com', password: 'wrong12345' }, '')).status, 401);
  assert.equal((await post('login', { email: 'suspended@example.com', password: 'travel12345' }, '')).status, 403);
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
  assert.deepEqual(await service.readBookingEligibility(actor.id), { accountId: actor.id, role: 'RegisteredUser', status: 'Active', eligibilityEpoch: 0, mustChangePassword: false });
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
