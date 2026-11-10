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
test('ACC-05 counts concurrent failed logins and locks at five failures', async () => {
  await post('register', { name: 'Lock test', email: 'lock@example.com', password: 'travel12345', consent: true }, '');
  await Promise.all(Array.from({ length: 5 }, () => post('login', { email: 'lock@example.com', password: 'incorrect123' }, '')));
  const stored = await connection.collection('users').findOne({ emailNormalized: 'lock@example.com' });
  assert.equal(stored.failedLoginCount, 5); assert.ok(stored.lockedUntil > new Date());
  assert.equal((await post('login', { email: 'lock@example.com', password: 'travel12345' }, '')).status, 423);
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
