
import assert from 'node:assert/strict';
import test from 'node:test';

import { NotificationService } from '../dist/modules/shared/notification.service.js';

const recipientId = '507f1f77bcf86cd799439012';
const notificationId = '507f1f77bcf86cd799439011';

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


test('rejects invalid recipient identifiers', async () => {
  const { service } = createService();

  await assert.rejects(
    service.list({ recipientId: 'invalid', page: 1 }),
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

