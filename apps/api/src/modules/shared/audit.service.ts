
import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { ApiException } from '../../platform/http';
import {
    transactionSession,
    TransactionScope,
} from '../../database/transaction';
import type { Connection } from 'mongoose';
import { InjectConnection } from '@nestjs/mongoose';

import type {
    AuditOperations,
    AuditWriter,
    AppendAuditRequest,
    AuditPageRequest,
    AuditRead,
} from './shared.contracts';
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
        request: AppendAuditRequest,
        scope: TransactionScope,
    ): Promise<string> {
        const session = transactionSession(this.connection, scope);

        const [created] = await this.auditModel.create(
            [{
                actorId: this.toObjectId(request.actorId),
                action: request.action,
                targetKind: request.targetKind,
                targetId: this.toObjectId(request.targetId),
                occurredAt: request.occurredAt,
                correlationId: request.correlationId,
                context: request.context,
            }],
            { session },
        );

        if (!created) {
            throw new Error('Audit record creation returned no record');
        }

        return created._id.toString();
    }


async list(
    request: AuditPageRequest,
): Promise<readonly AuditRead[]> {
    if (!Number.isInteger(request.limit) || request.limit < 1 || request.limit > 10) {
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
    if (request.actorId) filter.actorId = this.toObjectId(request.actorId);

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
            throw new ApiException(400, 'INVALID_ID', 'Invalid identifier');
        }

        return new Types.ObjectId(value);
    }
}
