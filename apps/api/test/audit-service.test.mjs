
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
