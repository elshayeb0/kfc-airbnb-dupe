
import assert from 'node:assert/strict';
import test from 'node:test';

import { AuditService } from '../dist/modules/shared/audit.service.js';

const actorId = '507f1f77bcf86cd799439012';
const targetId = '507f1f77bcf86cd799439013';
const auditId = '507f1f77bcf86cd799439011';

function createService(overrides = {}) {
    const calls = {};

    const model = {
        create: async (documents, options) => {
            calls.createdDocuments = documents;
            calls.createOptions = options;

            return [{
                _id: { toString: () => auditId },
            }];
        },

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
    };

    const connection = {};

    return {
        service: new AuditService(connection, model),
        calls,
    };
}


test('appends an audit record using the supplied transaction scope', async () => {
    const { runDatabaseTransaction } = await import(
        '../dist/database/transaction.js'
    );

    const session = {
        inTransaction: () => true,
    };

   const connection = {
    id: 1,
    transaction: async (operation) => {
        session.inTransaction = () => true;
        return operation(session);
    },
};
    let insertedDocument;
    let usedSession;

    function model(document) {
        return {
            validate: async () => {},
            toObject: () => document,
        };
    }

    model.collection = {
        insertOne: async (document, options) => {
            insertedDocument = document;
            usedSession = options.session;

            return {
                insertedId: { toString: () => auditId },
            };
        },
    };
        const request = {
        actorId,
        action: 'AccountSuspended',
        targetKind: 'User',
        targetId,
        occurredAt: new Date('2026-11-20T10:00:00.000Z'),
        correlationId: 'test-correlation-001',
        reason: 'Test suspension',
    };

    const service = new AuditService(connection, model);

    const result = await runDatabaseTransaction(
    connection,
    (scope) => service.append(request, scope),
);
    assert.equal(insertedDocument.context.reason, 'Test suspension');
    assert.equal(result, auditId);
    assert.equal(usedSession, session);
    assert.equal(insertedDocument.actorId.toString(), actorId);
    assert.equal(insertedDocument.targetId.toString(), targetId);
    assert.equal(insertedDocument.action, 'AccountSuspended');
    assert.equal(insertedDocument.correlationId, 'test-correlation-001');
});
test('filters audit history by action, target, actor and date range', async () => {
    const { service, calls } = createService();

    await service.list({
        beforeId: null,
        limit: 10,
        action: 'AccountSuspended',
        targetKind: 'User',
        actorId,
        from: new Date('2026-01-01T00:00:00.000Z'),
        to: new Date('2026-12-31T23:59:59.999Z'),
    });

    assert.equal(calls.findFilter.action, 'AccountSuspended');
    assert.equal(calls.findFilter.targetKind, 'User');
    assert.equal(calls.findFilter.actorId.toString(), actorId);
    assert.deepEqual(calls.findFilter.occurredAt, {
        $gte: new Date('2026-01-01T00:00:00.000Z'),
        $lte: new Date('2026-12-31T23:59:59.999Z'),
    });
});


test('supports compound pagination using beforeId', async () => {
    const cursorDate = new Date('2026-11-17T20:00:00.000Z');
    const cursorRecord = {
        _id: { toString: () => auditId },
        occurredAt: cursorDate,
    };

    let cursorFilter;
    let resultFilter;
    let resultLimit;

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
                    assert.deepEqual(sort, { occurredAt: -1, _id: -1 });
                    return this;
                },
                limit(limit) {
                    resultLimit = limit;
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

    const service = new AuditService({}, model);

    await service.list({
        beforeId: auditId,
        limit: 5,
    });

    assert.equal(cursorFilter._id.toString(), auditId);
    assert.deepEqual(resultFilter.$or, [
        { occurredAt: { $lt: cursorDate } },
        {
            occurredAt: cursorDate,
            _id: { $lt: cursorRecord._id },
        },
    ]);
    assert.equal(resultLimit, 5);
});

test('rejects page sizes above 10', async () => {
    const { service } = createService();

    await assert.rejects(
        service.list({ beforeId: null, limit: 11 }),
        { status: 400 },
    );
});

test('rejects invalid actor identifiers', async () => {
    const { service } = createService();

    await assert.rejects(
        service.list({
            beforeId: null,
            limit: 10,
            actorId: 'invalid',
        }),
        { status: 400 },
    );
});

test('rejects invalid pagination identifiers', async () => {
    const { service } = createService();

    await assert.rejects(
        service.list({
            beforeId: 'invalid',
            limit: 10,
        }),
        { status: 400 },
    );
});

test('rejects an invalid audit pagination cursor', async () => {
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
            assert.fail('Should not fetch audit records with an invalid cursor');
        },
    };

    const service = new AuditService({}, model);

    await assert.rejects(
        service.list({
            beforeId: auditId,
            limit: 10,
        }),
        (error) =>
            error.status === 400 &&
            error.response.code === 'INVALID_CURSOR',
    );
});
