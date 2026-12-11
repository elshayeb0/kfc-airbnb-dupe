import { Schema, Types } from 'mongoose';

export type ExternalIdentityProvider = 'google';

export interface ExternalIdentityRecord {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  provider: ExternalIdentityProvider;
  providerSubject: string;
  createdAt: Date;
  updatedAt: Date;
}

/** Provider identity is stable independently of the user's email address. */
export const ExternalIdentitySchema = new Schema<ExternalIdentityRecord>({
  userId: { type: Schema.Types.ObjectId, required: true },
  provider: { type: String, required: true, enum: ['google'] },
  providerSubject: { type: String, required: true, maxlength: 255 },
}, {
  collection: 'externalIdentities',
  timestamps: true,
  strict: 'throw',
  autoIndex: false,
  autoCreate: false,
  versionKey: false,
});

ExternalIdentitySchema.index(
  { provider: 1, providerSubject: 1 },
  { unique: true },
);

ExternalIdentitySchema.index({ userId: 1 });
