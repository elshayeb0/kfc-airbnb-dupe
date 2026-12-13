import { PLATFORM_CURRENCY } from '../../../platform/money';
import { ModelDefinition } from '@nestjs/mongoose';
import { Schema } from 'mongoose';
import { PaymentRecord, PaymentIntentAttemptRecord, PaymentRequestKeyRecord, RefundPolicyBasis, RefundRecord, StripeEventReceiptRecord, PendingPaymentActionRecord, ModificationPaymentTerms } from '../payment.types';

const text = { type: String, required: true, trim: true, minlength: 1, maxlength: 250 } as const;
const objectId = { type: Schema.Types.ObjectId, required: true, immutable: true } as const;
const nullableObjectId = { type: Schema.Types.ObjectId, default: null } as const;
const integer = { type: Number, required: true, min: 0, max: Number.MAX_SAFE_INTEGER, validate: Number.isSafeInteger } as const;
const positiveInteger = { ...integer, min: 1 } as const;
const nullableDate = { type: Date, default: null } as const;
const nullableText = { type: String, default: null, trim: true, minlength: 1, maxlength: 250 } as const;
const bookingKind = { ...text, enum: ['Flight', 'Hotel'], immutable: true } as const;
const currency = { ...text, enum: [PLATFORM_CURRENCY], immutable: true } as const;
const modificationId = { type: Schema.Types.ObjectId, immutable: true, default: undefined } as const;
const modificationTermsSchema = new Schema<ModificationPaymentTerms>({
    originalTotalMinor: { ...positiveInteger, immutable: true },
    replacementTotalMinor: { ...positiveInteger, immutable: true },
    quoteFingerprint: { type: String, required: true, match: /^[a-f0-9]{64}$/, immutable: true },
    deadline: { type: Date, required: true, immutable: true },
}, { _id: false, strict: 'throw' });
const paymentSchema = new Schema<PaymentRecord>({
    modificationId, modificationTerms: { type: modificationTermsSchema, immutable: true, default: undefined },
    bookingKind, bookingId: objectId, payerId: objectId, amountMinor: { ...positiveInteger, immutable: true }, currency,
    state: { ...text, enum: ['Pending', 'Succeeded'] }, activeAttemptId: nullableObjectId, successfulAttemptId: nullableObjectId, revision: integer
}, { collection: 'payments', timestamps: true, strict: 'throw' });
// Missing modificationId is the original payment slot; each adjustment has its own identity.
paymentSchema.index({ bookingKind: 1, bookingId: 1, modificationId: 1 }, { unique: true });
paymentSchema.index({ modificationId: 1 }, { unique: true, partialFilterExpression: { modificationId: { $type: 'objectId' } } });
paymentSchema.index({ payerId: 1, createdAt: -1, _id: -1 });

const attemptSchema = new Schema<PaymentIntentAttemptRecord>({
    paymentId: objectId, sequence: { ...positiveInteger, immutable: true }, stripePaymentIntentId: nullableText,
    stripeStatus: { ...nullableText, enum: ['requires_payment_method', 'requires_confirmation', 'requires_action', 'processing', 'requires_capture', 'canceled', 'succeeded', null] },
    providerCreateKey: { ...text, immutable: true }, lastAttemptOutcome: { ...nullableText, enum: ['Pending', 'Succeeded', 'Failed', null] },
    lastErrorCode: nullableText, succeededAt: nullableDate, cancelledAt: nullableDate, revision: integer
}, { collection: 'paymentIntentAttempts', timestamps: true, strict: 'throw' });
attemptSchema.index({ paymentId: 1, sequence: 1 }, { unique: true });
attemptSchema.index({ providerCreateKey: 1 }, { unique: true });
attemptSchema.index({ stripePaymentIntentId: 1 }, { unique: true, partialFilterExpression: { stripePaymentIntentId: { $type: 'string' } } });

