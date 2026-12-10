import { Schema, Types } from 'mongoose';
export interface SessionRecord {
  _id: Types.ObjectId; userId: Types.ObjectId; refreshTokenHash: string;
  oauthBindingDigest?: string;
  lastAuthenticatedAt: Date; expiresAt: Date; revokedAt: Date | null; revision: number;
}
/** ACC-06/19: authorization compares expiry; no reliance on TTL cleanup for correctness. */
export const SessionSchema = new Schema<SessionRecord>({
  userId: { type: Schema.Types.ObjectId, required: true }, refreshTokenHash: { type: String, required: true, select: false },
  // Private correlation for Google authentication lifecycle invalidation.
  oauthBindingDigest: {
    type: String,
    match: /^[a-f0-9]{64}$/,
    select: false,
  },
  lastAuthenticatedAt: { type: Date, required: true }, expiresAt: { type: Date, required: true }, revokedAt: { type: Date, default: null },
  revision: { type: Number, min: 0, required: true, validate: Number.isInteger },
}, { collection: 'authSessions', strict: 'throw', autoIndex: false, autoCreate: false, versionKey: false });
SessionSchema.index({ userId: 1, revokedAt: 1, expiresAt: 1 });
SessionSchema.index({ refreshTokenHash: 1 }, { unique: true });

SessionSchema.index(
  { oauthBindingDigest: 1 },
  {
    unique: true,
    partialFilterExpression: {
      oauthBindingDigest: { $type: 'string' },
    },
  },
);
