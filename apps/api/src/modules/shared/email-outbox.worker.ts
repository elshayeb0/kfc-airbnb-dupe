import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { randomUUID } from 'node:crypto';
import { Model } from 'mongoose';
import { EmailPayloadIntegrityError, readEmailPayload } from './email-payload-crypto';
import { EmailTemplateDataError, renderEmail, type RenderedEmail } from './email-templates';
import { EMAIL_RECIPIENT_DIRECTORY, EMAIL_TRANSPORT, EmailSendError, type EmailRecipient, type EmailRecipientDirectory, type EmailTransport } from './email-transport';
import type { EmailOutboxRecord } from './persistence/email-outbox.schema';

/** GEN-01-B: worker settings fixed at composition; intervalMilliseconds 0 means tests drive `runOnce` explicitly. */
export interface EmailWorkerSettings {
  readonly enabled: boolean;
  readonly from: string;
  readonly payloadKey: Buffer | null;
  readonly intervalMilliseconds: number;
  readonly leaseMilliseconds: number;
  readonly maxAttempts: number;
}
export const EMAIL_WORKER_SETTINGS: unique symbol = Symbol('EMAIL_WORKER_SETTINGS');

/** GEN-01-B: delay before attempt n+1 after a transient failure of attempt n (bounded; the last attempt fails for good). */
export const EMAIL_RETRY_DELAYS_MILLISECONDS: readonly number[] = [30_000, 120_000, 600_000, 1_800_000];

export function retryDelayAfter(attempts: number): number {
  const index: number = Math.min(Math.max(attempts, 1), EMAIL_RETRY_DELAYS_MILLISECONDS.length) - 1;
  return EMAIL_RETRY_DELAYS_MILLISECONDS[index] ?? EMAIL_RETRY_DELAYS_MILLISECONDS[EMAIL_RETRY_DELAYS_MILLISECONDS.length - 1] ?? 1_800_000;
}

/** GEN-01-B: what one pass did; used by tests and the periodic loop. */
export interface EmailWorkerPass {
  readonly sent: number;
  readonly retried: number;
  readonly failed: number;
}

type Outcome = 'sent' | 'retried' | 'failed';
/** GEN-01-B: sample the server clock at each claim, before sending and after provider completion. */
export type EmailClock = () => Date;

/**
 * GEN-01-B: delivers queued emails after their source transaction committed. Each row is leased (owner + deadline) and
 * every final write is fenced on that lease, so two processes never both finish one row and a crashed worker's expired
 * lease is recovered. Transient failures retry with bounded backoff up to `maxAttempts`; permanent (5xx), stale-content,
 * missing-recipient and integrity failures fail at once. The payload is removed when a row is Sent or Failed.
 */
