
import {
    Injectable,
} from '@nestjs/common';
import {
    InjectConnection,
    InjectModel,
} from '@nestjs/mongoose';
import { Connection, Model, Types } from 'mongoose';
import { ApiException } from '../../platform/http';
import {
    transactionSession,
    TransactionScope,
} from '../../database/transaction';
import {
    NotificationOperations,
    NotificationPageRequest,
    NotificationRead,
    NotificationWriter,
    RequiredNotification,
} from './shared.contracts';
import { NotificationRecord } from './shared.types';

@Injectable()
export class NotificationService
    implements NotificationOperations, NotificationWriter {
    constructor(
        @InjectConnection()
        private readonly connection: Connection,

        @InjectModel('Notification')
        private readonly notificationModel: Model<NotificationRecord>,
    ) {}


async append(
    request: RequiredNotification,
    scope: TransactionScope,
): Promise<string> {
    const session = transactionSession(this.connection, scope);

    const recipientId = this.toObjectId(request.recipientId);

    // A retry of an already-committed event reuses its notification.
    const existing = await this.notificationModel
        .findOne({
            recipientId,
            sourceEventId: request.sourceEventId,
        })
        .select('_id')
        .session(session)
        .lean()
        .exec();

    if (existing) {
        return existing._id.toString();
    }

    const message = request.message;

    const [created] = await this.notificationModel.create(
        [{
            recipientId,
            sourceEventId: request.sourceEventId,
            kind: message.kind,
            subjectKind: request.subjectKind,
            subjectId: this.toObjectId(request.subjectId),
            messageData: this.toDatabaseMessage(message),
        }],
        { session },
    );

    if (!created) {
        throw new Error('Notification creation returned no record');
    }

    return created._id.toString();
}



async list(
    request: NotificationPageRequest,
): Promise<readonly NotificationRead[]> {
    const recipientId = this.toObjectId(request.recipientId);

    if (!Number.isInteger(request.limit) || request.limit < 1 || request.limit > 10) {
        throw new ApiException(
            400,
            'INVALID_PAGE_SIZE',
            'Notification page size must be between 1 and 10',
        );
    }

    const filter: Record<string, unknown> = { recipientId };

    if (request.beforeId) {
        const cursor = await this.notificationModel
            .findOne({
                _id: this.toObjectId(request.beforeId),
                recipientId,
            })
            .select('_id createdAt')
            .lean()
            .exec();

        if (!cursor) {
            throw new ApiException(
                400,
                'INVALID_CURSOR',
                'Notification pagination cursor is invalid',
            );
        }

        filter.$or = [
            { createdAt: { $lt: cursor.createdAt } },
            {
                createdAt: cursor.createdAt,
                _id: { $lt: cursor._id },
            },
        ];
    }

    const records = await this.notificationModel
        .find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .limit(request.limit)
        .lean()
        .exec();

    return records.map((record) => this.toRead(record));
}

    async unreadCount(recipientId: string): Promise<number> {
        return this.notificationModel.countDocuments({
            recipientId: this.toObjectId(recipientId),
            readAt: { $exists: false },
        }).exec();
    }

    async markRead(
        recipientId: string,
        notificationId: string,
        readAt: Date,
    ): Promise<void> {
        const result = await this.notificationModel.updateOne(
            {
                _id: this.toObjectId(notificationId),
                recipientId: this.toObjectId(recipientId),
                readAt: { $exists: false },
            },
            { $set: { readAt } },
        ).exec();

        if (result.matchedCount === 0) {
            const exists = await this.notificationModel.exists({
                _id: this.toObjectId(notificationId),
                recipientId: this.toObjectId(recipientId),
            });

            if (!exists) {
                throw new ApiException(404, 'NOTIFICATION_NOT_FOUND', 'Notification was not found');
            }
        }
    }

    private toObjectId(value: string): Types.ObjectId {
        if (!Types.ObjectId.isValid(value)) {
            throw new ApiException(400, 'INVALID_ID', 'Invalid identifier');
        }

        return new Types.ObjectId(value);
    }

    private toDatabaseMessage(message: NotificationRead['message']): Record<string, unknown> {
        return {
            ...message,
            ...(message.kind === 'Refund'
                ? {
                    bookingId: this.toObjectId(message.bookingId),
                    refundId: this.toObjectId(message.refundId),
                }
                : {}),
        };
    }

    private toRead(record: NotificationRecord): NotificationRead {
        const message = record.messageData;

        return {
            id: record._id.toString(),
            message: {
                ...message,
                ...(message.kind === 'Refund'
                    ? {
                        bookingId: message.bookingId.toString(),
                        refundId: message.refundId.toString(),
                    }
                    : {}),
            } as NotificationRead['message'],
            createdAt: record.createdAt,
            readAt: record.readAt ?? null,
        };
    }
}
