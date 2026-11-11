import { Schema } from 'mongoose';

const integer = { type: Number, required: true, min: 0, max: Number.MAX_SAFE_INTEGER, validate: Number.isSafeInteger } as const;
const invalidationSchema = new Schema({
  sourceKind: { type: String, required: true, enum: ['User', 'Airline', 'Hotel', 'Flight'] },
  sourceId: { type: Schema.Types.ObjectId, required: true }, sourceEligibilityEpoch: integer,
  effectiveAt: { type: Date, required: true }, reason: { type: String, required: true, enum: ['FlightCancelled', 'TravellerIneligible', 'ProviderDeactivated'] },
}, { _id: false, strict: 'throw' });
export const bookingEvidenceFields = {
  holdCreatedAtEpochSeconds: { ...integer, immutable: true }, holdExpiresAtEpochSeconds: { ...integer, immutable: true },
  ownerEligibilityEpoch: { ...integer, immutable: true }, invalidation: { type: invalidationSchema, default: null }, inventoryReleasedAt: { type: Date, default: null },
} as const;
export interface HoldClockEvidence {
  readonly holdCreatedAtEpochSeconds: number;
  readonly holdExpiresAtEpochSeconds: number;
  readonly holdExpiresAt: Date;
}
/** GEN-11, HTL-18: use one UTC-second clock and an exact ten-minute deadline. */
export function hasValidHoldClock(hold: HoldClockEvidence): boolean {
  return Number.isSafeInteger(hold.holdCreatedAtEpochSeconds) && hold.holdCreatedAtEpochSeconds >= 0
    && hold.holdExpiresAtEpochSeconds === hold.holdCreatedAtEpochSeconds + 600
    && hold.holdExpiresAt instanceof Date && hold.holdExpiresAt.getTime() === hold.holdExpiresAtEpochSeconds * 1000;
}
export function bookingClockExpression(): Record<string, unknown> {
  return { $and: [
    { $in: [{ $type: '$inventoryReleasedAt' }, ['date', 'null']] },
    { $eq: ['$holdExpiresAtEpochSeconds', { $add: ['$holdCreatedAtEpochSeconds', 600] }] },
    { $eq: [{ $toLong: '$holdExpiresAt' }, { $multiply: ['$holdExpiresAtEpochSeconds', 1000] }] },
    { $or: [{ $eq: [{ $type: '$invalidation' }, 'null'] }, { $and: [
      { $in: ['$status', ['PendingPayment', 'Expired']] }, { $eq: [{ $type: '$inventoryReleasedAt' }, 'date'] },
      { $lte: ['$invalidation.effectiveAt', '$inventoryReleasedAt'] },
      { $lt: ['$invalidation.effectiveAt', '$holdExpiresAt'] },
      { $switch: { branches: [
        { case: { $eq: ['$invalidation.reason', 'TravellerIneligible'] }, then: { $eq: ['$invalidation.sourceKind', 'User'] } },
        { case: { $eq: ['$invalidation.reason', 'FlightCancelled'] }, then: { $eq: ['$invalidation.sourceKind', 'Flight'] } },
      ], default: { $in: ['$invalidation.sourceKind', ['Airline', 'Hotel']] } } },
    ] }] },
  ] };
}

export interface HeldPaymentEvidence extends HoldClockEvidence {
  readonly status: 'PendingPayment' | 'Confirmed' | 'Completed' | 'Expired' | 'Cancelled';
  readonly invalidation: { readonly effectiveAt: Date } | null;
  readonly inventoryReleasedAt: Date | null;
  readonly claimsStillOwned: boolean;
  readonly capturedEpochsStillEligible: boolean;
}
/** GEN-11, FLT-06, HTL-18: provider success must precede the original deadline and cannot revive released or invalidated inventory. */
export function isHeldPaymentEligible(evidence: HeldPaymentEvidence, providerSucceededAt: Date): boolean {
  return hasValidHoldClock(evidence) && evidence.status === 'PendingPayment' && evidence.invalidation === null
    && evidence.inventoryReleasedAt === null && evidence.claimsStillOwned && evidence.capturedEpochsStillEligible
    && providerSucceededAt.getTime() >= evidence.holdCreatedAtEpochSeconds * 1000
    && providerSucceededAt.getTime() < evidence.holdExpiresAtEpochSeconds * 1000;
}
