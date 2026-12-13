import { Schema, Types } from 'mongoose';

/** GEN-01-B: every email the platform sends; ACC-02/ACC-07 token emails, GEN-01 notification copies, moderator invitations. */
export const emailTemplates = ['EmailVerification', 'PasswordReset', 'Notification', 'ModeratorInvitation'] as const;
export type EmailTemplate = typeof emailTemplates[number];
export const emailOutboxStates = ['Pending', 'Sent', 'Failed'] as const;
export type EmailOutboxState = typeof emailOutboxStates[number];

/**
 * GEN-01-B: queued content. `Sealed` holds AES-256-GCM ciphertext of a token-bearing payload (key only on the server);
 * `Open` holds plain JSON of safe minimal facts. The whole payload is removed (null) once the email is Sent or Failed.
 */
export interface EmailPayloadRecord {
  readonly protection: 'Sealed' | 'Open';
  readonly iv: string | null;
  readonly tag: string | null;
  readonly data: string;
}

/**
 * GEN-01-B: one durable email delivery. `deliveryKey` is unique per source event, so a replayed enqueue cannot queue a
 * second message; `messageId` is fixed at enqueue and reused on every retry. A worker leases a Pending row
 * (`leaseOwner`, `leaseUntil`) before sending; an expired lease is recovered by any worker.
 */
export interface EmailOutboxRecord {
  readonly _id: Types.ObjectId;
  readonly deliveryKey: string;
  readonly recipientId: Types.ObjectId;
  readonly template: EmailTemplate;
  readonly payload: EmailPayloadRecord | null;
  readonly payloadExpiresAt: Date | null;
  readonly state: EmailOutboxState;
  readonly attempts: number;
  readonly nextAttemptAt: Date;
  readonly leaseOwner: string | null;
  readonly leaseUntil: Date | null;
  readonly lastErrorCode: string | null;
  readonly messageId: string;
  readonly sentAt: Date | null;
  /** The SMTP server's final reply for a Sent row (printable, at most 200 characters); operational evidence only. */
  readonly providerResponse: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

const payloadSchema = new Schema<EmailPayloadRecord>({
  protection: { type: String, enum: ['Sealed', 'Open'], required: true },
  iv: { type: String, default: null }, tag: { type: String, default: null },
  data: { type: String, required: true, maxlength: 20_000 },
}, { _id: false, strict: 'throw' });

export const EmailOutboxSchema: Schema<EmailOutboxRecord> = new Schema<EmailOutboxRecord>({
  deliveryKey: { type: String, required: true, trim: true, minlength: 1, maxlength: 200, immutable: true },
  recipientId: { type: Schema.Types.ObjectId, required: true, immutable: true },
  template: { type: String, enum: emailTemplates, required: true, immutable: true },
  payload: { type: payloadSchema, default: null },
  payloadExpiresAt: { type: Date, default: null },
  state: { type: String, enum: emailOutboxStates, required: true },
  attempts: { type: Number, required: true, min: 0, max: Number.MAX_SAFE_INTEGER, validate: Number.isSafeInteger },
  nextAttemptAt: { type: Date, required: true },
  leaseOwner: { type: String, default: null, maxlength: 100 },
  leaseUntil: { type: Date, default: null },
  lastErrorCode: { type: String, default: null, maxlength: 100 },
  messageId: { type: String, required: true, immutable: true, maxlength: 300 },
  sentAt: { type: Date, default: null },
  providerResponse: { type: String, default: null, maxlength: 200 },
}, { collection: 'emailOutbox', timestamps: true, strict: 'throw' });
/** GEN-01-B: one queued message per source event and recipient. */
EmailOutboxSchema.index({ deliveryKey: 1 }, { unique: true });
/** GEN-01-B: the worker's claim query (Pending rows due now). */
EmailOutboxSchema.index({ state: 1, nextAttemptAt: 1, _id: 1 });
