import { Inject, Injectable, Optional } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Model, Types } from 'mongoose';
import { ApiException } from '../../platform/http';
import { transactionSession, TransactionScope } from '../../database/transaction';
import {
    NotificationOperations,
    NotificationPage,
    NotificationPageRequest,
    NotificationRead,
    NotificationView,
    NotificationWriter,
    RequiredNotification,
} from './shared.contracts';
import { NotificationRecord } from './shared.types';
import { notificationText, toNotificationView } from './notification-view';
import { EMAIL_FEATURE, notificationEmailSubjects, type EmailFeature } from './email-feature';
import { EmailOutboxWriter } from './email-outbox.writer';
import { openEmailPayloadRecord } from './email-payload-crypto';

const notificationPageSize = 10 as const;

@Injectable()
export class NotificationService implements NotificationOperations, NotificationWriter {
    constructor(
        @InjectConnection() private readonly connection: Connection,
        @InjectModel('Notification') private readonly notificationModel: Model<NotificationRecord>,
        private readonly emails: EmailOutboxWriter,
        @Optional() @Inject(EMAIL_FEATURE) private readonly emailFeature: EmailFeature | null,
    ) {}

    /**
     * GEN-01: append once per (recipient, source event) inside the caller's transaction; a replay returns the existing id.
     * GEN-01-B: with the identity bonus enabled, the same transaction queues one email copy (delivery key
     * `Notification:<notificationId>`) carrying the same plain sentence; a replay queues nothing new.
     */
    async append(request: RequiredNotification, scope: TransactionScope): Promise<string> {
        const session = transactionSession(this.connection, scope);
        const recipientId = this.toObjectId(request.recipientId);

        // A retry of an already-committed event reuses its notification.
        const existing = await this.notificationModel
            .findOne({ recipientId, sourceEventId: request.sourceEventId })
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
        if (this.emailFeature?.notificationCopies === true) {
            const stored: NotificationRecord = created.toObject<NotificationRecord>();
            await this.emails.enqueue({
                deliveryKey: `Notification:${created._id.toHexString()}`, recipientId: recipientId.toHexString(), template: 'Notification',
                payload: openEmailPayloadRecord({ subject: notificationEmailSubjects[stored.messageData.kind], message: notificationText(stored.messageData, stored.subjectKind) }),
                payloadExpiresAt: null, now: new Date(),
            }, scope);
        }
        return created._id.toString();
    }

    /** GEN-01: the recipient's notifications, newest first, ten per page (catalog `NotificationPage`). */
    async list(request: NotificationPageRequest): Promise<NotificationPage> {
        const recipientId = this.toObjectId(request.recipientId);
        const total: number = await this.notificationModel.countDocuments({ recipientId }).exec();
        const records: NotificationRecord[] = (request.page - 1) * notificationPageSize >= total ? [] : await this.notificationModel
            .find({ recipientId })
            .sort({ createdAt: -1, _id: -1 })
            .skip((request.page - 1) * notificationPageSize)
            .limit(notificationPageSize)
            .lean<NotificationRecord[]>()
            .exec();
        return { items: records.map(toNotificationView), page: request.page, pageSize: notificationPageSize, total };
    }

    /** GEN-01: unread notifications of the recipient only. */
    async unreadCount(recipientId: string): Promise<number> {
        return this.notificationModel.countDocuments({
            recipientId: this.toObjectId(recipientId),
            readAt: { $exists: false },
        }).exec();
    }

    /** GEN-01: recipient only; the first readAt is kept, so repeating the call is idempotent. Others' ids are 404. */
    async markRead(recipientId: string, notificationId: string, readAt: Date): Promise<NotificationView> {
        const filter = { _id: this.toObjectId(notificationId), recipientId: this.toObjectId(recipientId) };
        await this.notificationModel.updateOne({ ...filter, readAt: { $exists: false } }, { $set: { readAt } }).exec();
        const record: NotificationRecord | null = await this.notificationModel.findOne(filter).lean<NotificationRecord>().exec();
        if (!record) {
            throw new ApiException(404, 'NOTIFICATION_NOT_FOUND', 'Notification was not found');
        }
        return toNotificationView(record);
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
                ? { bookingId: this.toObjectId(message.bookingId), refundId: this.toObjectId(message.refundId) }
                : {}),
        };
    }
}
