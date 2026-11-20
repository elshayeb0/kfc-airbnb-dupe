
import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ApiException } from '../../platform/http';
import type { Connection } from 'mongoose';
import { Model, Types } from 'mongoose';

import {
    transactionSession,
    TransactionScope,
} from '../../database/transaction';

import type {
    AuditOperations,
    AuditWriter,
    AuditEntry,
    AuditPageRequest,
    AuditRead,
} from './shared.contracts';
import {
    auditActions,
    auditTargetKinds,
} from './shared.types';
import type { AuditRecord as AuditRecordData } from './shared.types';

@Injectable()
export class AuditService implements AuditOperations, AuditWriter {
    constructor(
        @InjectConnection()
        private readonly connection: Connection,

        @InjectModel('AuditRecord')
        private readonly auditModel: Model<AuditRecordData & { _id: Types.ObjectId }>,
    ) {}

    async append(
        entry: AuditEntry,
        scope: TransactionScope,
    ): Promise<string> {
        const actorId = this.toObjectId(entry.actorId);
        const targetId = this.toObjectId(entry.targetId);

        if (!auditActions.includes(entry.action)) {
            throw new BadRequestException('Invalid audit action');
        }

        if (!auditTargetKinds.includes(entry.targetKind)) {
            throw new BadRequestException('Invalid audit target kind');
        }

        if (
            !(entry.occurredAt instanceof Date) ||
            !Number.isFinite(entry.occurredAt.getTime())
        ) {
            throw new BadRequestException('Invalid audit timestamp');
        }

        if (
            typeof entry.correlationId !== 'string' ||
            !entry.correlationId.trim() ||
            entry.correlationId.length > 250
        ) {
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

        const result = await this.auditModel.collection.insertOne(
            record.toObject(),
            { session },
        );

        return result.insertedId.toString();
    }

    async list(
        request: AuditPageRequest,
    ): Promise<readonly AuditRead[]> {
        if (
            !Number.isInteger(request.limit) ||
            request.limit < 1 ||
            request.limit > 10
        ) {
          throw new ApiException(
    400,
    'INVALID_PAGE_SIZE',
    'Audit page size must be between 1 and 10',
);
        }

        const filter: Record<string, unknown> = {};

        if (request.beforeId) {
            const cursor = await this.auditModel
                .findOne({
                    _id: this.toObjectId(request.beforeId),
                })
                .select('_id occurredAt')
                .lean()
                .exec();

            if (!cursor) {
                throw new ApiException(
    400,
    'INVALID_CURSOR',
    'Audit pagination cursor is invalid',
);
            }

            filter.$or = [
                { occurredAt: { $lt: cursor.occurredAt } },
                {
                    occurredAt: cursor.occurredAt,
                    _id: { $lt: cursor._id },
                },
            ];
        }

        if (request.action) filter.action = request.action;
        if (request.targetKind) filter.targetKind = request.targetKind;
        if (request.actorId) {
            filter.actorId = this.toObjectId(request.actorId);
        }

        if (request.from || request.to) {
            filter.occurredAt = {
                ...(request.from ? { $gte: request.from } : {}),
                ...(request.to ? { $lte: request.to } : {}),
            };
        }

        const records = await this.auditModel
            .find(filter)
            .sort({ occurredAt: -1, _id: -1 })
            .limit(request.limit)
            .lean()
            .exec();

        return records.map((record) => ({
            id: record._id.toString(),
            actorId: record.actorId.toString(),
            action: record.action,
            targetKind: record.targetKind,
            targetId: record.targetId.toString(),
            occurredAt: record.occurredAt,
            correlationId: record.correlationId,
            context: record.context,
        }));
    }

    private toObjectId(value: string): Types.ObjectId {
        if (!Types.ObjectId.isValid(value)) {
            throw new ApiException(
    400,
    'INVALID_ID',
    'Invalid identifier',
);
        }

        return new Types.ObjectId(value);
    }
}