const policyBasisSchema = new Schema<RefundPolicyBasis>({
    policyVersion: { ...integer, required: false, default: null, validate: (value: number | null): boolean => value === null || Number.isSafeInteger(value) },
    remainingDays: { ...integer, required: false, default: null, validate: (value: number | null): boolean => value === null || Number.isSafeInteger(value) },
    refundPercentage: { type: Number, required: true, min: 0, max: 100 }, quotedAt: { type: Date, required: true }
}, { _id: false, strict: 'throw' });
const refundSchema = new Schema<RefundRecord>({
    modificationId, modificationTerms: { type: modificationTermsSchema, immutable: true, default: undefined },
    paymentId: objectId, paymentIntentAttemptId: objectId, bookingKind, bookingId: objectId, recipientId: objectId,
    operationKey: { ...text, immutable: true }, amountMinor: { ...positiveInteger, immutable: true }, currency,
    reason: { ...text, immutable: true, enum: ['UserCancellation', 'ProviderCancellation', 'ExpiredBookingPayment', 'InvalidatedBookingPayment', 'UnconfirmableBookingPayment', 'FlightFareDifference', 'UnappliedFlightModification'] },
    invalidationCause: { ...nullableText, immutable: true, enum: ['FlightCancelled', 'TravellerIneligible', 'ProviderDeactivated', null] },
    policyBasis: { type: policyBasisSchema, required: true, immutable: true }, status: { ...text, enum: ['Pending', 'Refunded', 'Failed'] },
    stripeRefundId: nullableText, providerStatusVerifiedAt: nullableDate, lastErrorCode: nullableText, completedAt: nullableDate, revision: integer
}, { collection: 'refunds', timestamps: true, strict: 'throw' });
refundSchema.index({ paymentId: 1, modificationId: 1 }, { unique: true });
refundSchema.index({ modificationId: 1, bookingId: 1 });
refundSchema.index({ operationKey: 1 }, { unique: true });
refundSchema.index({ stripeRefundId: 1 }, { unique: true, partialFilterExpression: { stripeRefundId: { $type: 'string' } } });
refundSchema.index({ bookingKind: 1, bookingId: 1 });
refundSchema.index({ recipientId: 1, createdAt: -1, _id: -1 });

const receiptSchema = new Schema<StripeEventReceiptRecord>({
    stripeEventId: { ...text, immutable: true }, eventType: { ...text, immutable: true }, providerObjectId: { ...text, immutable: true },
    providerEventOccurredAt: { type: Date, required: true, immutable: true }, receivedAt: { type: Date, required: true, immutable: true }, processedAt: nullableDate,
    state: { ...text, enum: ['Received', 'Processing', 'Processed', 'Failed'] }, attemptCount: integer, nextAttemptAt: nullableDate,
    leaseToken: nullableText, leaseUntil: nullableDate, leaseGeneration: integer, lastErrorCode: nullableText, correlationId: text
}, { collection: 'stripeEventReceipts', timestamps: true, strict: 'throw' });
receiptSchema.index({ stripeEventId: 1 }, { unique: true });
receiptSchema.index({ state: 1, nextAttemptAt: 1, leaseUntil: 1, _id: 1 });

const actionSchema = new Schema<PendingPaymentActionRecord>({
    paymentId: objectId, paymentIntentAttemptId: objectId, refundId: { ...nullableObjectId, immutable: true },
    kind: { ...text, enum: ['CreateIntent', 'CancelIntent', 'IssueRefund'], immutable: true }, operationKey: { ...text, immutable: true },
    state: { ...text, enum: ['Pending', 'Processing', 'Succeeded', 'Failed'] }, attemptCount: integer, nextAttemptAt: nullableDate,
    leaseToken: nullableText, leaseUntil: nullableDate, leaseGeneration: integer, lastErrorCode: nullableText, correlationId: text,
    firstSubmittedAt: nullableDate, lastAttemptAt: nullableDate, reconciliationRequired: { type: Boolean, required: true }
}, { collection: 'pendingPaymentActions', timestamps: true, strict: 'throw' });
actionSchema.index({ operationKey: 1 }, { unique: true });
actionSchema.index({ state: 1, nextAttemptAt: 1, leaseUntil: 1, _id: 1 });
actionSchema.index({ paymentId: 1, kind: 1 });

const requestKeySchema = new Schema<PaymentRequestKeyRecord>({
    actorId: objectId, operation: { ...text, enum: ['AcceptPolicies', 'CreatePayment', 'RetryPayment'], immutable: true },
    requestKey: { type: String, required: true, minlength: 1, maxlength: 128, match: /^[\x21-\x7e]+$/, immutable: true },
    requestFingerprint: { type: String, required: true, minlength: 64, maxlength: 64, match: /^[a-f0-9]{64}$/, immutable: true },
    paymentId: nullableObjectId, paymentIntentAttemptId: nullableObjectId, completedAt: nullableDate
}, { collection: 'paymentRequestKeys', timestamps: true, strict: 'throw' });
// PAY-01/02: one HTTP idempotency record per authenticated actor, operation and Idempotency-Key.
requestKeySchema.index({ actorId: 1, operation: 1, requestKey: 1 }, { unique: true });

/** PAY-01/02/03/04: private operational metadata under the user-approved C-03 interpretation. */
export const paymentDefinitions: ModelDefinition[] = [
    { name: 'Payment', schema: paymentSchema }, { name: 'PaymentIntentAttempt', schema: attemptSchema },
    { name: 'Refund', schema: refundSchema }, { name: 'StripeEventReceipt', schema: receiptSchema }, { name: 'PendingPaymentAction', schema: actionSchema },
    { name: 'PaymentRequestKey', schema: requestKeySchema }
];

