import { Schema, Types } from 'mongoose';
import type { RegistrationConsent } from '../registration-consent';
import type { ExternalIdentityProvider } from './external-identity.schema';

export interface OAuthTransactionRecord {
  _id: Types.ObjectId;
  provider: ExternalIdentityProvider;
  stateDigest: string;
  browserBindingDigest: string;
  nonceDigest: string;
  codeVerifier: string;
  registrationConsent: RegistrationConsent | null;
  returnTo: string | null;
  claimedAt: Date | null;
  stagedAt?: Date;
  createdAt: Date;
  expiresAt: Date;
}

const consentSchema = new Schema<RegistrationConsent>({
  acceptedAt: { type: Date, required: true },
  termsVersion: { type: String, required: true },
  privacyVersion: { type: String, required: true },
}, {
  _id: false,
  strict: 'throw',
  versionKey: false,
});

const digestPattern = /^[a-f0-9]{64}$/;
const verifierPattern = /^[A-Za-z0-9._~-]{43,128}$/;

/** Short-lived OAuth handshake; consumption must be atomic and check expiry. */
export const OAuthTransactionSchema = new Schema<OAuthTransactionRecord>({
  provider: { type: String, required: true, enum: ['google'] },
  stateDigest: { type: String, required: true, match: digestPattern, select: false },
  browserBindingDigest: { type: String, required: true, match: digestPattern, select: false },
  nonceDigest: { type: String, required: true, match: digestPattern, select: false },
  codeVerifier: { type: String, required: true, match: verifierPattern, select: false },
  registrationConsent: { type: consentSchema, default: null },
  returnTo: { type: String, maxlength: 2048, default: null },
  claimedAt: { type: Date, default: null },
  stagedAt: { type: Date },
  createdAt: { type: Date, required: true },
  expiresAt: { type: Date, required: true },
}, {
  collection: 'oauthTransactions',
  strict: 'throw',
  autoIndex: false,
  autoCreate: false,
  versionKey: false,
});

OAuthTransactionSchema.index({ stateDigest: 1 }, { unique: true });
OAuthTransactionSchema.index(
  { browserBindingDigest: 1 },
  { unique: true },
);
OAuthTransactionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
