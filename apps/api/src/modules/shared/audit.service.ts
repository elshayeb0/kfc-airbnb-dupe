import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';
import { Model, Types } from 'mongoose';
import { ApiException } from '../../platform/http';
import { transactionSession, TransactionScope } from '../../database/transaction';
import type { AuditEntry, AuditWriter } from './shared.contracts';
import { auditActions, auditTargetKinds } from './shared.types';
import type { AuditRecord as AuditRecordData } from './shared.types';

/** GEN-07: the single insert path into `auditRecords`; reads stay in `AuditReader`. */
@Injectable()
export class AuditService implements AuditWriter {
    constructor(
        @InjectConnection() private readonly connection: Connection,
        @InjectModel('AuditRecord') private readonly auditModel: Model<AuditRecordData & { _id: Types.ObjectId }>,
    ) {}

    /** GEN-07: validates every entry for every caller and writes only through the caller's transaction. */
    async append(entry: AuditEntry, scope: TransactionScope): Promise<string> {
        const actorId = this.toObjectId(entry.actorId);
        const targetId = this.toObjectId(entry.targetId);
        if (!auditActions.includes(entry.action)) {
            throw new BadRequestException('Invalid audit action');
        }
        if (!auditTargetKinds.includes(entry.targetKind)) {
            throw new BadRequestException('Invalid audit target kind');
        }
        if (!(entry.occurredAt instanceof Date) || !Number.isFinite(entry.occurredAt.getTime())) {
            throw new BadRequestException('Invalid audit timestamp');
        }
        if (typeof entry.correlationId !== 'string' || !entry.correlationId.trim() || entry.correlationId.length > 250) {
            throw new BadRequestException('Invalid audit correlation ID');
        }
        if (typeof entry.reason !== 'string') {
            throw new BadRequestException('Invalid audit reason');
        }
        const reason = entry.reason.trim();
        if (reason.length < 1 || reason.length > 250) {
            throw new BadRequestException('Invalid audit reason');
        }

        const session = transactionSession(this.connection, scope);
        const record = new this.auditModel({
            actorId,
            action: entry.action,
            targetKind: entry.targetKind,
            targetId,
            occurredAt: entry.occurredAt,
            correlationId: entry.correlationId,
            context: { reason },
            createdAt: entry.occurredAt,
        });
        await record.validate();
        const result = await this.auditModel.collection.insertOne(record.toObject(), { session });
        return result.insertedId.toString();
    }

    private toObjectId(value: string): Types.ObjectId {
        if (!Types.ObjectId.isValid(value)) {
            throw new ApiException(400, 'INVALID_ID', 'Invalid identifier');
        }
        return new Types.ObjectId(value);
    }
}
