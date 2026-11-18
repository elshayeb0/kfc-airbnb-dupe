
import assert from 'node:assert/strict';
import test from 'node:test';

import { NotificationService } from '../dist/modules/shared/notification.service.js';

const recipientId = '507f1f77bcf86cd799439012';
const notificationId = '507f1f77bcf86cd799439011';
const otherRecipientId = '507f1f77bcf86cd799439013';

function createService(overrides = {}) {
  const calls = {};

  const model = {
    find(filter) {
      calls.findFilter = filter;
      return {
        sort(sort) {
          calls.sort = sort;
          return this;
        },
        limit(limit) {
          calls.limit = limit;
          return this;
        },
        lean() {
          return {
            exec: async () => overrides.records ?? [],
          };
        },
      };
    },

    countDocuments(filter) {
      calls.countFilter = filter;
      return {
        exec: async () => overrides.unreadCount ?? 0,
      };
    },

    updateOne(filter, update) {
      calls.updateFilter = filter;
      calls.update = update;
      return {
        exec: async () => overrides.updateResult ?? { matchedCount: 1 },
      };
    },

    exists: async (filter) => {
      calls.existsFilter = filter;
      return overrides.exists ?? null;
    },
  };

  return {
    service: new NotificationService({}, model),
    calls,
  };
}

test('lists notifications only for the requested recipient', async () => {
  const { service, calls } = createService();

  const result = await service.list({
    recipientId,
    beforeId: null,
    limit: 10,
  });

  assert.deepEqual(result, []);
  assert.equal(calls.findFilter.recipientId.toString(), recipientId);
  assert.deepEqual(calls.sort, { createdAt: -1, _id: -1 });
  assert.equal(calls.limit, 10);
});


test('supports compound pagination using the beforeId cursor', async () => {
  const cursorDate = new Date('2026-11-17T20:00:00.000Z');
  const cursorRecord = {
    _id: { toString: () => notificationId },
    createdAt: cursorDate,
  };

  let cursorFilter;
  let resultFilter;

  const model = {
    findOne(filter) {
      cursorFilter = filter;

      return {
        select() {
          return this;
        },
        lean() {
          return {
            exec: async () => cursorRecord,
          };
        },
      };
    },

    find(filter) {
      resultFilter = filter;

      return {
        sort(sort) {
          assert.deepEqual(sort, { createdAt: -1, _id: -1 });
          return this;
        },
        limit(limit) {
          assert.equal(limit, 5);
          return this;
        },
        lean() {
          return {
            exec: async () => [],
          };
        },
      };
    },
  };

  const service = new NotificationService({}, model);

  await service.list({
    recipientId,
    beforeId: notificationId,
    limit: 5,
  });

  assert.equal(cursorFilter._id.toString(), notificationId);
  assert.equal(cursorFilter.recipientId.toString(), recipientId);

  assert.deepEqual(resultFilter.$or, [
    { createdAt: { $lt: cursorDate } },
    {
      createdAt: cursorDate,
      _id: { $lt: cursorRecord._id },
    },
  ]);
});


test('rejects notification page sizes above 10', async () => {
  const { service } = createService();

  await assert.rejects(
    service.list({ recipientId, beforeId: null, limit: 11 }),
    { status: 400 },
  );
});

test('rejects invalid recipient identifiers', async () => {
  const { service } = createService();

  await assert.rejects(
    service.list({ recipientId: 'invalid', beforeId: null, limit: 10 }),
    { status: 400 },
  );
});

test('counts unread notifications for the recipient only', async () => {
  const { service, calls } = createService({ unreadCount: 3 });

  const result = await service.unreadCount(recipientId);

  assert.equal(result, 3);
  assert.equal(calls.countFilter.recipientId.toString(), recipientId);
  assert.deepEqual(calls.countFilter.readAt, { $exists: false });
});

test('marks a notification as read only for its recipient', async () => {
  const { service, calls } = createService();

  const readAt = new Date('2026-11-18T00:00:00.000Z');

  await service.markRead(recipientId, notificationId, readAt);

  assert.equal(calls.updateFilter.recipientId.toString(), recipientId);
  assert.equal(calls.updateFilter._id.toString(), notificationId);
  assert.deepEqual(calls.updateFilter.readAt, { $exists: false });
  assert.deepEqual(calls.update, { $set: { readAt } });
});

test('does not reveal another recipient notification', async () => {
  const { service, calls } = createService({
    updateResult: { matchedCount: 0 },
    exists: null,
  });

  await assert.rejects(
    service.markRead(recipientId, notificationId, new Date()),
    { status: 404 },
  );

  assert.equal(calls.existsFilter.recipientId.toString(), recipientId);
  assert.equal(calls.existsFilter._id.toString(), notificationId);
});

test('reuses an existing notification when the same event is appended again', async () => {
  const { runDatabaseTransaction } = await import(
    '../dist/database/transaction.js'
  );

  let createCalls = 0;
  let findFilter;
  let usedSession;

  const session = { inTransaction: () => true };

  const connection = {
    id: 1,
    transaction: async (operation) => operation(session),
  };

  const model = {
    findOne(filter) {
      findFilter = filter;

      return {
        select() {
          return this;
        },
        session(value) {
          usedSession = value;
          return this;
        },
        lean() {
          return {
            exec: async () => ({
              _id: { toString: () => notificationId },
            }),
          };
        },
      };
    },

    create: async () => {
      createCalls++;
      return [];
    },
  };

  const service = new NotificationService(connection, model);

  const result = await runDatabaseTransaction(
    connection,
    (scope) =>
      service.append(
        {
          recipientId,
          sourceEventId: 'booking-confirmed-123',
          subjectKind: 'FlightBooking',
          subjectId: '507f1f77bcf86cd799439014',
          message: {
            kind: 'BookingConfirmation',
            bookingReference: 'FL-123',
          },
        },
        scope,
      ),
  );

  assert.equal(result, notificationId);
  assert.equal(createCalls, 0);
  assert.equal(usedSession, session);
  assert.equal(findFilter.recipientId.toString(), recipientId);
  assert.equal(findFilter.sourceEventId, 'booking-confirmed-123');
});

test('rejects a pagination cursor that does not belong to the recipient', async () => {
  const model = {
    findOne() {
      return {
        select() {
          return this;
        },
        lean() {
          return {
            exec: async () => null,
          };
        },
      };
    },
    find() {
      assert.fail('Should not fetch notifications with an invalid cursor');
    },
  };

  const service = new NotificationService({}, model);

  await assert.rejects(
    service.list({
      recipientId,
      beforeId: notificationId,
      limit: 10,
    }),
    (error) =>
      error.status === 400 &&
      error.response.code === 'INVALID_CURSOR',
  );
});
