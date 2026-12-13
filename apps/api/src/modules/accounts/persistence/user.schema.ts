import { eligibilityFields } from '../../../database/eligibility';
import { HydratedDocument, Schema, Types } from 'mongoose';
import { AccountStatus, Role, roles } from '../actor';
export interface UserRecord {
  _id: Types.ObjectId; name: string; email: string; emailNormalized: string; passwordHash: string | null;
  phone: string | null; preferredCurrency: string; role: Role; status: AccountStatus;
  moderatorAssignment: { kind: 'Airline' | 'Hotel'; providerId: Types.ObjectId } | null;
  registrationConsent: { acceptedAt: Date; termsVersion: string; privacyVersion: string } | null;
  mustChangePassword: boolean; failedLoginCount: number; lockedUntil: Date | null;
  /** ACC-02: when the account proved control of its email; null until verified, never invented for older accounts. */
  emailVerifiedAt: Date | null;
  eligibilityEpoch: number; eligibilityChangedAt: Date;
  revision: number; createdAt: Date; updatedAt: Date;
}
const assignment = new Schema({ kind: { type: String, enum: ['Airline', 'Hotel'], required: true }, providerId: { type: Schema.Types.ObjectId, required: true } }, { _id: false, strict: 'throw', versionKey: false });
const consent = new Schema({ acceptedAt: { type: Date, required: true }, termsVersion: { type: String, required: true }, privacyVersion: { type: String, required: true } }, { _id: false, strict: 'throw', versionKey: false });
/** ACC-01/11/13/18/19: identity is private; privilege fields never come from registration DTOs. */
export const UserSchema: Schema<UserRecord> = new Schema<UserRecord>({
  ...eligibilityFields,
  name: { type: String, required: true, maxlength: 100 }, email: { type: String, required: true, maxlength: 254 },
  emailNormalized: { type: String, required: true }, passwordHash: { type: String, minlength: 1, select: false },
  phone: { type: String, default: null }, preferredCurrency: { type: String, required: true, enum: ['USD', 'EGP', 'AED', 'GBP', 'EUR', 'JPY', 'SAR'] },
  role: { type: String, enum: roles, required: true }, status: { type: String, enum: ['Active', 'Suspended', 'Deactivated'], required: true },
  moderatorAssignment: { type: assignment, default: null },
  registrationConsent: { type: consent, default: null },
  mustChangePassword: { type: Boolean, required: true }, failedLoginCount: { type: Number, min: 0, required: true, validate: Number.isInteger },
  lockedUntil: { type: Date, default: null }, emailVerifiedAt: { type: Date, default: null }, revision: { type: Number, min: 0, required: true, validate: Number.isInteger },
}, { collection: 'users', timestamps: true, strict: 'throw', autoIndex: false, autoCreate: false, versionKey: false });
UserSchema.index({ emailNormalized: 1 }, { unique: true });
UserSchema.index({ role: 1, status: 1, createdAt: -1 });

UserSchema.pre('validate', function(this: HydratedDocument<UserRecord>): void {
  // Credential absence must be explicit, never inferred from missing history.
  if (this.isNew && this.passwordHash === undefined) {
    this.invalidate('passwordHash', 'Password credential must be explicitly supplied or null');
  }
  if (this.passwordHash === null && (this.role !== 'RegisteredUser' || this.mustChangePassword)) {
    this.invalidate('passwordHash', 'Only travellers without mandatory password changes may have no password');
  }

  const assignment = this.moderatorAssignment;
  const validAssignment: boolean = this.role === 'AirlineModerator' ? assignment?.kind === 'Airline' : this.role === 'HotelModerator' ? assignment?.kind === 'Hotel' : assignment === null;
  if (!validAssignment) this.invalidate('moderatorAssignment', 'Assignment must match the moderator role');
  if (this.role === 'RegisteredUser' ? this.registrationConsent === null : this.registrationConsent !== null) this.invalidate('registrationConsent', 'Traveller consent is required only for registered users');
});

/** ACC-01/12/15/16: account roles, consent and status evidence remain coherent for raw writes. */
export const accountCollectionRules: Readonly<Record<string, Record<string, unknown>>> = {
  User: { $expr: { $and: [
    { $or: [
      { $eq: [{ $type: '$passwordHash' }, 'string'] },
      { $and: [
        { $eq: [{ $type: '$passwordHash' }, 'null'] },
        { $eq: ['$role', 'RegisteredUser'] },
        { $eq: ['$mustChangePassword', false] },
      ] },
    ] },
    { $cond: [{ $eq: ['$role', 'RegisteredUser'] }, { $eq: [{ $type: '$registrationConsent' }, 'object'] }, { $eq: [{ $type: '$registrationConsent' }, 'null'] }] },
    { $switch: { branches: [
      { case: { $eq: ['$role', 'AirlineModerator'] }, then: { $eq: ['$moderatorAssignment.kind', 'Airline'] } },
      { case: { $eq: ['$role', 'HotelModerator'] }, then: { $eq: ['$moderatorAssignment.kind', 'Hotel'] } },
    ], default: { $eq: [{ $type: '$moderatorAssignment' }, 'null'] } } },
  ] } },
};
