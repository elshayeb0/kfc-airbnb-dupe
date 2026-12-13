import { Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Model, Types } from 'mongoose';
import { transactionSession, type TransactionScope } from '../../database/transaction';
import type { EmailOutboxRecord, EmailPayloadRecord, EmailTemplate } from './persistence/email-outbox.schema';

/** GEN-01-B: the stable Message-ID domain; the same id is sent on every retry of one delivery. */
export const MESSAGE_ID_DOMAIN: string = 'mail.giu-airbnb.invalid';

/** GEN-01-B: one email to queue inside the caller's transaction. */
export interface EmailEnqueueRequest {
  /** Unique per source event and recipient, for example `PasswordReset:<tokenId>`; a replay with the same key is ignored. */
  readonly deliveryKey: string;
  readonly recipientId: string;
  readonly template: EmailTemplate;
  readonly payload: EmailPayloadRecord;
  /** After this instant the content is stale (for example an expired link) and is scrubbed instead of sent. */
  readonly payloadExpiresAt: Date | null;
  readonly now: Date;
}

/**
 * GEN-01-B: writes outbox rows in the owning operation's transaction, so the email exists exactly when the source change
 * commits. The insert is an upsert on `deliveryKey` (`$setOnInsert`), so replaying a source event never aborts the
 * caller's transaction and never queues a second message. Sending happens after commit in EmailOutboxWorker.
 */
@Injectable()
export class EmailOutboxWriter {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel('EmailOutbox') private readonly outbox: Model<EmailOutboxRecord>,
  ) {}

  async enqueue(request: EmailEnqueueRequest, scope: TransactionScope): Promise<void> {
    if (!Types.ObjectId.isValid(request.recipientId)) throw new Error('An email recipient must be an application account id');
    if (request.deliveryKey.length < 1 || request.deliveryKey.length > 200) throw new Error('An email delivery key must be 1 to 200 characters');
    const messageId: string = `<${request.deliveryKey.replace(/[^A-Za-z0-9._-]/g, '.')}@${MESSAGE_ID_DOMAIN}>`;
    await this.outbox.updateOne({ deliveryKey: request.deliveryKey }, {
      $setOnInsert: {
        deliveryKey: request.deliveryKey, recipientId: new Types.ObjectId(request.recipientId), template: request.template,
        payload: request.payload, payloadExpiresAt: request.payloadExpiresAt, state: 'Pending', attempts: 0, nextAttemptAt: request.now,
        leaseOwner: null, leaseUntil: null, lastErrorCode: null, messageId, sentAt: null, providerResponse: null, createdAt: request.now, updatedAt: request.now,
      },
    }, { upsert: true, session: transactionSession(this.connection, scope), timestamps: false }).exec();
  }
}