@Injectable()
export class EmailOutboxWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger: Logger = new Logger('EmailOutboxWorker');
  private readonly owner: string = `worker-${randomUUID()}`;
  private timer: NodeJS.Timeout | null = null;
  private running: boolean = false;

  constructor(
    @InjectModel('EmailOutbox') private readonly outbox: Model<EmailOutboxRecord>,
    @Inject(EMAIL_TRANSPORT) private readonly transport: EmailTransport,
    @Inject(EMAIL_RECIPIENT_DIRECTORY) private readonly recipients: EmailRecipientDirectory,
    @Inject(EMAIL_WORKER_SETTINGS) private readonly settings: EmailWorkerSettings,
  ) {}

  onModuleInit(): void {
    if (!this.settings.enabled || this.settings.intervalMilliseconds <= 0) return;
    this.timer = setInterval((): void => { void this.tick(); }, this.settings.intervalMilliseconds);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  /** GEN-01-B: deliver up to `limit` due rows; each lease and delivery uses the current server time. */
  async runOnce(clock: EmailClock, limit: number): Promise<EmailWorkerPass> {
    if (!this.settings.enabled) return { sent: 0, retried: 0, failed: 0 };
    const counts: Record<Outcome, number> = { sent: 0, retried: 0, failed: 0 };
    for (let index = 0; index < limit; index += 1) {
      const row: EmailOutboxRecord | null = await this.claim(clock());
      if (row === null) break;
      counts[await this.deliver(row, clock)] += 1;
    }
    return counts;
  }

  private async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.runOnce((): Date => new Date(), 20);
    } catch (error: unknown) {
      this.logger.warn(JSON.stringify({ event: 'email_outbox_pass_failed', error: error instanceof Error ? error.name : 'unknown' }));
    } finally {
      this.running = false;
    }
  }

  private claim(now: Date): Promise<EmailOutboxRecord | null> {
    return this.outbox.findOneAndUpdate(
      { state: 'Pending', nextAttemptAt: { $lte: now }, $or: [{ leaseUntil: null }, { leaseUntil: { $lte: now } }] },
      { $set: { leaseOwner: this.owner, leaseUntil: new Date(now.getTime() + this.settings.leaseMilliseconds), updatedAt: now }, $inc: { attempts: 1 } },
      { sort: { nextAttemptAt: 1, _id: 1 }, returnDocument: 'after', timestamps: false },
    ).lean<EmailOutboxRecord>().exec();
  }

  private async deliver(row: EmailOutboxRecord, clock: EmailClock): Promise<Outcome> {
    if (row.payload === null) return this.fail(row, clock(), 'PAYLOAD_MISSING');
    const recipient: EmailRecipient | null = await this.recipients.readEmailRecipient(row.recipientId.toHexString());
    if (recipient === null) return this.fail(row, clock(), 'RECIPIENT_UNAVAILABLE');
    let rendered: RenderedEmail;
    try {
      rendered = renderEmail(row.template, recipient.name, readEmailPayload(this.settings.payloadKey, row.payload));
    } catch (error: unknown) {
      if (error instanceof EmailPayloadIntegrityError) return this.fail(row, clock(), 'PAYLOAD_INTEGRITY');
      if (error instanceof EmailTemplateDataError) return this.fail(row, clock(), 'TEMPLATE_DATA');
      throw error;
    }
    const attemptedAt: Date = clock();
    if (row.payloadExpiresAt !== null && row.payloadExpiresAt.getTime() <= attemptedAt.getTime()) return this.fail(row, attemptedAt, 'PAYLOAD_EXPIRED');
    let providerResponse: string;
    try {
      providerResponse = await this.transport.send({ from: this.settings.from, to: recipient.email, subject: rendered.subject, text: rendered.text, html: rendered.html, messageId: row.messageId });
    } catch (error: unknown) {
      if (!(error instanceof EmailSendError)) throw error;
      if (error.permanent || row.attempts >= this.settings.maxAttempts) return this.fail(row, clock(), error.code);
      return this.retry(row, clock(), error.code);
    }
    const completedAt: Date = clock();
    await this.finish(row, { state: 'Sent', sentAt: completedAt, payload: null, payloadExpiresAt: null, lastErrorCode: null, providerResponse }, completedAt);
    return 'sent';
  }

  private async retry(row: EmailOutboxRecord, now: Date, code: string): Promise<Outcome> {
    this.logger.warn(JSON.stringify({ event: 'email_delivery_retry', outboxId: row._id.toHexString(), attempt: row.attempts, code }));
    await this.finish(row, { nextAttemptAt: new Date(now.getTime() + retryDelayAfter(row.attempts)), lastErrorCode: code }, now);
    return 'retried';
  }

  private async fail(row: EmailOutboxRecord, now: Date, code: string): Promise<Outcome> {
    this.logger.warn(JSON.stringify({ event: 'email_delivery_failed', outboxId: row._id.toHexString(), attempt: row.attempts, code }));
    await this.finish(row, { state: 'Failed', payload: null, payloadExpiresAt: null, lastErrorCode: code }, now);
    return 'failed';
  }

  /** GEN-01-B: release the lease with the outcome, only if this worker still holds it. */
  private async finish(row: EmailOutboxRecord, changes: Readonly<Record<string, unknown>>, now: Date): Promise<void> {
    await this.outbox.updateOne(
      { _id: row._id, state: 'Pending', leaseOwner: this.owner },
      { $set: { ...changes, leaseOwner: null, leaseUntil: null, updatedAt: now } },
      { timestamps: false },
    ).exec();
  }
}
