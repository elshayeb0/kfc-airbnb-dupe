import { Schema, Types } from 'mongoose';
import type { GoogleIdentity } from '../external-auth/google-auth.provider';
import type { RegistrationConsent } from '../registration-consent';

export interface OAuthCompletionRecord {
  _id: Types.ObjectId;
  ticketDigest: string;
  browserBindingDigest: string;
  identity: GoogleIdentity;
  registrationConsent: RegistrationConsent | null;
  returnTo: string | null;
  createdAt: Date;
  expiresAt: Date;
}

const identitySchema = new Schema<GoogleIdentity>({
  provider: {
    type: String,
    required: true,
    enum: ['google'],
  },
  providerSubject: {
    type: String,
    required: true,
    maxlength: 255,
  },
  email: {
    type: String,
    maxlength: 254,
    default: null,
  },
  emailVerified: {
    type: Boolean,
    required: true,
  },
  authoritativeEmail: {
    type: Boolean,
    required: true,
  },
  name: {
    type: String,
    maxlength: 100,
    default: null,
  },
}, {
  _id: false,
  strict: 'throw',
  versionKey: false,
});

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

export const OAuthCompletionSchema =
  new Schema<OAuthCompletionRecord>({
    ticketDigest: {
      type: String,
      required: true,
      match: digestPattern,
      select: false,
    },
    browserBindingDigest: {
      type: String,
      required: true,
      match: digestPattern,
      select: false,
    },
    identity: {
      type: identitySchema,
      required: true,
      select: false,
    },
    registrationConsent: {
      type: consentSchema,
      default: null,
    },
    returnTo: {
      type: String,
      maxlength: 2048,
      default: null,
    },
    createdAt: {
      type: Date,
      required: true,
    },
    expiresAt: {
      type: Date,
      required: true,
    },
  }, {
    collection: 'oauthCompletions',
    strict: 'throw',
    autoIndex: false,
    autoCreate: false,
    versionKey: false,
  });

OAuthCompletionSchema.index(
  { ticketDigest: 1 },
  { unique: true },
);

OAuthCompletionSchema.index(
  { browserBindingDigest: 1 },
);

OAuthCompletionSchema.index(
  { expiresAt: 1 },
  { expireAfterSeconds: 0 },
);
