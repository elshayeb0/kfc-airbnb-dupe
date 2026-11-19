import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { startTestDatabase, testEnvironment } from './helpers.mjs';

let database, app, connection;
before(async () => {
  database = await startTestDatabase();
  app = await createApplication(readConfig(testEnvironment(database)));
  connection = app.get(getConnectionToken());
  for (const model of Object.values(connection.models)) await model.createIndexes();
});
after(async () => { if (app) await app.close(); if (database) await database.server.stop(); });

test('ACC-15 moderator transitions commit account, session, audit and notification together', async () => {
  const { AccountsService } = await import('../dist/modules/accounts/accounts.service.js');
  const { suspendModerator, reactivateModerator } = await import('../dist/modules/accounts/moderator-lifecycle.js');
  const { transactionSession } = await import('../dist/database/transaction.js');
  const accounts = app.get(AccountsService);
  const admin = await accounts.seedAdministrator('lifecycle-admin@example.com', 'AdminPassword123');
  const traveller = await accounts.register({ name: 'Traveller', email: 'lifecycle-traveller@example.com', password: 'travel12345', consent: true });
  const now = new Date();
  const airline = await connection.model('Airline').create({ eligibilityEpoch: 0, eligibilityChangedAt: now, name: 'Lifecycle airline', code: 'LFC', status: 'Active', extraBaggagePolicy: null, cancellationPolicy: null, revision: 0 });
  const moderator = await accounts.createModerator(admin.id, { name: 'Moderator', email: 'lifecycle-mod@example.com', role: 'AirlineModerator', providerId: airline._id.toString(), temporaryPassword: 'temporary123' }, 'lifecycle-create', 'lifecycle-create');
  const users = connection.model('User'); const sessions = connection.model('AuthSession');
  const issued = await accounts.login('lifecycle-mod@example.com', 'temporary123');
  const writer = {
    async appendAudit(entry, scope) { const record = new (connection.model('AuditRecord'))({ ...entry, targetKind: 'User', targetId: new Types.ObjectId(entry.targetId), actorId: new Types.ObjectId(entry.actorId) }); await record.validate(); await connection.collection('auditRecords').insertOne(record.toObject(), { session: transactionSession(connection, scope) }); },
    async appendNotification(entry, scope) { const record = new (connection.model('Notification'))({ recipientId: new Types.ObjectId(entry.recipientId), sourceEventId: entry.sourceEventId, kind: entry.message.kind, subjectKind: entry.subjectKind, subjectId: new Types.ObjectId(entry.subjectId), messageData: entry.message }); await record.validate(); await connection.collection('notifications').insertOne(record.toObject(), { session: transactionSession(connection, scope) }); },
  };
  const input = { actorId: admin.id, targetId: moderator.id, confirmed: true, reason: 'Policy review', correlationId: 'lifecycle-test' };
  const dependencies = { connection, users, sessions, effects: writer };
  await assert.rejects(suspendModerator(dependencies, { ...input, confirmed: false }), /confirmation/i);
  await assert.rejects(suspendModerator(dependencies, { ...input, reason: ' ' }), /reason/i);
  await assert.rejects(suspendModerator(dependencies, { ...input, actorId: traveller.id }), /administrator/i);
  await assert.rejects(suspendModerator(dependencies, { ...input, targetId: traveller.id }), /moderator/i);
  const failing = { ...writer, async appendNotification() { throw new Error('notification unavailable'); } };
  await assert.rejects(suspendModerator({ ...dependencies, effects: failing }, input), /notification unavailable/);
  assert.equal((await users.findById(moderator.id).lean()).status, 'Active');
  assert.equal(await connection.collection('auditRecords').countDocuments({ correlationId: 'lifecycle-test' }), 0);
  assert.equal((await accounts.authenticate(issued.credentials.access)).id, moderator.id);
  const [suspended, concurrent] = await Promise.all([suspendModerator(dependencies, input), suspendModerator(dependencies, input)]);
  assert.deepEqual(concurrent, suspended);
  assert.equal(suspended.status, 'Suspended');
  assert.equal((await connection.collection('airlines').findOne({ _id: airline._id })).status, 'Active');
  assert.equal(await sessions.countDocuments({ userId: moderator.id, revokedAt: null }), 0);
  assert.equal(await connection.collection('auditRecords').countDocuments({ correlationId: 'lifecycle-test' }), 1);
  assert.equal(await connection.collection('notifications').countDocuments({ sourceEventId: `account-status:${moderator.id}:${suspended.revision}` }), 1);
  await suspendModerator(dependencies, input);
  assert.equal(await connection.collection('auditRecords').countDocuments({ correlationId: 'lifecycle-test' }), 1);
  const reactivated = await reactivateModerator(dependencies, input);
  assert.equal(reactivated.status, 'Active');
  await assert.rejects(accounts.authenticate(issued.credentials.access));
  await reactivateModerator(dependencies, input);
  assert.equal(await connection.collection('auditRecords').countDocuments({ correlationId: 'lifecycle-test' }), 2);
  assert.equal(await connection.collection('notifications').countDocuments({ recipientId: new Types.ObjectId(moderator.id) }), 2);
});
