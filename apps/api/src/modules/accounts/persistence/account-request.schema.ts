import { Schema, Types } from 'mongoose';
import { AccountStatus, Role, roles } from '../actor';

export interface AccountRequestRecord {
  actorId: Types.ObjectId;
  operation: 'ResetPassword' | 'CreateModerator';
  requestKey: string;
  fingerprint: string;
  passwordVerifier: string;
  response: { id: string; name: string; email: string; phone: string | null; preferredCurrency: string; role: Role; status: AccountStatus; registeredAt: Date };
}
const responseSchema = new Schema({
  id: { type: String, required: true }, name: { type: String, required: true }, email: { type: String, required: true },
  phone: { type: String, default: null }, preferredCurrency: { type: String, required: true },
  role: { type: String, enum: roles, required: true }, status: { type: String, enum: ['Active', 'Suspended', 'Deactivated'], required: true },
  registeredAt: { type: Date, required: true }
}, { _id: false, strict: 'throw', versionKey: false });
export const AccountRequestSchema: Schema<AccountRequestRecord> = new Schema<AccountRequestRecord>({
  actorId: { type: Schema.Types.ObjectId, required: true }, operation: { type: String, enum: ['ResetPassword', 'CreateModerator'], required: true },
  requestKey: { type: String, required: true, match: /^[\x21-\x7e]{1,128}$/ }, fingerprint: { type: String, required: true, match: /^[a-f0-9]{64}$/ },
  passwordVerifier: { type: String, required: true, select: false, match: /^scrypt-v1\$[a-f0-9]{32}\$[a-f0-9]{128}$/ },
  response: { type: responseSchema, required: true }
}, { collection: 'accountRequestKeys', timestamps: true, strict: 'throw', versionKey: false });
AccountRequestSchema.index({ actorId: 1, operation: 1, requestKey: 1 }, { unique: true });
