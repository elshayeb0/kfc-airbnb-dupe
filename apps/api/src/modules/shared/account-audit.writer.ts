
import { BadRequestException, Injectable } from '@nestjs/common';
import { Types } from 'mongoose';

import { TransactionScope } from '../../database/transaction';
import { AccountAuditEntry, AccountAuditOperations } from './shared.contracts';
import { AuditService } from './audit.service';

@Injectable()
export class AccountAuditWriter implements AccountAuditOperations {
    constructor(private readonly audit: AuditService) {}

    /** GEN-07: preserve account validation and interface while using the shared writer. */
    async append(
        entry: AccountAuditEntry,
        scope: TransactionScope,
    ): Promise<void> {
        if (
            !Types.ObjectId.isValid(entry.actorId) ||
            !Types.ObjectId.isValid(entry.targetId) ||
            !['AccountCreated', 'TemporaryPasswordIssued'].includes(entry.action) ||
            !(entry.occurredAt instanceof Date) ||
            !Number.isFinite(entry.occurredAt.getTime()) ||
            typeof entry.correlationId !== 'string' ||
            !entry.correlationId.trim() ||
            entry.correlationId.length > 250
        ) {
            throw new BadRequestException(
                'Invalid account audit identity, action, timestamp, or correlation ID',
            );
        }

        await this.audit.append(
            {
                actorId: entry.actorId,
                action: entry.action,
                targetKind: 'User',
                targetId: entry.targetId,
                occurredAt: entry.occurredAt,
                correlationId: entry.correlationId,
                reason: entry.action,
            },
            scope,
        );
    }
}
