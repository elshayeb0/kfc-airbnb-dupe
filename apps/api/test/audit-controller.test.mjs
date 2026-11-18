
import assert from 'node:assert/strict';
import test from 'node:test';

import { AuditController } from '../dist/modules/shared/audit.controller.js';

const admin = {
    id: '507f1f77bcf86cd799439012',
    role: 'Administrator',
};

const regularUser = {
    ...admin,
    role: 'RegisteredUser',
};

function createController() {
    let receivedRequest;

    const auditService = {
        list: async (request) => {
            receivedRequest = request;
            return [];
        },
    };

    return {
        controller: new AuditController(auditService),
        getReceivedRequest: () => receivedRequest,
    };
}

test('rejects non-administrator access', async () => {
    const { controller } = createController();

    await assert.rejects(
        controller.list(regularUser),
        { status: 403 },
    );
});

test('rejects an invalid audit action', async () => {
    const { controller } = createController();

    await assert.rejects(
        controller.list(admin, undefined, 10, 'InvalidAction'),
        { status: 400 },
    );
});

test('rejects an invalid audit target kind', async () => {
    const { controller } = createController();

    await assert.rejects(
        controller.list(admin, undefined, 10, undefined, 'InvalidTarget'),
        { status: 400 },
    );
});

test('rejects an invalid from date', async () => {
    const { controller } = createController();

    await assert.rejects(
        controller.list(admin, undefined, 10, undefined, undefined, undefined, 'not-a-date'),
        { status: 400 },
    );
});

test('rejects an invalid to date', async () => {
    const { controller } = createController();

    await assert.rejects(
        controller.list(admin, undefined, 10, undefined, undefined, undefined, undefined, 'not-a-date'),
        { status: 400 },
    );
});

test('rejects a date range where from is later than to', async () => {
    const { controller } = createController();

    await assert.rejects(
        controller.list(
            admin,
            undefined,
            10,
            undefined,
            undefined,
            undefined,
            '2026-12-31T00:00:00.000Z',
            '2026-01-01T00:00:00.000Z',
        ),
        { status: 400 },
    );
});

test('passes valid filters to the audit service', async () => {
    const { controller, getReceivedRequest } = createController();

    await controller.list(
        admin,
        undefined,
        5,
        'AccountSuspended',
        'User',
        admin.id,
        '2026-01-01T00:00:00.000Z',
        '2026-12-31T23:59:59.999Z',
    );

    const request = getReceivedRequest();

    assert.equal(request.limit, 5);
    assert.equal(request.action, 'AccountSuspended');
    assert.equal(request.targetKind, 'User');
    assert.equal(request.actorId, admin.id);
    assert.ok(request.from instanceof Date);
    assert.ok(request.to instanceof Date);
});
