import assert from 'node:assert/strict';
import test from 'node:test';
import mongoose from 'mongoose';
import { sharedDefinitions, sharedCollectionRules } from '../dist/modules/shared/persistence/shared.schemas.js';
import { buildCollectionValidator } from '../dist/setup/collection-validator.js';
import { runDatabaseTransaction } from '../dist/database/transaction.js';
import { NotificationService } from '../dist/modules/shared/notification.service.js';
import { startTestDatabase } from './helpers.mjs';

const id = () => new mongoose.Types.ObjectId().toHexString();

/** The real Notification model on an isolated database whose collection carries the generated validator. */
async function withNotifications(run) {
  const database = await startTestDatabase();
  const connection = await mongoose.createConnection(database.uri, { dbName: database.databaseName, autoCreate: false, autoIndex: false }).asPromise();
  try {
    const definition = sharedDefinitions.find(candidate => candidate.name === 'Notification');
    const model = connection.model(definition.name, definition.schema);
    const validator = { $and: [buildCollectionValidator(definition), sharedCollectionRules.Notification] };
    await connection.createCollection('notifications', { validator, validationLevel: 'strict', validationAction: 'error' });
    await model.createIndexes();
    await run(connection, model, new NotificationService(connection, model));
  } finally { await connection.close(); await database.server.stop(); }
}

function refundNotice(recipientId, sourceEventId) {
  const bookingId = id();
  return {
    recipientId, sourceEventId, subjectKind: 'FlightBooking', subjectId: bookingId,
    message: {
      kind: 'Refund', bookingKind: 'Flight', bookingId, bookingReference: 'FLT-REF001', refundId: id(), amountUsdMinor: 2500,
      status: 'Refunded', reason: 'UserCancellation', invalidationCause: null, providerStatusVerifiedAt: new Date('2030-01-01T00:00:00Z'),
    },
  };
}

test('GEN-01 append stores through the real schema and validator inside the caller transaction; a replay returns the same id', async () => {
  await withNotifications(async (connection, model, notifications) => {
    const recipientId = id();
    const request = refundNotice(recipientId, 'refund:abc:1:Refunded');
    const first = await runDatabaseTransaction(connection, scope => notifications.append(request, scope));
    const replay = await runDatabaseTransaction(connection, scope => notifications.append(request, scope));
    assert.equal(replay, first);
    assert.equal(await model.countDocuments({ recipientId: new mongoose.Types.ObjectId(recipientId) }), 1);
    const stored = await connection.collection('notifications').findOne({ _id: new mongoose.Types.ObjectId(first) });
    assert.equal(stored.kind, 'Refund');
    assert.equal(stored.messageData.kind, 'Refund');
    assert.ok(stored.messageData.bookingId instanceof mongoose.Types.ObjectId);

    // A distinct later provider correction is a new source event, so it is a separate notification.
    const correction = await runDatabaseTransaction(connection, scope => notifications.append({ ...request, sourceEventId: 'refund:abc:2:Failed' }, scope));
    assert.notEqual(correction, first);
  });
});

test('GEN-01 append rolls back with the caller transaction', async () => {
  await withNotifications(async (connection, model, notifications) => {
    const recipientId = id();
    await assert.rejects(runDatabaseTransaction(connection, async scope => {
      await notifications.append({ recipientId, sourceEventId: 'confirmed:1', subjectKind: 'HotelBooking', subjectId: id(), message: { kind: 'BookingConfirmation', bookingReference: 'HTL-1' } }, scope);
      throw new Error('source state change failed');
    }), /source state change failed/);
    assert.equal(await model.countDocuments({ recipientId: new mongoose.Types.ObjectId(recipientId) }), 0);
  });
});

test('GEN-01 append rejects an invalid recipient id and a message the real schema refuses, writing nothing', async () => {
  await withNotifications(async (connection, model, notifications) => {
    await assert.rejects(
      runDatabaseTransaction(connection, scope => notifications.append({ ...refundNotice('not-an-id', 'refund:bad:1'), recipientId: 'not-an-id' }, scope)),
      error => error.status === 400,
    );
    const pending = refundNotice(id(), 'refund:pending:1');
    await assert.rejects(runDatabaseTransaction(connection, scope => notifications.append({ ...pending, message: { ...pending.message, status: 'Pending' } }, scope)));
    assert.equal(await model.countDocuments(), 0);
  });
});
