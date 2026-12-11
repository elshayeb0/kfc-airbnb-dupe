import { Types } from 'mongoose';

export type BookingKind = 'Flight' | 'Hotel';
export type PaymentState = 'Pending' | 'Succeeded';
export type PaymentIntentStatus = 'requires_payment_method' | 'requires_confirmation' | 'requires_action' | 'processing' | 'requires_capture' | 'canceled' | 'succeeded';
export type AttemptOutcome = 'Pending' | 'Succeeded' | 'Failed';
export type RefundStatus = 'Pending' | 'Refunded' | 'Failed';
export type RefundReason = 'UserCancellation' | 'ProviderCancellation' | 'ExpiredBookingPayment' | 'InvalidatedBookingPayment' | 'UnconfirmableBookingPayment' | 'FlightFareDifference' | 'UnappliedFlightModification';
export type HoldInvalidationCause = 'FlightCancelled' | 'TravellerIneligible' | 'ProviderDeactivated';
export type PaymentActionKind = 'CreateIntent' | 'CancelIntent' | 'IssueRefund';
export type PaymentActionState = 'Pending' | 'Processing' | 'Succeeded' | 'Failed';
export type StripeReceiptState = 'Received' | 'Processing' | 'Processed' | 'Failed';

/** Additional capture identity; absent for the initial booking payment. */
export interface ModificationPaymentTerms {
    readonly originalTotalUsdMinor: number;
    readonly replacementTotalUsdMinor: number;
    readonly quoteFingerprint: string;
    readonly deadline: Date;
}

export interface PaymentRecord {
    modificationId?: Types.ObjectId;
    modificationTerms?: ModificationPaymentTerms;
    bookingKind: BookingKind;
    bookingId: Types.ObjectId;
    payerId: Types.ObjectId;
    amountUsdMinor: number;
    currency: 'USD';
    state: PaymentState;
    activeAttemptId: Types.ObjectId | null;
    successfulAttemptId: Types.ObjectId | null;
    revision: number;
}
export interface PaymentIntentAttemptRecord {
    paymentId: Types.ObjectId;
    sequence: number;
    stripePaymentIntentId: string | null;
    stripeStatus: PaymentIntentStatus | null;
    providerCreateKey: string;
    lastAttemptOutcome: AttemptOutcome | null;
    lastErrorCode: string | null;
    succeededAt: Date | null;
    cancelledAt: Date | null;
    revision: number;
}
export interface RefundPolicyBasis {
    policyVersion: number | null;
    remainingDays: number | null;
    refundPercentage: number;
    quotedAt: Date;
}
export interface RefundRecord {
    /** One fare-difference refund allocation per modification and captured payment. */
    modificationId?: Types.ObjectId;
    /** Frozen lower-fare terms; not present on cancellation or compensation refunds. */
    modificationTerms?: ModificationPaymentTerms;
    paymentId: Types.ObjectId;
    paymentIntentAttemptId: Types.ObjectId;
    bookingKind: BookingKind;
    bookingId: Types.ObjectId;
    recipientId: Types.ObjectId;
    operationKey: string;
    amountUsdMinor: number;
    currency: 'USD';
    reason: RefundReason;
    invalidationCause: HoldInvalidationCause | null;
    policyBasis: RefundPolicyBasis;
    status: RefundStatus;
    stripeRefundId: string | null;
    providerStatusVerifiedAt: Date | null;
    lastErrorCode: string | null;
    completedAt: Date | null;
    revision: number;
}
export interface StripeEventReceiptRecord {
    stripeEventId: string;
    eventType: string;
    providerObjectId: string;
    providerEventOccurredAt: Date;
    receivedAt: Date;
    processedAt: Date | null;
    state: StripeReceiptState;
    attemptCount: number;
    nextAttemptAt: Date | null;
    leaseToken: string | null;
    leaseUntil: Date | null;
    leaseGeneration: number;
    lastErrorCode: string | null;
    correlationId: string;
}
export interface PendingPaymentActionRecord {
    paymentId: Types.ObjectId;
    paymentIntentAttemptId: Types.ObjectId;
    refundId: Types.ObjectId | null;
    kind: PaymentActionKind;
    operationKey: string;
    state: PaymentActionState;
    attemptCount: number;
    nextAttemptAt: Date | null;
    leaseToken: string | null;
    leaseUntil: Date | null;
    leaseGeneration: number;
    lastErrorCode: string | null;
    correlationId: string;
    firstSubmittedAt: Date | null;
    lastAttemptAt: Date | null;
    reconciliationRequired: boolean;
}

/** PAY-01/02: the three PAY-INTENT HTTP mutations that accept an actor-scoped Idempotency-Key. */
export type IdempotentOperation = 'AcceptPolicies' | 'CreatePayment' | 'RetryPayment';
/**
 * Durable HTTP idempotency record, unique per (actor, operation, key). It stores only a fingerprint of the
 * canonical request and, once the first execution finishes, the payment generation it resolved to, so a
 * replay revisits the same generation. Responses (and client secrets) are never stored.
 */
export interface PaymentRequestKeyRecord {
    actorId: Types.ObjectId;
    operation: IdempotentOperation;
    requestKey: string;
    requestFingerprint: string;
    paymentId: Types.ObjectId | null;
    paymentIntentAttemptId: Types.ObjectId | null;
    completedAt: Date | null;
}
