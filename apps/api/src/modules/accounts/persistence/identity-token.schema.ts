import { Schema, Types } from 'mongoose';

/** ACC-02/ACC-07: the two single-use email identity purposes. */
export const identityTokenPurposes = ['EmailVerification', 'PasswordReset'] as const;
export type IdentityTokenPurpose = typeof identityTokenPurposes[number];

/**
 * ACC-02/ACC-07: one issued email token. Only the SHA-256 digest of the random token is stored; the token itself exists
 * only in the encrypted outbox payload until the email is sent. A token is usable while unconsumed, not superseded by a
 * newer token of the same purpose, and before `expiresAt` (checked by the operation, never by TTL).
 */
export interface IdentityTokenRecord {
  readonly _id: Types.ObjectId;
  readonly userId: Types.ObjectId;
  readonly purpose: IdentityTokenPurpose;
  readonly digest: string;
  readonly expiresAt: Date;
  readonly consumedAt: Date | null;
  readonly supersededAt: Date | null;
  readonly createdAt: Date;
}

export const IdentityTokenSchema: Schema<IdentityTokenRecord> = new Schema<IdentityTokenRecord>({
  userId: { type: Schema.Types.ObjectId, required: true, immutable: true },
  purpose: { type: String, enum: identityTokenPurposes, required: true, immutable: true },
  digest: { type: String, required: true, immutable: true, match: /^[0-9a-f]{64}$/ },
  expiresAt: { type: Date, required: true, immutable: true },
  consumedAt: { type: Date, default: null },
  supersededAt: { type: Date, default: null },
}, { collection: 'identityTokens', timestamps: { createdAt: true, updatedAt: false }, strict: 'throw', autoIndex: false, autoCreate: false, versionKey: false });
/** ACC-02/ACC-07: a digest identifies exactly one token. */
IdentityTokenSchema.index({ digest: 1 }, { unique: true });
/** ACC-02/ACC-07: newest token per account and purpose (cooldown and supersession). */
IdentityTokenSchema.index({ userId: 1, purpose: 1, createdAt: -1 });