const leaseRule: Record<string, unknown> = { $expr: { $and: [
    { $eq: [{ $eq: ['$leaseToken', null] }, { $eq: ['$leaseUntil', null] }] },
    { $eq: [{ $eq: ['$state', 'Processing'] }, { $ne: ['$leaseToken', null] }] }
] } };
/** Explicit setup backstops local invariants; cross-record financial checks remain owning operations. */
export const paymentCollectionRules: Readonly<Record<string, Record<string, unknown>>> = {
    Payment: { $expr: { $and: [
        { $eq: [{ $eq: ['$state', 'Succeeded'] }, { $ne: ['$successfulAttemptId', null] }] },
        { $cond: [{ $eq: [{ $type: '$modificationId' }, 'objectId'] }, { $and: [
            { $eq: ['$bookingKind', 'Flight'] }, { $eq: [{ $type: '$modificationTerms' }, 'object'] },
            { $gt: ['$modificationTerms.replacementTotalMinor', '$modificationTerms.originalTotalMinor'] },
            { $eq: ['$amountMinor', { $subtract: ['$modificationTerms.replacementTotalMinor', '$modificationTerms.originalTotalMinor'] }] },
        ] }, { $and: [
            { $in: [{ $type: '$modificationId' }, ['missing', 'null']] },
            { $in: [{ $type: '$modificationTerms' }, ['missing', 'null']] },
        ] }] },
    ] } },
    PaymentIntentAttempt: { $expr: { $and: [
        { $eq: [{ $eq: ['$stripeStatus', 'succeeded'] }, { $ne: ['$succeededAt', null] }] },
        { $eq: [{ $eq: ['$stripeStatus', 'canceled'] }, { $ne: ['$cancelledAt', null] }] },
        { $or: [{ $eq: ['$stripeStatus', null] }, { $ne: ['$stripePaymentIntentId', null] }] }
    ] } },
    Refund: { $expr: { $and: [
        { $eq: [{ $in: ['$reason', ['FlightFareDifference', 'UnappliedFlightModification']] }, { $eq: [{ $type: '$modificationId' }, 'objectId'] }] },
        { $or: [{ $not: [{ $in: ['$reason', ['FlightFareDifference', 'UnappliedFlightModification']] }] }, { $eq: ['$bookingKind', 'Flight'] }] },
        { $eq: [{ $eq: ['$reason', 'FlightFareDifference'] }, { $eq: [{ $type: '$modificationTerms' }, 'object'] }] },
        { $cond: [{ $eq: ['$reason', 'FlightFareDifference'] }, { $and: [
            { $gt: ['$modificationTerms.originalTotalMinor', '$modificationTerms.replacementTotalMinor'] },
            { $lte: ['$amountMinor', { $subtract: ['$modificationTerms.originalTotalMinor', '$modificationTerms.replacementTotalMinor'] }] },
            { $eq: ['$policyBasis.policyVersion', null] }, { $eq: ['$policyBasis.remainingDays', null] },
        ] }, { $in: [{ $type: '$modificationTerms' }, ['missing', 'null']] }] },
        { $cond: [{ $eq: ['$policyBasis.policyVersion', null] }, true, { $eq: ['$policyBasis.policyVersion', { $trunc: '$policyBasis.policyVersion' }] }] },
        { $cond: [{ $eq: ['$policyBasis.remainingDays', null] }, true, { $eq: ['$policyBasis.remainingDays', { $trunc: '$policyBasis.remainingDays' }] }] },
        { $eq: [{ $eq: ['$reason', 'InvalidatedBookingPayment'] }, { $ne: ['$invalidationCause', null] }] },
        { $or: [{ $eq: ['$status', 'Pending'] }, { $and: [{ $ne: ['$providerStatusVerifiedAt', null] }, { $ne: ['$stripeRefundId', null] }] }] },
        { $eq: [{ $eq: ['$status', 'Refunded'] }, { $ne: ['$completedAt', null] }] },
        { $or: [{ $eq: ['$reason', 'UserCancellation'] }, { $eq: ['$policyBasis.refundPercentage', 100] }] }
    ] } },
    StripeEventReceipt: { $and: [leaseRule, { $expr: { $eq: [{ $eq: ['$state', 'Processed'] }, { $ne: ['$processedAt', null] }] } }] },
    PendingPaymentAction: { $and: [leaseRule, { $expr: { $eq: [{ $eq: ['$kind', 'IssueRefund'] }, { $ne: ['$refundId', null] }] } }] },
    // A bound payment generation always comes with its payment; binding may precede completion.
    PaymentRequestKey: { $expr: { $and: [
        { $eq: [{ $eq: ['$paymentIntentAttemptId', null] }, { $eq: ['$paymentId', null] }] }
    ] } }
};
